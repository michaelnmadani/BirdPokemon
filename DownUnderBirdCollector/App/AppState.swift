import Foundation

/// A sighting just saved, shown as an egg hatching (`HatchView`).
struct HatchMoment: Identifiable {
    let id = UUID()
    let sighting: Sighting
    let species: Species
    let isNewSpecies: Bool
    let badge: Milestone?
    let have: Int
    let total: Int
}

@MainActor
final class AppState: ObservableObject {
    let sightings: SightingStore
    let account: Account
    let sync: SyncService

    @Published var selectedRegion: Region {
        didSet { defaults.set(selectedRegion.rawValue, forKey: Self.regionKey) }
    }
    @Published var hatch: HatchMoment?
    /// The person signed in has a collection of their own here, next to the
    /// phone's first. It only opens while they are signed in.
    @Published private(set) var isSecondPerson = false
    /// A species page asked for from outside its own tab ("See its page").
    @Published var openSpecies: Species?

    private let defaults: UserDefaults
    private static let regionKey = "selectedRegion"
    /// The collection on this phone belongs to the first person to sign in
    /// here; anyone else who signs in gets a separate one.
    private static let ownerKey = "account.dbOwner"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        selectedRegion = defaults.string(forKey: Self.regionKey).flatMap(Region.init(rawValue:)) ?? .australia
        sightings = SightingStore()
        account = Account()
        sync = SyncService(account: account, store: sightings, defaults: defaults)
        openCollection()
    }

    private func openCollection() {
        var separate: String?
        if let user = account.session?.userId {
            let owner = defaults.string(forKey: Self.ownerKey)
            if owner == nil { defaults.set(user, forKey: Self.ownerKey) }
            if let owner, owner != user { separate = user }
        }
        isSecondPerson = separate != nil
        do {
            sightings.attach(LocalSightingBackend(directory: try LocalSightingBackend.defaultDirectory(account: separate)))
        } catch {
            sightings.lastError = error.localizedDescription
        }
        if account.isSignedIn { sync.start() }
    }

    func signIn(email: String, password: String) async throws {
        try await account.signIn(email: email, password: password)
        openCollection()
    }

    func signOut() async {
        sync.stop()
        await account.signOut()
        openCollection()
    }

    /// The app came to the front: catch up with other devices.
    func becameActive() {
        guard account.isSignedIn else { return }
        sync.soon(0.5)
        Task { try? await account.refreshMembership() }
    }

    /// Deletes the account's copy of the collection and its access to this
    /// app, then signs out. The sightings on this phone are kept.
    func deleteAccountData() async throws {
        guard let user = account.session?.userId else { return }
        sync.stop()
        await sync.finish() // so nothing is uploaded again after the deletion
        do {
            try await sync.removePhotoCopies() // first: afterwards this account can't reach them
            try await account.rpc("bird_delete_my_data")
        } catch {
            sync.start()
            throw error
        }
        sync.forget(user: user)
        try sightings.forgetAccount()
        await account.signOut()
        openCollection()
    }

    /// Signed in, this also empties the account and the other devices. Signed
    /// out, only this phone: signing in again brings back what the account has.
    func deleteAllSightings() async throws {
        let onlyHere = !account.isSignedIn
        try await sightings.deleteAll(onlyHere: onlyHere)
        if onlyHere, let owner = defaults.string(forKey: Self.ownerKey) { sync.forget(user: owner) }
    }

    /// Show the hatching for a sighting that was just saved.
    func celebrate(_ sighting: Sighting, species: Species, isNewSpecies: Bool, catalog: SpeciesCatalog) {
        let all = catalog.species(in: selectedRegion)
        let have = all.filter(sightings.isCaptured).count
        hatch = HatchMoment(
            sighting: sighting, species: species, isNewSpecies: isNewSpecies,
            badge: isNewSpecies ? Rewards.unlocked(from: have - 1, to: have, total: all.count) : nil,
            have: have, total: all.count
        )
    }
}
