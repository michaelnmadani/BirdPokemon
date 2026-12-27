import SwiftUI
import PhotosUI

/// Photo → identify (or choose) → confirm → saved, or — for a bird seen or
/// heard but not photographed — choose → confirm → saved. Several photos
/// chosen together are checked as a list instead (`ImportView`). Navigation is driven
/// by an explicit path so finishing a save can reset the whole flow in one step.
struct CaptureFlowView: View {
    private enum Route: Hashable {
        case pickSpecies
        case listen
        case importPhotos
        case confirm(speciesCode: String, prediction: Prediction, identifiedBy: Sighting.Identification? = nil)
    }

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var location: LocationService

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @StateObject private var identify = IdentifyViewModel()
    @StateObject private var importer = ImportViewModel()
    @State private var photo: CapturedPhoto?
    @State private var path: [Route] = []
    @State private var showCamera = false
    @State private var pickerItems: [PhotosPickerItem] = []
    @State private var isImporting = false
    @State private var importError: String?

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let photo {
                    IdentifyView(
                        photo: photo,
                        viewModel: identify,
                        onChoose: { prediction in
                            path.append(.confirm(speciesCode: prediction.speciesCode, prediction: prediction))
                        },
                        onPickManually: { path.append(.pickSpecies) },
                        onDiscard: reset
                    )
                } else {
                    landing
                }
            }
            .navigationDestination(for: Route.self, destination: destination)
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraView { image in
                photo = CapturedPhoto(image: image, source: .camera, takenAt: Date())
                showCamera = false
            } onCancel: {
                showCamera = false
            }
            .ignoresSafeArea()
        }
        .onChange(of: pickerItems) { _, items in
            guard let first = items.first else { return }
            pickerItems = []
            if items.count == 1 {
                Task { await importPhoto(first) }
            } else {
                // Several photos: checked as a list and saved together.
                importer.begin(items, region: appState.selectedRegion, catalog: catalog)
                path.append(.importPhotos)
            }
        }
    }

    @ViewBuilder
    private func destination(_ route: Route) -> some View {
        switch route {
        case .pickSpecies:
            SpeciesPickerView(region: appState.selectedRegion) { species in
                path.append(.confirm(speciesCode: species.ebirdCode, prediction: .manual(species)))
            }
        case .listen:
            ListenView { species, confidence in
                let heard = Prediction(speciesCode: species.ebirdCode, commonName: species.commonName, confidence: confidence)
                location.requestPermissionIfNeeded()
                path.append(.confirm(speciesCode: species.ebirdCode, prediction: heard, identifiedBy: .sound))
            }
        case .importPhotos:
            ImportView(model: importer, onDone: reset)
        case .confirm(let code, let prediction, let identifiedBy):
            // `photo` is nil when logging without one.
            if let species = catalog.species(code: code) {
                SightingConfirmView(
                    photo: photo,
                    species: species,
                    prediction: prediction,
                    mlTopPrediction: identifiedBy == .sound ? prediction : identify.topPrediction,
                    identifiedBy: identifiedBy,
                    onSaved: finish
                )
            } else {
                EmptyStateView(
                    systemImage: "exclamationmark.triangle",
                    title: "Unknown species",
                    message: "\(prediction.displayName) isn't in the field guide. Choose the species instead."
                )
            }
        }
    }

    private var landing: some View {
        let species = catalog.species(in: appState.selectedRegion)
        return ScrollView {
            VStack(spacing: 14) {
                HStack {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Spot a bird?").font(Theme.display(32, relativeTo: .title))
                        Text("\(collectedInRegion) of \(species.count) species collected in \(appState.selectedRegion.displayName)")
                            .font(.subheadline)
                    }
                    Spacer()
                    GalahView(isFluttering: !reduceMotion).frame(width: 104)
                }
                .foregroundStyle(.white)
                .padding(18)
                .background(Theme.dusk, in: RoundedRectangle(cornerRadius: 24, style: .continuous))

                // Photo and sound are equal ways in.
                HStack(spacing: 12) {
                    if CameraView.isAvailable {
                        Button {
                            // Finding the place starts now, so it's known by the time the photo is identified.
                            Task { _ = try? await location.currentLocation() }
                            showCamera = true
                        } label: {
                            choice("camera.fill", "Take a photo", "Identify it from a picture", tint: .accentColor)
                        }
                    }
                    if SoundIdentifier.isAvailable {
                        Button { path.append(.listen) } label: {
                            choice("waveform", "Identify by sound", "Listen for its call", tint: Rarity.rare.color)
                        }
                    }
                }
                .buttonStyle(.plain)
                .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 12) {
                    PhotosPicker(selection: $pickerItems, maxSelectionCount: ImportViewModel.maxPhotos, matching: .images,
                                 photoLibrary: .shared()) { Text("Choose from photos") }
                    Button("Log without a photo") {
                        location.requestPermissionIfNeeded()
                        path.append(.pickSpecies)
                    }
                }
                .buttonStyle(SecondaryButtonStyle())
                Text("Choose several photos to import them together.").font(.footnote).foregroundStyle(Theme.muted)

                if let importError {
                    Text(importError).font(.footnote).foregroundStyle(Theme.danger)
                }
                if let bird = catalog.birdOfTheDay(in: appState.selectedRegion, isCollected: store.isCaptured) {
                    NavigationLink { SpeciesDetailView(species: bird) } label: { todaysBird(bird) }.buttonStyle(.plain)
                }
            }
            .padding()
        }
        .background(Theme.background)
        .navigationTitle("Capture")
        .overlay {
            if isImporting { LoadingView(message: "Opening photo…") }
        }
    }

    private func choice(_ symbol: String, _ title: String, _ note: String, tint: Color) -> some View {
        VStack(spacing: 8) {
            Image(systemName: symbol)
                .font(.system(size: 30, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 76, height: 76)
                .background(tint.opacity(0.16), in: Circle())
            Text(title).font(.body.weight(.bold)).foregroundStyle(Theme.text)
            Text(note).font(.caption).foregroundStyle(Theme.muted)
        }
        .multilineTextAlignment(.center)
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    /// A bird to look for today: one you haven't collected.
    private func todaysBird(_ bird: Species) -> some View {
        HStack(spacing: 12) {
            RowPicture(url: catalog.picture(for: bird), size: 76)
            VStack(alignment: .leading, spacing: 3) {
                Text("Bird to find today").font(.caption.weight(.semibold)).foregroundStyle(Theme.muted)
                Text(bird.commonName).font(Theme.display(20, relativeTo: .title3))
                Text([bird.familyDisplayName, catalog.rarity(of: bird)?.label].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
            EggView(species: bird).frame(width: 40)
        }
        .panel(padding: 12)
        .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.gold, lineWidth: 2))
        .accessibilityElement(children: .combine)
    }

    private var collectedInRegion: Int {
        catalog.species(in: appState.selectedRegion).filter(store.isCaptured).count
    }

    private func importPhoto(_ item: PhotosPickerItem) async {
        isImporting = true
        defer { isImporting = false }
        do {
            guard let data = try await item.loadTransferable(type: Data.self),
                  let picked = CapturedPhoto(libraryData: data) else {
                importError = "That photo couldn't be opened."
                return
            }
            importError = nil
            photo = picked
        } catch {
            importError = error.localizedDescription
        }
    }

    private func finish(_ sighting: Sighting, isNewSpecies: Bool) {
        if let species = catalog.species(code: sighting.speciesCode) {
            appState.celebrate(sighting, species: species, isNewSpecies: isNewSpecies, catalog: catalog)
        }
        reset()
    }

    private func reset() {
        path = []
        photo = nil
        identify.reset()
        importer.discard()
    }
}
