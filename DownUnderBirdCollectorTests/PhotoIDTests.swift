import XCTest
@testable import DownUnderBirdCollector

@MainActor
final class PhotoIDTests: XCTestCase {
    private lazy var catalog = SpeciesCatalog(bundle: Bundle(for: SpeciesCatalog.self))

    private func labels() throws -> [PhotoLabel] {
        let url = try XCTUnwrap(Bundle(for: SpeciesCatalog.self).url(forResource: "BirdPhotoClassifier_labels", withExtension: "txt"))
        return PhotoIDCore.parseLabels(try String(contentsOf: url, encoding: .utf8))
    }

    func testLabelsParse() throws {
        XCTAssertEqual(try labels().count, 592)
        XCTAssertEqual(PhotoIDCore.parseLabels("Dacelo novaeguineae (Laughing Kookaburra)\nbackground\n"), [
            PhotoLabel(scientificName: "Dacelo novaeguineae", commonName: "Laughing Kookaburra"),
            PhotoLabel(scientificName: "background", commonName: ""),
        ])
    }

    func testEveryModelClassIsADifferentFieldGuideSpecies() throws {
        let labels = try labels()
        let codes = PhotoIDCore.mapLabels(labels, to: catalog.species(in: .australia))
        XCTAssertEqual(Set(codes.compactMap { $0 }).count, 592)
        XCTAssertFalse(codes.contains(nil))
        func code(_ sci: String) -> String? { labels.firstIndex { $0.scientificName == sci }.flatMap { codes[$0] } }
        XCTAssertEqual(code("Dacelo novaeguineae"), "laukoo1")
        XCTAssertEqual(code("Sericornis frontalis"), "wbrsw1")
        XCTAssertEqual(code("Amytornis dorotheae"), "cargra1")
    }

    func testLabelsMatchRenamedSpeciesAndLatinGenderEndings() {
        let old = PhotoIDCore.parseLabels("Threskiornis moluccus (Australian Ibis)\nTurdus migratorius (American Robin)\nbackground\n")
        XCTAssertEqual(PhotoIDCore.mapLabels(old, to: catalog.species(in: .australia)), ["auwhib1", nil, nil])
        XCTAssertEqual(PhotoIDCore.latinStem("Threskiornis moluccus"), PhotoIDCore.latinStem("Threskiornis molucca"))
    }

    func testSuggestionsAreFieldGuideBirdsOnlyAndFlagUncertainty() {
        let codes: [String?] = [nil, "laukoo1", "galah", nil, "laukoo1"]
        let sure = PhotoIDCore.suggestions([0.01, 0.8, 0.06, 0.1, 0.03], codes: codes)
        XCTAssertEqual(sure.suggestions.map(\.code), ["laukoo1", "galah"])
        XCTAssertFalse(sure.unsure)
        let foreign = PhotoIDCore.suggestions([0.9, 0.04, 0.06, 0, 0], codes: codes)
        XCTAssertEqual(foreign.suggestions.map(\.code), ["galah"])
        XCTAssertTrue(foreign.unsure)
        let unsure = PhotoIDCore.suggestions([0, 0.45, 0.3, 0, 0.1], codes: codes)
        XCTAssertEqual(unsure.suggestions.map(\.code), ["laukoo1", "galah"])
        XCTAssertTrue(unsure.unsure, "best guess under 50%")
        XCTAssertFalse(PhotoIDCore.suggestions([0, 0.5, 0.3, 0, 0], codes: codes).unsure)
        XCTAssertEqual(PhotoIDCore.dequantize([0, 128]), [0, 0.5])
    }

