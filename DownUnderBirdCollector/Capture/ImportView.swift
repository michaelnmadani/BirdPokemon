import SwiftUI
import PhotosUI
import CoreLocation

/// One photo of several being imported. Only a small copy is kept for the
/// list: the photo itself is read again when it is identified and when it is
/// saved, so a long list doesn't hold dozens of full-size pictures.
struct ImportItem: Identifiable {
    enum Status {
        case waiting
        case ready
        case unreadable
    }

    let id = UUID()
    let number: Int
    let picked: PhotosPickerItem
    var status: Status = .waiting
    var thumbnail: UIImage?
    var takenAt: Date?
    var coordinate: CLLocationCoordinate2D?
    /// From the photo, best first.
    var suggestions: [Prediction] = []
    /// The bird it will be saved as: the suggestion when the identifier is
    /// sure, or the one chosen.
    var species: Species?
    var error: String?
}

/// A bird offered for a photo: a suggestion with its confidence, or the bird
/// chosen by hand.
struct ImportOption: Identifiable, Equatable {
    let code: String
    let name: String
    /// Whole per cent; nil for a bird chosen from the field guide.
    let percent: Int?
    var id: String { code }
}

/// Importing several photos at once: each photo's date and place are read and
/// a bird is suggested for it, the list is checked, and then all of it is
/// saved. Mirrors `web/src/js/views/import.js`.
@MainActor
final class ImportViewModel: ObservableObject {
    /// More than this at once is slow to check and heavy on memory.
    static let maxPhotos = 40

    struct Progress: Equatable {
        var done: Int
        var total: Int
    }

    struct Summary: Identifiable {
        let id = UUID()
        var saved: Int
        var newSpecies: Int
        var badge: String?

        var message: String {
            "\(saved) sighting\(saved == 1 ? "" : "s") saved"
                + (newSpecies > 0 ? " — \(newSpecies) new species!" : ".")
                + (badge.map { " Badge earned: \($0)." } ?? "")
        }
    }

    @Published private(set) var items: [ImportItem] = []
    @Published private(set) var saving: Progress?
    private var preparing: Task<Void, Never>?

    var waiting: Int { items.filter { $0.status == .waiting }.count }
    var ready: Int { items.filter { $0.status == .ready && $0.species != nil }.count }
    var undecided: Int { items.filter { $0.status == .ready && $0.species == nil }.count }

    /// The birds to pick between for a photo: its suggestions, and first the
    /// bird chosen by hand if it isn't one of them.
    static func options(suggestions: [Prediction], chosen: Species?) -> [ImportOption] {
        var options = suggestions.map { ImportOption(code: $0.speciesCode, name: $0.displayName, percent: $0.confidencePercent) }
        if let chosen, !options.contains(where: { $0.code == chosen.ebirdCode }) {
            options.insert(ImportOption(code: chosen.ebirdCode, name: chosen.commonName, percent: nil), at: 0)
        }
        return options
    }

    /// Starts reading and identifying the photos, one after another.
    func begin(_ picked: [PhotosPickerItem], region: Region, catalog: SpeciesCatalog) {
        discard()
        items = picked.prefix(Self.maxPhotos).enumerated().map { ImportItem(number: $0.offset + 1, picked: $0.element) }
        let ids = items.map(\.id)
        preparing = Task { [weak self] in
            for id in ids {
                guard !Task.isCancelled else { return }
                await self?.prepare(id, region: region, catalog: catalog)
            }
        }
    }

    func discard() {
        preparing?.cancel()
        preparing = nil
        items = []
        saving = nil
    }

    func leaveOut(_ id: ImportItem.ID) {
        items.removeAll { $0.id == id }
    }

    func choose(_ species: Species, for id: ImportItem.ID) {
        update(id) { $0.species = species }
    }

