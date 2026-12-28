import XCTest
import CoreLocation
@testable import DownUnderBirdCollector

/// Sync and sign-in against a small stand-in for the server.
@MainActor
final class SyncTests: XCTestCase {
    private var directory: URL!
    private var defaults: UserDefaults!
    private var store: SightingStore!
    private var server: FakeServer!
    private var account: Account!
    private var sync: SyncService!

    override func setUp() async throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("SyncTests-\(UUID().uuidString)", isDirectory: true)
        defaults = UserDefaults(suiteName: "SyncTests")!
        defaults.removePersistentDomain(forName: "SyncTests")
        defaults.set("off", forKey: "photos.copy") // switched on by the tests about photo copies
        store = SightingStore(backend: LocalSightingBackend(directory: directory))
        let server = FakeServer()
        self.server = server
        account = Account(storage: .init(load: { nil }, save: { _ in }), transport: { try await server.answer($0) })
        sync = SyncService(account: account, store: store, defaults: defaults)
        try await account.signIn(email: " me@example.com ", password: "right")
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: directory)
    }

    private func draft(_ code: String = "laukoo1") -> SightingDraft {
        SightingDraft(species: TestFixtures.species(code: code), capturedAt: Date(timeIntervalSince1970: 1_700_000_000))
    }

    func testWrongPasswordAndOutsidersAreTurnedAway() async throws {
        let other = Account(storage: .init(load: { nil }, save: { _ in }), transport: { [server] in try await server!.answer($0) })
        do {
            try await other.signIn(email: "me@example.com", password: "wrong")
            XCTFail("signed in")
        } catch { XCTAssertEqual(error.localizedDescription, "Wrong email or password.") }
        server.isMember = false
        do {
            try await other.signIn(email: "me@example.com", password: "right")
            XCTFail("signed in")
        } catch { XCTAssertTrue(error.localizedDescription.contains("hasn't been added")) }
        XCTAssertNil(other.session)
    }

    func testUploadsOnceThenOnlyChanges() async throws {
        let saved = try await store.add(draft())
        XCTAssertEqual(sync.waiting, 1)
        await sync.now()
        XCTAssertEqual(sync.state, .idle)
        XCTAssertEqual(sync.waiting, 0)
        XCTAssertEqual(server.rows.map(\.id), [saved.id])
        XCTAssertEqual(server.uploads, 1)
        await sync.now()
        XCTAssertEqual(server.uploads, 1)

        try store.update(saved.id, SightingEdit(species: TestFixtures.species(code: "galah", name: "Galah"),
                                               capturedAt: saved.capturedAt, location: .removed, notes: " pink "))
        await sync.now()
        XCTAssertEqual(server.rows.first?.species_code, "galah")
        XCTAssertEqual(server.rows.first?.notes, "pink")
    }

    func testDeletionReachesTheServerButOnlyIfItWasUploaded() async throws {
        let unsent = try await store.add(draft())
        await store.delete(ids: [unsent.id])
        XCTAssertTrue(store.tombstones.isEmpty)

        let sent = try await store.add(draft())
        await sync.now()
        await store.delete(ids: [sent.id])
        XCTAssertEqual(store.tombstones.map(\.id), [sent.id])
        await sync.now()
        XCTAssertTrue(store.tombstones.isEmpty)
        XCTAssertNotNil(server.rows.first?.deleted_at)
        XCTAssertTrue(store.sightings.isEmpty)
    }

    /// The upload arrived but the answer didn't: deleted now, it doesn't come back.
    func testDeletionAfterALostAnswer() async throws {
        let saved = try await store.add(draft())
        server.losesAnswers = true
        await sync.now()
        server.losesAnswers = false
        XCTAssertEqual(server.rows.map(\.id), [saved.id])
        await store.delete(ids: [saved.id])
        for _ in 0..<2 { await sync.now() }
        XCTAssertTrue(store.sightings.isEmpty)
        XCTAssertNotNil(server.rows.first?.deleted_at)
        XCTAssertEqual(sync.waiting, 0)
    }

    /// Signed out, "Delete all" only empties this phone. Signing in brings the account's copy back.
    func testDeletingEverythingSignedOutLeavesTheAccountAlone() async throws {
        let saved = try await store.add(draft())
        await sync.now()
        let user = try XCTUnwrap(account.session?.userId)
        await account.signOut()
        try await store.deleteAll(onlyHere: true)
        sync.forget(user: user)
        XCTAssertTrue(store.sightings.isEmpty)
        XCTAssertTrue(store.tombstones.isEmpty)
        let since = try await store.add(draft("galah")) // so the phone isn't empty when they come back
        try await account.signIn(email: "me@example.com", password: "right")
        await sync.now()
        XCTAssertEqual(Set(store.sightings.map(\.id)), [saved.id, since.id])
        XCTAssertEqual(server.rows.compactMap(\.deleted_at), [])
    }

    /// More than a page of sightings, uploaded within the few seconds that a sync re-reads.
    func testABigUploadReachesOtherDevicesInFull() async throws {
        server.secondsBetweenRows = 0.001
        var template = TestFixtures.sighting(code: "galah", at: Date(timeIntervalSince1970: 1_700_000_000))
        template.updatedAt = "2026-01-01T00:00:00.000Z"
        for _ in 0..<1100 {
            template.id = UUID().uuidString.lowercased()
            server.put(SyncCore.row(for: template))
        }
        await sync.now()
        XCTAssertEqual(store.sightings.count, 1100)
        template.id = UUID().uuidString.lowercased()
        server.put(SyncCore.row(for: template))
        await sync.now()
        XCTAssertEqual(store.sightings.count, 1101)
    }

    func testBringsInSightingsFromElsewhereAndTheirDeletion() async throws {
        var elsewhere = TestFixtures.sighting(code: "galah", at: Date(timeIntervalSince1970: 1_700_000_000))
        elsewhere.updatedAt = "2026-01-01T00:00:00.000Z"
        server.put(SyncCore.row(for: elsewhere))
        await sync.now()
        XCTAssertEqual(store.sightings.map(\.id), [elsewhere.id])
        XCTAssertEqual(sync.waiting, 0)

        server.put(SyncCore.row(for: elsewhere, deletedAt: "2026-01-02T00:00:00.000Z"))
        await sync.now()
        XCTAssertTrue(store.sightings.isEmpty)
    }

    func testPhotoCopiesGoToTheAccountAndComeBack() async throws {
        try await sync.keepPhotos(true)
        var withPhoto = draft()
        withPhoto.photo = CapturedPhoto(image: TestFixtures.image(width: 3000, height: 2000), source: .camera)
        let saved = try await store.add(withPhoto)
        _ = try await store.add(draft("galah"))
        await sync.now()
        XCTAssertEqual(sync.state, .idle)
        // One file, in this person's folder, reduced to 1280 pixels.
        XCTAssertEqual(Array(server.photos.keys), ["u1/\(saved.id).jpg"])
        let copy = try XCTUnwrap(server.photos["u1/\(saved.id).jpg"].flatMap(UIImage.init(data:)))
        XCTAssertEqual(max(copy.size.width, copy.size.height) * copy.scale, 1280)
        XCTAssertEqual([sync.photos.total, sync.photos.copied, sync.photos.missing], [1, 1, 0])
        await sync.now()
        XCTAssertEqual(server.photoUploads, 1, "sent once")

        // Another phone on the same account gets the photo with the sighting.
        let otherDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("SyncTests-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: otherDirectory) }
        let otherDefaults = try XCTUnwrap(UserDefaults(suiteName: "SyncTests-other"))
        otherDefaults.removePersistentDomain(forName: "SyncTests-other")
        let other = SightingStore(backend: LocalSightingBackend(directory: otherDirectory))
        let otherSync = SyncService(account: account, store: other, defaults: otherDefaults)
        await otherSync.now()
        XCTAssertEqual(otherSync.state, .idle)
        let arrived = try XCTUnwrap(other.sightings.first { $0.id == saved.id })
        XCTAssertTrue(arrived.hasPhoto)
        XCTAssertNil(arrived.photoElsewhere)
        let thumbnail = try XCTUnwrap(other.thumbnailURL(for: arrived).flatMap { UIImage(contentsOfFile: $0.path) })
        XCTAssertEqual(max(thumbnail.size.width, thumbnail.size.height) * thumbnail.scale, 400)
        XCTAssertEqual(otherSync.photos.missing, 0)
        await otherSync.now()
        XCTAssertEqual(server.photoUploads, 1, "a photo that came from the account isn't sent back")

        // Deleting the sighting, on either phone, deletes the copy of its photo.
        await other.delete(ids: [saved.id])
        await otherSync.now()
        XCTAssertTrue(server.photos.isEmpty)
        await sync.now()
        XCTAssertNil(store.sightings.first { $0.id == saved.id })

        // Switching it off deletes the copies and keeps new photos on the phone.
        let second = try await store.add(withPhoto)
        await sync.now()
        XCTAssertEqual(Array(server.photos.keys), ["u1/\(second.id).jpg"])
        try await sync.keepPhotos(false)
        XCTAssertTrue(server.photos.isEmpty)
        XCTAssertEqual([sync.photos.total, sync.photos.copied], [1, 0])
        _ = try await store.add(withPhoto)
        await sync.now()
        XCTAssertTrue(server.photos.isEmpty)
        XCTAssertNotNil(store.photoURL(for: second).flatMap { UIImage(contentsOfFile: $0.path) }, "the photo itself stays on the phone")
        // Back on: every photo is copied again.
        try await sync.keepPhotos(true)
        await sync.now()
        XCTAssertEqual(server.photos.count, 2)
    }

    func testAPhotoGoesUpAfterItsSightingAndAnEditElsewhereDoesNotSendItAgain() throws {
        var waiting = TestFixtures.sighting(code: "galah", at: Date(timeIntervalSince1970: 1_700_000_000))
        waiting.localPhotoFile = "\(waiting.id).jpg"
        XCTAssertTrue(SyncCore.photosToSend([waiting]).isEmpty, "its sighting isn't in the account yet")
        waiting.pushedAt = SyncCore.stamp(waiting)
        XCTAssertEqual(SyncCore.photosToSend([waiting]).map(\.id), [waiting.id])
        var copied = waiting
        copied.photoCopied = true
        XCTAssertTrue(SyncCore.photosToSend([copied]).isEmpty)
        var elsewhere = waiting
        elsewhere.localPhotoFile = nil
        elsewhere.photoElsewhere = true
        XCTAssertEqual(SyncCore.photosToFetch([waiting, elsewhere]).map(\.id), [elsewhere.id])
        XCTAssertEqual(SyncCore.photoPath(user: "user-1", id: "sighting-1"), "user-1/sighting-1.jpg")

        var row = SyncCore.row(for: copied)
        row.client_updated_at = "2027-01-01T00:00:00.000Z"
        row.notes = "Edited elsewhere"
        XCTAssertEqual(SyncCore.sighting(from: row, local: copied)?.photoCopied, true)
        XCTAssertNil(SyncCore.sighting(from: row)?.photoCopied)
    }

    func testOfflineKeepsEverythingWaiting() async throws {
        server.isOffline = true
        try await store.add(draft())
        await sync.now()
        XCTAssertEqual(sync.state, .offline)
        XCTAssertTrue(account.isSignedIn)
        XCTAssertEqual(sync.waiting, 1)
    }

    func testRefusedRefreshEndsTheSession() async throws {
        server.refusesTokens = true
        await sync.now()
        XCTAssertNil(account.session)
        XCTAssertNotNil(account.expiredMessage)
    }

    func testBackupRestoresIntoAnotherCollection() async throws {
        let withPhoto = SightingDraft(species: TestFixtures.species(code: "galah"),
                                      photo: CapturedPhoto(image: TestFixtures.image(width: 300, height: 200), source: .camera),
                                      capturedAt: Date(timeIntervalSince1970: 1_700_000_000), notes: "said \"hello\"")
        let saved = try await store.add(withPhoto)
        try await store.add(draft())
        await sync.now()
        let file = directory.appendingPathComponent("backup.json")
        try await store.exportBackup(to: file)

        let otherFolder = directory.appendingPathComponent("other", isDirectory: true)
        let other = SightingStore(backend: LocalSightingBackend(directory: otherFolder))
        let first = try await other.restoreBackup(from: file)
        XCTAssertEqual(first.added, 2)
        let again = try await other.restoreBackup(from: file)
        XCTAssertEqual(again.added, 0)
        XCTAssertEqual(again.skipped, 2)
        let copy = try XCTUnwrap(other.sightings.first { $0.id == saved.id })
        XCTAssertEqual(copy.notes, "said \"hello\"")
        XCTAssertNil(copy.pushedAt)
        let photo = try XCTUnwrap(other.photoURL(for: copy))
        XCTAssertNotNil(UIImage(contentsOfFile: photo.path))
        XCTAssertNotNil(other.thumbnailURL(for: copy))

        try Data("{}".utf8).write(to: file)
        do {
            _ = try await other.restoreBackup(from: file)
            XCTFail("restored")
        } catch { XCTAssertEqual(error.localizedDescription, "That file isn't a bird collection backup.") }
    }

    /// The account remembers deletions. A sighting deleted and then restored
    /// comes back there too, instead of being deleted again by the next sync.
    func testRestoredSightingsStayAfterSyncing() async throws {
        let synced = try await store.add(draft())
        let waiting = try await store.add(draft("galah"))
        await sync.now()
        let file = directory.appendingPathComponent("backup.json")
        try await store.exportBackup(to: file)
        await store.delete(ids: [synced.id])
        await sync.now()
        XCTAssertNotNil(server.rows.first { $0.id == synced.id }?.deleted_at)
        await store.delete(ids: [waiting.id]) // the account hasn't heard of this one yet

        let result = try await store.restoreBackup(from: file)
        XCTAssertEqual(result.added, 2)
        for _ in 0..<3 { await sync.now() }
        XCTAssertEqual(Set(store.sightings.map(\.id)), [synced.id, waiting.id])
        XCTAssertEqual(server.rows.compactMap(\.deleted_at), [])
        XCTAssertEqual(sync.waiting, 0)
        XCTAssertTrue(SyncCore.restored(store.sightings).isEmpty)

        // Deleting it again still works.
        await store.delete(ids: [synced.id])
        await sync.now()
        XCTAssertEqual(store.sightings.map(\.id), [waiting.id])
        XCTAssertNotNil(server.rows.first { $0.id == synced.id }?.deleted_at)
    }

    /// Deleted, restored and deleted again before any sync, in an app opened since the upload: the account still hears of it.
    func testDeletingARestoredSightingAgainReachesTheAccount() async throws {
        let saved = try await store.add(draft())
        await sync.now()
        let file = directory.appendingPathComponent("backup.json")
        try await store.exportBackup(to: file)
        // Opened again, the app no longer remembers what it sent in the last run.
        let reopened = SightingStore(backend: LocalSightingBackend(directory: directory))
        let reopenedSync = SyncService(account: account, store: reopened, defaults: defaults)
        XCTAssertEqual(reopened.sightings.map(\.id), [saved.id])
        await reopened.delete(ids: [saved.id])
        let result = try await reopened.restoreBackup(from: file)
        XCTAssertEqual(result.added, 1)
        await reopened.delete(ids: [saved.id])
        await reopenedSync.now()
        XCTAssertEqual(reopenedSync.state, .idle)
        XCTAssertTrue(reopened.sightings.isEmpty)
        XCTAssertNotNil(server.rows.first { $0.id == saved.id }?.deleted_at)
        XCTAssertEqual(reopenedSync.waiting, 0)
    }

    /// On a new phone the sightings arrive from the account without photos: the backup brings those.
    func testBackupBringsMissingPhotos() async throws {
        let withPhoto = SightingDraft(species: TestFixtures.species(code: "galah"),
                                      photo: CapturedPhoto(image: TestFixtures.image(width: 300, height: 200), source: .camera),
                                      capturedAt: Date(timeIntervalSince1970: 1_700_000_000))
        let saved = try await store.add(withPhoto)
        try await store.add(draft())
        await sync.now()
        let file = directory.appendingPathComponent("backup.json")
        try await store.exportBackup(to: file)

        let newPhone = SightingStore(backend: LocalSightingBackend(directory: directory.appendingPathComponent("new", isDirectory: true)))
        let newDefaults = try XCTUnwrap(UserDefaults(suiteName: "SyncTests.new"))
        newDefaults.removePersistentDomain(forName: "SyncTests.new")
        let newSync = SyncService(account: account, store: newPhone, defaults: newDefaults)
        await newSync.now()
        XCTAssertEqual(newPhone.sightings.filter(\.hasPhoto).count, 0)
        let result = try await newPhone.restoreBackup(from: file)
        XCTAssertEqual([result.added, result.photos, result.skipped], [0, 1, 1])
        let copy = try XCTUnwrap(newPhone.sightings.first { $0.id == saved.id })
        XCTAssertNotNil(UIImage(contentsOfFile: try XCTUnwrap(newPhone.photoURL(for: copy)).path))
        XCTAssertNil(copy.photoElsewhere)
        XCTAssertEqual(newSync.waiting, 0)
    }

    /// A backup from someone else's account: the server refuses their ids, and
    /// with them everything else in the upload. They get ids of our own.
    func testBackupFromAnotherAccountGetsItsOwnCopy() async throws {
        let id = "ab0d3f1e-0000-4000-8000-00000000000a"
        XCTAssertEqual(SyncCore.ownId(user: "U1", id: id), "f81f8412-f694-83cd-8781-2449a2b8b28a", "as in the web app (sync.test.js)")
        var theirs = TestFixtures.sighting(code: "galah", at: Date(timeIntervalSince1970: 1_700_000_000))
        theirs.id = id
        theirs.updatedAt = "2026-01-01T00:00:00.000Z"
        server.othersIds = [id]
        let file = directory.appendingPathComponent("backup.json")
        let photo = try XCTUnwrap(TestFixtures.image(width: 30, height: 20).jpegData(compressionQuality: 0.8))
        try BackupFile.write([theirs], to: file) { _ in BackupFile.Photo(full: BackupFile.dataURL(photo), thumb: nil) }
        let mine = try await store.add(draft())

        for _ in 0..<2 { // restoring it again adds nothing
            _ = try await store.restoreBackup(from: file)
            await sync.now()
            XCTAssertEqual(sync.state, .idle)
            XCTAssertEqual(sync.waiting, 0)
            let expected: Set<String> = [mine.id, "f81f8412-f694-83cd-8781-2449a2b8b28a"]
            XCTAssertEqual(Set(store.sightings.map(\.id)), expected)
            XCTAssertEqual(Set(server.rows.map(\.id)), expected)
        }
        let copy = try XCTUnwrap(store.sightings.first { $0.id != mine.id })
        XCTAssertNotNil(UIImage(contentsOfFile: try XCTUnwrap(store.photoURL(for: copy)).path))

        // Someone removed from the app is told so; nothing is renamed.
        server.isMember = false
        server.othersIds = [mine.id]
        var edited = try XCTUnwrap(store.sightings.first { $0.id == mine.id })
        edited.updatedAt = ISOTime.string(Date().addingTimeInterval(60))
        try store.applyRemote(upserts: [edited], deletes: [])
        await sync.now()
        XCTAssertNotEqual(sync.state, .idle)
        XCTAssertTrue(store.sightings.contains { $0.id == mine.id })
    }

    /// A backup is old: an edit made since, on any device, is kept.
    func testRestoringNeverUndoesANewerEdit() async throws {
        var old = TestFixtures.sighting(code: "galah", at: Date(timeIntervalSince1970: 1_700_000_000))
        old.updatedAt = "2026-01-01T00:00:00.000Z"
        old.notes = "Old"
        var edited = old
        edited.updatedAt = "2026-02-01T00:00:00.000Z"
        edited.notes = "Edited on the tablet"
        server.put(SyncCore.row(for: edited))
        let file = directory.appendingPathComponent("backup.json")
        try BackupFile.write([old], to: file) { _ in nil }
        _ = try await store.restoreBackup(from: file)
        await sync.now()
        XCTAssertEqual(store.sightings.map(\.notes), ["Edited on the tablet"])
        XCTAssertEqual(server.rows.map(\.notes), ["Edited on the tablet"])
    }

    /// Sightings of a field-guide entry that was a duplicate move to the bird
    /// that was kept: from an older version of the app, the account or a backup.
    func testSightingsOfRemovedDuplicatesMove() async throws {
        let merged = MergedSpecies.bundled
        XCTAssertEqual(merged.byCode["whibros1"]?.code, "wbrsw1")
        var old = TestFixtures.sighting(code: "whibros1", at: Date(timeIntervalSince1970: 1_700_000_000))
        old.updatedAt = "2026-01-01T00:00:00.000Z"
        old.pushedAt = old.updatedAt
        old.notes = "By the dam"

        // Saved on this phone, and already on the account.
        let folder = directory.appendingPathComponent("old", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try ISOTime.encoder().encode([old]).write(to: folder.appendingPathComponent("sightings.json"))
        let opened = SightingStore(backend: LocalSightingBackend(directory: folder))
        let moved = try XCTUnwrap(opened.sightings.first)
        XCTAssertEqual(moved.speciesCode, "wbrsw1")
        XCTAssertEqual(moved.speciesCommonName, "White-browed Scrubwren")
        XCTAssertEqual(moved.notes, "By the dam")
        XCTAssertEqual(moved.updatedAt, "2026-01-01T00:00:00.001Z")
        XCTAssertEqual(SyncCore.pending(opened.sightings).count, 1)
        let saved = try ISOTime.decoder().decode([Sighting].self, from: Data(contentsOf: folder.appendingPathComponent("sightings.json")))
        XCTAssertEqual(saved.map(\.speciesCode), ["wbrsw1"])

        // Uploaded by another device that has the old field guide.
        server.put(SyncCore.row(for: old))
        await sync.now()
        XCTAssertEqual(store.sightings.map(\.speciesCode), ["wbrsw1"])
        XCTAssertEqual(server.rows.map(\.species_code), ["wbrsw1"])
        XCTAssertEqual(sync.waiting, 0)

        // In a backup.
        let other = SightingStore(backend: LocalSightingBackend(directory: directory.appendingPathComponent("restored", isDirectory: true)))
        let file = directory.appendingPathComponent("backup.json")
        try BackupFile.write([old], to: file) { _ in nil }
        let result = try await other.restoreBackup(from: file)
        XCTAssertEqual(result.added, 1)
        XCTAssertEqual(other.sightings.map(\.speciesCode), ["wbrsw1"])
    }

    func testReadsWhatTheWebAppWrites() throws {
        let json = """
        {"app":"down-under-bird-collector","kind":"backup","version":1,"exportedAt":"2026-12-01T00:00:00.000Z","sightings":[
          {"id":"0a7d5b0e-3a55-4f0e-9d0a-0f3c1c2b3a4d","speciesCode":"galah","speciesCommonName":"Galah","speciesSciName":"Eolophus roseicapilla",
           "capturedAt":"2026-11-30T22:15:00.000Z","createdAt":"2026-11-30T22:16:00.123Z","updatedAt":"2026-11-30T22:16:00.123Z",
           "latitude":null,"longitude":null,"locationAccuracy":null,"locationSource":null,"notes":null,"hasPhoto":false,"photo":null},
          {"nonsense":true}
        ]}
        """
        let entries = try BackupFile.entries(from: Data(json.utf8))
        XCTAssertEqual(entries.count, 1)
        XCTAssertEqual(entries.first?.sighting.updatedAt, "2026-11-30T22:16:00.123Z")
        XCTAssertNil(entries.first?.photo)
        XCTAssertNil(entries.first?.sighting.coordinate)
    }

    func testBackupReminder() {
        let sightings = (0..<5).map { _ in TestFixtures.sighting(at: Date(timeIntervalSince1970: 1_700_000_000)) }
        XCTAssertTrue(BackupReminder.isDue(sightings, lastBackupAt: nil, snoozedUntil: nil))
        XCTAssertFalse(BackupReminder.isDue(Array(sightings.prefix(4)), lastBackupAt: nil, snoozedUntil: nil))
        XCTAssertFalse(BackupReminder.isDue(sightings, lastBackupAt: nil, snoozedUntil: Date(timeIntervalSinceNow: 60)))
        XCTAssertFalse(BackupReminder.isDue(sightings, lastBackupAt: Date(), snoozedUntil: nil))
    }
}

@MainActor
private final class FakeServer {
    var rows: [SightingRow] = []
    var uploads = 0
    /// The private store of photo copies: "<user id>/<sighting id>.jpg" to the file. The app writes ids in lower case.
    var photos: [String: Data] = [:]
    var photoUploads = 0
    var isMember = true
    var isOffline = false
    var refusesTokens = false
    /// Sightings of another account, which the database won't let us write.
    var othersIds: Set<String> = []
    /// Uploads arrive, but the connection is gone before the answer.
    var losesAnswers = false
    var secondsBetweenRows = 60.0
    private var clock = 0

    /// Saves a row the way the database does, stamping when it changed.
    func put(_ row: SightingRow) {
        clock += 1
        var row = row
        row.updated_at = ISOTime.string(Date(timeIntervalSince1970: 1_800_000_000 + Double(clock) * secondsBetweenRows))
        rows.removeAll { $0.id == row.id }
        rows.append(row)
    }

    func answer(_ request: URLRequest) async throws -> (Data, URLResponse) {
        if isOffline { throw URLError(.notConnectedToInternet) }
        let url = request.url!
        func reply(_ status: Int, _ body: Data = Data()) -> (Data, URLResponse) {
            (body, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        XCTAssertNotNil(request.value(forHTTPHeaderField: "apikey"))
        switch url.path {
        case "/auth/v1/token":
            let sent = try JSONDecoder().decode([String: String].self, from: request.httpBody ?? Data())
            if refusesTokens { return reply(400) }
            if let password = sent["password"], password != "right" || sent["email"] != "me@example.com" { return reply(400) }
            return reply(200, Data(#"{"access_token":"a","refresh_token":"r","expires_in":3600,"user":{"id":"U1","email":"me@example.com"}}"#.utf8))
        case "/rest/v1/rpc/bird_is_member":
            return reply(200, Data("\(isMember)".utf8))
        case "/rest/v1/bird_members":
            return reply(200, Data(#"[{"is_admin":true}]"#.utf8))
        case "/rest/v1/bird_sightings" where refusesTokens:
            return reply(401)
        case "/rest/v1/bird_sightings" where request.httpMethod == "POST":
            uploads += 1
            let sent = try JSONDecoder().decode([SightingRow].self, from: request.httpBody ?? Data())
            if sent.contains(where: { othersIds.contains($0.id) }) { return reply(403) }
            sent.forEach(put)
            if losesAnswers { throw URLError(.networkConnectionLost) }
            return reply(201)
        case "/rest/v1/bird_sightings":
            let query = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems ?? []
            let since = query.first { $0.name == "updated_at" }?.value?.replacingOccurrences(of: "gt.", with: "") ?? ""
            // The app never uploads the server's own columns, so they are added here.
            let limit = query.first { $0.name == "limit" }?.value.flatMap(Int.init) ?? 1000
            let page = rows.filter { ($0.updated_at ?? "") > since }.sorted { ($0.updated_at ?? "") < ($1.updated_at ?? "") }.prefix(limit)
            let answer = try page.map { row -> [String: Any] in
                var fields = try JSONSerialization.jsonObject(with: JSONEncoder().encode(row)) as? [String: Any] ?? [:]
                fields["updated_at"] = row.updated_at
                fields["user_id"] = "u1"
                return fields
            }
            return reply(200, try JSONSerialization.data(withJSONObject: answer))
        case let path where path.hasPrefix("/storage/v1/object/"):
            let rest = String(path.dropFirst("/storage/v1/object/".count))
            if rest == "list/bird-photos" {
                let names = photos.keys.filter { $0.hasPrefix("u1/") }.map { String($0.dropFirst(3)) }.sorted()
                return reply(200, try JSONSerialization.data(withJSONObject: names.map { ["name": $0] }))
            }
            if rest == "bird-photos", request.httpMethod == "DELETE" {
                let sent = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: [String]]
                for file in sent?["prefixes"] ?? [] { photos[file] = nil }
                return reply(200, Data("[]".utf8))
            }
            if rest.hasPrefix("authenticated/bird-photos/") {
                guard let photo = photos[String(rest.dropFirst("authenticated/bird-photos/".count))] else {
                    return reply(400, Data(#"{"statusCode":"404","error":"not_found","message":"Object not found"}"#.utf8))
                }
                return reply(200, photo)
            }
            if rest.hasPrefix("bird-photos/u1/"), request.httpMethod == "POST" {
                XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "image/jpeg")
                XCTAssertEqual(request.value(forHTTPHeaderField: "x-upsert"), "true")
                photoUploads += 1
                photos[String(rest.dropFirst("bird-photos/".count))] = request.httpBody ?? Data()
                return reply(200, Data("{}".utf8))
            }
            return reply(400, Data(#"{"statusCode":"403","error":"Unauthorized","message":"new row violates row-level security policy"}"#.utf8))
        default:
            return reply(204)
        }
    }
}
