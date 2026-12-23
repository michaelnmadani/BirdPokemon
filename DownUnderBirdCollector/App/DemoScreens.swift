#if DEBUG
import SwiftUI

/// Debug builds only: opens a given screen with a small made-up collection, for
/// screenshots (`scripts/ios-screenshots.sh`).
///
///     simctl launch booted <bundle id> -screen birds
///
/// `screen` is a tab ("birds", "sightings", "capture", "nearby", "badges") or
/// "species", "settings", "listen", "hatch" or "card".
struct DemoScreens: ViewModifier {
    static let screen = UserDefaults.standard.string(forKey: "screen")

    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @State private var showSettings = false
    @State private var showListen = false

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $showSettings) { SettingsView() }
            .sheet(isPresented: $showListen) { NavigationStack { ListenView { _, _ in } } }
            .task { await open() }
    }

    private func open() async {
        guard let screen = Self.screen else { return }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("demo-\(UUID().uuidString)", isDirectory: true)
        store.attach(LocalSightingBackend(directory: folder))
        let birds = catalog.sorted(catalog.species(in: appState.selectedRegion), by: .common)
        for (i, bird) in birds.prefix(31).enumerated() where !i.isMultiple(of: 4) {
            _ = try? await store.add(SightingDraft(
                species: bird, capturedAt: Date(timeIntervalSinceNow: -Double(i * i) * 40_000),
                coordinate: .init(latitude: -33.87 - Double(i) * 0.002, longitude: 151.2 + Double(i % 5) * 0.004),
                locationSource: .device, notes: i.isMultiple(of: 5) ? "Two of them in the bottlebrush" : nil,
                identifiedBy: i.isMultiple(of: 7) ? .sound : nil))
        }
        switch screen {
        case "species":
            appState.openSpecies = catalog.species(code: "galah1") ?? birds.first
        case "settings":
            showSettings = true
        case "listen":
            showListen = true
        case "hatch", "card":
            guard let sighting = store.sightings.first, let bird = catalog.species(code: sighting.speciesCode) else { return }
            appState.celebrate(sighting, species: bird, isNewSpecies: screen == "hatch", catalog: catalog)
        default:
            break
        }
    }
}
#endif
