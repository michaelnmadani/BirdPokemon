import Foundation

/// A family filter choice: scientific name as the key, common name for display.
struct FamilyOption: Identifiable, Hashable {
    let family: String
    let displayName: String
    var id: String { family }

    static func options(for species: [Species]) -> [FamilyOption] {
        var seen: [String: String] = [:]
        for s in species where seen[s.family] == nil {
            seen[s.family] = s.familyDisplayName
        }
        return seen.map { FamilyOption(family: $0.key, displayName: $0.value) }
            .sorted { $0.displayName < $1.displayName }
    }
}
