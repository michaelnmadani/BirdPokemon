import SwiftUI

enum BirdLayout: String, CaseIterable, Identifiable {
    case grid, list
    var id: String { rawValue }
    var label: String { self == .grid ? "Pictures" : "List" }
    var symbol: String { self == .grid ? "square.grid.2x2" : "list.bullet" }
}

/// Every species in the region, collected or still to find: the collector's
/// album and the field guide in one. Collected species show your own photo;
/// the rest are in greyscale until you find them.
/// Mirrors `web/src/js/views/collection.js`.
struct BirdsView: View {
    enum Show: String, CaseIterable, Identifiable {
        case all = "All"
        case collected = "Collected"
        case missing = "To find"
        var id: String { rawValue }
    }

    let showBadges: () -> Void
    let capture: () -> Void

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var account: Account
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var sync: SyncService
    @StateObject private var filterState = FilterState()
    @State private var show: Show = .all
    @State private var showSettings = false
    @State private var isBackupDue = false
    @AppStorage("collection.groupBy") private var grouping: CollectionGrouping = .none
    @AppStorage("collection.gridSize") private var gridSize: CollectionGridSize = .medium
    @AppStorage("collection.layout") private var layout: BirdLayout = .grid
    @AppStorage("collection.sort") private var order: BirdOrder = .common

    private var gridColumns: [GridItem] {
        [GridItem(.adaptive(minimum: gridSize.minimumWidth), spacing: gridSize == .small ? 8 : 12, alignment: .top)]
    }

    private var groupings: [CollectionGrouping] {
        // Without rarity data there is nothing to group by it.
        CollectionGrouping.allCases.filter { $0 != .rarity || !catalog.rarity.isEmpty }
    }

