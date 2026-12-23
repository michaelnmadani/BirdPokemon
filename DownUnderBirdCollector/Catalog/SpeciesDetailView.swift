import SwiftUI

/// Everything about one bird. Mirrors `web/src/js/views/species.js`.
struct SpeciesDetailView: View {
    let species: Species

    private enum Picture { case mine, painting, photo }

    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    /// nil: your own photo if you have one, else the Settings choice.
    @State private var picture: Picture?
    /// Logging a sighting of this bird without a photo, straight from its page.
    @State private var isLogging = false

    var body: some View {
        let isCollected = store.isCaptured(species)
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                heroPicture
                VStack(alignment: .leading, spacing: 18) {
                    title(isCollected: isCollected)
                    Button(isCollected ? "Log another sighting" : "I saw this bird — log it") { isLogging = true }
                        .buttonStyle(PrimaryButtonStyle())
                    CallPlayerView(species: species)
                    stats
                    mySightings
                    groups
                    about
                    whenAndWhere
                }
                .padding(.horizontal)
                lookAlikes
                reference.padding(.horizontal)
            }
            .padding(.bottom, 30)
        }
        .background(Theme.background)
        .navigationTitle(species.commonName)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $isLogging) {
            NavigationStack {
                SightingConfirmView(photo: nil, species: species, prediction: .manual(species), mlTopPrediction: nil) { sighting, isNew in
                    isLogging = false
                    appState.openSpecies = nil // shown over a species page opened from the last hatching
                    appState.celebrate(sighting, species: species, isNewSpecies: isNew, catalog: catalog)
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { isLogging = false }
                    }
                }
            }
        }
    }

    // MARK: - Picture

    /// Your own photo leads once you have one; the field guide's pictures are a tap away.
    private var heroPicture: some View {
        let own = store.sightings(of: species.ebirdCode).first { $0.hasPhoto }
        let artwork = catalog.artwork(for: species)
        let guide: Picture = artwork != nil && catalog.pictureStyle == .watercolour ? .painting : .photo
        let shown = picture ?? (own != nil ? .mine : guide)
        let url: URL?
        let credit: String?
        switch shown {
        case .mine:
            url = own.flatMap(store.photoURL(for:))
            credit = own.map { "Your photo · \($0.capturedAt.formatted(date: .abbreviated, time: .omitted))" }
        case .painting:
            url = artwork?.url
            credit = artwork?.art.credit
        case .photo:
            url = species.thumbnail
            credit = species.photoCredit.map { "Photo: \($0) via iNaturalist" }
        }
        return VStack(alignment: .leading, spacing: 6) {
            Color.clear
                .frame(height: 320)
                .overlay { AsyncRemoteImage(url: url) }
                .clipped()
                .accessibilityLabel("Picture of \(species.commonName)")
            HStack(alignment: .firstTextBaseline, spacing: 14) {
                if let credit { Text(credit).foregroundStyle(Theme.muted) }
                Spacer(minLength: 0)
                Group {
                    if own != nil && shown != .mine { Button("Show your photo") { picture = .mine } }
                    if shown == .mine { Button("Show field guide picture") { picture = guide } }
                    if artwork != nil && shown != .mine {
                        Button(shown == .painting ? "Show photo" : "Show watercolour") { picture = shown == .painting ? .photo : .painting }
                    }
                }
                .fontWeight(.semibold)
            }
            .font(.caption)
            .padding(.horizontal)
        }
    }

    // MARK: - Facts

    private func title(isCollected: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let number = catalog.number(of: species, in: appState.selectedRegion) {
                Text(number).font(.footnote.weight(.semibold).monospacedDigit()).foregroundStyle(Theme.muted)
            }
            Text(species.commonName).font(Theme.display(34, relativeTo: .largeTitle)).accessibilityAddTraits(.isHeader)
            Text(species.scientificName).italic().foregroundStyle(Theme.muted)
            HStack(spacing: 8) {
                if isCollected {
                    Pill(text: "✓ Collected", fill: .accentColor, ink: Theme.onAccent)
                } else {
                    Pill(text: "Not collected yet")
                }
                if let rarity = catalog.rarity(of: species) { RarityPill(rarity: rarity) }
            }
        }
    }

    private var stats: some View {
        HStack(alignment: .top, spacing: 10) {
            stat("Size") {
                Text(species.sizeCategory.displayName).font(.body.weight(.bold))
                Text(species.sizeCategory.approxLength).font(.caption).foregroundStyle(Theme.muted)
            }
            if !species.primaryColors.isEmpty {
                stat("Colours") {
                    HStack(spacing: 4) {
                        ForEach(species.primaryColors) { color in
                            Circle().fill(color.swiftUIColor).overlay(Circle().stroke(Theme.muted.opacity(0.4))).frame(width: 20, height: 20)
                        }
                    }
                    .accessibilityHidden(true)
                    Text(species.primaryColors.map(\.displayName).joined(separator: ", ")).font(.caption).foregroundStyle(Theme.muted)
                }
            }
            stat("Collector egg") { EggView(species: species).frame(width: 40) }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func stat<Content: View>(_ name: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(name).font(.caption.weight(.semibold)).foregroundStyle(Theme.muted)
            content()
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var mySightings: some View {
        let mine = store.sightings(of: species.ebirdCode)
        if !mine.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Heading("Your sightings")
                ForEach(mine) { sighting in
                    NavigationLink { SightingDetailView(sightingID: sighting.id) } label: {
                        SightingRowView(sighting: sighting, isTitledByDate: true).panel(padding: 10)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private var groups: some View {
        let groups = catalog.groups(containing: species.ebirdCode, in: appState.selectedRegion)
        if !groups.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(groups) { group in
                        NavigationLink { GroupDetailView(group: group) } label: {
                            Pill(text: group.kind == .genus ? "\(group.name) (\(group.genus ?? ""))" : group.title)
                                .frame(minHeight: 40)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    /// A short description from Wikipedia, credited.
    @ViewBuilder
    private var about: some View {
        if let description = catalog.descriptions[species.ebirdCode], !description.text.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Heading("About")
                Text(description.text)
                HStack(spacing: 4) {
                    Text("From")
                    if let url = description.url.flatMap(URL.init(string:)) {
                        Link("Wikipedia", destination: url)
                    } else {
                        Text("Wikipedia")
                    }
                    if let licence = CreditsView.licenceURL("cc-by-sa") {
                        Text("·")
                        Link("CC BY-SA 4.0", destination: licence)
                    }
                }
                .font(.footnote).foregroundStyle(Theme.muted)
            }
        }
    }

    /// When and where it's recorded in Australia, from iNaturalist sightings.
    @ViewBuilder
    private var whenAndWhere: some View {
        if let facts = catalog.facts[species.ebirdCode], facts.zones != nil {
            VStack(alignment: .leading, spacing: 8) {
                Heading("When and where")
                VStack(alignment: .leading, spacing: 10) {
                    if let months = facts.months, months.count == 12 {
                        HStack(alignment: .bottom, spacing: 5) {
                            ForEach(0..<12, id: \.self) { i in
                                VStack(spacing: 4) {
                                    RoundedRectangle(cornerRadius: 4)
                                        .fill(Color.accentColor.gradient)
                                        .frame(height: max(4, 64 * CGFloat(months[i]) / 100))
                                    Text(Rewards.months[i].prefix(1)).font(.caption2).foregroundStyle(Theme.muted)
                                }
                                .frame(maxWidth: .infinity)
                            }
                        }
                        .frame(height: 84, alignment: .bottom)
                        .accessibilityElement()
                        .accessibilityLabel(facts.season)
                    }
                    Text(facts.season + (facts.places.map { "Mostly recorded in \($0)." } ?? ""))
                    if let n = facts.n {
                        Text("From \(n.formatted()) iNaturalist sightings in Australia. Places also reflect where people go birdwatching.")
                            .font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
                .panel()
            }
        }
    }

    /// Birds the photo identifier most often mixes up with this one.
    @ViewBuilder
    private var lookAlikes: some View {
        let birds = (catalog.facts[species.ebirdCode]?.similar ?? []).compactMap { catalog.species(code: $0) }
        if !birds.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Heading("Looks similar").padding(.horizontal)
                SpeciesStrip(species: birds)
            }
        }
    }

    private var reference: some View {
        VStack(alignment: .leading, spacing: 8) {
            Heading("Taxonomy")
            VStack(spacing: 8) {
                LabeledContent("Family", value: species.familyDisplayName)
                LabeledContent("Order", value: species.order)
            }
            .panel()
            if let url = URL(string: species.ebirdURL) {
                Link(destination: url) { Label("Read more on eBird", systemImage: "arrow.up.right.square") }.frame(minHeight: 40)
            }
            if let url = species.wikipediaURL.flatMap(URL.init(string:)) {
                Link(destination: url) { Label("Wikipedia", systemImage: "arrow.up.right.square") }.frame(minHeight: 40)
            }
        }
    }
}
