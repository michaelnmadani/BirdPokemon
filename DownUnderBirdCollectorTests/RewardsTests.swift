import XCTest
@testable import DownUnderBirdCollector

/// The same cases as `web/tests/unit/rewards.test.js` and `egg.test.js`, so the
/// two apps award the same badges and draw the same eggs.
final class RewardsTests: XCTestCase {
    func testMilestonesEndWithTheWholeList() {
        XCTAssertEqual(Rewards.milestones(total: 30).map(\.count), [1, 5, 10, 25, 30])
        XCTAssertEqual(Rewards.next(have: 0, total: 500)?.name, "First find")
        XCTAssertNil(Rewards.next(have: 500, total: 500))
        XCTAssertEqual(Rewards.share(have: 7, total: 500), 0.4, accuracy: 1e-9)
        XCTAssertEqual(Rewards.unlocked(from: 4, to: 5, total: 500)?.name, "Getting started")
        XCTAssertNil(Rewards.unlocked(from: 5, to: 6, total: 500))
    }

    func testBirdOfTheDayIsCommonAndStaysPut() {
        let birds = ["a", "b", "c", "d"].map { TestFixtures.species(code: $0) }
        let rarity: [String: Rarity] = ["a": .rare, "b": .common, "c": .common, "d": .uncommon]
        XCTAssertEqual(Rewards.birdOfTheDay(birds, isCollected: { _ in false }, rarity: rarity, day: 2)?.ebirdCode, "b")
        XCTAssertEqual(Rewards.birdOfTheDay(birds, isCollected: { $0.ebirdCode == "c" }, rarity: rarity, day: 2)?.ebirdCode, "b")
        XCTAssertEqual(Rewards.birdOfTheDay(birds, isCollected: { "bc".contains($0.ebirdCode) }, rarity: rarity, day: 2)?.ebirdCode, "d")
        XCTAssertNil(Rewards.birdOfTheDay(birds, isCollected: { _ in true }, rarity: rarity, day: 2))
        XCTAssertEqual(Rewards.dayNumber(ISOTime.date("2026-12-23T12:00:00.000Z")!, timeZone: TimeZone(identifier: "UTC")!), 20810)
    }

    func testBestMonthsWrapsOverNewYear() {
        XCTAssertEqual(Rewards.bestMonths([100, 90, 40, 10, 10, 10, 10, 10, 10, 40, 60, 80]), "Dec to Feb")
        XCTAssertNil(Rewards.bestMonths(Array(repeating: 80, count: 12)))
    }

    func testEggsMatchTheWebApp() {
        var random = SeededRandom("laukoo1")
        for expected in [0.8553372274618596, 0.9519395171664655, 0.9461024757474661, 0.8379144766367972] {
            XCTAssertEqual(random.next(), expected, accuracy: 1e-12)
        }
        let kookaburra = EggColors([.brown, .blue])
        XCTAssertEqual([kookaburra.shell, kookaburra.mark, kookaburra.shade, kookaburra.light], [0xd9b48c, 0x2e5fb6, 0xa88a74, 0xeeddcb])
        let white = EggColors([.white])
        XCTAssertEqual([white.shell, white.mark, white.shade, white.light], [0xf3ead9, 0x603f33, 0xbbb1ac, 0xfaf6ee])
        let unknown = EggColors([])
        XCTAssertEqual([unknown.shell, unknown.mark, unknown.shade, unknown.light], [0xf5b9d4, 0x95547a, 0xbc8ea8, 0xfbe0ec])
    }

    func testSightingsAreGroupedByDay() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let now = ISOTime.date("2026-12-23T12:00:00.000Z")!
        let sightings = ["2026-12-23T01:00:00Z", "2026-12-22T23:00:00Z", "2026-12-18T10:00:00Z", "2026-11-02T10:00:00Z", "2026-11-01T10:00:00Z"]
            .map { TestFixtures.sighting(at: ISOTime.date($0)!) }
        let groups = DayGroups.build(sightings, now: now, calendar: calendar)
        XCTAssertEqual(groups.map(\.heading), ["Today", "Yesterday", "This week", "November 2026"])
        XCTAssertEqual(groups.last?.sightings.count, 2)
    }
}
