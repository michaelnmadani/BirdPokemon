import Foundation

/// One BirdNET class: a bird found in Australia.
struct SoundLabel: Equatable {
    let scientificName: String
    let commonName: String
}

/// A class heard in one 3-second window.
struct SoundDetection: Equatable {
    let index: Int
    let confidence: Double
}

/// One window's score for a class, not yet weighed by place.
struct SoundHearing: Equatable {
    let at: Double
    let logit: Float
}

/// A bird in the results, best first.
struct SoundResult: Equatable {
    let index: Int
    let confidence: Double
    /// Separate calls: overlapping windows that hear the same one count once.
    let count: Int
    let lastAt: Double
    /// Rarely found at this place at this time of year.
    let unusual: Bool
}

/// A bird heard for sure, to save with "Log all".
struct HeardBird: Equatable {
    let code: String
    let confidence: Double
}

/// Pure helpers for BirdNET sound identification, so they can be unit tested
/// without the model. Mirrors `web/src/js/soundid-core.js`; how the numbers
/// were chosen is in `scripts/birdnet/README.md`.
enum SoundIDCore {
    static let sampleRate = 32_000.0
    /// BirdNET is fed 3-second chunks.
    static let window = 96_000
    /// A new window starts this often, so they overlap.
    static let hop = 48_000
    /// Listed as heard, once heard often enough.
    static let minConfidence = 0.25
    /// Separate hearings before a bird is listed as heard.
    static let minHearings = 2
    /// Between this and `minConfidence`, a bird is only possibly heard.
    static let possibleConfidence = 0.1
    /// Below this chance of being here now, a bird is called unusual.
    static let unusualChance: Float = 0.03

    // An unlikely bird for this place and week is marked down (as a
    // logit); a likely one isn't marked up, which would mostly list more
    // birds rather than the right ones.
    private static let placeStrength = 0.5
    private static let expectedChance = 0.1
    private static let leastPlaceShift = -6.0
    // A second window counts for a little more, a one-off for a little less.
    private static let secondWeight = 0.25
    private static let lift = 0.5
    private static let missingSecond = -4.0
    /// Lower logits can't matter, even as a second window.
    private static let keepLogit: Float = -6
    /// A window below this isn't counted as hearing the bird.
    private static let countedConfidence = 0.1

    /// Australian birds that BirdNET lists under both a different scientific and
    /// common name, mostly because it counts them as separate from their
    /// overseas relatives. BirdNET's name → the field guide's.
    private static let renamed = [
        "anarhynchus mongolus": "charadrius mongolus",       // Lesser Sand Plover
        "anthus australis": "anthus novaeseelandiae",        // Australasian Pipit
        "ardea coromanda": "bubulcus ibis",                  // Cattle Egret
        "ardea plumifera": "ardea intermedia",               // Intermediate Egret
        "butorides atricapilla": "butorides striata",        // Striated Heron
        "cacatua leadbeateri": "lophochroa leadbeateri",     // Major Mitchell's Cockatoo
        "cinnyris frenatus": "cinnyris jugularis",           // Olive-backed Sunbird
        "eclectus polychloros": "eclectus roratus",          // Eclectus Parrot
        "himantopus leucocephalus": "himantopus himantopus", // Black-winged Stilt
        "todiramphus sordidus": "todiramphus chloris",       // Collared Kingfisher
        "tyto javanica": "tyto alba",                        // Barn Owl
    ]

    /// The model's classes, from `scripts/birdnet/australian-birds.txt`:
    /// BirdNET's id, scientific and common name.
    static func parseLabels(_ text: String) -> [SoundLabel] {
        text.split(whereSeparator: \.isNewline).compactMap { line in
            let parts = line.split(separator: "\t").map(String.init)
            return parts.count == 3 ? SoundLabel(scientificName: parts[1], commonName: parts[2]) : nil
        }
    }

    /// "Sea-Eagle" and "Sea Eagle" are the same name.
    private static func plain(_ name: String) -> String {
        name.lowercased().filter { $0.isASCII && $0.isLetter }
    }

    /// For each class, the matching field-guide species code — by common name,
    /// then by scientific name — or nil.
    static func mapLabels(_ labels: [SoundLabel], to species: [Species]) -> [String?] {
        var bySci: [String: String] = [:]
        var byCommon: [String: String] = [:]
        for s in species {
            bySci[s.scientificName.lowercased()] = s.ebirdCode
            byCommon[plain(s.commonName)] = s.ebirdCode
        }
        return labels.map { label in
            let sci = label.scientificName.lowercased()
            return byCommon[plain(label.commonName)] ?? bySci[sci] ?? renamed[sci].flatMap { bySci[$0] }
        }
    }

