import Foundation

/// One file with every sighting: photos, places and notes. The same format as
/// the web app's backups, so either app can restore the other's.
/// Mirrors `exportBackup` / `importBackup` in `web/src/js/store.js`.
enum BackupFile {
    static let kind = "backup"

    struct Photo: Codable {
        var full: String
        var thumb: String?
    }

    struct Entry: Codable {
        var sighting: Sighting
        var photo: Photo?

        private enum ExtraKeys: String, CodingKey { case hasPhoto, photo }

        init(sighting: Sighting, photo: Photo?) {
            self.sighting = sighting
            self.photo = photo
        }

        init(from decoder: Decoder) throws {
            sighting = try Sighting(from: decoder)
            let extra = try decoder.container(keyedBy: ExtraKeys.self)
            photo = try? extra.decode(Photo.self, forKey: .photo)
        }

        func encode(to encoder: Encoder) throws {
            try sighting.encode(to: encoder)
            var c = encoder.container(keyedBy: ExtraKeys.self)
            try c.encode(photo != nil, forKey: .hasPhoto)
            try c.encode(photo, forKey: .photo)
        }
    }

    private struct Contents: Decodable {
        let kind: String
        let sightings: [Failable<Entry>]
    }

    enum BackupError: LocalizedError {
        case notABackup
        var errorDescription: String? { "That file isn't a bird collection backup." }
    }

    /// Written one sighting at a time, so a big collection of photos never has
    /// to fit in memory at once.
    static func write(_ sightings: [Sighting], to url: URL, exportedAt: Date = Date(), photo: (Sighting) -> Photo?) throws {
        FileManager.default.createFile(atPath: url.path, contents: nil)
        let file = try FileHandle(forWritingTo: url)
        defer { try? file.close() }
        let head = #"{"app":"down-under-bird-collector","kind":"\#(kind)","version":1,"exportedAt":"\#(ISOTime.string(exportedAt))","sightings":["#
        try file.write(contentsOf: Data(head.utf8))
        let encoder = ISOTime.encoder()
        for (i, sighting) in sightings.enumerated() {
            var plain = sighting
            plain.localPhotoFile = nil // names on this phone mean nothing elsewhere
            plain.localThumbnailFile = nil
            if i > 0 { try file.write(contentsOf: Data(",".utf8)) }
            try file.write(contentsOf: try encoder.encode(Entry(sighting: plain, photo: photo(sighting))))
        }
        try file.write(contentsOf: Data("]}".utf8))
    }

    static func entries(from data: Data) throws -> [Entry] {
        guard let file = try? ISOTime.decoder().decode(Contents.self, from: data), file.kind == kind else {
            throw BackupError.notABackup
        }
        return file.sightings.compactMap(\.value)
    }

    static func dataURL(_ jpeg: Data) -> String {
        "data:image/jpeg;base64," + jpeg.base64EncodedString()
    }

    /// The bytes of a "data:image/…;base64,…" picture.
    static func image(fromDataURL text: String) -> Data? {
        guard text.hasPrefix("data:image/"), let comma = text.firstIndex(of: ",") else { return nil }
        return Data(base64Encoded: String(text[text.index(after: comma)...]), options: .ignoreUnknownCharacters)
    }
}
