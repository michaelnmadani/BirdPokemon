import Foundation
import CoreLocation

/// A bird the user logged. Stored as JSON on the device; the field names match
/// the web app's, so a backup from either can be restored in the other.
struct Sighting: Identifiable, Codable, Hashable {
    enum LocationSource: String, Codable {
        case device   // GPS fix taken when the sighting was saved
        case photo    // read from the photo's own metadata
        case manual   // set on the map afterwards
    }

    enum Identification: String, Codable {
        case sound    // BirdNET recognised its call
    }

    var id: String
    var userId: String

    var speciesCode: String
    var speciesCommonName: String
    var speciesSciName: String

    var capturedAt: Date
    var createdAt: Date
    /// When a device last changed this sighting (`ISOTime` text; the newest edit wins).
    var updatedAt: String? = nil
    /// The `updatedAt` the account has a copy of; nil when it was never uploaded.
    var pushedAt: String? = nil
    /// When it was restored from a backup, until the account has it (see `SyncCore.merge`).
    var restoredAt: String? = nil

    var latitude: Double?
    var longitude: Double?
    var locationAccuracy: Double?
    var locationSource: LocationSource?

    var notes: String?

    var mlTopPrediction: String?
    var mlTopConfidence: Double?
    var userOverrode: Bool
    /// How the species was identified, when it wasn't by eye or photo.
    var identifiedBy: Identification? = nil

    // The photo on this device (file names inside the store's photo folder).
    var localPhotoFile: String?
    var localThumbnailFile: String?
    /// The photo exists, but not on this device (yet).
    var photoElsewhere: Bool? = nil
    /// The account has a copy of this device's photo. Known to this device only.
    var photoCopied: Bool? = nil

    var hasPhoto: Bool { localPhotoFile != nil }

    var coordinate: CLLocationCoordinate2D? {
        guard let latitude, let longitude else { return nil }
        return CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }
}

extension Sighting {
    /// Lenient about everything but which bird and when, so one odd value from
    /// an older version or a backup never loses a sighting.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id).lowercased()
        userId = (try? c.decode(String.self, forKey: .userId)) ?? "local"
        speciesCode = try c.decode(String.self, forKey: .speciesCode)
        speciesCommonName = (try? c.decode(String.self, forKey: .speciesCommonName)) ?? speciesCode
        speciesSciName = (try? c.decode(String.self, forKey: .speciesSciName)) ?? ""
        capturedAt = try c.decode(Date.self, forKey: .capturedAt)
        createdAt = (try? c.decode(Date.self, forKey: .createdAt)) ?? capturedAt
        updatedAt = ISOTime.normalised(try? c.decode(String.self, forKey: .updatedAt))
        pushedAt = ISOTime.normalised(try? c.decode(String.self, forKey: .pushedAt))
        restoredAt = ISOTime.normalised(try? c.decode(String.self, forKey: .restoredAt))
        latitude = try? c.decode(Double.self, forKey: .latitude)
        longitude = try? c.decode(Double.self, forKey: .longitude)
        locationAccuracy = try? c.decode(Double.self, forKey: .locationAccuracy)
        locationSource = try? c.decode(LocationSource.self, forKey: .locationSource)
        notes = try? c.decode(String.self, forKey: .notes)
        mlTopPrediction = try? c.decode(String.self, forKey: .mlTopPrediction)
        mlTopConfidence = try? c.decode(Double.self, forKey: .mlTopConfidence)
        userOverrode = (try? c.decode(Bool.self, forKey: .userOverrode)) ?? false
        identifiedBy = try? c.decode(Identification.self, forKey: .identifiedBy)
        localPhotoFile = try? c.decode(String.self, forKey: .localPhotoFile)
        localThumbnailFile = try? c.decode(String.self, forKey: .localThumbnailFile)
        photoElsewhere = try? c.decode(Bool.self, forKey: .photoElsewhere)
        photoCopied = try? c.decode(Bool.self, forKey: .photoCopied)
    }
}

/// Everything needed to create a sighting; the store assigns ids and files.
struct SightingDraft {
    var species: Species
    /// nil when the bird was logged without a photo (seen or heard).
    var photo: CapturedPhoto?
    var capturedAt: Date
    var coordinate: CLLocationCoordinate2D?
    var locationAccuracy: Double?
    var locationSource: Sighting.LocationSource?
    var notes: String?
    var mlTopPrediction: Prediction?
    var identifiedBy: Sighting.Identification?

    var userOverrode: Bool {
        guard let top = mlTopPrediction else { return false }
        return top.speciesCode != species.ebirdCode
    }
}

/// A correction to a saved sighting.
struct SightingEdit {
    enum Location {
        case unchanged
        case removed
        case moved(CLLocationCoordinate2D, accuracy: Double?, source: Sighting.LocationSource)
    }

    /// nil keeps the bird as it was.
    var species: Species?
    var capturedAt: Date
    var location: Location = .unchanged
    var notes: String

    func applied(to sighting: Sighting, at now: Date = Date()) -> Sighting {
        var next = sighting
        next.updatedAt = ISOTime.string(now)
        if let species, species.ebirdCode != sighting.speciesCode {
            next.speciesCode = species.ebirdCode
            next.speciesCommonName = species.commonName
            next.speciesSciName = species.scientificName
            // Chosen by the person rather than an identifier, whatever it was before.
            next.userOverrode = true
            next.identifiedBy = nil
        }
        next.capturedAt = capturedAt
        switch location {
        case .unchanged:
            break
        case .removed:
            next.latitude = nil
            next.longitude = nil
            next.locationAccuracy = nil
            next.locationSource = nil
        case .moved(let coordinate, let accuracy, let source):
            next.latitude = coordinate.latitude
            next.longitude = coordinate.longitude
            next.locationAccuracy = accuracy
            next.locationSource = source
        }
        let trimmed = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        next.notes = trimmed.isEmpty ? nil : trimmed
        return next
    }
}
