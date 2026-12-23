import Foundation

/// How often a species is recorded in Australia (`rarity_AU.json`).
enum Rarity: Int, CaseIterable, Identifiable {
    case common = 1, uncommon, rare, veryRare

    var id: Int { rawValue }

    var label: String {
        switch self {
        case .common: return "Common"
        case .uncommon: return "Uncommon"
        case .rare: return "Rare"
        case .veryRare: return "Very rare"
        }
    }

    var note: String {
        switch self {
        case .common: return "Seen often across Australia"
        case .uncommon: return "Takes some looking"
        case .rare: return "A good find"
        case .veryRare: return "A special find"
        }
    }
}

struct Milestone: Identifiable, Hashable {
    let count: Int
    let name: String
    var id: String { name }

    /// Each badge is an egg of its own; the colours get richer further along.
    var eggColors: [BirdColor] {
        switch name {
        case "First find": return [.white, .brown]
        case "Getting started": return [.blue, .black]
        case "Backyard birder": return [.green, .yellow]
        case "Keen spotter": return [.orange, .red]
        case "Field regular": return [.pink, .purple]
        case "Century": return [.yellow, .brown]
        case "Seasoned birder": return [.purple, .yellow]
        case "Twitcher": return [.red, .yellow]
        case "Expert": return [.blue, .yellow]
        case "Master birder": return [.black, .yellow]
        default: return [.yellow, .pink]
        }
    }
}

struct GroupProgress: Identifiable {
    let group: SpeciesGroup
    let have: Int
    var id: String { group.id }
    var total: Int { group.species.count }
    var isComplete: Bool { have == total }
}

/// Collecting rewards: milestones, completed groups and the bird of the day.
/// Mirrors `web/src/js/rewards.js`.
enum Rewards {
    static let milestones = [
        Milestone(count: 1, name: "First find"),
        Milestone(count: 5, name: "Getting started"),
        Milestone(count: 10, name: "Backyard birder"),
        Milestone(count: 25, name: "Keen spotter"),
        Milestone(count: 50, name: "Field regular"),
        Milestone(count: 100, name: "Century"),
        Milestone(count: 150, name: "Seasoned birder"),
        Milestone(count: 200, name: "Twitcher"),
        Milestone(count: 300, name: "Expert"),
        Milestone(count: 400, name: "Master birder"),
    ]

    /// Milestones for a region of `total` species; the last one is the whole list.
    static func milestones(total: Int) -> [Milestone] {
        milestones.filter { $0.count < total } + [Milestone(count: total, name: "Complete collection")]
    }

    static func next(have: Int, total: Int) -> Milestone? {
        milestones(total: total).first { $0.count > have }
    }

    /// How far along the stretch from the last milestone reached to the next, 0…1.
    static func share(have: Int, total: Int) -> Double {
        guard let next = next(have: have, total: total) else { return 1 }
        let from = milestones(total: total).last { $0.count <= have }?.count ?? 0
        return Double(have - from) / Double(next.count - from)
    }

    /// The milestone reached by going from `before` to `after` species, if any.
    static func unlocked(from before: Int, to after: Int, total: Int) -> Milestone? {
        milestones(total: total).last { $0.count > before && $0.count <= after }
    }

    /// Curated groups with their progress, nearest to finished first.
    static func groupProgress(_ groups: [SpeciesGroup], isCollected: (Species) -> Bool) -> [GroupProgress] {
        let all = groups.filter { $0.kind == .group }.map { GroupProgress(group: $0, have: $0.species.filter(isCollected).count) }
        func share(_ g: GroupProgress) -> Double { Double(g.have) / Double(max(g.total, 1)) }
        // Ties keep their usual order.
        return all.enumerated()
            .sorted { share($0.element) != share($1.element) ? share($0.element) > share($1.element) : $0.offset < $1.offset }
            .map(\.element)
    }