    /// Classes that are the same field-guide bird, as pairs of indexes.
    static func findTwins(_ codes: [String?]) -> [(extra: Int, first: Int)] {
        var first: [String: Int] = [:]
        var twins: [(extra: Int, first: Int)] = []
        for (i, code) in codes.enumerated() {
            guard let code else { continue }
            if let known = first[code] { twins.append((extra: i, first: known)) } else { first[code] = i }
        }
        return twins
    }

    /// Moves each extra class's value to the first one if it's higher, so a
    /// bird is listed once.
    static func mergeTwins(_ values: inout [Float], _ twins: [(extra: Int, first: Int)], empty: Float) {
        for (extra, first) in twins {
            values[first] = max(values[first], values[extra])
            values[extra] = empty
        }
    }

    /// BirdNET gives confidences (0…1); they are weighed as logits.
    static func toLogits(_ confidences: [Float]) -> [Float] {
        confidences.map { p in
            let c = min(1 - 1e-7, max(1e-7, Double(p)))
            return Float(log(c / (1 - c)))
        }
    }

    /// Nothing but digital zeros: even a quiet room has some noise.
    static func isSilent(_ samples: [Float]) -> Bool {
        samples.allSatisfy { abs($0) < 1e-6 }
    }

    /// Logits → confidences in 0…1.
    static func sigmoid(_ x: Float) -> Double {
        1 / (1 + exp(-Double(min(15, max(-15, x)))))
    }

    /// Classes at or above `min` in one window, best first.
    static func detections(_ logits: [Float], min: Double = minConfidence, allowed: (Int) -> Bool = { _ in true }) -> [SoundDetection] {
        logits.indices
            .filter(allowed)
            .map { SoundDetection(index: $0, confidence: sigmoid(logits[$0])) }
            .filter { $0.confidence >= min }
            .sorted { $0.confidence > $1.confidence }
    }

    static func mixToMono(_ channels: [[Float]]) -> [Float] {
        guard let first = channels.first else { return [] }
        if channels.count == 1 { return first }
        let scale = 1 / Float(channels.count)
        var out = [Float](repeating: 0, count: first.count)
        for channel in channels {
            for i in 0..<min(out.count, channel.count) { out[i] += channel[i] * scale }
        }
        return out
    }

    /// Linear-interpolation resample to BirdNET's rate.
    static func resample(_ samples: [Float], from rate: Double, to target: Double = sampleRate) -> [Float] {
        guard rate != target, !samples.isEmpty else { return samples }
        let ratio = rate / target
        let count = Int(Double(samples.count) / ratio)
        var out = [Float](repeating: 0, count: count)
        for i in 0..<count {
            let pos = Double(i) * ratio
            let j = Int(pos)
            let frac = Float(pos - Double(j))
            let next = j + 1 < samples.count ? samples[j + 1] : samples[j]
            out[i] = samples[j] * (1 - frac) + next * frac
        }
        return out
    }

    /// 3-second windows starting every 1.5 s, so a call cut in half by one is
    /// whole in the next. A last bit no window has fully covered is zero-padded
    /// if at least 1 s of it is new.
    static func windows(_ samples: [Float], size: Int = window, hop: Int = SoundIDCore.hop) -> [(start: Int, samples: [Float])] {
        stride(from: 0, to: samples.count, by: hop).compactMap { start in
            let end = min(start + size, samples.count)
            var chunk = Array(samples[start..<end])
            if chunk.count == size { return (start: start, samples: chunk) }
            let covered = start > 0 ? size - hop : 0 // already heard in the window before
            guard chunk.count - covered >= Int(sampleRate) else { return nil }
            chunk.append(contentsOf: repeatElement(0, count: size - chunk.count))
            return (start: start, samples: chunk)
        }
    }

    // MARK: - Weighing what was heard

    /// BirdNET counts the year as 48 weeks, four to a month.
    static func week48(_ date: Date, calendar: Calendar = Calendar(identifier: .gregorian)) -> Int {
        let parts = calendar.dateComponents([.month, .day], from: date)
        return ((parts.month ?? 1) - 1) * 4 + min(4, ((parts.day ?? 1) - 1) / 7 + 1)
    }

