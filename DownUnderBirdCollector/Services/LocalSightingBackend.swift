import Foundation
import os

/// Keeps sightings on the device: an index in `sightings.json` plus two JPEGs
/// per sighting under `Photos/`, and `tombstones.json` for deletions the
/// account hasn't been told about yet. Lives in Application Support, which is
/// included in iCloud/iTunes device backups.
@MainActor
final class LocalSightingBackend {
    static let localUserId = "local"

    let directory: URL
    private let merged: MergedSpecies
    private var photosDirectory: URL { directory.appendingPathComponent("Photos", isDirectory: true) }
    private var indexURL: URL { directory.appendingPathComponent("sightings.json") }
    private var tombstonesURL: URL { directory.appendingPathComponent("tombstones.json") }

    private var sightings: [Sighting] = []
    private(set) var tombstones: [Tombstone] = []
    /// Ids the account may have, whether or not its answer arrived.
    private var sent: Set<String> = []
    private var onUpdate: (@MainActor (Result<[Sighting], Error>) -> Void)?
    private let fileManager = FileManager.default
    private static let log = Logger(subsystem: "DownUnderBirdCollector", category: "LocalSightingBackend")

    init(directory: URL, merged: MergedSpecies = .bundled) {
        self.directory = directory
        self.merged = merged
    }

    /// `account`: nil for this phone's own collection, else the id of a second
    /// person who signed in here, whose sightings are kept apart.
    static func defaultDirectory(account: String? = nil) throws -> URL {
        let base = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        return base.appendingPathComponent(account.map { "Sightings-\($0)" } ?? "Sightings", isDirectory: true)
    }

    func start(onUpdate: @escaping @MainActor (Result<[Sighting], Error>) -> Void) {
        self.onUpdate = onUpdate
        do {
            try fileManager.createDirectory(at: photosDirectory, withIntermediateDirectories: true)
            tombstones = (try? ISOTime.decoder().decode([Tombstone].self, from: Data(contentsOf: tombstonesURL))) ?? []
            let saved = try loadIndex()
            // Birds since merged into another field-guide entry move there. If
            // that can't be saved now, it is done again next time.
            sightings = saved.map(merged.moved)
            if sightings != saved { try? saveIndex(sightings) }
            onUpdate(.success(sightings))
        } catch {
            onUpdate(.failure(error))
        }
    }

    func stop() {
        onUpdate = nil
    }

    func add(_ draft: SightingDraft, photo: ProcessedPhoto?) async throws -> Sighting {
        let id = UUID().uuidString.lowercased() // as the web app and the account write ids
        let now = Date()
        let photoFile = photo == nil ? nil : "\(id).jpg"
        let thumbnailFile = photo == nil ? nil : "\(id)_thumb.jpg"
        if let photo, let photoFile, let thumbnailFile {
            try fileManager.createDirectory(at: photosDirectory, withIntermediateDirectories: true)
            try photo.full.write(to: photosDirectory.appendingPathComponent(photoFile), options: .atomic)
            try photo.thumbnail.write(to: photosDirectory.appendingPathComponent(thumbnailFile), options: .atomic)
        }

        let sighting = Sighting(
            id: id,
            userId: Self.localUserId,
            speciesCode: draft.species.ebirdCode,
            speciesCommonName: draft.species.commonName,
            speciesSciName: draft.species.scientificName,
            capturedAt: draft.capturedAt,
            createdAt: now,
            updatedAt: ISOTime.string(now),
            latitude: draft.coordinate?.latitude,
            longitude: draft.coordinate?.longitude,
            locationAccuracy: draft.locationAccuracy,
            locationSource: draft.locationSource,
            notes: draft.notes,
            mlTopPrediction: draft.mlTopPrediction?.speciesCode,
            mlTopConfidence: draft.mlTopPrediction?.confidence,
            userOverrode: draft.userOverrode,
            identifiedBy: draft.identifiedBy,
            localPhotoFile: photoFile,
            localThumbnailFile: thumbnailFile
        )

        do {
            try saveIndex(sightings + [sighting])
        } catch {
            removeFiles(of: sighting)
            throw error
        }
        sightings.append(sighting)
        publish()
        return sighting
    }

    func update(_ sighting: Sighting) throws {
        let list = sightings.map { $0.id == sighting.id ? sighting : $0 }
        try saveIndex(list)
        sightings = list
        publish()
    }

    /// `onlyHere`: the account keeps its copy.
    func delete(ids: Set<String>, onlyHere: Bool = false) throws {
        let gone = sightings.filter { ids.contains($0.id) }
        guard !gone.isEmpty else { return }
        // Only sightings the account may know about need their deletion passed on. One restored from a
        // backup and not yet compared with the account is among them: its upload time was forgotten.
        let deletedAt = ISOTime.string(Date())
        let marks = onlyHere ? [] : gone.filter { $0.pushedAt != nil || $0.restoredAt != nil || sent.contains($0.id) }.map { Tombstone(id: $0.id, deletedAt: deletedAt, sighting: $0) }
        if !marks.isEmpty { try saveTombstones(tombstones.filter { !ids.contains($0.id) } + marks) }
        try remove(ids)
        publish()
    }

