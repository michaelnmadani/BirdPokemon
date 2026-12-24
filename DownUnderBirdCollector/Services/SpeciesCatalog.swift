import Foundation
import os

/// The species list, loaded once from the bundled `taxonomy_<REGION>.json`
/// files. Works fully offline; this is the app's only source of species data.
@MainActor
final class SpeciesCatalog: ObservableObject {
    private(set) var byRegion: [Region: [Species]] = [:]
    private(set) var byCode: [String: Species] = [:]
    /// Human-readable problems found while loading (shown in Settings).
    private(set) var loadIssues: [String] = []
    private var groupsByRegion: [Region: (groups: [SpeciesGroup], byCode: [String: [SpeciesGroup]])] = [:]
    /// Watercolours by species code, with the file each one is in.
    private(set) var artwork: [String: (art: Artwork, url: URL)] = [:]
    /// Watercolour or photo for field guide pictures; remembered between launches.
    @Published var pictureStyle: PictureStyle {
        didSet { UserDefaults.standard.set(pictureStyle.rawValue, forKey: Self.pictureStyleKey) }
    }
    static let pictureStyleKey = "pictures"

    /// How often each species is recorded (scripts/photo-model/rarity.py).
    private(set) var rarity: [String: Rarity] = [:]
    /// The most often seen birds, for "Good first finds".
    private(set) var common: [Species] = []
    /// Place in the list from most to least often recorded.
    private(set) var rank: [String: Int] = [:]
    private(set) var facts: [String: SpeciesFacts] = [:]
    private(set) var descriptions: [String: SpeciesDescription] = [:]
    /// iNaturalist taxon id to species code, subspecies included.
    private(set) var taxonToCode: [String: String] = [:]
    /// eBird's own species code to ours, which is often different.
    private(set) var ebirdToCode: [String: String] = [:]
    /// Place in the region's field guide, from 1.
    private var numbers: [Region: [String: Int]] = [:]

    private static let log = Logger(subsystem: "DownUnderBirdCollector", category: "SpeciesCatalog")

    init(bundle: Bundle = .main) {
        pictureStyle = PictureStyle(rawValue: UserDefaults.standard.string(forKey: Self.pictureStyleKey) ?? "") ?? .watercolour
        let definitions = Self.loadGroupDefinitions(bundle: bundle)
        if definitions.isEmpty { record("Bird groups unavailable") }

        for region in Region.allCases {
            guard let url = bundle.url(forResource: "taxonomy_\(region.rawValue)", withExtension: "json") else {
                continue
            }
            do {
                let result = try Self.decode(Data(contentsOf: url))
                let regionSpecies = result.species
                groupsByRegion[region] = SpeciesGrouping.build(definitions: definitions, species: regionSpecies)
                byRegion[region] = regionSpecies
                for species in regionSpecies where byCode[species.ebirdCode] == nil {
                    byCode[species.ebirdCode] = species
                }
                if result.skipped > 0 {
                    record("\(region.rawValue): skipped \(result.skipped) unreadable species")
                }
            } catch {
                record("\(region.rawValue): couldn't read species list — \(error.localizedDescription)")
            }
            loadArtwork(region: region, bundle: bundle)
            loadExtras(region: region, bundle: bundle)
        }
    }

    private struct RarityFile: Decodable {
        var tiers: [String: Int]?
        var common: [String]?
        var order: [String]?
    }

    /// Rarity, seasons, descriptions, and iNaturalist ids and eBird codes. A build without one
    /// of these files just leaves that part out.
    private func loadExtras(region: Region, bundle: Bundle) {
        func load<T: Decodable>(_ name: String, as type: T.Type) -> T? {
            guard let url = bundle.url(forResource: "\(name)_\(region.rawValue)", withExtension: "json"),
                  let data = try? Data(contentsOf: url) else { return nil }
            do {
                return try JSONDecoder().decode(type, from: data)
            } catch {
                record("\(region.rawValue): couldn't read \(name) — \(error.localizedDescription)")
                return nil
            }
        }
        let regionSpecies = byRegion[region] ?? []
        numbers[region] = Dictionary(regionSpecies.enumerated().map { ($1.ebirdCode, $0 + 1) }, uniquingKeysWith: { first, _ in first })
        if let file = load("rarity", as: RarityFile.self) {
            for (code, tier) in file.tiers ?? [:] { rarity[code] = Rarity(rawValue: tier) }
            common += (file.common ?? []).compactMap { byCode[$0] }
            for (i, code) in (file.order ?? []).enumerated() where rank[code] == nil { rank[code] = i }
        }
        facts.merge((load("facts", as: [String: Failable<SpeciesFacts>].self) ?? [:]).compactMapValues(\.value)) { first, _ in first }
        descriptions.merge((load("descriptions", as: [String: Failable<SpeciesDescription>].self) ?? [:]).compactMapValues(\.value)) { first, _ in first }
        taxonToCode.merge(load("inat", as: [String: String].self) ?? [:]) { first, _ in first }
        ebirdToCode.merge(load("ebird", as: [String: String].self) ?? [:]) { first, _ in first }
    }

