import Foundation

/// Field-guide entries that turned out to be a second entry for another bird
/// were removed; `merged_<REGION>.json` says which entry replaced each. A
/// sighting saved under a removed one (on this phone, on the account or in a
/// backup) moves to the bird that was kept. Mirrors `web/src/js/merged.js`.
struct MergedSpecies {
    struct Kept: Decodable, Equatable {
        let code: String
        let commonName: String
        let scientificName: String
    }

    /// Removed species code to the entry that replaced it.
    let byCode: [String: Kept]

    static let bundled = MergedSpecies(bundle: .main)

    init(byCode: [String: Kept]) {
        self.byCode = byCode
    }

    init(bundle: Bundle) {
        var all: [String: Kept] = [:]
        for region in Region.allCases {
            guard let url = bundle.url(forResource: "merged_\(region.rawValue)", withExtension: "json"),
                  let data = try? Data(contentsOf: url),
                  let file = try? JSONDecoder().decode([String: Kept].self, from: data) else { continue }
            all.merge(file) { first, _ in first }
        }
        byCode = all
    }

    func moved(_ sighting: Sighting) -> Sighting {
        guard let kept = byCode[sighting.speciesCode] else { return sighting }
        var next = sighting
        next.speciesCode = kept.code
        next.speciesCommonName = kept.commonName
        next.speciesSciName = kept.scientificName
        if let top = sighting.mlTopPrediction { next.mlTopPrediction = byCode[top]?.code ?? top }
        // Counts as a change, so the account gets it. Only a millisecond newer,
        // so it never beats a real edit from another device, and every device
        // that moves the same sighting gives it the same time.
        let changed = ISOTime.date(SyncCore.stamp(sighting)) ?? sighting.createdAt
        next.updatedAt = ISOTime.string(changed.addingTimeInterval(0.001))
        return next
    }
}
