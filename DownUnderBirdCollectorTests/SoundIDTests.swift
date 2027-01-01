import XCTest
@testable import DownUnderBirdCollector

@MainActor
final class SoundIDCoreTests: XCTestCase {
    private lazy var catalog = SpeciesCatalog(bundle: Bundle(for: SpeciesCatalog.self))

    func testTheIPhonesOwnMicrophoneIsUsedUnlessAnotherIsChosenAndConnected() {
        let own = Microphone(id: "built-in", name: "iPhone Microphone", isBuiltIn: true)
        let headset = Microphone(id: "airpods", name: "AirPods Pro", isBuiltIn: false)
        // A headset connected last is not the default.
        XCTAssertEqual(AudioListener.choose(nil, from: [headset, own]), own)
        XCTAssertEqual(AudioListener.choose("airpods", from: [own, headset]), headset)
        // The one chosen has been unplugged.
        XCTAssertEqual(AudioListener.choose("airpods", from: [own]), own)
        XCTAssertNil(AudioListener.choose(nil, from: []))
    }

    func testLogAllTakesTheBirdsHeardForSureInTheFieldGuideEachOnce() {
        let codes: [String?] = ["laukoo1", "ausrav1", nil, "galah", "laukoo1", "galah"]
        func heard(_ index: Int, _ confidence: Double, _ count: Int) -> SoundResult {
            SoundResult(index: index, confidence: confidence, count: count, lastAt: 0, unusual: false)
        }
        let results = [
            heard(0, 0.93, 2),
            heard(1, SoundIDCore.minConfidence, 4),
            heard(2, 0.8, 3),   // not in the field guide
            heard(3, 0.24, 5),  // too faint: only possibly heard
            heard(4, 0.5, 2),   // a second label for the same bird
            heard(5, 0.99, 1),  // heard once: only possibly heard
        ]
        XCTAssertEqual(SoundIDCore.heardToLog(results, codes: codes), [
            HeardBird(code: "laukoo1", confidence: 0.93),
            HeardBird(code: "ausrav1", confidence: SoundIDCore.minConfidence),
        ])
        // Not twice.
        XCTAssertEqual(SoundIDCore.heardToLog(results, codes: codes, logged: ["laukoo1"]),
                       [HeardBird(code: "ausrav1", confidence: SoundIDCore.minConfidence)])
        XCTAssertEqual(SoundIDCore.heardToLog([], codes: codes), [])
    }

    func testABirdIsHeardForSureOnlyWhenConfidentAndHeardMoreThanOnce() {
        func result(_ confidence: Double, _ count: Int) -> SoundResult {
            SoundResult(index: 0, confidence: confidence, count: count, lastAt: 0, unusual: false)
        }
        XCTAssertTrue(SoundIDCore.isHeard(result(0.93, 2)))
        XCTAssertTrue(SoundIDCore.isHeard(result(SoundIDCore.minConfidence, 2)))
        XCTAssertFalse(SoundIDCore.isHeard(result(0.99, 1)))  // one hearing, however clear
        XCTAssertFalse(SoundIDCore.isHeard(result(0.24, 9)))  // often, but faint
        // Two windows that overlap hear one call; two a window apart are two hearings.
        let once = SoundIDCore.rank([0: [SoundHearing(at: 0, logit: 3), SoundHearing(at: 1.5, logit: 3)]])
        let twice = SoundIDCore.rank([0: [SoundHearing(at: 0, logit: 3), SoundHearing(at: 3, logit: 3)]])
        XCTAssertEqual(once.first?.count, 1)
        XCTAssertEqual(once.first.map(SoundIDCore.isHeard), false)
        XCTAssertEqual(twice.first?.count, 2)
        XCTAssertEqual(twice.first.map(SoundIDCore.isHeard), true)
    }

    func testParseLabels() {
        XCTAssertEqual(SoundIDCore.parseLabels("BN03311\tDacelo novaeguineae\tLaughing Kookaburra\n"),
                       [SoundLabel(scientificName: "Dacelo novaeguineae", commonName: "Laughing Kookaburra")])
    }

    func testLabelsMapByCommonThenSciName() {
        let labels = SoundIDCore.parseLabels([
            "x\tDacelo novaeguineae\tLaughing Kookaburra",
            "x\tZanda funerea\tYellow-tailed Black Cockatoo",
            "x\tSpilopelia chinensis\tEastern Spotted Dove",
            "x\tCacatua leadbeateri\tPink Cockatoo",
            "x\tPoecile atricapillus\tBlack-capped Chickadee",
        ].joined(separator: "\n"))
        XCTAssertEqual(SoundIDCore.mapLabels(labels, to: catalog.species(in: .australia)),
                       ["laukoo1", "ytblco1", "spotd1", "majco1", nil])
    }

