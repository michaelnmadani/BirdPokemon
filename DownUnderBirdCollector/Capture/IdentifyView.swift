import SwiftUI
import CoreLocation

/// Shows the photo and either the identifier's suggestions or a prompt to
/// choose the species by hand.
struct IdentifyView: View {
    let photo: CapturedPhoto
    @ObservedObject var viewModel: IdentifyViewModel
    let onChoose: (Prediction) -> Void
    let onPickManually: () -> Void
    let onDiscard: () -> Void

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var location: LocationService
    /// The part of the photo to identify; nil for the whole (its centre square).
    @State private var crop: PhotoCrop?
    @State private var isCropping = false

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Image(uiImage: photo.image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: 220) // small, so the suggestions fit on screen
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                    .accessibilityLabel("Your photo")
                if viewModel.canIdentify {
                    Button { isCropping = true } label: {
                        Label(crop == nil ? "Bird small in the photo? Zoom in on it" : "Change the area", systemImage: "crop")
                            .font(.subheadline.weight(.semibold))
                            .frame(minHeight: 40)
                    }
                }
                content
            }
            .padding()
        }
        .background(Theme.background)
        .navigationTitle("Which bird?")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Discard", role: .destructive, action: onDiscard)
            }
        }
        .task(id: photo.id) { await identify() }
        .sheet(isPresented: $isCropping) {
            PhotoCropView(image: photo.image, crop: crop ?? PhotoCrop()) { chosen in
                crop = chosen
                Task { await identify() }
            }
        }
    }

    private func identify() async {
        var subject = photo
        if let crop {
            subject = CapturedPhoto(image: ImageProcessing.crop(photo.image, x: crop.x, y: crop.y, size: crop.size), source: photo.source,
                                    takenAt: photo.takenAt, coordinate: photo.coordinate)
        }
        await viewModel.classify(subject, region: appState.selectedRegion, catalog: catalog, whereNow: whereNow)
    }

    /// Where the phone is, for a photo just taken with the camera: a photo from
    /// the library could be from anywhere. Waits a few seconds at most.
    @MainActor
    private func whereNow() async -> CLLocationCoordinate2D? {
        guard photo.source == .camera, location.status == .authorized else { return nil }
        return try? await location.currentLocation(timeout: 4).coordinate
    }

    @ViewBuilder
    private var content: some View {
        switch viewModel.state {
        case .idle, .classifying:
            ProgressView("Identifying the bird…").padding()

        case .noModel:
            Text("Choose the species from the field guide.").foregroundStyle(Theme.muted)
            chooseButton(prominent: true)

        case .done(let decision):
            suggestions(decision)

        case .failed(let message):
            Text(message).multilineTextAlignment(.center).foregroundStyle(Theme.muted)
            chooseButton(prominent: true)
            Button("Try another photo", action: onDiscard).frame(minHeight: 44)
        }
    }

    @ViewBuilder
    private func suggestions(_ decision: PredictionDecision) -> some View {
        let predictions: [Prediction] = {
            switch decision {
            case .highConfidence(let best): return [best] + viewModel.predictions.filter { $0.speciesCode != best.speciesCode }
            case .ambiguous(let top): return top
            }
        }()
        if predictions.isEmpty {
            Text("Couldn't recognise this bird, so choose it below. A photo where the bird fills more of the frame may work better.")
                .panel()
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Heading(viewModel.unsure ? "Possible matches" : "Suggested from your photo")
                if viewModel.unsure {
                    Text("Not sure about this one — compare with your photo before choosing.").font(.subheadline).foregroundStyle(Theme.muted)
                }
                ForEach(predictions) { prediction in
                    if let species = catalog.species(code: prediction.speciesCode) {
                        Button { onChoose(prediction) } label: {
                            VStack(spacing: 8) {
                                SpeciesRowView(species: species, isCaptured: store.isCaptured(species))
                                ConfidenceBarView(percent: prediction.confidencePercent)
                            }
                            .panel(padding: 10)
                        }
                        .buttonStyle(.plain)
                    }
                }
                Text((viewModel.byPlace ? "Birds found where and when this photo was taken are favoured. " : "")
                     + "Suggestions are only a guide — pick the bird you actually saw.")
                    .font(.footnote).foregroundStyle(Theme.muted)
            }
        }
        chooseButton(prominent: predictions.isEmpty)
    }

    @ViewBuilder
    private func chooseButton(prominent: Bool) -> some View {
        let label = Label(prominent ? "Choose species" : "It's a different bird", systemImage: "magnifyingglass")
        if prominent {
            Button(action: onPickManually) { label }.buttonStyle(PrimaryButtonStyle())
        } else {
            Button(action: onPickManually) { label }.buttonStyle(SecondaryButtonStyle())
        }
    }
}

/// A square in a photo: its centre as shares of the width and height, and its
/// side as a share of the shorter side.
struct PhotoCrop: Equatable {
    var x = 0.5
    var y = 0.5
    var size = 0.6
}

/// Choosing the part of the photo to identify. Only the identifier uses it;
/// the saved photo is the whole picture.
private struct PhotoCropView: View {
    let image: UIImage
    @State var crop: PhotoCrop
    let onDone: (PhotoCrop) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 18) {
                Text("Drag the square over the bird and set its size, so the bird fills it.")
                    .font(.subheadline).foregroundStyle(Theme.muted)
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .overlay {
                        GeometryReader { proxy in square(in: proxy.size) }
                    }
                    .accessibilityLabel("Your photo")
                HStack {
                    Text("Smaller").font(.footnote)
                    Slider(value: $crop.size, in: 0.15...1).accessibilityLabel("Size of the area")
                    Text("Larger").font(.footnote)
                }
                Button("Identify this area") {
                    onDone(crop)
                    dismiss()
                }
                .buttonStyle(PrimaryButtonStyle())
                Spacer(minLength: 0)
            }
            .padding()
            .background(Theme.background)
            .navigationTitle("Zoom in on the bird")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }

    private func square(in size: CGSize) -> some View {
        let side = min(size.width, size.height) * crop.size
        func held(_ value: Double, _ length: CGFloat) -> CGFloat { min(max(length * value, side / 2), length - side / 2) }
        return RoundedRectangle(cornerRadius: 6)
            .strokeBorder(.white, lineWidth: 3)
            .background(Color.white.opacity(0.08))
            .shadow(color: .black, radius: 3)
            .frame(width: side, height: side)
            .position(x: held(crop.x, size.width), y: held(crop.y, size.height))
            .frame(width: size.width, height: size.height)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { value in
                crop.x = min(max(value.location.x / size.width, 0), 1)
                crop.y = min(max(value.location.y / size.height, 0), 1)
            })
    }
}
