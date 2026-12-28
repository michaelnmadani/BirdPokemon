import Foundation

/// A model class from "Dacelo novaeguineae (Laughing Kookaburra)".
struct PhotoLabel: Equatable {
    let scientificName: String
    let commonName: String
}

/// Pure helpers for photo identification, testable without the model.
/// Mirrors `web/src/js/photoid-core.js`. The model is Google's MobileNet V2
/// iNaturalist bird model (Apache-2.0) with its last layer retrained for the
/// field guide (`scripts/photo-model/`): one class per Australian species that
/// has iNaturalist photos (551 of 595). It only suggests; people confirm.
enum PhotoIDCore {
    static let inputSize = 224
    static let minConfidence = 0.05
    static let maxSuggestions = 3
    /// Below this the best guess is "not sure" (on test photos, a best guess
    /// at 50% or more was right 88% of the time).
    static let sureConfidence = 0.5
    /// Weighing by place: each bird's share is multiplied by its chance (0...1)
    /// of being where the photo was taken in that week of the year, from
    /// BirdNET's place model — no less than `leastPlaceChance`, and
    /// `unknownPlaceChance` for a bird that model doesn't cover. On 2,013
    /// photos posted after this model was trained, that took the first
    /// suggestion from 59% right to 67%, and the top three from 74% to 81%; a
    /// best guess at 50% or more stayed right 88% of the time.
    static let leastPlaceChance = 0.02
    static let unknownPlaceChance = 0.5

    static func parseLabels(_ text: String) -> [PhotoLabel] {
        text.split(whereSeparator: \.isNewline).compactMap { raw in
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty else { return nil }
            if line.hasSuffix(")"), let open = line.range(of: " (") {
                return PhotoLabel(scientificName: String(line[..<open.lowerBound]),
                                  commonName: String(line[open.upperBound..<line.index(before: line.endIndex)]))
            }
            return PhotoLabel(scientificName: line, commonName: "")
        }
    }

    /// Genus + species epithet without its Latin gender ending ("moluccus" ~ "molucca").
    static func latinStem(_ scientificName: String) -> String {
        let parts = scientificName.lowercased().split(separator: " ")
        let genus = parts.first.map(String.init) ?? ""
        let epithet = parts.count > 1 ? String(parts[1]) : ""
        return "\(genus) \(epithet.replacingOccurrences(of: "(us|um|a|is|e)$", with: "", options: .regularExpression))"
    }

    private static func words(_ name: String) -> Set<String> {
        Set(name.lowercased().split { !$0.isLetter }.map(String.init))
    }

    /// For each model class, the matching field-guide species code or nil: by
    /// scientific and common name together (the catalog has a few variants
    /// sharing a scientific name, e.g. "White-browed Scrubwren (AU)"), then
    /// scientific name, then common name, then the same Latin stem when the
    /// common names share a word (Australian Ibis ~ Australian White Ibis).
    static func mapLabels(_ labels: [PhotoLabel], to species: [Species]) -> [String?] {
        var byBoth: [String: Species] = [:]
        var bySci: [String: Species] = [:], byCommon: [String: Species] = [:], byStem: [String: Species] = [:]
        func both(_ sci: String, _ common: String) -> String { "\(sci.lowercased())|\(common.lowercased())" }
        for s in species {
            byBoth[both(s.scientificName, s.commonName)] = s
            bySci[s.scientificName.lowercased()] = s
            byCommon[s.commonName.lowercased()] = s
            byStem[latinStem(s.scientificName)] = s
        }
        return labels.map { label in
            if let exact = byBoth[both(label.scientificName, label.commonName)]
                ?? bySci[label.scientificName.lowercased()]
                ?? (label.commonName.isEmpty ? nil : byCommon[label.commonName.lowercased()]) {
                return exact.ebirdCode
            }
            guard let stem = byStem[latinStem(label.scientificName)],
                  !words(label.commonName).isDisjoint(with: words(stem.commonName)) else { return nil }
            return stem.ebirdCode
        }
    }

    struct Result: Equatable {
        /// Field-guide species, best first: (code, confidence 0…1).
        var suggestions: [(code: String, confidence: Double)]
        /// The best guess is below `sureConfidence`, or the model's overall best
        /// guess isn't in the species list it was given (e.g. another region's).
        var unsure: Bool

        static func == (a: Result, b: Result) -> Bool {
            a.unsure == b.unsure && a.suggestions.map(\.code) == b.suggestions.map(\.code)
                && a.suggestions.map(\.confidence) == b.suggestions.map(\.confidence)
        }
    }

    /// Model output (uint8, scale 1/256) -> probabilities.
    static func dequantize(_ bytes: [UInt8]) -> [Double] {
        bytes.map { Double($0) / 256 }
    }

    /// `probs` weighed by `chances` (species code -> 0...1), adding up to 1 again.
    static func weighByPlace(_ probs: [Double], codes: [String?], chances: [String: Double]) -> [Double] {
        let weighed = probs.enumerated().map { i, p -> Double in
            guard i < codes.count, let code = codes[i], let chance = chances[code] else { return p * unknownPlaceChance }
            return p * Swift.max(chance, leastPlaceChance)
        }
        let total = weighed.reduce(0, +)
        return total > 0 ? weighed.map { $0 / total } : probs
    }

    static func suggestions(_ probs: [Double], codes: [String?], min: Double = minConfidence,
                            max: Int = maxSuggestions, sure: Double = sureConfidence) -> Result {
        var best = 0.0, bestKnown = 0.0
        var found: [(code: String, confidence: Double)] = []
        for (i, p) in probs.enumerated() {
            best = Swift.max(best, p)
            guard i < codes.count, let code = codes[i] else { continue }
            bestKnown = Swift.max(bestKnown, p)
            if p >= min { found.append((code, p)) }
        }
        found.sort { $0.confidence > $1.confidence }
        var seen = Set<String>()
        let unique = found.filter { seen.insert($0.code).inserted }   // several classes can map to one species
        return Result(suggestions: Array(unique.prefix(max)), unsure: best > bestKnown || bestKnown < sure)
    }
}