    /// What to add to a bird's logit given its chance (0...1) of being here now: 0 or less.
    static func placeShift(_ chance: Float?) -> Double {
        guard let chance else { return 0 }
        let shift = placeStrength * log(max(Double(chance), 1e-6) / expectedChance)
        return max(leastPlaceShift, min(0, shift))
    }

    /// One logit for a bird from its logits in all the windows it was heard in.
    static func combine(_ logits: [Float]) -> Double {
        let sorted = logits.sorted(by: >).map(Double.init)
        guard let best = sorted.first else { return -.infinity }
        let second = max(sorted.dropFirst().first ?? -.infinity, best + missingSecond)
        return (1 - secondWeight) * best + secondWeight * second + lift
    }

    /// Notes one window's logits in `heard`, unweighed, so results can be
    /// re-ranked when the location turns up.
    static func noteWindow(_ heard: inout [Int: [SoundHearing]], _ logits: [Float], at seconds: Double) {
        for (i, logit) in logits.enumerated() where logit >= keepLogit {
            heard[i, default: []].append(SoundHearing(at: seconds, logit: logit))
        }
    }

    /// What was heard, best first. `chances[index]` is each class's chance of
    /// being here now (nil = don't weigh by place).
    /// Heard for sure: confident, and heard more than once. One hearing, however
    /// clear, is only "possibly heard": a single window is where BirdNET mistakes
    /// one bird, or a noise, for another.
    static func isHeard(_ result: SoundResult) -> Bool {
        result.confidence >= minConfidence && result.count >= minHearings
    }

    /// The birds "Log all" saves, from the ranked results: those heard for sure
    /// (never the possibly heard), in the field guide (`codes[index]`), not
    /// logged already, each once.
    static func heardToLog(_ results: [SoundResult], codes: [String?], logged: Set<String> = []) -> [HeardBird] {
        var seen = logged
        var birds: [HeardBird] = []
        for result in results where isHeard(result) && codes.indices.contains(result.index) {
            guard let code = codes[result.index], seen.insert(code).inserted else { continue }
            birds.append(HeardBird(code: code, confidence: result.confidence))
        }
        return birds
    }

    static func rank(_ heard: [Int: [SoundHearing]], chances: [Float]? = nil, min minimum: Double = minConfidence) -> [SoundResult] {
        let windowSeconds = Double(window) / sampleRate
        var out: [SoundResult] = []
        for (index, hearings) in heard {
            guard let first = hearings.first else { continue }
            let chance: Float? = chances.map { $0[index] }
            let shift = placeShift(chance)
            let confidence = sigmoid(Float(combine(hearings.map(\.logit)) + shift))
            guard confidence >= minimum else { continue }
            var count = 0
            var lastAt = first.at
            var countedAt = -Double.infinity
            for hearing in hearings where sigmoid(hearing.logit + Float(shift)) >= countedConfidence {
                lastAt = hearing.at
                if hearing.at - countedAt >= windowSeconds {
                    count += 1
                    countedAt = hearing.at
                }
            }
            out.append(SoundResult(index: index, confidence: confidence, count: max(1, count), lastAt: lastAt,
                                   unusual: chance.map { $0 < unusualChance } ?? false))
        }
        return out.sorted { ($0.confidence, $0.count, -$0.index) > ($1.confidence, $1.count, -$1.index) }
    }

    /// Voice-recorder formats (AMR, 8 or 16 kHz) keep only low frequencies,
    /// where few birds sing. nil for full-quality recordings.
    static func lowQualityNote(sourceRate: Double) -> String? {
        guard sourceRate < 22_050 else { return nil }
        func khz(_ hz: Double) -> String {
            let value = hz / 1000
            return value == value.rounded() ? "\(Int(value)) kHz" : String(format: "%.1f kHz", value)
        }
        return "This recording is voice-call quality (\(khz(sourceRate))), so sounds above \(khz(sourceRate / 2)) were lost — "
            + "many songbirds call higher than that and won't be recognised. For best results record in M4A or WAV "
            + "(on Android, set your recorder to high quality)."
    }

    /// 4 -> "4s", 120 -> "2 min", 75 -> "1 min 15s"
    static func durationText(_ seconds: Double) -> String {
        let t = Int(seconds.rounded())
        return t < 60 ? "\(t)s" : "\(t / 60) min" + (t % 60 == 0 ? "" : " \(t % 60)s")
    }
}