    /// Days since 1 Jan 1970 in local time, so the pick changes at local midnight.
    static func dayNumber(_ date: Date = Date(), timeZone: TimeZone = .current) -> Int {
        let local = date.timeIntervalSince1970 + Double(timeZone.secondsFromGMT(for: date))
        return Int((local / 86_400).rounded(.down))
    }

    /// A bird to look for today: one you haven't collected, the same all day.
    /// Prefers common birds, then uncommon, so it's findable. Each list is
    /// walked from today's starting point to the first bird not yet collected,
    /// so collecting other birds doesn't change today's pick.
    static func birdOfTheDay(_ species: [Species], isCollected: (Species) -> Bool, rarity: [String: Rarity], day: Int) -> Species? {
        let pools = [Rarity.common, .uncommon].map { tier in species.filter { rarity[$0.ebirdCode] == tier } } + [species]
        for pool in pools {
            for i in pool.indices {
                let bird = pool[(day + i) % pool.count]
                if !isCollected(bird) { return bird }
            }
        }
        return nil
    }

    static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    /// "Jun to Aug" for the busiest run of months (shares of the peak month,
    /// 0–100), wrapping over the new year; nil when the bird is around all year.
    static func bestMonths(_ shares: [Int]) -> String? {
        guard shares.count == 12, let least = shares.min(), least < 50 else { return nil }
        let busy = shares.map { $0 >= 70 }
        var best = (start: 0, length: 0)
        for start in 0..<12 where busy[start] && !busy[(start + 11) % 12] {
            var length = 0
            while length < 12, busy[(start + length) % 12] { length += 1 }
            if length > best.length { best = (start, length) }
        }
        guard best.length > 0 else { return nil }
        let first = months[best.start]
        return best.length == 1 ? first : "\(first) to \(months[(best.start + best.length - 1) % 12])"
    }
}

/// When and where a species is recorded, and what it's mistaken for (`facts_AU.json`).
struct SpeciesFacts: Decodable {
    var similar: [String]?
    /// Sightings per month as a share of the busiest month, 0–100.
    var months: [Int]?
    var zones: [String]?
    var n: Int?

    private static let zoneNames = [
        "north": "the tropical north", "east": "the east coast", "southeast": "the south-east", "tasmania": "Tasmania",
        "south": "southern South Australia", "inland": "the inland", "west": "the west",
    ]

    /// "the east coast, the inland and Tasmania"
    var places: String? {
        let names = (zones ?? []).compactMap { Self.zoneNames[$0] }
        guard let last = names.last else { return nil }
        return names.count == 1 ? last : names.dropLast().joined(separator: ", ") + " and " + last
    }

    var season: String {
        guard let months else { return "" }
        guard let best = Rewards.bestMonths(months) else { return "Seen all year round. " }
        return best.contains(" to ") ? "Seen most from \(best). " : "Seen most in \(best). "
    }
}

/// A short description from Wikipedia (`descriptions_AU.json`, CC BY-SA 4.0).
struct SpeciesDescription: Decodable {
    let text: String
    let url: String?
}

/// Headings for a list of sightings: "Today", "Yesterday", "This week" or
/// "November 2026". Mirrors `web/src/js/dates.js`.
enum DayGroups {
    struct Group: Identifiable {
        let heading: String
        var sightings: [Sighting]
        var id: String { heading }
    }

    static func heading(_ date: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
        if days <= 0 { return "Today" }
        if days == 1 { return "Yesterday" }
        if days < 7 { return "This week" }
        let parts = calendar.dateComponents([.month, .year], from: date)
        let names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
        return "\(names[(parts.month ?? 1) - 1]) \(String(parts.year ?? 0))"
    }

    /// In the order the sightings come (newest first).
    static func build(_ sightings: [Sighting], now: Date = Date(), calendar: Calendar = .current) -> [Group] {
        var groups: [Group] = []
        for sighting in sightings {
            let title = heading(sighting.capturedAt, now: now, calendar: calendar)
            if groups.last?.heading == title {
                groups[groups.count - 1].sightings.append(sighting)
            } else {
                groups.append(Group(heading: title, sightings: [sighting]))
            }
        }
        return groups
    }
}