    private func remove(_ ids: Set<String>) throws {
        let gone = sightings.filter { ids.contains($0.id) }
        let remaining = sightings.filter { !ids.contains($0.id) }
        try saveIndex(remaining)
        sightings = remaining
        gone.forEach(removeFiles)
    }

    // MARK: - Sync (see SyncService)

    /// Applies changes made on other devices. Nothing is queued for upload,
    /// except a sighting that arrives under a removed field-guide entry: it
    /// goes back under the kept one.
    func applyRemote(upserts: [Sighting], deletes: [String]) throws {
        let changed = Dictionary(upserts.map { ($0.id, merged.moved($0)) }, uniquingKeysWith: { _, last in last })
        let kept = sightings.filter { changed[$0.id] == nil }
        let list = kept + changed.values
        try saveIndex(list)
        sightings = list
        if !deletes.isEmpty { try remove(Set(deletes)) }
        publish()
    }

    /// These sightings are about to be uploaded. Deleted from now on, they
    /// have to be deleted from the account too, whether or not its answer arrives.
    func sending(_ ids: [String]) { sent.formUnion(ids) }

    /// Records that these sightings, as they were when uploaded, are on the account.
    func markPushed(_ uploaded: [Sighting]) throws {
        var list = sightings
        for was in uploaded {
            guard let i = list.firstIndex(where: { $0.id == was.id }) else { continue } // deleted meanwhile
            list[i].pushedAt = SyncCore.stamp(was) // edited meanwhile: still pending
            list[i].restoredAt = nil
        }
        try saveIndex(list)
        sightings = list
        publish()
    }

    /// Records that the account has a copy of these sightings' photos (or no longer has).
    func markPhotosCopied(_ ids: Set<String>, copied: Bool = true) throws {
        var list = sightings
        for i in list.indices where ids.contains(list[i].id) { list[i].photoCopied = copied && list[i].hasPhoto ? true : nil }
        try saveIndex(list)
        sightings = list
        publish()
    }

    /// A photo that came back from the account, for a sighting that had none here.
    func addPhoto(_ photo: ProcessedPhoto, to id: String) throws {
        guard let i = sightings.firstIndex(where: { $0.id == id }), !sightings[i].hasPhoto,
              UUID(uuidString: id) != nil else { return } // also used as a file name
        try fileManager.createDirectory(at: photosDirectory, withIntermediateDirectories: true)
        var list = sightings
        try photo.full.write(to: photosDirectory.appendingPathComponent("\(id).jpg"), options: .atomic)
        try photo.thumbnail.write(to: photosDirectory.appendingPathComponent("\(id)_thumb.jpg"), options: .atomic)
        list[i].localPhotoFile = "\(id).jpg"
        list[i].localThumbnailFile = "\(id)_thumb.jpg"
        list[i].photoElsewhere = nil
        list[i].photoCopied = true
        try saveIndex(list)
        sightings = list
        publish()
    }

    func clearTombstones(_ ids: Set<String>) throws {
        try saveTombstones(tombstones.filter { !ids.contains($0.id) })
    }

    /// Gives sightings new ids (old id to new). One that's already here under
    /// its new id only leaves its photo, if that's missing.
    func changeIds(_ ids: [String: String]) throws {
        guard !ids.isEmpty else { return }
        let old = sightings.filter { ids[$0.id] != nil }
        var list = sightings.filter { ids[$0.id] == nil }
        for was in old {
            guard let id = ids[was.id] else { continue }
            let here = list.firstIndex { $0.id == id }
            var next = here.map { list[$0] } ?? was
            if here == nil {
                next.id = id
                next.pushedAt = nil
                next.restoredAt = was.restoredAt ?? ISOTime.string(Date())
                next.photoCopied = nil
                next.localPhotoFile = nil
                next.localThumbnailFile = nil
            }
            if !next.hasPhoto, let photo = was.localPhotoFile {
                next.localPhotoFile = try copyPhoto(photo, as: "\(id).jpg")
                next.localThumbnailFile = try was.localThumbnailFile.map { try copyPhoto($0, as: "\(id)_thumb.jpg") }
                next.photoElsewhere = nil
                next.photoCopied = nil
            }
            if let here { list[here] = next } else { list.append(next) }
        }
        try saveIndex(list)
        sightings = list
        old.forEach(removeFiles)
        publish()
    }

    private func copyPhoto(_ name: String, as copy: String) throws -> String {
        try Data(contentsOf: photosDirectory.appendingPathComponent(name))
            .write(to: photosDirectory.appendingPathComponent(copy), options: .atomic)
        return copy
    }

    /// The account's copy is gone: everything here is new to it again.
    func forgetAccount() throws {
        let list = sightings.map { sighting -> Sighting in
            var next = sighting
            next.pushedAt = nil
            next.photoCopied = nil
            return next
        }
        try saveIndex(list)
        sightings = list
        sent = []
        try saveTombstones([])
        publish()
    }

