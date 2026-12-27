import XCTest
@testable import DownUnderBirdCollector

/// Importing several photos at once (`ImportViewModel`).
@MainActor
final class ImportTests: XCTestCase {
    private lazy var catalog = SpeciesCatalog(bundle: Bundle(for: SpeciesCatalog.self))

    func testAPhotoOffersItsSuggestionsAndTheBirdChosenByHand() throws {
        let kookaburra = try XCTUnwrap(catalog.species(code: "laukoo1"))
        let galah = try XCTUnwrap(catalog.species(code: "galah1"))
        let suggestions = [
            Prediction(speciesCode: "laukoo1", commonName: "Laughing Kookaburra", confidence: 0.953),
            Prediction(speciesCode: "bwkook1", commonName: "Blue-winged Kookaburra", confidence: 0.05),
        ]
        let offered = [
            ImportOption(code: "laukoo1", name: "Laughing Kookaburra", percent: 95),
            ImportOption(code: "bwkook1", name: "Blue-winged Kookaburra", percent: 5),
        ]
        XCTAssertEqual(ImportViewModel.options(suggestions: suggestions, chosen: nil), offered)
        XCTAssertEqual(ImportViewModel.options(suggestions: suggestions, chosen: kookaburra), offered)
        // A bird chosen from the field guide comes first, without a percentage.
        XCTAssertEqual(ImportViewModel.options(suggestions: suggestions, chosen: galah),
                       [ImportOption(code: "galah1", name: "Galah", percent: nil)] + offered)
        XCTAssertTrue(ImportViewModel.options(suggestions: [], chosen: nil).isEmpty)
    }

    func testTheSummarySaysWhatWasSaved() {
        XCTAssertEqual(ImportViewModel.Summary(saved: 1, newSpecies: 0, badge: nil).message, "1 sighting saved.")
        XCTAssertEqual(ImportViewModel.Summary(saved: 3, newSpecies: 2, badge: "First find").message,
                       "3 sightings saved — 2 new species! Badge earned: First find.")
    }

    func testAnEmptyImportHasNothingToSave() {
        let model = ImportViewModel()
        XCTAssertEqual([model.waiting, model.ready, model.undecided], [0, 0, 0])
        XCTAssertNil(model.saving)
    }
}
