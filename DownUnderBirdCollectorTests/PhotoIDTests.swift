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
        XCTAssertEqual(try labels().count, 493)
        XCTAssertEqual(PhotoIDCore.parseLabels("Dacelo novaeguineae (Laughing Kookaburra)\nbackground\n"), [
            PhotoLabel(scientificName: "Dacelo novaeguineae", commonName: "Laughing Kookaburra"),
            PhotoLabel(scientificName: "background", commonName: ""),
        ])
    }

    func testEveryModelClassIsADifferentFieldGuideSpecies() throws {
        let labels = try labels()
        let codes = PhotoIDCore.mapLabels(labels, to: catalog.species(in: .australia))
        XCTAssertEqual(Set(codes.compactMap { $0 }).count, 493)
        XCTAssertFalse(codes.contains(nil))
        func code(_ sci: String) -> String? { labels.firstIndex { $0.scientificName == sci }.flatMap { codes[$0] } }
        XCTAssertEqual(code("Dacelo novaeguineae"), "laukoo1")
        XCTAssertEqual(code("Sericornis frontalis"), "wbrsw1", "the plain entry, not \"White-browed Scrubwren (AU)\"")
        XCTAssertEqual(code("Amytornis dorotheae"), "cargra1", "not \"Carpentarian Grasswren (alt)\"")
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

    /// The real model on a kookaburra photo (the Python LiteRT reference gives 0.98).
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
    }
}
