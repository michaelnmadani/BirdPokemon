import SwiftUI

/// Every photo, watercolour and recording in the field guide with its creator
/// and licence, as the Creative Commons licences require.
struct CreditsView: View {
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var catalog: SpeciesCatalog
    @State private var search = ""

    private var species: [Species] { catalog.species(in: appState.selectedRegion) }

    private var shown: [Species] {
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return species }
        return species.filter { s in
            [s.commonName, s.thumbnailAttribution, s.callAttribution].compactMap { $0 }.contains { $0.lowercased().contains(q) }
        }
    }

    var body: some View {
        List {
            Section {
                Text(summary)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
            }
            Section {
                ForEach(shown) { s in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(s.commonName).font(.subheadline.weight(.semibold))
                        if s.thumbnail != nil {
                            creditLine("Photo", s.thumbnailAttribution ?? "iNaturalist observer", licence: s.thumbnailLicense)
                        } else {
                            creditLine("Photo", "none yet", licence: nil)
                        }
                        if let art = catalog.artwork(for: s)?.art {
                            creditLine("Watercolour", "adapted from the photo above", licence: art.license)
                        }
                        if s.call != nil {
                            creditLine("Call", "\(s.callAttribution ?? "Recording") via \(s.callSource == "xeno-canto" ? "xeno-canto" : "iNaturalist")",
                                       licence: s.callLicense)
                        }
                    }
                    .font(.caption)
                    .accessibilityElement(children: .combine)
                }
            }
            Section("Also") {
                Text("Species names and taxonomy: eBird / Clements Checklist (Cornell Lab of Ornithology). Photo identification: MobileNet V2 trained on iNaturalist bird photos (Google, Apache-2.0), retrained for Australian birds on about 100,000 iNaturalist open-data photos by their photographers (CC0, CC BY, CC BY-SA, CC BY-NC, CC BY-NC-SA). Sound identification: BirdNET+ V3.0 and its place model V4.0, Copyright (c) 2026 the BirdNET Team (Cornell Lab of Ornithology & Chemnitz University of Technology), Apache-2.0. Size estimates from AVONET (CC BY 4.0). Descriptions from Wikipedia (CC BY-SA 4.0). Rarity, seasons and nearby birds from iNaturalist sightings. Heading font: Lilita One by Juan Montoreano (SIL Open Font License 1.1).")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                if let licence = Self.birdNETLicence {
                    NavigationLink("BirdNET licence") {
                        ScrollView { Text(licence).font(.caption.monospaced()).padding() }
                            .navigationTitle("BirdNET licence")
                            .navigationBarTitleDisplayMode(.inline)
                    }
                }
            }
        }
        .themedList()
        .searchable(text: $search, prompt: "Search credits")
        .navigationTitle("Credits")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// Bundled with the model (none in a build without it).
    private static let birdNETLicence = Bundle.main.url(forResource: "LICENSE-BirdNET", withExtension: "txt")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    private var summary: String {
        let photos = species.filter { $0.thumbnail != nil }.count
        let calls = species.filter { $0.call != nil }.count
        let paintings = species.filter { catalog.artwork(for: $0) != nil }.count
        return "\(photos) species photos by iNaturalist contributors, \(calls) recordings from iNaturalist and xeno-canto"
            + (paintings > 0 ? ", and \(paintings) watercolours painted from those photos" : "")
            + ". Each is used under the Creative Commons licence shown. Watercolours are adaptations of the credited photo and share its licence."
    }

    @ViewBuilder
    private func creditLine(_ kind: String, _ text: String, licence: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text("\(kind):").bold()
            Text(text)
            if let licence, let url = Self.licenceURL(licence) {
                Text("·")
                Link(Species.licenceLabel(licence), destination: url)
            } else if let licence {
                Text("· \(Species.licenceLabel(licence))")
            }
        }
        .foregroundStyle(Theme.muted)
    }

    static func licenceURL(_ code: String) -> URL? {
        let paths = [
            "cc0": "publicdomain/zero/1.0/", "cc-by": "licenses/by/4.0/", "cc-by-sa": "licenses/by-sa/4.0/",
            "cc-by-nc": "licenses/by-nc/4.0/", "cc-by-nc-sa": "licenses/by-nc-sa/4.0/",
            "cc-by-nd": "licenses/by-nd/4.0/", "cc-by-nc-nd": "licenses/by-nc-nd/4.0/",
        ]
        return paths[code.lowercased()].flatMap { URL(string: "https://creativecommons.org/\($0)") }
    }
}
