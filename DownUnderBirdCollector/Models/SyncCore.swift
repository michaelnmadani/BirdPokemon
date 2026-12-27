import CryptoKit
import Foundation

/// A sighting as the account's database holds it (`bird_sightings`). A row
/// says whether the sighting has a photo; the photo itself is not in it (a
/// smaller copy is kept in the account's file storage, see `SyncCore.photoPath`).
struct SightingRow: Codable, Equatable {
    var id: String
    var user_id: String?
    var species_code: String
    var species_common_name: String
    var species_sci_name: String?
    var captured_at: String
    var created_at: String?
    var client_updated_at: String
    /// Set by the server; the next sync asks for what changed since.
    var updated_at: String?
    var latitude: Double?
    var longitude: Double?
    var location_accuracy: Double?
    var location_source: String?
    var notes: String?
    var ml_top_prediction: String?
    var ml_top_confidence: Double?
    var identified_by: String?
    var user_overrode: Bool?
    var has_photo: Bool?
    var deleted_at: String?
}

extension SightingRow {
    /// Every column we own, nulls included, so nothing on the server is left
    /// stale (and every row in a batch has the same columns, as it requires).
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(species_code, forKey: .species_code)
        try c.encode(species_common_name, forKey: .species_common_name)
        try c.encode(species_sci_name, forKey: .species_sci_name)
        try c.encode(captured_at, forKey: .captured_at)
        try c.encode(created_at ?? captured_at, forKey: .created_at)
        try c.encode(client_updated_at, forKey: .client_updated_at)
        try c.encode(latitude, forKey: .latitude)
        try c.encode(longitude, forKey: .longitude)
        try c.encode(location_accuracy, forKey: .location_accuracy)
        try c.encode(location_source, forKey: .location_source)
        try c.encode(notes, forKey: .notes)
        try c.encode(ml_top_prediction, forKey: .ml_top_prediction)
        try c.encode(ml_top_confidence, forKey: .ml_top_confidence)
        try c.encode(identified_by, forKey: .identified_by)
        try c.encode(user_overrode ?? false, forKey: .user_overrode)
        try c.encode(has_photo ?? false, forKey: .has_photo)
        try c.encode(deleted_at, forKey: .deleted_at)
    }
}

/// A deletion the account hasn't been told about yet.
struct Tombstone: Codable, Equatable {
    let id: String
    let deletedAt: String
    let sighting: Sighting
}

/// Sync rules between this phone and the account's copy of the sightings. The
/// newest edit of a sighting wins, judged by when a device last changed it.
/// Mirrors `web/src/js/sync-core.js`.
enum SyncCore {
    static let photoBucket = "bird-photos"

    /// Where the account keeps the copy of a sighting's photo.
    static func photoPath(user: String, id: String) -> String { "\(user)/\(id).jpg" }

    /// Photos on this phone with no copy in the account yet. A sighting goes up before its photo.
    static func photosToSend(_ sightings: [Sighting]) -> [Sighting] {
        sightings.filter { $0.hasPhoto && $0.photoCopied != true && $0.pushedAt != nil }
    }

    /// Sightings whose photo isn't on this phone.
    static func photosToFetch(_ sightings: [Sighting]) -> [Sighting] {
        sightings.filter { !$0.hasPhoto && $0.photoElsewhere == true }
    }

    static func stamp(_ s: Sighting) -> String {
        s.updatedAt ?? ISOTime.string(s.createdAt)
    }

    /// Sightings changed here since they were last uploaded.
    static func pending(_ sightings: [Sighting]) -> [Sighting] {
        sightings.filter { $0.pushedAt != stamp($0) }
    }

    /// Restored from a backup and not on the account yet. The account may know
    /// them as deleted, or have a newer edit, so its copy has to be read first.
    static func restored(_ sightings: [Sighting]) -> [Sighting] {
        sightings.filter { $0.restoredAt != nil }
    }

    /// The id this account uses for a sighting whose own id belongs to someone
    /// else's account (their backup was restored here). Always the same one, so
    /// restoring that backup again doesn't add everything twice.
    static func ownId(user: String, id: String) -> String {
        var bytes = Array(SHA256.hash(data: Data("\(user):\(id)".lowercased().utf8)).prefix(16))
        bytes[6] = (bytes[6] & 0x0f) | 0x80 // a UUID of version 8: made its own way
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        let hex = bytes.map { String(format: "%02x", $0) }
        return [hex[0..<4], hex[4..<6], hex[6..<8], hex[8..<10], hex[10..<16]].map { $0.joined() }.joined(separator: "-")
    }

