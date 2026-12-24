import SwiftUI
import CoreLocation

struct SightingConfirmView: View {
    /// nil when logging a bird that was seen or heard but not photographed.
    let photo: CapturedPhoto?
    let species: Species
    let prediction: Prediction
    let mlTopPrediction: Prediction?
    /// Set when BirdNET identified the bird from its call.
    var identifiedBy: Sighting.Identification? = nil
    /// Called with the saved sighting and whether it's the first of its species.
    let onSaved: (Sighting, Bool) -> Void

    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var location: LocationService

    private enum LocationState {
        case locating
        case found(CLLocationCoordinate2D, accuracy: Double?, source: Sighting.LocationSource)
        case unavailable(String)
        case notRequested
    }

    @State private var locationState: LocationState = .notRequested
    @State private var notes = ""
    @State private var isSaving = false
    @State private var errorMessage: String?
    /// Editable time for photo-less sightings (photos carry their own).
    @State private var loggedAt = Date()

    var body: some View {
        Form {
            Section {
                if let photo {
                    Image(uiImage: photo.image)
                        .resizable()
                        .scaledToFit()
                        .frame(maxWidth: .infinity, maxHeight: 240)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                } else {
                    AsyncRemoteImage(url: catalog.picture(for: species))
                        .frame(height: 180)
                        .frame(maxWidth: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                }
            } footer: {
                if identifiedBy == .sound {
                    Text("Identified by sound with BirdNET (\(prediction.confidencePercent)% confidence). The field guide picture stands in for a photo.")
                } else if photo == nil {
                    Text("Logged without a photo — the field guide picture stands in for it.")
                }
            }

            Section("Species") {
                LabeledContent("Common name", value: species.commonName)
                LabeledContent("Scientific name") {
                    Text(species.scientificName).italic()
                }
                if prediction.confidence > 0 {
                    LabeledContent(identifiedBy == .sound ? "BirdNET confidence" : "Model confidence", value: "\(prediction.confidencePercent)%")
                }
                if store.isCaptured(species) {
                    Label("Already in your collection", systemImage: "checkmark.seal")
                        .foregroundStyle(.secondary)
                } else {
                    Label("New for your collection!", systemImage: "sparkles")
                        .foregroundStyle(Color.accentColor)
                }
            }

            Section("When") {
                if photo == nil {
                    DatePicker("Seen", selection: $loggedAt, in: ...Date())
                } else {
                    LabeledContent("Taken", value: capturedAt.formatted(date: .abbreviated, time: .shortened))
                }
            }

            Section {
                locationRow
            } header: {
                Text("Where")
            } footer: {
                Text("Saved with your sighting, and in your account if you sign in to sync. Never shown to anyone else.")
            }

            Section("Notes") {
                TextField("What was the bird doing?", text: $notes, axis: .vertical)
                    .lineLimit(3...6)
            }

            if let errorMessage {
                Section { Text(errorMessage).foregroundStyle(.red).font(.footnote) }
            }
        }
        .themedList()
        .navigationTitle("Save sighting")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") {
                    Task { await save() }
                }
                .disabled(isSaving)
            }
        }
        .overlay {
            if isSaving { LoadingView(message: "Saving sighting…") }
        }
        .task {
            // Photos keep their own location; fresh camera shots and
            // photo-less sightings default to where you are now.
            if let coordinate = photo?.coordinate {
                locationState = .found(coordinate, accuracy: nil, source: .photo)
            } else if photo == nil || photo?.source == .camera {
                await locateDevice()
            }
        }
    }

    private var capturedAt: Date {
        guard let photo else { return loggedAt }
        return photo.takenAt ?? Date()
    }

    @ViewBuilder
    private var locationRow: some View {
        switch locationState {
        case .locating:
            HStack {
                ProgressView()
                Text("Getting your location…").foregroundStyle(.secondary)
            }
        case .found(let coordinate, let accuracy, let source):
            VStack(alignment: .leading, spacing: 4) {
                Text(String(format: "%.5f, %.5f", coordinate.latitude, coordinate.longitude))
                    .font(.body.monospacedDigit())
                Text(sourceDescription(source, accuracy: accuracy))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Button("Remove location", role: .destructive) {
                locationState = .notRequested
            }
        case .unavailable(let message):
            Text(message).foregroundStyle(.secondary)
            Button("Try again") { Task { await locateDevice() } }
        case .notRequested:
            Text(photo?.source == .library
                 ? "This photo has no location. Add your current location if you took it here."
                 : "No location will be saved.")
                .foregroundStyle(.secondary)
            Button("Use my current location") { Task { await locateDevice() } }
        }
    }

    private func sourceDescription(_ source: Sighting.LocationSource, accuracy: Double?) -> String {
        switch source {
        case .photo:
            return "From the photo"
        case .device:
            if let accuracy { return "Your location, ±\(Int(accuracy.rounded())) m" }
            return "Your location"
        case .manual:
            return "Chosen on the map"
        }
    }

    private func locateDevice() async {
        locationState = .locating
        do {
            let fix = try await location.currentLocation()
            locationState = .found(fix.coordinate, accuracy: fix.horizontalAccuracy, source: .device)
        } catch {
            locationState = .unavailable(error.localizedDescription)
        }
    }

    /// Saved before the phone knew where it was: the place is added when it does.
    private func addPlace(to id: String) {
        Task { [store = store, location = location] in
            guard let fix = try? await location.currentLocation(),
                  let saved = store.sightings.first(where: { $0.id == id }), saved.coordinate == nil else { return }
            try? store.update(id, SightingEdit(
                capturedAt: saved.capturedAt,
                location: .moved(fix.coordinate, accuracy: fix.horizontalAccuracy, source: .device),
                notes: saved.notes ?? ""
            ))
        }
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        errorMessage = nil

        var draft = SightingDraft(
            species: species,
            photo: photo,
            capturedAt: capturedAt,
            notes: notes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : notes,
            mlTopPrediction: mlTopPrediction,
            identifiedBy: identifiedBy
        )
        if case .found(let coordinate, let accuracy, let source) = locationState {
            draft.coordinate = coordinate
            draft.locationAccuracy = accuracy
            draft.locationSource = source
        }

        var isLocating = false
        if case .locating = locationState { isLocating = true }

        let isNew = !store.isCaptured(species)
        do {
            let sighting = try await store.add(draft)
            if isLocating { addPlace(to: sighting.id) }
            onSaved(sighting, isNew)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
