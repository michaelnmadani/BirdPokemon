import Foundation
import CoreLocation

/// Recent bird sightings near a point from iNaturalist: research-grade
/// observations from the last 30 days. No account or key is needed. The last
/// result is cached so the Nearby tab still has something offline.
/// Mirrors `web/src/js/inat.js` and `inat-core.js`.
enum INatClient {
    struct Observation: Decodable {
        struct Taxon: Decodable {
            let id: Int?
            let name: String?
            let preferred_common_name: String?
            let rank_level: Double?
            let ancestor_ids: [Int]?
        }
        struct Point: Decodable { let coordinates: [Double]? }

        let taxon: Taxon?
        let observed_on: String?
        let place_guess: String?
        let location: String?
        let geojson: Point?

        var coordinate: (lat: Double, lng: Double)? {
            if let point = geojson?.coordinates, point.count == 2 { return (point[1], point[0]) }
            let parts = (location ?? "").split(separator: ",").compactMap { Double($0) }
            return parts.count == 2 ? (parts[0], parts[1]) : nil
        }
    }

    struct Page: Decodable {
        let total_results: Int?
        let results: [Failable<Observation>]
    }

    struct Result {
        let reports: [NearbyReport]
        let fetchedAt: Date
        let cached: Bool
    }

    enum INatError: LocalizedError {
        case badStatus(Int)
        case offline

        var errorDescription: String? {
            switch self {
            case .badStatus(let code): return "iNaturalist returned an error (\(code))."
            case .offline: return "Couldn't reach iNaturalist — you may be offline."
            }
        }
    }

    private struct Cache: Codable {
        let latitude: Double
        let longitude: Double
        let fetchedAt: Date
        let reports: [NearbyReport]
    }

    private static let cacheKey = "inatNearbyCache"
    private static let perPage = 200 // the API's maximum
    private static let maxPages = 2

    /// Birds outside the field guide get a code of their own ("inat-<id>").
    /// Identifications coarser than species (a genus, "ducks") are left out.
    static func reports(_ observations: [Observation], taxonToCode: [String: String], species: [String: Species]) -> [NearbyReport] {
        observations.compactMap { observation in
            guard let taxon = observation.taxon, let id = taxon.id, let day = observation.observed_on else { return nil }
            if let level = taxon.rank_level, level > 10 { return nil }
            let code = ([id] + (taxon.ancestor_ids ?? []).reversed()).lazy.compactMap { taxonToCode[String($0)] }.first
            let known = code.flatMap { species[$0] }
            let point = observation.coordinate
            return NearbyReport(
                speciesCode: code ?? "inat-\(id)",
                comName: known?.commonName ?? taxon.preferred_common_name ?? taxon.name ?? "Unknown bird",
                sciName: known?.scientificName ?? taxon.name ?? "",
                locName: observation.place_guess, obsDt: day, howMany: nil,
                lat: point?.lat, lng: point?.lng, source: .inat
            )
        }
    }

    static func recentNearby(latitude: Double, longitude: Double, km: Double, days: Int = 30,
                             taxonToCode: [String: String], species: [String: Species],
                             session: URLSession = .shared, defaults: UserDefaults = .standard) async throws -> Result {
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US_POSIX")
        day.dateFormat = "yyyy-MM-dd"
        var components = URLComponents(string: "https://api.inaturalist.org/v1/observations")!
        let query = [
            // Rounded to ~1 km: plenty for a 5 km search, and less precise than your actual spot.
            URLQueryItem(name: "lat", value: String(format: "%.2f", latitude)),
            URLQueryItem(name: "lng", value: String(format: "%.2f", longitude)),
            // +1 km covers the rounding; NearbySummary keeps only reports within `km` of you.
            URLQueryItem(name: "radius", value: String(Int(km) + 1)),
            URLQueryItem(name: "iconic_taxa", value: "Aves"),
            URLQueryItem(name: "quality_grade", value: "research"),
            URLQueryItem(name: "d1", value: day.string(from: Date(timeIntervalSinceNow: -Double(days) * 86_400))),
            URLQueryItem(name: "order_by", value: "observed_on"),
            URLQueryItem(name: "order", value: "desc"),
            URLQueryItem(name: "per_page", value: String(perPage)),
        ]
        do {
            var observations: [Observation] = []
            for page in 1...maxPages {
                components.queryItems = query + [URLQueryItem(name: "page", value: String(page))]
                let (data, response) = try await session.data(from: components.url!)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard (200..<300).contains(status) else { throw INatError.badStatus(status) }
                let result = try JSONDecoder().decode(Page.self, from: data)
                observations += result.results.compactMap(\.value)
                if page * perPage >= (result.total_results ?? 0) || result.results.isEmpty { break }
            }
            let found = reports(observations, taxonToCode: taxonToCode, species: species)
            let now = Date()
            defaults.set(try? JSONEncoder().encode(Cache(latitude: latitude, longitude: longitude, fetchedAt: now, reports: found)), forKey: cacheKey)
            return Result(reports: found, fetchedAt: now, cached: false)
        } catch {
            if let data = defaults.data(forKey: cacheKey), let cache = try? JSONDecoder().decode(Cache.self, from: data),
               abs(cache.latitude - latitude) < 0.02, abs(cache.longitude - longitude) < 0.02 {
                return Result(reports: cache.reports, fetchedAt: cache.fetchedAt, cached: true)
            }
            throw error as? INatError ?? INatError.offline
        }
    }
}
