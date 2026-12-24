import XCTest
import CoreLocation
@testable import DownUnderBirdCollector

final class NearbySummaryTests: XCTestCase {
    private let sydney = CLLocationCoordinate2D(latitude: -33.8688, longitude: 151.2093)

    private func sighting(_ id: String, code: String, lat: Double?, lon: Double?, at seconds: TimeInterval = 0) -> Sighting {
        Sighting(id: id, userId: "local", speciesCode: code, speciesCommonName: code.capitalized, speciesSciName: "",
                 capturedAt: Date(timeIntervalSince1970: 1_790_000_000 + seconds), createdAt: Date(),
                 latitude: lat, longitude: lon, userOverrode: false)
    }

    private func report(_ code: String, lat: Double, lng: Double, date: String) -> NearbyReport {
        NearbyReport(speciesCode: code, comName: code.capitalized, sciName: "", locName: "Park",
                         obsDt: date, howMany: 1, lat: lat, lng: lng)
    }

    func testDistance() {
        let brisbane = CLLocationCoordinate2D(latitude: -27.4698, longitude: 153.0251)
        XCTAssertEqual(NearbySummary.distanceKm(sydney, brisbane), 730, accuracy: 10)
    }

    func testOnlySightingsWithinRadiusCount() {
        let list = [
            sighting("near", code: "galah", lat: -33.87, lon: 151.21),
            sighting("edge", code: "galah", lat: -33.9118, lon: 151.2093),   // ~4.8 km
            sighting("far", code: "emu1", lat: -33.95, lon: 151.2093),       // ~9 km
            sighting("nowhere", code: "emu1", lat: nil, lon: nil),
        ]
        XCTAssertEqual(NearbySummary.sightings(list, within: 5, of: sydney).map(\.id), ["near", "edge"])
    }

    func testEntriesMergeSightingsAndReports() {
        let galah = TestFixtures.species(code: "galah", name: "Galah")
        let entries = NearbySummary.entries(
            center: sydney,
            mine: [sighting("a", code: "galah", lat: -33.87, lon: 151.21)],
            reports: [
                report("galah", lat: -33.87, lng: 151.2, date: "2027-01-10 08:00"),
                report("other1", lat: -33.87, lng: 151.2, date: "2027-01-12"),
                report("far1", lat: -30, lng: 150, date: "2027-01-12"),
            ],
            lookup: { $0 == "galah" ? galah : nil }
        )
        XCTAssertEqual(entries.map(\.code), ["other1", "galah"])
        XCTAssertEqual(entries.last?.mine.count, 1)
        XCTAssertEqual(entries.last?.report?.obsDt, "2027-01-10 08:00")
        XCTAssertNotNil(entries.last?.species)
        XCTAssertNil(entries.first?.species)
    }

    /// A bird outside the field guide is one entry, whoever reported it.
    func testBirdsOutsideTheGuideAreJoinedByScientificName() {
        func report(_ code: String, _ sciName: String, _ date: String) -> NearbyReport {
            NearbyReport(speciesCode: code, comName: code, sciName: sciName, locName: nil,
                         obsDt: date, howMany: nil, lat: -33.87, lng: 151.2)
        }
        let entries = NearbySummary.entries(
            center: sydney,
            mine: [],
            reports: [
                report("inat-1", "Pavo cristatus", "2027-01-11"),
                report("ebird-compea", "Pavo cristatus", "2027-01-12"),
                report("inat-2", "Gallus gallus", "2027-01-10"),
                report("inat-3", "Gallus gallus domesticus", "2027-01-09"),
            ],
            lookup: { _ in nil }
        )
        XCTAssertEqual(entries.map(\.scientificName), ["Pavo cristatus", "Gallus gallus"])
        XCTAssertEqual(entries.first?.report?.speciesCode, "ebird-compea")
    }