    var body: some View {
        let all = catalog.species(in: appState.selectedRegion)
        let have = all.filter(store.isCaptured).count
        let entries = catalog.sorted(all, by: order).filter { species in
            guard filterState.criteria.matches(species) else { return false }
            switch show {
            case .all: return true
            case .collected: return store.isCaptured(species)
            case .missing: return !store.isCaptured(species)
            }
        }
        let groups = catalog.groups(in: appState.selectedRegion)

        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if filterState.criteria.searchText.isEmpty {
                        PerchView(have: have, total: all.count, action: showBadges)
                        notices
                        if have < 3 { firstFinds(all) }
                    }
                    controls(all: all.count, have: have, shown: entries.count)
                    if layout == .list { GroupChipsRow(groups: groups) }
                    matchingGroups(groups)
                    if entries.isEmpty {
                        emptyState
                    } else {
                        birds(CollectionSections.build(entries, by: grouping, groups: grouping == .group ? groups : [], rarity: catalog.rarity))
                    }
                }
                .padding(.bottom, 24)
            }
            .background(Theme.background)
            .searchable(text: $filterState.criteria.searchText, prompt: "Search birds")
            .navigationTitle("Birds")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { viewMenu }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showSettings = true } label: { Label("Settings", systemImage: "gearshape") }
                }
            }
            .navigationDestination(for: Species.self) { SpeciesDetailView(species: $0) }
            .sheet(isPresented: $filterState.showFilterSheet) {
                FilterSheetView(state: filterState, availableFamilies: FamilyOption.options(for: all))
            }
            .sheet(isPresented: $showSettings) { SettingsView() }
            .onAppear(perform: checkBackup)
            .onChange(of: store.sightings.count) { _, _ in checkBackup() }
        }
    }

    // MARK: - Top of the screen

    @ViewBuilder
    private var notices: some View {
        if let error = store.lastError {
            Text(error).font(.footnote).foregroundStyle(Theme.danger).panel().padding(.horizontal)
        }
        if isBackupDue {
            VStack(alignment: .leading, spacing: 8) {
                Text(account.isSignedIn ? "Back up your photos" : "Back up your collection").font(.headline)
                Text(account.isSignedIn
                     ? "Sighting details are in your account, but some photos are only on this iPhone. A backup file keeps them safe if it's lost."
                     : "Your sightings are saved only on this iPhone. A backup file keeps them safe if it's lost.")
                    .font(.subheadline).foregroundStyle(Theme.muted)
                HStack {
                    Button("Later") {
                        BackupReminder.snooze()
                        isBackupDue = false
                    }
                    Spacer()
                    BackupButton { isBackupDue = false }.fontWeight(.bold)
                }
            }
            .panel()
            .padding(.horizontal)
        }
    }

    private func checkBackup() {
        // Signed in, only photos without a copy in the account live solely on this iPhone.
        let atRisk = account.isSignedIn
            ? store.sightings.filter { $0.hasPhoto && !(sync.keepsPhotos && $0.photoCopied == true) }
            : store.sightings
        isBackupDue = BackupReminder.isDue(atRisk, lastBackupAt: BackupReminder.lastBackupAt, snoozedUntil: BackupReminder.snoozedUntil)
    }

    /// While the collection is nearly empty: common birds to start with, in colour.
    @ViewBuilder
    private func firstFinds(_ all: [Species]) -> some View {
        let region = Set(all.map(\.ebirdCode))
        let starters = catalog.common.filter { region.contains($0.ebirdCode) && !store.isCaptured($0) }.prefix(8)
        if !starters.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Heading("Good first finds").padding(.horizontal)
                Text("Birds light up in colour as you collect them. These are the ones people spot most often.")
                    .font(.footnote).foregroundStyle(Theme.muted).padding(.horizontal)
                SpeciesStrip(species: Array(starters))
            }
        }
    }

    private func controls(all: Int, have: Int, shown: Int) -> some View {
        let counts: [Show: Int] = [.all: all, .collected: have, .missing: all - have]
        return VStack(spacing: 10) {
            Picker("Show", selection: $show) {
                ForEach(Show.allCases) { Text("\($0.rawValue) \(counts[$0] ?? 0)").tag($0) }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal)
            FilterBarView(state: filterState, resultCount: shown)
        }
    }

    /// Order, grouping and picture size, so the birds start higher up the screen.
    private var viewMenu: some View {
        Menu {
            Picker("Show as", selection: $layout) {
                ForEach(BirdLayout.allCases) { Label($0.label, systemImage: $0.symbol).tag($0) }
            }
            Picker("Order", selection: $order) {
                ForEach(BirdOrder.allCases) { Text($0.label).tag($0) }
            }
            .pickerStyle(.menu)
            Picker("Group by", selection: $grouping) {
                ForEach(groupings) { Text($0.label).tag($0) }
            }
            .pickerStyle(.menu)
            if layout == .grid {
                Picker("Picture size", selection: $gridSize) {
                    ForEach(CollectionGridSize.allCases) { Text($0.rawValue.capitalized).tag($0) }
                }
                .pickerStyle(.menu)
            }
        } label: {
            Label("Order and group", systemImage: "arrow.up.arrow.down.circle")
        }
    }

    /// Bird groups whose name matches the search.
    @ViewBuilder
    private func matchingGroups(_ groups: [SpeciesGroup]) -> some View {
        let found = SpeciesGrouping.matching(groups, query: filterState.criteria.searchText)
        if !found.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Heading("Groups")
                ForEach(found) { group in
                    NavigationLink { GroupDetailView(group: group) } label: { GroupRowView(group: group).panel(padding: 10) }
                        .buttonStyle(.plain)
                }
                Heading("Species")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal)
        }
    }

    // MARK: - The birds

    @ViewBuilder
    private func birds(_ sections: [CollectionSection]) -> some View {
        switch layout {
        case .grid:
            LazyVGrid(columns: gridColumns, spacing: 12) {
                ForEach(sections) { section in
                    Section {
                        ForEach(section.species) { species in
                            NavigationLink(value: species) {
                                BirdCardCell(
                                    species: species,
                                    picture: catalog.picture(for: species),
                                    isCaptured: store.isCaptured(species),
                                    myPhoto: store.latestSighting(of: species.ebirdCode).flatMap(store.thumbnailURL(for:)),
                                    rarity: catalog.rarity(of: species),
                                    number: catalog.number(of: species, in: appState.selectedRegion),
                                    compact: gridSize == .small
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    } header: {
                        if section.title != nil { sectionHeader(section) }
                    }
                }
            }
            .padding(.horizontal)
        case .list:
            LazyVStack(spacing: 8) {
                ForEach(sections) { section in
                    Section {
                        ForEach(section.species) { species in
                            NavigationLink(value: species) {
                                SpeciesRowView(species: species, isCaptured: store.isCaptured(species)).panel(padding: 10)
                            }
                            .buttonStyle(.plain)
                        }
                    } header: {
                        if section.title != nil { sectionHeader(section) }
                    }
                }
            }
            .padding(.horizontal)
        }
    }

    private func sectionHeader(_ section: CollectionSection) -> some View {
        let have = section.species.filter(store.isCaptured).count
        return HStack(spacing: 8) {
            if let swatch = section.swatch?.swiftUIColor ?? section.rarity?.color {
                Circle().fill(swatch).overlay(Circle().stroke(Theme.muted.opacity(0.4))).frame(width: 14, height: 14)
            }
            Heading(section.title ?? "")
            Spacer()
            Text("\(have) / \(section.species.count)").font(.subheadline.monospacedDigit()).foregroundStyle(Theme.muted)
        }
        .padding(.top, 10)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(section.title ?? ""), \(have) of \(section.species.count) collected")
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder
    private var emptyState: some View {
        if show == .collected && filterState.criteria.isEmpty {
            VStack(spacing: 12) {
                GalahView().frame(width: 130)
                Text("Nothing collected yet").font(.headline)
                Button("Capture your first bird", action: capture).buttonStyle(PrimaryButtonStyle(wide: false))
            }
            .padding(30)
        } else {
            VStack(spacing: 8) {
                Text("No species match").font(.headline)
                Text("Try a shorter name, or clear the filters.").font(.subheadline).foregroundStyle(Theme.muted)
            }
            .padding(30)
        }
    }
}

/// The way to the next badge, drawn as a branch: the galah walks along it as
/// birds are collected, towards the egg of the next badge.
struct PerchView: View {
    let have: Int
    let total: Int
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let next = Rewards.next(have: have, total: total)
        let share = Rewards.share(have: have, total: total)
        Button(action: action) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("\(have)").font(Theme.display(40, relativeTo: .largeTitle))
                    Text("of \(total) collected").font(.body.weight(.semibold))
                }
                GeometryReader { proxy in
                    let width = proxy.size.width
                    ZStack(alignment: .bottomLeading) {
                        Capsule().fill(Color(hex: 0x8a5a3c)).frame(height: 10)
                        ForEach(1..<10) { i in
                            Ellipse()
                                .fill(Double(i) / 10 <= share ? Color(hex: 0x7fd0a8) : .white.opacity(0.3))
                                .frame(width: 13, height: 7)
                                .rotationEffect(.degrees(i.isMultiple(of: 2) ? -30 : 30))
                                .offset(x: width * Double(i) / 10 - 6, y: i.isMultiple(of: 2) ? -9 : 4)
                        }
                        if let next {
                            EggView(badge: next).frame(width: 30).offset(x: width - 32, y: -8)
                        }
                        GalahView()
                            .frame(width: 62)
                            .offset(x: (width - (next == nil ? 62 : 92)) * share, y: -2)
                            .animation(reduceMotion ? nil : .easeInOut(duration: 1.2), value: share)
                    }
                    .frame(maxHeight: .infinity, alignment: .bottom)
                }
                .frame(height: 66)
                Text(next.map { "\($0.count - have) more for “\($0.name)” ›" } ?? "Every species collected! ›")
                    .font(.subheadline.weight(.semibold))
            }
            .foregroundStyle(.white)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.dusk, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .padding(.horizontal)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(have) of \(total) collected. " + (next.map { "\($0.count - have) more for \($0.name)" } ?? "Every species collected"))
        .accessibilityHint("Shows your badges")
        .accessibilityAddTraits(.isButton)
    }
}