    static func row(for s: Sighting, deletedAt: String? = nil) -> SightingRow {
        // A deleted sighting's place and notes are wiped from the account too.
        let gone = deletedAt != nil
        return SightingRow(
            id: s.id,
            species_code: s.speciesCode,
            species_common_name: s.speciesCommonName,
            species_sci_name: s.speciesSciName.isEmpty ? nil : s.speciesSciName,
            captured_at: ISOTime.string(s.capturedAt),
            created_at: ISOTime.string(s.createdAt),
            client_updated_at: deletedAt ?? stamp(s),
            latitude: gone ? nil : s.latitude,
            longitude: gone ? nil : s.longitude,
            location_accuracy: gone ? nil : s.locationAccuracy,
            location_source: gone ? nil : s.locationSource?.rawValue,
            notes: gone ? nil : s.notes.map { String(String.UnicodeScalarView($0.unicodeScalars.prefix(4000))) },
            ml_top_prediction: s.mlTopPrediction,
            ml_top_confidence: s.mlTopConfidence,
            identified_by: s.identifiedBy?.rawValue,
            user_overrode: s.userOverrode,
            has_photo: s.hasPhoto || s.photoElsewhere == true,
            deleted_at: deletedAt
        )
    }

    /// `local` is this phone's copy, if any: its photo stays. Without one, a
    /// photo that exists is on another device.
    static func sighting(from row: SightingRow, local: Sighting? = nil) -> Sighting? {
        guard let capturedAt = ISOTime.date(row.captured_at),
              let changedAt = ISOTime.normalised(row.client_updated_at) else { return nil }
        let hasLocalPhoto = local?.hasPhoto ?? false
        return Sighting(
            id: row.id.lowercased(),
            userId: row.user_id ?? local?.userId ?? "local",
            speciesCode: row.species_code,
            speciesCommonName: row.species_common_name,
            speciesSciName: row.species_sci_name ?? "",
            capturedAt: capturedAt,
            createdAt: row.created_at.flatMap(ISOTime.date) ?? capturedAt,
            updatedAt: changedAt,
            pushedAt: changedAt, // in step with the server
            latitude: row.latitude,
            longitude: row.longitude,
            locationAccuracy: row.location_accuracy,
            locationSource: row.location_source.flatMap(Sighting.LocationSource.init(rawValue:)),
            notes: row.notes,
            mlTopPrediction: row.ml_top_prediction,
            mlTopConfidence: row.ml_top_confidence,
            userOverrode: row.user_overrode ?? false,
            identifiedBy: row.identified_by.flatMap(Sighting.Identification.init(rawValue:)),
            localPhotoFile: local?.localPhotoFile,
            localThumbnailFile: local?.localThumbnailFile,
            photoElsewhere: !hasLocalPhoto && row.has_photo == true,
            photoCopied: hasLocalPhoto ? local?.photoCopied : nil
        )
    }

    /// What to change on this phone given rows from the server. A row replaces
    /// the local copy only when it is newer; a local copy that is newer
    /// (edited offline) is kept and will be uploaded.
    static func merge(local sightings: [Sighting], rows: [SightingRow]) -> (upserts: [Sighting], deletes: [String]) {
        let byId = Dictionary(sightings.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var upserts: [Sighting] = []
        var deletes: [String] = []
        for row in rows {
            let id = row.id.lowercased()
            let local = byId[id]
            guard let remoteAt = ISOTime.normalised(row.client_updated_at) else { continue }
            if let local, stamp(local) > remoteAt { continue } // this phone has the newer edit
            if row.deleted_at != nil {
                if var local, let restoredAt = local.restoredAt, restoredAt > remoteAt, let deletedAt = ISOTime.date(remoteAt) {
                    // Restored since it was deleted: it stays, and just newer than the deletion so the account takes it back.
                    local.updatedAt = ISOTime.string(deletedAt.addingTimeInterval(0.001))
                    upserts.append(local)
                } else if local != nil {
                    deletes.append(id)
                }
                continue
            }
            if let local, stamp(local) == remoteAt, local.pushedAt == remoteAt { continue } // already in step
            if let merged = sighting(from: row, local: local) { upserts.append(merged) }
        }
        return (upserts, deletes)
    }
}