    func testSuggestionsAreWeighedByHowLikelyEachBirdIsAtThePlace() {
        let codes: [String?] = ["here", "rarelyhere", "neverhere", "notcovered", nil]
        let chances = ["here": 0.9, "rarelyhere": 0.1, "neverhere": 0.0]
        // A bird that is never there keeps a little (2%); one the place model doesn't cover counts as a coin toss.
        let even = PhotoIDCore.weighByPlace([0.2, 0.2, 0.2, 0.2, 0.2], codes: codes, chances: chances)
        for (got, weight) in zip(even, [0.9, 0.1, 0.02, 0.5, 0.5]) { XCTAssertEqual(got, weight / 2.02, accuracy: 1e-9) }
        // A look-alike that lives elsewhere gives way to the local bird.
        let result = PhotoIDCore.suggestions(PhotoIDCore.weighByPlace([0.4, 0, 0.45, 0, 0], codes: codes, chances: chances), codes: codes)
        XCTAssertEqual(result.suggestions.map(\.code), ["here"])
        XCTAssertFalse(result.unsure)
        XCTAssertEqual(PhotoIDCore.weighByPlace([0, 0], codes: ["here", nil], chances: chances), [0, 0])
    }

    /// The place model on its own: a cassowary is a bird of the far north, a
    /// kookaburra of the east, and a Channel-billed Cuckoo a summer visitor.
    func testPlaceModelKnowsWhereAndWhenBirdsAre() async throws {
        try XCTSkipUnless(PlaceModel.isAvailable, "BirdNET place model not bundled (run scripts/birdnet/fetch-model.sh)")
        let model = try PlaceModel(species: catalog.species(in: .australia))
        var parts = DateComponents(year: 2026, month: 12, day: 15)
        let summer = try XCTUnwrap(Calendar(identifier: .gregorian).date(from: parts))
        parts.month = 7
        let winter = try XCTUnwrap(Calendar(identifier: .gregorian).date(from: parts))
        let cairns = try await model.chances(latitude: -16.92, longitude: 145.77, date: summer)
        let hobart = try await model.chances(latitude: -42.88, longitude: 147.33, date: summer)
        let sydney = try await model.chances(latitude: -33.87, longitude: 151.21, date: summer)
        let sydneyInWinter = try await model.chances(latitude: -33.87, longitude: 151.21, date: winter)
        let alice = try await model.chances(latitude: -23.7, longitude: 133.88, date: summer)
        XCTAssertEqual(sydney.count, 579)
        XCTAssertGreaterThan(try XCTUnwrap(cairns["soucas1"]), 0.2)
        XCTAssertLessThan(try XCTUnwrap(hobart["soucas1"]), 0.02)
        XCTAssertGreaterThan(try XCTUnwrap(sydney["laukoo1"]), 0.5)
        XCTAssertLessThan(try XCTUnwrap(alice["laukoo1"]), 0.1)
        let cuckoo = try XCTUnwrap(catalog.species(in: .australia).first { $0.commonName == "Channel-billed Cuckoo" }).ebirdCode
        let inSummer = try XCTUnwrap(sydney[cuckoo]), inWinter = try XCTUnwrap(sydneyInWinter[cuckoo])
        XCTAssertGreaterThan(inSummer, 5 * inWinter)
    }

    /// The real model on a kookaburra photo (the Python LiteRT reference gives 0.90).
    func testIdentifiesAKookaburraPhoto() async throws {
        try XCTSkipUnless(PhotoIdentifier.isAvailable, "photo model not bundled")
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "kookaburra", withExtension: "jpg"))
        let image = try XCTUnwrap(UIImage(contentsOfFile: url.path))
        let identifier = try PhotoIdentifier(species: catalog.species(in: .australia))
        let result = try await identifier.identify(image)
        XCTAssertEqual(result.suggestions.first?.code, "laukoo1")
        XCTAssertGreaterThan(result.suggestions.first?.confidence ?? 0, 0.8)
        XCTAssertFalse(result.unsure)
        XCTAssertEqual(PhotoIdentifier.pixels(of: image)?.count, 224 * 224 * 3)
        // In Alice Springs, where there are no kookaburras, the same photo is a less sure thing.
        let inTheDesert = try await identifier.identify(image, chances: ["laukoo1": 0.008])
        XCTAssertLessThan(inTheDesert.suggestions.first { $0.code == "laukoo1" }?.confidence ?? 0, result.suggestions[0].confidence)
    }
}