/// A bird as a collectable card: its frame is coloured by rarity once collected.
struct BirdCardCell: View {
    let species: Species
    /// Field guide picture.
    let picture: URL?
    let isCaptured: Bool
    let myPhoto: URL?
    var rarity: Rarity?
    var number: String?
    var compact = false

    var body: some View {
        VStack(spacing: compact ? 3 : 5) {
            Color.clear
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    AsyncRemoteImage(url: isCaptured ? (myPhoto ?? picture) : picture)
                        .grayscale(isCaptured ? 0 : 1)
                        .opacity(isCaptured ? 1 : 0.6)
                }
                .clipShape(RoundedRectangle(cornerRadius: compact ? 9 : 12, style: .continuous))
                .overlay(alignment: .topTrailing) {
                    if isCaptured {
                        CapturedBadgeView().scaleEffect(compact ? 0.75 : 0.9).padding(compact ? 0 : 3)
                    }
                }
            Text(species.commonName)
                .font(compact ? .caption2.weight(.semibold) : .caption.weight(.bold))
                .lineLimit(2, reservesSpace: true)
                .multilineTextAlignment(.center)
                .foregroundStyle(isCaptured ? Theme.text : Theme.muted)
            if !compact {
                HStack {
                    Text((number ?? "").replacingOccurrences(of: "No. ", with: "")).font(.caption2.monospacedDigit()).foregroundStyle(Theme.muted)
                    Spacer(minLength: 0)
                    if let rarity { RarityPips(rarity: rarity) }
                }
                .padding(.horizontal, 3)
            }
        }
        .padding(compact ? 5 : 7)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: compact ? 13 : Theme.radius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: compact ? 13 : Theme.radius, style: .continuous)
                .strokeBorder(isCaptured ? (rarity?.color ?? Color.accentColor) : Theme.line, lineWidth: isCaptured ? 3 : 1)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([species.commonName, rarity?.label.lowercased()].compactMap { $0 }.joined(separator: ", "))
        .accessibilityValue(isCaptured ? "Collected" : "Not collected yet")
        .accessibilityAddTraits(.isButton)
    }
}

/// A sideways row of birds, each opening its page.
struct SpeciesStrip: View {
    let species: [Species]
    @EnvironmentObject private var catalog: SpeciesCatalog

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 10) {
                ForEach(species) { bird in
                    NavigationLink { SpeciesDetailView(species: bird) } label: {
                        VStack(spacing: 5) {
                            AsyncRemoteImage(url: catalog.picture(for: bird))
                                .frame(width: 108, height: 108)
                                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                            Text(bird.commonName).font(.caption.weight(.semibold)).lineLimit(2).multilineTextAlignment(.center)
                        }
                        .frame(width: 108)
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.horizontal)
        }
    }
}
