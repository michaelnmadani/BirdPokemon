import Foundation
import UIKit

/// The user's sightings, kept in a folder on the device. Everything "caught"
/// in the app is derived from this list, so the collection updates the
/// moment a sighting is saved or deleted.
@MainActor
final class SightingStore: ObservableObject {
    @Published private(set) var sightings: [Sighting] = [] {
        didSet { rebuildIndex() }
    }
    @Published private(set) var isLoading = false
    @Published var lastError: String?

    /// eBird codes of every species with at least one sighting.
    private(set) var capturedCodes: Set<String> = []
    private var latestByCode: [String: Sighting] = [:]

    private var backend: LocalSightingBackend?

    /// Called after a change made on this phone (not one that came from the account).
    var onLocalChange: (() -> Void)?

    /// Deletions waiting to reach the account.
    var tombstones: [Tombstone] { backend?.tombstones ?? [] }

    init(backend: LocalSightingBackend? = nil) {
        attach(backend)
    }

    func attach(_ newBackend: LocalSightingBackend?) {
        backend?.stop()
        backend = newBackend
        sightings = []
        lastError = nil
        guard let newBackend else {
            isLoading = false
            return
        }
        isLoading = true
        newBackend.start { [weak self, weak newBackend] result in
            guard let self, let newBackend, newBackend === self.backend else { return }
            self.isLoading = false
            switch result {
            case .success(let list):
                self.sightings = list.sorted { $0.capturedAt > $1.capturedAt }
            case .failure(let error):
                self.lastError = error.localizedDescription
            }
        }
    }

    func isCaptured(_ species: Species) -> Bool {
        capturedCodes.contains(species.ebirdCode)
    }

    func latestSighting(of speciesCode: String) -> Sighting? {
        latestByCode[speciesCode]
    }

    func sightings(of speciesCode: String) -> [Sighting] {
        sightings.filter { $0.speciesCode == speciesCode }
    }

    @discardableResult
    func add(_ draft: SightingDraft) async throws -> Sighting {
        guard let backend else { throw StoreError.notReady }
        var processed: ProcessedPhoto?
        if let image = draft.photo?.image {
            processed = try await Task.detached(priority: .userInitiated) {
                try ImageProcessing.process(image)
            }.value
        }
        do {
            let sighting = try await backend.add(draft, photo: processed)
            onLocalChange?()
            return sighting
        } catch {
            lastError = error.localizedDescription
            throw error
        }
    }

    func update(_ id: String, _ edit: SightingEdit) throws {
        guard let backend, let current = sightings.first(where: { $0.id == id }) else { throw StoreError.notReady }
        try backend.update(edit.applied(to: current))
        onLocalChange?()
    }

    func delete(ids: [String]) async {
        do {
            try backend?.delete(ids: Set(ids))
            onLocalChange?()
        } catch {
            lastError = error.localizedDescription
        }
    }

    /// `onlyHere`: the account, if there is one, keeps its copy.
    func deleteAll(onlyHere: Bool = false) async throws {
        try backend?.delete(ids: Set(sightings.map(\.id)), onlyHere: onlyHere)
        onLocalChange?()
    }

    // MARK: - Sync

    func applyRemote(upserts: [Sighting], deletes: [String]) throws {
        try backend?.applyRemote(upserts: upserts, deletes: deletes)
    }

    func sending(_ ids: [String]) { backend?.sending(ids) }
    func markPushed(_ uploaded: [Sighting]) throws { try backend?.markPushed(uploaded) }
    func clearTombstones(_ ids: Set<String>) throws { try backend?.clearTombstones(ids) }
    func changeIds(_ ids: [String: String]) throws { try backend?.changeIds(ids) }
    func forgetAccount() throws { try backend?.forgetAccount() }
    func markPhotosCopied(_ ids: Set<String>, copied: Bool = true) throws { try backend?.markPhotosCopied(ids, copied: copied) }
    func addPhoto(_ photo: ProcessedPhoto, to id: String) throws { try backend?.addPhoto(photo, to: id) }

    // MARK: - Backup

    /// Writes every sighting, with its photo, to a file to keep somewhere safe.
    func exportBackup(to url: URL) async throws {
        let list = sightings
        var files: [String: (full: URL, thumb: URL?)] = [:]
        for sighting in list {
            if let full = photoURL(for: sighting) { files[sighting.id] = (full, thumbnailURL(for: sighting)) }
        }
        let photos = files
        try await Task.detached(priority: .userInitiated) {
            try BackupFile.write(list, to: url) { sighting in
                guard let file = photos[sighting.id], let full = try? Data(contentsOf: file.full) else { return nil }
                let thumb = file.thumb.flatMap { try? Data(contentsOf: $0) }
                return BackupFile.Photo(full: BackupFile.dataURL(full), thumb: thumb.map(BackupFile.dataURL))
            }
        }.value
    }

    func restoreBackup(from url: URL) async throws -> (added: Int, photos: Int, skipped: Int) {
        guard let backend else { throw StoreError.notReady }
        let entries = try await Task.detached(priority: .userInitiated) {
            try BackupFile.entries(from: Data(contentsOf: url, options: .mappedIfSafe))
        }.value
        let result = try backend.restore(entries)
        onLocalChange?()
        return result
    }

    func photoURL(for sighting: Sighting) -> URL? {
        backend?.photoURL(for: sighting)
    }

    func thumbnailURL(for sighting: Sighting) -> URL? {
        backend?.thumbnailURL(for: sighting)
    }

    private func rebuildIndex() {
        capturedCodes = Set(sightings.map(\.speciesCode))
        var latest: [String: Sighting] = [:]
        for sighting in sightings {
            if let existing = latest[sighting.speciesCode], existing.capturedAt >= sighting.capturedAt { continue }
            latest[sighting.speciesCode] = sighting
        }
        latestByCode = latest
    }

    enum StoreError: LocalizedError {
        case notReady

        var errorDescription: String? { "Your sightings aren't available yet. Try again in a moment." }
    }
}