    func testTwoClassesOfTheSameBirdBecomeOne() {
        let twins = SoundIDCore.findTwins(["a", nil, "b", "a", nil, "a"])
        XCTAssertEqual(twins.map { [$0.extra, $0.first] }, [[3, 0], [5, 0]])
        var values: [Float] = [0.1, 0.2, 0.3, 0.9, 0.5, 0.4]
        SoundIDCore.mergeTwins(&values, twins, empty: 0)
        XCTAssertEqual(values, [0.9, 0.2, 0.3, 0, 0.5, 0])
    }

    func testLogitsAndSilence() {
        let logits = SoundIDCore.toLogits([0.5, 0.92, 0, 1])
        XCTAssertEqual(logits[0], 0)
        XCTAssertEqual(SoundIDCore.sigmoid(logits[1]), 0.92, accuracy: 1e-6)
        XCTAssertTrue(logits[2] < -15 && logits[3] > 15 && logits.allSatisfy(\.isFinite))
        XCTAssertTrue(SoundIDCore.isSilent([Float](repeating: 0, count: 10)))
        XCTAssertFalse(SoundIDCore.isSilent([0, 0, 1e-4]))
    }

    func testSigmoidAndDetections() {
        XCTAssertEqual(SoundIDCore.sigmoid(0), 0.5)
        XCTAssertLessThanOrEqual(SoundIDCore.sigmoid(100), 1)
        XCTAssertGreaterThanOrEqual(SoundIDCore.sigmoid(-100), 0)
        let found = SoundIDCore.detections([2, -3, 0.1, 5]) { $0 != 3 }
        XCTAssertEqual(found.map(\.index), [0, 2])
    }

    func testAudioHelpers() {
        XCTAssertEqual(SoundIDCore.mixToMono([[1, 0], [0, 1]]), [0.5, 0.5])
        let up = SoundIDCore.resample([Float](repeating: 0.25, count: 44_100), from: 44_100)
        XCTAssertEqual(up.count, 32_000)
        XCTAssertEqual(up[1000], 0.25, accuracy: 1e-6)
        let w = SoundIDCore.windows([Float](repeating: 0, count: SoundIDCore.window * 2 + 38_400))
        XCTAssertEqual(w.map { $0.start / SoundIDCore.hop }, [0, 1, 2, 3], "every 1.5 s, the last one padded to cover the tail")
        XCTAssertEqual(w.last?.samples.count, SoundIDCore.window)
        XCTAssertEqual(SoundIDCore.windows([Float](repeating: 0, count: SoundIDCore.window + 100)).count, 1,
                       "tails under a second are dropped")
        XCTAssertEqual(SoundIDCore.windows([Float](repeating: 0, count: 64_000)).count, 1, "a short recording is padded")
    }

    func testLowQualityNoteAndDuration() {
        XCTAssertNil(SoundIDCore.lowQualityNote(sourceRate: 48_000))
        XCTAssertNil(SoundIDCore.lowQualityNote(sourceRate: 22_050))
        XCTAssertTrue(SoundIDCore.lowQualityNote(sourceRate: 8_000)?.contains("voice-call quality (8 kHz), so sounds above 4 kHz") ?? false)
        XCTAssertTrue(SoundIDCore.lowQualityNote(sourceRate: 16_000)?.contains("(16 kHz), so sounds above 8 kHz") ?? false)
        XCTAssertEqual(SoundIDCore.durationText(4), "4s")
        XCTAssertEqual(SoundIDCore.durationText(120), "2 min")
        XCTAssertEqual(SoundIDCore.durationText(75.4), "1 min 15s")
    }

