import SwiftUI
import CoreLocation
import UniformTypeIdentifiers

/// "Identify by sound": listen through the microphone (or analyse a
/// recording) with BirdNET and list the birds heard, ready to log.
@MainActor
final class ListenViewModel: ObservableObject {
    enum Mode: Equatable {
        case idle, loading, listening
        case analysing(progress: Double)
    }

    @Published private(set) var mode: Mode = .idle
    /// Where birds are weighed for: here, or where the last sighting was logged.
    enum Place { case here, lastSighting, unknown }

    /// Birds heard, best first, before the field-guide filter.
    @Published private(set) var ranked: [SoundResult] = []
    /// Birds dropped only because they aren't found here at this time of year.
    @Published private(set) var leftOut: [Int] = []
    @Published private(set) var place: Place?
    @Published private(set) var secondsDone = 0.0
    @Published private(set) var source: String?
    @Published var fieldGuideOnly = true
    /// Weigh birds by how likely they are here at this time of year.
    @Published var byPlace = true { didSet { rerank() } }
    @Published var errorMessage: String?
    /// e.g. a warning that the recording is too low quality for many birds
    @Published private(set) var note: String?
    /// Length of the analysed recording (nil when listening live).
    @Published private(set) var fileSeconds: Double?

    /// Loaded once and kept for the app's lifetime (the model is ~50 MB).
    private static var sharedIdentifier: SoundIdentifier?
    private(set) var identifier: SoundIdentifier?
    private var listener: AudioListener?
    /// What each window heard, unweighed (see `SoundIDCore.rank`).
    private var heard: [Int: [SoundHearing]] = [:]
    /// Each class's chance of being here now, once the location is known.
    private var chances: [Float]?

    var isBusy: Bool {
        switch mode {
        case .loading, .analysing: return true
        case .idle, .listening: return false
        }
    }

    /// Birds heard, best first, honouring the field-guide filter.
    var results: [SoundResult] { ranked.filter { isShown($0.index) } }

    var leftOutCount: Int { leftOut.filter { isShown($0) }.count }

    private func isShown(_ index: Int) -> Bool {
        !fieldGuideOnly || identifier?.codes[index] != nil
    }

    /// Birds heard that the field-guide filter is hiding.
    var hiddenCount: Int {
        guard fieldGuideOnly, let identifier else { return 0 }
        return ranked.filter { identifier.codes[$0.index] == nil }.count
    }

    func startListening(species: [Species], findPlace: @escaping () async -> (CLLocationCoordinate2D, Place)?) async {
        do {
            let identifier = try await load(species: species)
            begin(source: nil)
            Task { await weighByPlace(findPlace, with: identifier) } // doesn't hold up listening
            let listener = AudioListener()
            self.listener = listener
            try await listener.start { [weak self] samples, at in
                await self?.process(samples, at: at, with: identifier)
            }
            mode = .listening
        } catch {
            stopListening()
            mode = .idle
            errorMessage = error.localizedDescription
        }
    }

    func stopListening() {
        listener?.stop()
        listener = nil
        if mode == .listening { mode = .idle }
    }

