import SwiftUI
import MapKit
import CoreLocation

/// Birds spotted within 5 km of where you are: your own sightings (works
/// offline) plus what other people reported in the last 30 days, from iNaturalist
/// and, with a key, eBird. Mirrors `web/src/js/views/nearby.js`.
struct NearbyView: View {
    private enum Show: String, CaseIterable, Identifiable {
        case all = "Everything"
        case missing = "Not collected yet"
        var id: String { rawValue }
    }

    private enum OthersState {
        case idle, loading
        /// `problem`: one of the sources couldn't be reached.
        case loaded(sources: [String], fetchedAt: Date, cached: Bool, problem: String?)
        case failed(String)
    }

    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var location: LocationService
    @AppStorage(EBirdClient.apiKeyDefaultsKey) private var apiKey = ""

    @State private var center: CLLocationCoordinate2D?
    @State private var locationError: String?
    @State private var reports: [NearbyReport] = []
    @State private var others: OthersState = .idle
    @State private var lastLoad: Date?
    @State private var show: Show = .all
    @State private var camera: MapCameraPosition = .automatic

    private var entries: [NearbyEntry] {
        guard let center else { return [] }
        return NearbySummary.entries(center: center, mine: store.sightings, reports: reports) { catalog.species(code: $0) }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    map
                        .frame(height: 240)
                        .listRowInsets(EdgeInsets())
                } footer: {
                    Text("Birds spotted within \(Int(NearbySummary.radiusKm)) km of where you are.")
                }