    private func update(_ id: ImportItem.ID, _ change: (inout ImportItem) -> Void) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[index])
    }

    private func photo(of id: ImportItem.ID) async -> CapturedPhoto? {
        guard let picked = items.first(where: { $0.id == id })?.picked,
              let data = try? await picked.loadTransferable(type: Data.self) else { return nil }
        return CapturedPhoto(libraryData: data)
    }

    /// Date and place, a small picture for the list, and a suggestion.
    private func prepare(_ id: ImportItem.ID, region: Region, catalog: SpeciesCatalog) async {
        guard let photo = await photo(of: id) else {
            update(id) { $0.status = .unreadable }
            return
        }
        let image = photo.image
        let thumbnail = await Task.detached(priority: .userInitiated) { ImageProcessing.resized(image, maxDimension: 240) }.value
        var found: IdentifyViewModel.Suggestions?
        if PhotoIdentifier.isAvailable {
            found = try? await IdentifyViewModel.suggestions(for: photo, species: catalog.species(in: region), catalog: catalog)
        }
        update(id) { item in
            item.thumbnail = thumbnail
            item.takenAt = photo.takenAt
            item.coordinate = photo.coordinate
            item.suggestions = found?.predictions ?? []
            // Only a sure suggestion is filled in; the rest are offered to choose from.
            if item.species == nil, let found, !found.unsure, let top = found.predictions.first {
                item.species = catalog.species(code: top.speciesCode)
            }
            item.status = .ready
        }
    }

    /// Saves every photo that has a bird. Those that couldn't be saved stay in
    /// the list with the reason; so do the ones still without a bird.
    func save(to store: SightingStore, region: Region, catalog: SpeciesCatalog) async -> Summary {
        let all = catalog.species(in: region)
        let before = all.filter(store.isCaptured).count
        let chosen = items.filter { $0.status == .ready && $0.species != nil }.map(\.id)
        var summary = Summary(saved: 0, newSpecies: 0, badge: nil)
        saving = Progress(done: 0, total: chosen.count)
        for id in chosen {
            guard saving != nil else { return summary } // discarded meanwhile
            if let item = items.first(where: { $0.id == id }), let species = item.species {
                if let photo = await photo(of: id) {
                    var draft = SightingDraft(species: species, photo: photo, capturedAt: item.takenAt ?? Date(),
                                              notes: nil, mlTopPrediction: item.suggestions.first, identifiedBy: nil)
                    if let coordinate = item.coordinate {
                        draft.coordinate = coordinate
                        draft.locationSource = .photo
                    }
                    let isNew = !store.isCaptured(species)
                    do {
                        _ = try await store.add(draft)
                        summary.saved += 1
                        if isNew { summary.newSpecies += 1 }
                        leaveOut(id)
                    } catch {
                        update(id) { $0.error = "Couldn't save: \(error.localizedDescription)" }
                    }
                } else {
                    update(id) { $0.error = "This photo couldn't be opened again." }
                }
            }
            saving?.done += 1
        }
        saving = nil
        summary.badge = Rewards.unlocked(from: before, to: all.filter(store.isCaptured).count, total: all.count)?.name
        return summary
    }
}

