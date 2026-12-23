import SwiftUI
import MapKit

/// Correct a saved sighting: the bird, when, where and the notes.
struct SightingEditView: View {
    let sighting: Sighting

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var location: LocationService
    @Environment(\.dismiss) private var dismiss

    @State private var species: Species?
    @State private var capturedAt: Date
    @State private var notes: String
    @State private var place: SightingEdit.Location = .unchanged
    @State private var camera: MapCameraPosition
    @State private var isChoosingBird = false
    @State private var isLocating = false
    @State private var error: String?

    init(sighting: Sighting) {
        self.sighting = sighting
        _capturedAt = State(initialValue: sighting.capturedAt)
        _notes = State(initialValue: sighting.notes ?? "")
        let region = sighting.coordinate.map { Self.region(around: $0) }
            ?? MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: -27, longitude: 134),
                                  span: MKCoordinateSpan(latitudeDelta: 40, longitudeDelta: 44)) // Australia
        _camera = State(initialValue: .region(region))
    }

    private static func region(around coordinate: CLLocationCoordinate2D) -> MKCoordinateRegion {
        MKCoordinateRegion(center: coordinate, span: MKCoordinateSpan(latitudeDelta: 0.02, longitudeDelta: 0.02))
    }

    private var coordinate: CLLocationCoordinate2D? {
        switch place {
        case .unchanged: return sighting.coordinate
        case .removed: return nil
        case .moved(let coordinate, _, _): return coordinate
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Bird") {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(species?.commonName ?? sighting.speciesCommonName).font(.body.weight(.bold))
                        Text(species?.scientificName ?? sighting.speciesSciName).font(.footnote).italic().foregroundStyle(Theme.muted)
                    }
                    Button("Change bird") { isChoosingBird = true }
                }
                Section("When") {
                    DatePicker("Seen", selection: $capturedAt, in: ...max(Date(), sighting.capturedAt))
                }
                Section {
                    map
                    if let coordinate {
                        Text(String(format: "%.5f, %.5f", coordinate.latitude, coordinate.longitude))
                            .font(.footnote.monospacedDigit()).foregroundStyle(Theme.muted)
                    }
                    Button { Task { await useCurrentLocation() } } label: {
                        HStack {
                            Text("Use my current location")
                            if isLocating { ProgressView() }
                        }
                    }
                    .disabled(isLocating)
                    if coordinate != nil {
                        Button("Remove location", role: .destructive) { place = .removed }
                    }
                } header: {
                    Text("Where")
                } footer: {
                    Text("Tap the map to move the pin.")
                }
                Section("Notes") {
                    TextField("What was the bird doing?", text: $notes, axis: .vertical).lineLimit(3...8)
                }
                if let error {
                    Section { Text(error).font(.footnote).foregroundStyle(Theme.danger) }
                }
            }
            .themedList()
            .navigationTitle("Edit sighting")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(isPresented: $isChoosingBird) {
                SpeciesPickerView(region: appState.selectedRegion) { chosen in
                    species = chosen
                    isChoosingBird = false
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save", action: save) }
            }
        }
    }

    private var map: some View {
        let pins = coordinate.map { [MapPin(coordinate: $0)] } ?? []
        return MapReader { proxy in
            Map(position: $camera) {
                ForEach(pins) { pin in
                    Marker(species?.commonName ?? sighting.speciesCommonName, coordinate: pin.coordinate).tint(Color.accentColor)
                }
            }
            .onTapGesture { point in
                if let tapped = proxy.convert(point, from: .local) { place = .moved(tapped, accuracy: nil, source: .manual) }
            }
        }
        .frame(height: 240)
        .listRowInsets(EdgeInsets())
        .accessibilityLabel("Map of where the bird was seen")
    }

    private struct MapPin: Identifiable {
        let coordinate: CLLocationCoordinate2D
        var id: String { "\(coordinate.latitude),\(coordinate.longitude)" }
    }

    private func useCurrentLocation() async {
        isLocating = true
        defer { isLocating = false }
        do {
            let fix = try await location.currentLocation()
            place = .moved(fix.coordinate, accuracy: fix.horizontalAccuracy, source: .device)
            camera = .region(Self.region(around: fix.coordinate))
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func save() {
        do {
            try store.update(sighting.id, SightingEdit(species: species, capturedAt: capturedAt, location: place, notes: notes))
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