    /// "No. 012": a species' place in the region's field guide.
    func number(of species: Species, in region: Region) -> String? {
        numbers[region]?[species.ebirdCode].map { String(format: "No. %03d", $0) }
    }

    func rarity(of species: Species) -> Rarity? { rarity[species.ebirdCode] }

    func sorted(_ species: [Species], by order: BirdOrder) -> [Species] {
        switch order {
        case .guide:
            return species
        case .name:
            return species.sorted { $0.commonName.localizedStandardCompare($1.commonName) == .orderedAscending }
        case .common:
            // Birds with no rank keep field guide order, after the rest.
            return species.enumerated()
                .sorted { (rank[$0.element.ebirdCode] ?? .max, $0.offset) < (rank[$1.element.ebirdCode] ?? .max, $1.offset) }
                .map(\.element)
        }
    }

    /// A group's cover picture: its most often seen bird, the most familiar photo.
    func cover(of group: SpeciesGroup) -> Species? {
        let pictured = group.species.filter { picture(for: $0) != nil }
        return pictured.min { (rank[$0.ebirdCode] ?? .max) < (rank[$1.ebirdCode] ?? .max) }
    }

    /// The day's bird to look for: the same all day, and one you don't have yet.
    func birdOfTheDay(in region: Region, isCollected: (Species) -> Bool) -> Species? {
        Rewards.birdOfTheDay(species(in: region), isCollected: isCollected, rarity: rarity, day: Rewards.dayNumber())
    }

    /// Paintings live in the `Art` folder: `art_<REGION>.json` plus `<REGION>/<code>.jpg`.
    /// Builds without them just show photos.
    private func loadArtwork(region: Region, bundle: Bundle) {
        guard let url = bundle.url(forResource: "art_\(region.rawValue)", withExtension: "json", subdirectory: "Art"),
              let data = try? Data(contentsOf: url) else { return }
        do {
            let manifest = try JSONDecoder().decode(ArtManifest.self, from: data)
            let folder = url.deletingLastPathComponent().appendingPathComponent(region.rawValue, isDirectory: true)
            for (code, art) in manifest.species {
                let file = folder.appendingPathComponent(art.file)
                if FileManager.default.fileExists(atPath: file.path) { artwork[code] = (art, file) }
            }
        } catch {
            record("\(region.rawValue): couldn't read watercolours — \(error.localizedDescription)")
        }
    }

    var hasArtwork: Bool { !artwork.isEmpty }

    func artwork(for species: Species) -> (art: Artwork, url: URL)? {
        artwork[species.ebirdCode]
    }

    /// The field guide picture for a species: its watercolour when chosen and
    /// available, otherwise the photo.
    func picture(for species: Species?) -> URL? {
        guard let species else { return nil }
        if pictureStyle == .watercolour, let art = artwork[species.ebirdCode] { return art.url }
        return species.thumbnail
    }

    /// Regions that actually have species data in this build.
    var availableRegions: [Region] {
        Region.allCases.filter { !(byRegion[$0]?.isEmpty ?? true) }
    }

    func species(in region: Region) -> [Species] {
        byRegion[region] ?? []
    }

    func species(code: String) -> Species? {
        byCode[code]
    }

    /// Curated bird groups followed by genera, for a region.
    func groups(in region: Region) -> [SpeciesGroup] {
        groupsByRegion[region]?.groups ?? []
    }

    func groups(containing code: String, in region: Region) -> [SpeciesGroup] {
        groupsByRegion[region]?.byCode[code] ?? []
    }

    private static func loadGroupDefinitions(bundle: Bundle) -> [GroupDefinition] {
        guard
            let url = bundle.url(forResource: "groups", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let definitions = try? JSONDecoder().decode([GroupDefinition].self, from: data)
        else { return [] }
        return definitions
    }

    /// Decodes a taxonomy file, skipping (and counting) records that can't be
    /// read rather than failing the whole list.
    nonisolated static func decode(_ data: Data) throws -> (species: [Species], skipped: Int) {
        let items = try JSONDecoder().decode([Failable<Species>].self, from: data)
        let species = items.compactMap(\.value)
        return (species, items.count - species.count)
    }

    private func record(_ issue: String) {
        loadIssues.append(issue)
        Self.log.error("\(issue, privacy: .public)")
    }
}