/// The list to check before an import is saved.
struct ImportView: View {
    @ObservedObject var model: ImportViewModel
    /// Back to the start of Capture.
    let onDone: () -> Void

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @State private var choosing: ImportItem?
    @State private var summary: ImportViewModel.Summary?

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 10) {
                Text(lead)
                    .font(.subheadline).foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ForEach(model.items) { item in row(item) }
                Text("Suggestions are only a guide — check each bird before saving. Photos without a location are saved without one; you can add it on the sighting later.")
                    .font(.footnote).foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding()
        }
        .background(Theme.background)
        .safeAreaInset(edge: .bottom) {
            Button(saveTitle) { Task { await save() } }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(model.saving != nil || model.waiting > 0 || model.ready == 0)
                .padding(.horizontal)
                .padding(.vertical, 8)
                .background(Theme.background)
        }
        .navigationTitle("Import photos")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(true)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Discard", role: .destructive) {
                    model.discard()
                    onDone()
                }
            }
        }
        .sheet(item: $choosing) { item in
            NavigationStack {
                SpeciesPickerView(region: appState.selectedRegion) { species in
                    model.choose(species, for: item.id)
                    choosing = nil
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { choosing = nil } }
                }
            }
        }
        .alert("Import", isPresented: Binding(get: { summary != nil }, set: { if !$0 { summary = nil } }), presenting: summary) { _ in
            Button("OK") {
                if model.items.isEmpty { onDone() }
            }
        } message: { summary in
            Text(summary.message)
        }
    }

    private var lead: String {
        if model.waiting > 0 {
            return "Reading \(model.items.count - model.waiting + 1) of \(model.items.count)…"
        }
        var text = "\(model.ready) of \(model.items.count) ready to save."
        if model.undecided > 0 {
            text += model.undecided == 1 ? " Choose the bird for the other, or leave it out." : " Choose the bird for the others, or leave them out."
        }
        return text
    }

    private var saveTitle: String {
        if let saving = model.saving {
            return "Saving \(min(saving.done + 1, saving.total)) of \(saving.total)…"
        }
        return "Save \(model.ready) sighting\(model.ready == 1 ? "" : "s")"
    }

    private func save() async {
        let result = await model.save(to: store, region: appState.selectedRegion, catalog: catalog)
        summary = result
    }

    private func row(_ item: ImportItem) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Group {
                if let thumbnail = item.thumbnail {
                    Image(uiImage: thumbnail).resizable().scaledToFill()
                } else {
                    Theme.surface2
                }
            }
            .frame(width: 76, height: 76)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .accessibilityLabel("Photo \(item.number)")

            VStack(alignment: .leading, spacing: 6) {
                title(item)
                if item.status == .ready {
                    Text(details(item)).font(.caption).foregroundStyle(Theme.muted)
                    choices(item)
                }
                if let error = item.error {
                    Text(error).font(.caption).foregroundStyle(Theme.danger)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                model.leaveOut(item.id)
                if model.items.isEmpty { onDone() }
            } label: {
                Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 40, height: 40)
            }
            .foregroundStyle(Theme.text)
            .disabled(model.saving != nil)
            .accessibilityLabel("Leave out photo \(item.number)")
        }
        .panel(padding: 10)
        .opacity(item.status == .waiting ? 0.7 : 1)
    }

    @ViewBuilder
    private func title(_ item: ImportItem) -> some View {
        switch item.status {
        case .waiting:
            Text("Identifying…").foregroundStyle(Theme.muted)
        case .unreadable:
            Text("This photo couldn't be opened").font(.body.weight(.bold)).foregroundStyle(Theme.danger)
        case .ready:
            if let species = item.species {
                HStack(spacing: 6) {
                    Text(species.commonName).font(.body.weight(.bold))
                    if !store.isCaptured(species) {
                        Text("New")
                            .font(.caption.weight(.bold))
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .foregroundStyle(.white)
                            .background(Color.accentColor, in: Capsule())
                    }
                }
            } else {
                Text("Which bird?").font(.body.weight(.bold)).foregroundStyle(Theme.danger)
            }
        }
    }

    private func details(_ item: ImportItem) -> String {
        let when = item.takenAt.map { $0.formatted(date: .abbreviated, time: .shortened) } ?? "No date in the photo: saved as now"
        let place = item.coordinate.map { String(format: "%.3f, %.3f", $0.latitude, $0.longitude) } ?? "no location"
        return "\(when) · \(place)"
    }

    private func choices(_ item: ImportItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(ImportViewModel.options(suggestions: item.suggestions, chosen: item.species)) { option in
                let isChosen = option.code == item.species?.ebirdCode
                Button {
                    if let species = catalog.species(code: option.code) { model.choose(species, for: item.id) }
                } label: {
                    HStack(spacing: 6) {
                        Text(option.name).fontWeight(isChosen ? .bold : .regular)
                        if let percent = option.percent {
                            Text("\(percent)%").foregroundStyle(Theme.muted)
                        }
                    }
                    .font(.subheadline)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 40)
                    .background(isChosen ? Theme.accentSoft : Theme.background, in: Capsule())
                    .overlay(Capsule().strokeBorder(isChosen ? Color.accentColor : Theme.surface2, lineWidth: 2))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isChosen ? .isSelected : [])
            }
            Button {
                choosing = item
            } label: {
                Text("Other bird…")
                    .font(.subheadline)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 40)
                    .overlay(Capsule().strokeBorder(Theme.surface2, style: StrokeStyle(lineWidth: 2, dash: [5, 4])))
            }
            .buttonStyle(.plain)
        }
    }
}