    // MARK: - Backup

    /// Adds the sightings from a backup that aren't here already (matched by
    /// id), so restoring twice, or onto a phone with newer sightings, is safe.
    /// Sightings that came from the account without their photos get them back.
    func restore(_ entries: [BackupFile.Entry]) throws -> (added: Int, photos: Int, skipped: Int) {
        try fileManager.createDirectory(at: photosDirectory, withIntermediateDirectories: true)
        var list = sightings
        var have = Set(list.map(\.id))
        var fresh: [Sighting] = []
        var photos = 0
        let restoredAt = ISOTime.string(Date())
        for entry in entries {
            if let i = list.firstIndex(where: { $0.id == entry.sighting.id }) {
                if !list[i].hasPhoto, try savePhoto(entry.photo, for: &list[i]) {
                    list[i].photoElsewhere = nil
                    photos += 1
                }
                continue
            }
            guard !have.contains(entry.sighting.id) else { continue }
            var sighting = merged.moved(entry.sighting)
            guard UUID(uuidString: sighting.id) != nil else { continue } // also used as a file name
            have.insert(sighting.id)
            // Must be uploaded again, whatever account the backup came from.
            sighting.pushedAt = nil
            // It was wanted back then, even if the account has it as deleted (see `SyncCore.merge`).
            sighting.restoredAt = restoredAt
            sighting.photoElsewhere = nil
            sighting.photoCopied = nil
            sighting.localPhotoFile = nil
            sighting.localThumbnailFile = nil
            _ = try savePhoto(entry.photo, for: &sighting)
            fresh.append(sighting)
        }
        try saveIndex(list + fresh)
        sightings = list + fresh
        let ids = Set(fresh.map(\.id))
        if tombstones.contains(where: { ids.contains($0.id) }) { try clearTombstones(ids) } // no longer to be deleted from the account
        publish()
        return (fresh.count, photos, entries.count - fresh.count - photos)
    }

    /// Writes a backup's photo, if it has one.
    private func savePhoto(_ photo: BackupFile.Photo?, for sighting: inout Sighting) throws -> Bool {
        guard let photo, let full = BackupFile.image(fromDataURL: photo.full), UUID(uuidString: sighting.id) != nil else { return false }
        let name = "\(sighting.id).jpg"
        try full.write(to: photosDirectory.appendingPathComponent(name), options: .atomic)
        sighting.localPhotoFile = name
        if let thumb = photo.thumb.flatMap(BackupFile.image(fromDataURL:)) {
            let thumbName = "\(sighting.id)_thumb.jpg"
            try thumb.write(to: photosDirectory.appendingPathComponent(thumbName), options: .atomic)
            sighting.localThumbnailFile = thumbName
        }
        return true
    }

    func photoURL(for sighting: Sighting) -> URL? {
        sighting.localPhotoFile.map { photosDirectory.appendingPathComponent($0) }
    }

    func thumbnailURL(for sighting: Sighting) -> URL? {
        (sighting.localThumbnailFile ?? sighting.localPhotoFile).map { photosDirectory.appendingPathComponent($0) }
    }

    // MARK: - Persistence

    private func loadIndex() throws -> [Sighting] {
        guard fileManager.fileExists(atPath: indexURL.path) else { return [] }
        let data = try Data(contentsOf: indexURL)
        do {
            return try ISOTime.decoder().decode([Sighting].self, from: data)
        } catch {
            // Never overwrite a file we couldn't read: set it aside and start fresh.
            let stamp = Int(Date().timeIntervalSince1970)
            let backup = directory.appendingPathComponent("sightings.unreadable-\(stamp).json")
            try? fileManager.moveItem(at: indexURL, to: backup)
            Self.log.error("Unreadable sightings index moved to \(backup.lastPathComponent, privacy: .public): \(error.localizedDescription, privacy: .public)")
            throw LocalStoreError.unreadableIndex(backupName: backup.lastPathComponent)
        }
    }

    private func saveIndex(_ list: [Sighting]) throws {
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        try ISOTime.encoder().encode(list).write(to: indexURL, options: .atomic)
    }

    private func saveTombstones(_ list: [Tombstone]) throws {
        try ISOTime.encoder().encode(list).write(to: tombstonesURL, options: .atomic)
        tombstones = list
    }

    private func removeFiles(of sighting: Sighting) {
        for name in [sighting.localPhotoFile, sighting.localThumbnailFile].compactMap({ $0 }) {
            try? fileManager.removeItem(at: photosDirectory.appendingPathComponent(name))
        }
    }

    private func publish() {
        onUpdate?(.success(sightings))
    }

    enum LocalStoreError: LocalizedError {
        case unreadableIndex(backupName: String)

        var errorDescription: String? {
            switch self {
            case .unreadableIndex(let name):
                return "Your saved sightings couldn't be read. The old file was kept as \(name)."
            }
        }
    }
}