    func testAMRDetectionAnd3GPExtraction() throws {
        func fixture(_ name: String, _ ext: String) throws -> Data {
            try Data(contentsOf: try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: ext)))
        }
        let nb = try fixture("noise-nb", "amr")
        XCTAssertEqual(AMRDecoder.kind(of: nb), .narrowband)
        XCTAssertEqual(AMRDecoder.kind(of: try fixture("noise-wb", "amr")), .wideband)
        // noise-nb.3gp is noise-nb.amr copied into a 3GP container by ffmpeg
        XCTAssertEqual(AMRDecoder.amrFrom3GP(try fixture("noise-nb", "3gp")), nb)
        XCTAssertNil(AMRDecoder.amrFile(from: Data("RIFF....WAVEfmt ".utf8)))
    }

    /// Voice-recorder files: AMR-NB, AMR-WB and AMR inside 3GP (4 s each).
    func testDecodesAMRRecordings() throws {
        for (name, ext, rate) in [("noise-nb", "amr", 8_000.0), ("noise-wb", "amr", 16_000.0), ("noise-nb", "3gp", 8_000.0)] {
            let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: ext), "\(name).\(ext) not bundled")
            let (samples, sourceRate) = try SoundIdentifier.decode(url: url)
            XCTAssertEqual(sourceRate, rate, "\(name).\(ext)")
            XCTAssertEqual(Double(samples.count) / SoundIDCore.sampleRate, 4, accuracy: 0.2, "\(name).\(ext)")
            XCTAssertGreaterThan(samples.map { abs($0) }.max() ?? 0, 0.01, "\(name).\(ext) decoded to silence")
        }
    }

    func testWeek48() {
        func week(_ month: Int, _ day: Int) -> Int {
            let calendar = Calendar(identifier: .gregorian)
            return SoundIDCore.week48(calendar.date(from: DateComponents(year: 2026, month: month, day: day))!)
        }
        XCTAssertEqual([week(1, 1), week(1, 7), week(1, 8), week(1, 31), week(12, 31)], [1, 1, 2, 4, 48])
    }

    func testWeighing() {
        XCTAssertEqual(SoundIDCore.combine([1, 1]), 1.5)
        XCTAssertEqual(SoundIDCore.combine([1]), 0.5)
        XCTAssertEqual(SoundIDCore.placeShift(nil), 0)
        XCTAssertEqual(SoundIDCore.placeShift(0.9), 0)
        XCTAssertLessThan(SoundIDCore.placeShift(0.0001), -2)
        XCTAssertGreaterThanOrEqual(SoundIDCore.placeShift(0), -6)
    }

    /// Same case as `web/tests/unit/soundid.test.js`.
    func testRankCombinesWindowsAndPlace() {
        var heard: [Int: [SoundHearing]] = [:]
        let quiet: Float = -10
        let windows: [([Float], Double)] = [([1, quiet], 0), ([1, 1.2], 1.5), ([1, quiet], 3), ([1, quiet], 30)]
        for (logits, at) in windows { SoundIDCore.noteWindow(&heard, logits, at: at) }
        let plain = SoundIDCore.rank(heard)
        XCTAssertEqual(plain.map { [$0.index, $0.count] }, [[0, 3], [1, 1]])
        XCTAssertEqual(plain.first?.lastAt, 30)
        XCTAssertEqual(plain.contains { $0.unusual }, false)

        let placed = SoundIDCore.rank(heard, chances: [0.0001, 0.8], min: 0.1)
        XCTAssertEqual(placed.map(\.index), [1, 0])
        XCTAssertEqual(placed.map(\.unusual), [false, true])
    }
}

/// Runs the real BirdNET model with TensorFlow Lite on a kookaburra (6 s), then
/// a raven. Reference scores come from the Python LiteRT interpreter.
@MainActor
final class BirdNETModelTests: XCTestCase {
    func testIdentifiesTwoAustralianBirds() async throws {
        try XCTSkipUnless(SoundIdentifier.isAvailable, "BirdNET model not bundled (run scripts/birdnet/fetch-model.sh)")
        let recording = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "australian-birds", withExtension: "wav"))
        let catalog = SpeciesCatalog(bundle: Bundle(for: SpeciesCatalog.self))
        let identifier = try SoundIdentifier(species: catalog.species(in: .australia))
        XCTAssertEqual(identifier.labels.count, 1130)
        XCTAssertEqual(Set(identifier.codes.compactMap { $0 }).count, 579)

        let (samples, sourceRate) = try SoundIdentifier.decode(url: recording)
        XCTAssertEqual(samples.count, 12 * 32_000)
        XCTAssertEqual(sourceRate, 32_000)
        let windows = SoundIDCore.windows(samples)
        let kookaburra = try XCTUnwrap(identifier.labels.firstIndex { $0.commonName == "Laughing Kookaburra" })
        let raven = try XCTUnwrap(identifier.labels.firstIndex { $0.commonName == "Australian Raven" })

        let first = try await identifier.classify(windows[0].samples)
        XCTAssertEqual(first.count, 1130)
        XCTAssertEqual(SoundIDCore.sigmoid(first[kookaburra]), 0.842, accuracy: 0.02)
        XCTAssertEqual(SoundIDCore.detections(first).map(\.index), [kookaburra])

        let later = try await identifier.classify(windows[5].samples) // 7.5 s in
        XCTAssertEqual(SoundIDCore.sigmoid(later[raven]), 0.948, accuracy: 0.02)
        XCTAssertEqual(SoundIDCore.detections(later).map(\.index), [raven])

        let silence = try await identifier.classify([Float](repeating: 0, count: SoundIDCore.window))
        XCTAssertTrue(SoundIDCore.detections(silence).isEmpty)

        // Kookaburras: at home in Sydney, not in Darwin. (Late December.)
        let sydney = try await identifier.chances(latitude: -33.87, longitude: 151.2, week: 47)
        let darwin = try await identifier.chances(latitude: -12.4, longitude: 130.9, week: 47)
        XCTAssertEqual(try XCTUnwrap(sydney)[kookaburra], 0.949, accuracy: 0.02)
        XCTAssertLessThan(try XCTUnwrap(darwin)[kookaburra], 0.05)
    }
}
