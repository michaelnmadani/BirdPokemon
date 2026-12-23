import SwiftUI

/// How the collection grid is grouped. Mirrors `web/src/js/sections.js`.
enum CollectionGrouping: String, CaseIterable, Identifiable {
    case none, group, rarity, family, size, colour

    var id: String { rawValue }

    var label: String {
        switch self {
        case .none: return "None"
        case .group: return "Bird group"
        case .rarity: return "Rarity"
        case .family: return "Family"
        case .size: return "Size"
        case .colour: return "Colour"
        }
    }
}

/// The order birds are listed in. Mirrors the web app's "Order" choice.
enum BirdOrder: String, CaseIterable, Identifiable {
    case common, guide, name

    var id: String { rawValue }
    var label: String {
        switch self {
        case .common: return "Most common first"
        case .guide: return "Field guide order"
        case .name: return "A to Z"
        }
    }
}

/// Picture size in the collection grid.
enum CollectionGridSize: String, CaseIterable, Identifiable {
    case small, medium, large

    var id: String { rawValue }
    var label: String { String(rawValue.prefix(1)).uppercased() }
    var minimumWidth: CGFloat {
        switch self {
        case .small: return 76
        case .medium: return 104
        case .large: return 150
        }
    }
}

struct CollectionSection: Identifiable {
    let id: String
    /// nil for the single section when the grid isn't grouped.
    let title: String?
    var emoji: String? = nil
    var swatch: BirdColor? = nil
    var rarity: Rarity? = nil
    let species: [Species]
}

enum CollectionSections {
    /// Sections in a natural order, empty ones dropped; each species appears
    /// once. `groups` are the catalog's groups; a bird goes in the first
    /// curated group it belongs to. `rarity` is each species' tier by code.
    static func build(_ species: [Species], by grouping: CollectionGrouping, groups: [SpeciesGroup] = [],
                      rarity: [String: Rarity] = [:]) -> [CollectionSection] {
        switch grouping {
        case .none:
            return [CollectionSection(id: "all", title: nil, species: species)]

        case .group:
            let curated = groups.filter { $0.kind == .group }
            var first: [String: String] = [:]
            for group in curated {
                for s in group.species where first[s.ebirdCode] == nil { first[s.ebirdCode] = group.id }
            }
            let buckets = Dictionary(grouping: species) { first[$0.ebirdCode] ?? "other" }
            var ordered = curated.map { ($0.id, $0.name, $0.emoji) }
            if !ordered.contains(where: { $0.0 == "other" }) { ordered.append(("other", "Other birds", "🐤")) }
            return ordered.compactMap { id, name, emoji in
                guard let members = buckets[id] else { return nil }
                return CollectionSection(id: id, title: name, emoji: emoji, species: members)
            }

        case .rarity:
            let buckets = Dictionary(grouping: species) { rarity[$0.ebirdCode] }
            var sections = Rarity.allCases.compactMap { tier in
                buckets[tier].map { CollectionSection(id: "tier\(tier.rawValue)", title: tier.label, rarity: tier, species: $0) }
            }
            if let unknown = buckets[nil] {
                sections.append(CollectionSection(id: "unknown", title: "Rarity not recorded", species: unknown))
            }
            return sections

        case .family:
            // Families come in the order the species list has them.
            var order: [String] = []
            var buckets: [String: [Species]] = [:]
            for s in species {
                if buckets[s.familyDisplayName] == nil { order.append(s.familyDisplayName) }
                buckets[s.familyDisplayName, default: []].append(s)
            }
            return order.map { CollectionSection(id: $0, title: $0, species: buckets[$0] ?? []) }

        case .size:
            let buckets = Dictionary(grouping: species, by: \.sizeCategory)
            return SizeCategory.allCases.compactMap { size in
                guard let members = buckets[size] else { return nil }
                return CollectionSection(id: size.rawValue, title: "\(size.displayName) · \(size.approxLength)", species: members)
            }

        case .colour:
            // A bird's first listed colour is its main one.
            let buckets = Dictionary(grouping: species) { $0.primaryColors.first?.rawValue ?? "unknown" }
            var sections = BirdColor.allCases.compactMap { colour -> CollectionSection? in
                guard let members = buckets[colour.rawValue] else { return nil }
                return CollectionSection(id: colour.rawValue, title: colour.displayName, swatch: colour, species: members)
            }
            if let unknown = buckets["unknown"] {
                sections.append(CollectionSection(id: "unknown", title: "Colour not recorded", species: unknown))
            }
            return sections
        }
    }
}