    func testDecodesEBirdResponse() throws {
        let json = """
        [{"speciesCode":"rainbowlor1","comName":"Rainbow Lorikeet","sciName":"Trichoglossus moluccanus",
          "locId":"L1","locName":"Hyde Park","obsDt":"2026-10-18 08:15","howMany":12,"lat":-33.873,"lng":151.211,
          "obsValid":true,"obsReviewed":false,"locationPrivate":false,"subId":"S1"},
         {"speciesCode":"auwhib1","comName":"Australian White Ibis","sciName":"Threskiornis molucca",
          "obsDt":"2026-10-19","lat":-33.866,"lng":151.216}]
        """
        let reports = try JSONDecoder().decode([NearbyReport].self, from: Data(json.utf8))
        XCTAssertEqual(reports.count, 2)
        XCTAssertEqual(reports[0].howMany, 12)
        XCTAssertNil(reports[1].howMany)
        let components = Calendar.current.dateComponents([.year, .month, .day, .hour], from: reports[0].observedAt)
        XCTAssertEqual(components.day, 18)
        XCTAssertEqual(components.hour, 8)
        XCTAssertEqual(Calendar.current.component(.day, from: reports[1].observedAt), 19)
    }

    /// The same cases as `web/tests/unit/ebird.test.js`.
    func testMatchesEBirdReportsThroughEBirdsOwnCodes() {
        let little = TestFixtures.species(code: "litwat1", name: "Little Wattlebird")
        let western = TestFixtures.species(code: "weswat1", name: "Western Wattlebird")
        let galah = TestFixtures.species(code: "galah1", name: "Galah")
        let reports = EBirdClient.guideReports(
            ["litwat1", "litwat2", "galah1"].map { report($0, lat: -33.87, lng: 151.2, date: "2026-12-01 08:00") },
            ebirdToCode: ["litwat1": "weswat1", "litwat2": "litwat1"],
            species: ["litwat1": little, "weswat1": western, "galah1": galah]
        )
        XCTAssertEqual(reports.map(\.speciesCode), ["weswat1", "litwat1", "ebird-galah1"])
        XCTAssertEqual(reports.map(\.comName), ["Western Wattlebird", "Little Wattlebird", "Galah1"])
        XCTAssertEqual(reports[0].locName, "Park")
    }

    /// The same shapes as `web/tests/unit/inat.test.js`.
    func testReadsINaturalistObservations() throws {
        let json = """
        {"total_results":5,"results":[
          {"observed_on":"2026-12-01","place_guess":"Centennial Park","geojson":{"coordinates":[151.23,-33.89]},
           "taxon":{"id":999,"name":"Eolophus roseicapilla albiceps","rank_level":5,"ancestor_ids":[1,3,18827,999]}},
          {"observed_on":"2026-12-02","location":"-33.9,151.2","taxon":{"id":5,"name":"Rara avis","preferred_common_name":"Rare Bird","rank_level":10}},
          {"observed_on":"2026-12-02","taxon":{"id":6,"name":"Anas","rank_level":20}},
          {"observed_on":null,"taxon":{"id":7,"name":"Corvus","rank_level":10}},
          "junk"]}
        """
        let page = try JSONDecoder().decode(INatClient.Page.self, from: Data(json.utf8))
        let galah = TestFixtures.species(code: "galah", name: "Galah")
        let reports = INatClient.reports(page.results.compactMap(\.value), taxonToCode: ["18827": "galah"], species: ["galah": galah])
        XCTAssertEqual(reports.map(\.speciesCode), ["galah", "inat-5"])
        XCTAssertEqual(reports.map(\.comName), ["Galah", "Rare Bird"])
        XCTAssertEqual(reports[0].lat, -33.89)
        XCTAssertEqual(reports[1].lng, 151.2)
        XCTAssertEqual(reports[0].sourceName, "iNaturalist")
    }

    func testDaysAgo() {
        let calendar = Calendar(identifier: .gregorian)
        let now = calendar.date(from: DateComponents(year: 2026, month: 10, day: 20, hour: 12))!
        XCTAssertEqual(NearbySummary.daysAgo(calendar.date(from: DateComponents(year: 2026, month: 10, day: 20, hour: 6))!, now: now, calendar: calendar), "today")
        XCTAssertEqual(NearbySummary.daysAgo(calendar.date(from: DateComponents(year: 2026, month: 10, day: 19, hour: 23))!, now: now, calendar: calendar), "yesterday")
        XCTAssertEqual(NearbySummary.daysAgo(calendar.date(from: DateComponents(year: 2026, month: 10, day: 17))!, now: now, calendar: calendar), "3 days ago")
    }
}
