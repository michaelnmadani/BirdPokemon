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
    var isMember = true
    var isOffline = false
    var refusesTokens = false
    private var clock = 0

    /// Saves a row the way the database does, stamping when it changed.
    func put(_ row: SightingRow) {
        clock += 1
        var row = row
        row.updated_at = ISOTime.string(Date(timeIntervalSince1970: 1_800_000_000 + Double(clock) * 60))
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
            for row in try JSONDecoder().decode([SightingRow].self, from: request.httpBody ?? Data()) { put(row) }
            return reply(201)
        case "/rest/v1/bird_sightings":
            let query = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems ?? []
            let since = query.first { $0.name == "updated_at" }?.value?.replacingOccurrences(of: "gt.", with: "") ?? ""
            // The app never uploads the server's own columns, so they are added here.
            let answer = try rows.filter { ($0.updated_at ?? "") > since }.map { row -> [String: Any] in
                var fields = try JSONSerialization.jsonObject(with: JSONEncoder().encode(row)) as? [String: Any] ?? [:]
                fields["updated_at"] = row.updated_at
                fields["user_id"] = "u1"
                return fields
            }
            return reply(200, try JSONSerialization.data(withJSONObject: answer))
        default:
            return reply(204)
        }
    }
}
