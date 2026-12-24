import Foundation
import Network

/// Keeps this phone's sightings in step with the account: pulls what changed
/// elsewhere, then uploads what changed here. Photos are never uploaded.
/// Everything works offline; changes wait and go up when there's a connection.
/// Mirrors `web/src/js/sync.js`.
@MainActor
final class SyncService: ObservableObject {
    enum State: Equatable {
        case idle, syncing, offline
        case failed(String)
    }

    @Published private(set) var state: State = .idle
    @Published private(set) var lastSyncedAt: Date?

    private let account: Account
    private let store: SightingStore
    private let defaults: UserDefaults
    private var timer: Task<Void, Never>?
    private var running: Task<Void, Never>?
    private var again = false
    /// Ids given to sightings from someone else's backup.
    private var given: Set<String> = []
    private var monitor: NWPathMonitor?

    private static let page = 500
    private static let batch = 100
    /// Re-read a little before the last change seen, in case two changes landed out of order.
    private static let overlap: TimeInterval = 5

    init(account: Account, store: SightingStore, defaults: UserDefaults = .standard) {
        self.account = account
        self.store = store
        self.defaults = defaults
    }

    /// Changes not on the account yet.
    var waiting: Int { SyncCore.pending(store.sightings).count + store.tombstones.count }

    private func cursorKey(_ user: String) -> String { "sync.cursor.\(user)" }
    private func lastKey(_ user: String) -> String { "sync.lastAt.\(user)" }

    /// Start syncing: now, after every change, and when a connection returns.
    func start() {
        guard let user = account.session?.userId else { return }
        lastSyncedAt = defaults.object(forKey: lastKey(user)) as? Date
        // An empty phone reads everything again.
        if store.sightings.isEmpty && store.tombstones.isEmpty { defaults.removeObject(forKey: cursorKey(user)) }
        store.onLocalChange = { [weak self] in self?.soon() }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in self?.soon(0.5) }
        }
        monitor.start(queue: .global(qos: .utility))
        self.monitor?.cancel()
        self.monitor = monitor
        soon(0)
    }

    func stop() {
        timer?.cancel()
        monitor?.cancel()
        monitor = nil
        store.onLocalChange = nil
        state = .idle
        lastSyncedAt = nil
    }

    /// Waits for a sync in progress to end.
    func finish() async { await running?.value }

    func forget(user: String) {
        defaults.removeObject(forKey: cursorKey(user))
        defaults.removeObject(forKey: lastKey(user))
    }

    /// Sync shortly, batching a burst of changes into one run.
    func soon(_ delay: Double = 2.5) {
        guard account.isSignedIn else { return }
        timer?.cancel()
        timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            if !Task.isCancelled { await self?.now() }
        }
    }

    /// Sync now. A request made while one is running waits for a fresh run.
    func now() async {
        if let running {
            again = true
            return await running.value
        }
        let task = Task {
            repeat {
                again = false
                await run()
            } while again
            running = nil
        }
        running = task
        await task.value
    }

    private func run() async {
        guard let user = account.session?.userId else { return }
        state = .syncing
        do {
            let compared = Set(SyncCore.restored(store.sightings).map(\.id))
            try await pull(user, everything: !compared.isEmpty)
            try await push(user, compared: compared)
            guard account.session?.userId == user else { return state = .idle }
            let now = Date()
            lastSyncedAt = now
            defaults.set(now, forKey: lastKey(user))
            state = .idle
        } catch let error as AccountError where error.isOffline {
            state = .offline
        } catch is CancellationError {
            state = .idle
        } catch {
            state = account.isSignedIn ? .failed(error.localizedDescription) : .idle
        }
    }

    /// The person signed out (or someone else signed in) while a request was
    /// away: its answer must not land in the store that is open now.
    private func check(_ user: String) throws {
        guard account.session?.userId == user else { throw CancellationError() }
    }

    /// `everything`: not only what changed since the last sync.
    private func pull(_ user: String, everything: Bool) async throws {
        var cursor = everything ? nil : defaults.string(forKey: cursorKey(user))
        while true {
            var path = "/rest/v1/bird_sightings?select=*&order=updated_at.asc&limit=\(Self.page)"
            if let since = cursor.flatMap(ISOTime.date) {
                path += "&updated_at=gt.\(ISOTime.string(since.addingTimeInterval(-Self.overlap)))"
            }
            let rows = try JSONDecoder().decode([SightingRow].self, from: try await account.api(path))
            try check(user)
            guard let last = rows.last?.updated_at else { break }
            // Something deleted here but not yet uploaded stays deleted unless the server's copy is newer.
            let gone = Dictionary(store.tombstones.map { ($0.id, $0.deletedAt) }, uniquingKeysWith: { first, _ in first })
            var revived: Set<String> = []
            let fresh = rows.filter { row in
                guard let deletedAt = gone[row.id] else { return true }
                guard let changed = ISOTime.normalised(row.client_updated_at), changed > deletedAt else { return false }
                revived.insert(row.id)
                return true
            }
            if !revived.isEmpty { try store.clearTombstones(revived) }
            let changes = SyncCore.merge(local: store.sightings, rows: fresh)
            if !changes.upserts.isEmpty || !changes.deletes.isEmpty {
                try store.applyRemote(upserts: changes.upserts, deletes: changes.deletes)
            }
            // A full page that ends where it began would loop forever; a short page is the end.
            let finished = rows.count < Self.page || last == cursor
            cursor = last
            if finished { break }
        }
        if let cursor { defaults.set(cursor, forKey: cursorKey(user)) }
    }

    /// `compared`: the restored sightings that `pull` has checked against the account. Later ones wait for the next run.
    private func push(_ user: String, compared: Set<String>) async throws {
        func upsert(_ rows: [SightingRow]) async throws {
            try check(user)
            try await account.api("/rest/v1/bird_sightings?on_conflict=id", method: "POST", body: try JSONEncoder().encode(rows),
                                  headers: ["Prefer": "resolution=merge-duplicates,return=minimal"])
            try check(user)
        }
        for batch in store.tombstones.chunked(Self.batch) {
            try await upsert(batch.map { SyncCore.row(for: $0.sighting, deletedAt: $0.deletedAt) })
            try store.clearTombstones(Set(batch.map(\.id)))
        }
        let changed = SyncCore.pending(store.sightings).filter { $0.restoredAt == nil || compared.contains($0.id) }
        for batch in changed.chunked(Self.batch) {
            do {
                try await upsert(batch.map { SyncCore.row(for: $0) })
                try store.markPushed(batch)
            } catch let error as AccountError where error.status == 403 {
                // The server refuses a whole batch if one id belongs to another account, or if this person was removed.
                guard try await account.isMember() else { throw error }
                try check(user)
                var taken: [String: String] = [:]
                for sighting in batch {
                    do {
                        try await upsert([SyncCore.row(for: sighting)])
                        try store.markPushed([sighting])
                    } catch let error as AccountError where error.status == 403 && !given.contains(sighting.id) {
                        let id = SyncCore.ownId(user: user, id: sighting.id)
                        given.insert(id)
                        taken[sighting.id] = id
                    }
                }
                try store.changeIds(taken)
                again = true // they go up under their new ids
            }
        }
    }
}

private extension Array {
    func chunked(_ size: Int) -> [[Element]] {
        stride(from: 0, to: count, by: size).map { Array(self[$0..<Swift.min($0 + size, count)]) }
    }
}
