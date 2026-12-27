import XCTest
@testable import DownUnderBirdCollector

@MainActor
final class CreditsTests: XCTestCase {
    func testCreditsLinkToTheLicence() {
        XCTAssertEqual(CreditsView.licenceURL("cc-by-nc")?.absoluteString, "https://creativecommons.org/licenses/by-nc/4.0/")
        XCTAssertEqual(CreditsView.licenceURL("cc0")?.absoluteString, "https://creativecommons.org/publicdomain/zero/1.0/")
        XCTAssertNil(CreditsView.licenceURL("all-rights"))
    }

    func testFieldGuidePictureIsTheSpeciesPhoto() throws {
        let catalog = SpeciesCatalog(bundle: Bundle(for: SpeciesCatalog.self))
        let kookaburra = try XCTUnwrap(catalog.species(code: "laukoo1"))
        XCTAssertEqual(catalog.picture(for: kookaburra), kookaburra.thumbnail)
        XCTAssertNil(catalog.picture(for: nil))
    }
}
