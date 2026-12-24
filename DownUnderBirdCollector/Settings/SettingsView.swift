import SwiftUI

enum AppLinks {
    /// Built from PRIVACY.md by the web app (`web/scripts/build.mjs`).
    static let privacy = URL(string: "https://michaelnmadani.github.io/BirdPokemon/privacy.html")!
    static let support = URL(string: "https://github.com/michaelnmadani/BirdPokemon/issues")!
}

struct SettingsView: View {
    @EnvironmentObject private var account: Account
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @EnvironmentObject private var store: SightingStore
    @Environment(\.dismiss) private var dismiss

    @State private var confirmDelete = false
    @State private var isWorking = false
    @State private var showRestore = false
    @State private var message: String?
    @AppStorage(EBirdClient.apiKeyDefaultsKey) private var ebirdKey = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("Region") {
                    if catalog.availableRegions.count > 1 {
                        Picker("Region", selection: $appState.selectedRegion) {
                            ForEach(catalog.availableRegions) { region in
                                Text("\(region.flag) \(region.displayName)").tag(region)
                            }
                        }
                    } else {
                        LabeledContent("Region", value: "\(appState.selectedRegion.flag) \(appState.selectedRegion.displayName)")
                        Text("New Zealand, the UK and the US are planned for later versions.")
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                    }
                }

                AccountSection()

                Section {
                    LabeledContent("Sightings", value: "\(store.sightings.count)")
                    LabeledContent("Species collected", value: "\(store.capturedCodes.count)")
                    BackupButton()
                    Button("Restore from a backup") { showRestore = true }.disabled(isWorking)
                    Button("Delete all sightings", role: .destructive) { confirmDelete = true }
                        .disabled(isWorking || store.sightings.isEmpty)
                    if let message { Text(message).font(.footnote).foregroundStyle(Theme.muted) }
                } header: {
                    Text("Your collection")
                } footer: {
                    Text("A backup is one file with every sighting and photo. It can be restored here or in the web app. Your collection is also part of your normal iPhone backups.")
                }

                if catalog.hasArtwork {
                    Section {
                        Picker("Bird pictures", selection: $catalog.pictureStyle) {
                            ForEach(PictureStyle.allCases) { Text($0.label).tag($0) }
                        }
                        .pickerStyle(.segmented)
                    } header: {
                        Text("Bird pictures")
                    } footer: {
                        Text("Watercolours of \(catalog.artwork.count) species, painted from the field guide photos. Species without one show the photo; your own sightings always show your photos.")
                    }
                }

                Section {
                    SecureField("eBird API key", text: $ebirdKey)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Link("Get a free key at ebird.org", destination: URL(string: "https://ebird.org/api/keygen")!)
                } header: {
                    Text("eBird (optional)")
                } footer: {
                    Text("Nearby always includes iNaturalist. With your own eBird key it also shows what eBird users reported. The key is stored only on this iPhone.")
                }

                Section("About") {
                    LabeledContent("Version", value: Self.versionString)
                    NavigationLink("Photo, painting & sound credits") { CreditsView() }
                    Link("Privacy policy", destination: AppLinks.privacy)
                    Link("Help and contact", destination: AppLinks.support)
                    Text("Species data from eBird (Cornell Lab of Ornithology). Species photos by iNaturalist contributors, credited on each species page and under Credits. Bird calls from xeno-canto and iNaturalist recordists, credited under each player. Photo suggestions by a MobileNet V2 model trained on iNaturalist photos (Google, Apache-2.0), retrained for Australian birds. Sound ID by BirdNET (K. Lisa Yang Center for Conservation Bioacoustics, Cornell Lab of Ornithology & Chemnitz University of Technology), licensed Apache-2.0; runs with TensorFlow Lite (Apache 2.0).")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                    if !catalog.loadIssues.isEmpty {
                        ForEach(catalog.loadIssues, id: \.self) { issue in
                            Text(issue).font(.footnote).foregroundStyle(.orange)
                        }
                    }
                }
            }
            .themedList()
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .overlay {
                if isWorking { LoadingView(message: "Working…") }
            }
            .fileImporter(isPresented: $showRestore, allowedContentTypes: [.json]) { result in
                if case .success(let url) = result { Task { await restore(url) } }
            }
            .confirmationDialog("Delete all sightings?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete everything", role: .destructive) {
                    Task { await deleteEverything() }
                }
            } message: {
                Text(account.isSignedIn
                     ? "This removes every sighting and its photo from this iPhone, from your account and from every other device you're signed in on. It can't be undone. Save a backup first if you may want them again."
                     : "This removes every sighting and photo from this iPhone and can't be undone. If you have an account, its copy stays. Save a backup first if you may want them again.")
            }
        }
    }

    private func deleteEverything() async {
        isWorking = true
        defer { isWorking = false }
        do {
            try await appState.deleteAllSightings()
            message = "All sightings deleted."
        } catch {
            message = "Couldn't finish deleting: \(error.localizedDescription)"
        }
    }

    private func restore(_ url: URL) async {
        isWorking = true
        defer { isWorking = false }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let result = try await store.restoreBackup(from: url)
            var text = "Added \(result.added) sighting\(result.added == 1 ? "" : "s")"
            if result.photos > 0 { text += " and \(result.photos) missing photo\(result.photos == 1 ? "" : "s")" }
            if result.skipped > 0 { text += "; \(result.skipped) already here" }
            message = text + "."
        } catch {
            message = "Couldn't restore that file: \(error.localizedDescription)"
        }
    }

    private static var versionString: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
    }
}