                if let center {
                    content(center: center)
                } else if let locationError {
                    Section {
                        Text(locationError).foregroundStyle(Theme.muted)
                        Button("Try again") { Task { await refresh() } }
                    }
                } else {
                    Section { HStack { ProgressView(); Text("Finding your location…") } }
                }
            }
            .themedList()
            .navigationTitle("Nearby")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { Task { await refresh() } } label: { Label("Refresh", systemImage: "arrow.clockwise") }
                }
            }
            .task { if (lastLoad ?? .distantPast).timeIntervalSinceNow < -600 { await refresh() } }
            .refreshable { await refresh() }
            .onChange(of: apiKey) { _, _ in Task { await loadReports() } }
        }
    }

    private struct Pin: Identifiable {
        enum Kind { case here, mine, report }
        let id: String
        let title: String
        let coordinate: CLLocationCoordinate2D
        let kind: Kind
    }

    /// Everything on the map as flat lists (no `if` inside the map builder).
    private var pins: (here: [Pin], others: [Pin]) {
        guard let center else { return ([], []) }
        var others: [Pin] = []
        for entry in entries {
            for sighting in entry.mine {
                if let coordinate = sighting.coordinate {
                    others.append(Pin(id: "mine-\(sighting.id)", title: sighting.speciesCommonName, coordinate: coordinate, kind: .mine))
                }
            }
            if let report = entry.report, let lat = report.lat, let lng = report.lng {
                others.append(Pin(id: "report-\(entry.code)", title: entry.name,
                                  coordinate: CLLocationCoordinate2D(latitude: lat, longitude: lng), kind: .report))
            }
        }
        return ([Pin(id: "here", title: "You", coordinate: center, kind: .here)], others)
    }

    private var map: some View {
        let pins = self.pins
        return Map(position: $camera) {
            ForEach(pins.here) { pin in
                MapCircle(center: pin.coordinate, radius: NearbySummary.radiusKm * 1000)
                    .foregroundStyle(Color.accentColor.opacity(0.08))
                    .stroke(Color.accentColor, lineWidth: 2)
                Annotation(pin.title, coordinate: pin.coordinate) {
                    Circle().fill(.blue).frame(width: 14, height: 14).overlay(Circle().stroke(.white, lineWidth: 2))
                }
            }
            ForEach(pins.others) { pin in
                Marker(pin.title, systemImage: pin.kind == .mine ? "bird.fill" : "binoculars.fill", coordinate: pin.coordinate)
                    .tint(pin.kind == .mine ? Color.accentColor : Rarity.rare.color)
            }
        }
        .mapControls { MapScaleView() }
    }

    @ViewBuilder
    private func content(center: CLLocationCoordinate2D) -> some View {
        let all = entries
        let missing = all.filter { !store.capturedCodes.contains($0.code) }
        let shown = show == .all ? all : missing

        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(all.count) species spotted within \(Int(NearbySummary.radiusKm)) km").font(Theme.display(21, relativeTo: .headline))
                Text(missing.isEmpty ? (all.isEmpty ? "Nothing reported yet" : "You've collected them all") : "\(missing.count) you haven't collected yet").font(.subheadline).foregroundStyle(Theme.muted)
            }
            othersNotice
            Picker("Show", selection: $show) {
                ForEach(Show.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
        }

        Section {
            if shown.isEmpty {
                Text(show == .missing && !all.isEmpty
                     ? "You've collected everything spotted here. Nice!"
                     : "Nothing recorded within \(Int(NearbySummary.radiusKm)) km yet.")
                    .foregroundStyle(Theme.muted)
            }
            ForEach(shown) { entry in
                if let species = entry.species {
                    NavigationLink { SpeciesDetailView(species: species) } label: { row(entry) }
                } else {
                    row(entry)
                }
            }
        }
    }

    /// Where other people's reports came from, or why there are none.
    @ViewBuilder
    private var othersNotice: some View {
        switch others {
        case .idle:
            EmptyView()
        case .loading:
            HStack { ProgressView(); Text("Checking what other people have spotted nearby…").font(.footnote) }
        case .loaded(let sources, let fetchedAt, let cached, let problem):
            Text("Includes what other people reported in the last 30 days (\(sources.joined(separator: " and ")))"
                 + (cached ? " — saved \(fetchedAt.formatted(date: .abbreviated, time: .shortened)), offline." : ".")
                 + (problem.map { " \($0)" } ?? ""))
                .font(.footnote)
                .foregroundStyle(Theme.muted)
        case .failed(let message):
            Text("Showing only your own sightings. \(message)").font(.footnote).foregroundStyle(Theme.danger)
        }
    }

    private func row(_ entry: NearbyEntry) -> some View {
        HStack(spacing: 12) {
            RowPicture(url: catalog.picture(for: entry.species), isCollected: store.capturedCodes.contains(entry.code))
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(entry.name).font(.body.weight(.bold))
                    if entry.species != nil && !store.capturedCodes.contains(entry.code) {
                        Pill(text: "New for you", fill: Theme.accentSoft)
                    }
                }
                Text(entry.scientificName).font(.footnote).italic().foregroundStyle(Theme.muted)
                if !entry.mine.isEmpty {
                    Text("You: \(entry.mine.count) sighting\(entry.mine.count == 1 ? "" : "s")")
                        .font(.caption).foregroundStyle(Theme.muted)
                }
                if let report = entry.report {
                    Text("\(report.sourceName): \(NearbySummary.daysAgo(report.observedAt))\(report.locName.map { " · \($0)" } ?? "")")
                        .font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
                }
                if entry.species == nil {
                    Text("Not in the field guide yet").font(.caption).foregroundStyle(Theme.muted)
                }
            }
        }
        .padding(.vertical, 2)
    }

    // MARK: - Loading

    private func refresh() async {
        do {
            let fix = try await location.currentLocation(maxAge: 120)
            center = fix.coordinate
            locationError = nil
            camera = .region(MKCoordinateRegion(center: fix.coordinate,
                                                latitudinalMeters: NearbySummary.radiusKm * 2400,
                                                longitudinalMeters: NearbySummary.radiusKm * 2400))
            await loadReports()
        } catch {
            if !Task.isCancelled { locationError = error.localizedDescription }
        }
    }

    /// iNaturalist always, and eBird too when there's a key. Either can fail
    /// without losing the other.
    private func loadReports() async {
        guard let center else { return }
        others = .loading
        let km = NearbySummary.radiusKm
        let taxa = catalog.taxonToCode
        let ebirdCodes = catalog.ebirdToCode
        let species = Dictionary(uniqueKeysWithValues: Set(taxa.values).union(ebirdCodes.values).compactMap { code in catalog.species(code: code).map { (code, $0) } })
        async let inat = Self.attempt {
            let result = try await INatClient.recentNearby(latitude: center.latitude, longitude: center.longitude, km: km,
                                                           taxonToCode: taxa, species: species)
            return (result.reports, result.fetchedAt, result.cached)
        }
        async let ebird = EBirdClient.apiKey() == nil ? nil : Self.attempt {
            let result = try await EBirdClient.recentNearby(latitude: center.latitude, longitude: center.longitude, km: km)
            return (EBirdClient.guideReports(result.reports, ebirdToCode: ebirdCodes, species: species), result.fetchedAt, result.cached)
        }
        var found: [NearbyReport] = []
        var sources: [String] = []
        var problems: [String] = []
        var fetchedAt = Date()
        var cached = false
        for (name, result) in [("iNaturalist", await inat), ("eBird", await ebird)] {
            switch result {
            case .success(let answer)?:
                found += answer.0
                sources.append(name)
                fetchedAt = min(fetchedAt, answer.1)
                cached = cached || answer.2
            case .failure(let error)?:
                problems.append("\(name): \(error.localizedDescription)")
            case nil:
                break
            }
        }
        // Leaving the screen cancels the requests. That says nothing about the connection: load again next time.
        if Task.isCancelled { return others = .idle }
        reports = found
        // Without fresh reports, coming back to this screen tries again.
        lastLoad = sources.isEmpty || cached ? nil : Date()
        let problem = problems.isEmpty ? nil : problems.joined(separator: " ")
        others = sources.isEmpty ? .failed(problem ?? "") : .loaded(sources: sources, fetchedAt: fetchedAt, cached: cached, problem: problem)
    }

    private typealias Answer = ([NearbyReport], Date, Bool)

    private static func attempt(_ work: () async throws -> Answer) async -> Result<Answer, Error>? {
        do { return .success(try await work()) } catch { return .failure(error) }
    }
}