    func analyse(fileAt url: URL, species: [Species], findPlace: @escaping () async -> (CLLocationCoordinate2D, Place)?) async {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let identifier = try await load(species: species)
            begin(source: url.lastPathComponent)
            Task { await weighByPlace(findPlace, with: identifier) }
            mode = .analysing(progress: 0)
            let (samples, sourceRate) = try await Task.detached(priority: .userInitiated) {
                try SoundIdentifier.decode(url: url)
            }.value
            note = SoundIDCore.lowQualityNote(sourceRate: sourceRate)
            fileSeconds = Double(samples.count) / SoundIDCore.sampleRate
            let chunks = SoundIDCore.windows(samples)
            for (i, chunk) in chunks.enumerated() {
                await process(chunk.samples, at: Double(chunk.start) / SoundIDCore.sampleRate, with: identifier)
                mode = .analysing(progress: Double(i + 1) / Double(chunks.count))
            }
            mode = .idle
            if ranked.isEmpty && leftOut.isEmpty { errorMessage = "No birds recognised in that recording." }
        } catch {
            mode = .idle
            errorMessage = "Couldn't analyse \(url.lastPathComponent): use a WAV, MP3, M4A/AAC, FLAC or AMR recording. (\(error.localizedDescription))"
        }
    }

    private func load(species: [Species]) async throws -> SoundIdentifier {
        if let identifier = identifier ?? Self.sharedIdentifier {
            self.identifier = identifier
            return identifier
        }
        mode = .loading
        let loaded = try await Task.detached(priority: .userInitiated) { try SoundIdentifier(species: species) }.value
        Self.sharedIdentifier = loaded
        identifier = loaded
        return loaded
    }

    private func begin(source: String?) {
        heard = [:]
        secondsDone = 0
        rerank()
        errorMessage = nil
        note = nil
        fileSeconds = nil
        self.source = source
    }

    private func process(_ samples: [Float], at seconds: Double, with identifier: SoundIdentifier) async {
        do {
            let logits = try await identifier.classify(samples)
            // Keep every bird; the filters apply when showing results.
            let labels = identifier.labels
            SoundIDCore.noteWindow(&heard, logits, at: seconds) { labels[$0].isBird }
            secondsDone = max(secondsDone, seconds + Double(SoundIDCore.window) / SoundIDCore.sampleRate)
            rerank()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// Works out each bird's chance of being here now, then re-ranks the results.
    private func weighByPlace(_ findPlace: () async -> (CLLocationCoordinate2D, Place)?, with identifier: SoundIdentifier) async {
        let found = await findPlace()
        chances = nil
        if let (coordinate, _) = found {
            chances = try? await identifier.chances(latitude: coordinate.latitude, longitude: coordinate.longitude,
                                                    week: SoundIDCore.week48(Date()))
        }
        place = chances == nil ? .unknown : found?.1
        rerank()
    }

    private func rerank() {
        let weights = byPlace ? chances : nil
        ranked = SoundIDCore.rank(heard, chances: weights)
        let listed = Set(ranked.map(\.index))
        leftOut = weights == nil ? [] : SoundIDCore.rank(heard).map(\.index).filter { !listed.contains($0) }
    }
}

struct ListenView: View {
    /// Log a sighting of `species`, heard with `confidence`.
    let onLog: (Species, Double) -> Void

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var location: LocationService
    @StateObject private var model = ListenViewModel()
    @State private var showImporter = false

    var body: some View {
        List {
            Section {
                Text("Hold your phone towards the bird and listen, or analyse a recording. BirdNET runs on your phone — audio is never uploaded or saved.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)

                if model.mode == .listening {
                    Button(role: .destructive) {
                        model.stopListening()
                    } label: {
                        Label("Stop listening", systemImage: "stop.circle.fill")
                    }
                } else {
                    Button {
                        Task { await model.startListening(species: catalogSpecies, findPlace: findPlace) }
                    } label: {
                        Label("Start listening", systemImage: "mic.fill")
                    }
                    .disabled(model.isBusy)
                }

                Button {
                    showImporter = true
                } label: {
                    Label("Analyse a recording", systemImage: "waveform")
                }
                .disabled(model.isBusy || model.mode == .listening)

                Toggle("Only birds in the field guide", isOn: $model.fieldGuideOnly)
                Toggle("Favour birds found here at this time of year", isOn: $model.byPlace)
            } footer: {
                Text(placeNote + "Sound ID by BirdNET (Cornell Lab of Ornithology & Chemnitz University of Technology).")
            }

            Section {
                status
                if let error = model.errorMessage {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
                if let note = model.note, !model.isBusy {
                    Label(note, systemImage: "exclamationmark.triangle")
                        .font(.footnote)
                        .foregroundStyle(.orange)
                }
            }

            let results = model.results
            if !results.isEmpty {
                Section("Heard") {
                    ForEach(results, id: \.index) { entry in
                        row(entry)
                    }
                }
            } else if model.hiddenCount > 0 {
                Section {
                    Text("No field-guide birds heard. \(model.hiddenCount) other \(model.hiddenCount == 1 ? "bird" : "birds") — turn off “Only birds in the field guide” to see \(model.hiddenCount == 1 ? "it" : "them").")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }

            if model.leftOutCount > 0 {
                Section {
                    Text("\(model.leftOutCount) possible \(model.leftOutCount == 1 ? "match" : "matches") left out: rarely found here at this time of year. Turn off “Favour birds found here at this time of year” to see \(model.leftOutCount == 1 ? "it" : "them").")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("Identify by sound")
        .navigationBarTitleDisplayMode(.inline)
        .fileImporter(isPresented: $showImporter, allowedContentTypes: Self.recordingTypes) { result in
            if case .success(let url) = result {
                Task { await model.analyse(fileAt: url, species: catalogSpecies, findPlace: findPlace) }
            }
        }
        .onDisappear { model.stopListening() }
    }

    /// Audio files, plus voice-recorder formats some apps don't label as audio.
    static let recordingTypes: [UTType] = [.audio]
        + ["amr", "awb", "3gp", "3ga"].compactMap { UTType(filenameExtension: $0) }

    private var catalogSpecies: [Species] {
        catalog.species(in: appState.selectedRegion)
    }

    /// Here, else where the last sighting was logged. The location stays on the phone.
    private func findPlace() async -> (CLLocationCoordinate2D, ListenViewModel.Place)? {
        // A rough, recent fix is plenty: birds don't change from one suburb to the next.
        if let here = try? await location.currentLocation(timeout: 10, maxAge: 60 * 60) {
            return (here.coordinate, .here)
        }
        let placed = store.sightings.filter { $0.coordinate != nil }
        guard let last = placed.max(by: { $0.capturedAt < $1.capturedAt })?.coordinate else { return nil }
        return (last, .lastSighting)
    }

    private var placeNote: String {
        guard model.byPlace else { return "" }
        switch model.place {
        case .lastSighting: return "Using the place of your last sighting, as your location isn't available. "
        case .unknown: return "Your location isn't available, so every bird counts as equally likely. "
        case .here, nil: return ""
        }
    }

    @ViewBuilder
    private var status: some View {
        switch model.mode {
        case .loading:
            HStack { ProgressView(); Text("Loading BirdNET…").foregroundStyle(.secondary) }
        case .listening:
            Label("Listening… \(Int(model.secondsDone.rounded()))s analysed", systemImage: "waveform")
                .symbolEffect(.variableColor.iterative)
                .foregroundStyle(Color.accentColor)
        case .analysing(let progress):
            ProgressView(value: progress) {
                Text("Analysing \(model.source ?? "recording")…")
            }
        case .idle:
            if model.secondsDone > 0 {
                Text(model.source.map { "\(SoundIDCore.durationText(model.fileSeconds ?? model.secondsDone)) of audio analysed from \($0)." }
                     ?? "\(Int(model.secondsDone.rounded()))s of audio analysed.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                Text("Nothing analysed yet.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func row(_ entry: SoundResult) -> some View {
        if let identifier = model.identifier {
            let label = identifier.labels[entry.index]
            let species = identifier.codes[entry.index].flatMap { catalog.species(code: $0) }
            let percent = Int((entry.confidence * 100).rounded())
            HStack(spacing: 12) {
                AsyncRemoteImage(url: catalog.picture(for: species))
                    .frame(width: 56, height: 56)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay(alignment: .topTrailing) {
                        if let species, store.isCaptured(species) {
                            CapturedBadgeView().offset(x: 6, y: -6)
                        }
                    }
                VStack(alignment: .leading, spacing: 3) {
                    Text(species?.commonName ?? label.commonName).font(.body.weight(.medium))
                    Text(label.scientificName).font(.footnote).italic().foregroundStyle(.secondary)
                    Text("\(percent)% · heard \(entry.count)× · at \(Self.timestamp(entry.lastAt))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    if entry.unusual {
                        Text("Rarely found here at this time of year").font(.caption).foregroundStyle(.secondary)
                    }
                    if species == nil {
                        Text("Not in the field guide").font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
                if let species {
                    Button("Log it") { onLog(species, entry.confidence) }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                }
            }
        }
    }

    static func timestamp(_ seconds: Double) -> String {
        let s = Int(seconds)
        return String(format: "%d:%02d", s / 60, s % 60)
    }
}
