import SwiftUI

struct SightingsListView: View {
    let capture: () -> Void

    @EnvironmentObject private var store: SightingStore

    var body: some View {
        // The sighting that added each species to the collection (the list is newest first).
        let firsts = Dictionary(store.sightings.map { ($0.speciesCode, $0.id) }, uniquingKeysWith: { _, older in older })
        NavigationStack {
            Group {
                if store.sightings.isEmpty && !store.isLoading {
                    EmptyStateView(title: "No sightings yet", message: "Capture your first bird to start your collection.",
                                   actionTitle: "Capture your first bird", action: capture)
                        .background(Theme.background)
                } else {
                    List {
                        if let error = store.lastError {
                            Text(error).font(.footnote).foregroundStyle(Theme.danger)
                        }
                        ForEach(DayGroups.build(store.sightings)) { group in
                            Section {
                                ForEach(group.sightings) { sighting in
                                    NavigationLink(value: sighting.id) {
                                        SightingRowView(sighting: sighting, isFirstFind: firsts[sighting.speciesCode] == sighting.id)
                                    }
                                }
                            } header: {
                                Heading(group.heading).textCase(nil)
                            }
                        }
                    }
                    .themedList()
                }
            }
            .overlay {
                if store.isLoading && store.sightings.isEmpty { LoadingView(message: "Loading sightings…") }
            }
            .navigationTitle("Sightings")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink { SightingsMapView() } label: { Label("Map", systemImage: "map") }
                }
            }
            .navigationDestination(for: String.self) { SightingDetailView(sightingID: $0) }
        }
    }
}
