import Foundation
import Security

/// A problem worth showing as it is ("Wrong email or password.").
struct AccountError: LocalizedError {
    let message: String
    var status = 0
    var isOffline = false
    var errorDescription: String? { message }
}

/// Optional sign-in, so a collection can sync between devices. People are
/// added by whoever runs the app's database; there is no sign-up here. Talks to
/// Supabase over plain HTTPS. Mirrors `web/src/js/account.js`.
@MainActor
final class Account: ObservableObject {
    struct Session: Codable, Equatable {
        var accessToken: String
        var refreshToken: String
        var expiresAt: Double
        var userId: String
        var email: String
        var isAdmin = false
    }

    /// Where the session is kept between launches (the Keychain; memory in tests).
    struct Storage {
        var load: () -> Session?
        var save: (Session?) -> Void
    }

    typealias Transport = (URLRequest) async throws -> (Data, URLResponse)

    // Both values are public by design: the key only names the project, and the
    // database's row-level security decides what a signed-in person may read.
    private static let url = URL(string: "https://uqrzcmpclkcduzrhwxfl.supabase.co")!
    private static let key = "sb_publishable_p5s1ddzvvAPJaDqalhPWZA_qfnn1scN"

    @Published private(set) var session: Session?
    /// Set when the server ended the session (password changed, access removed).
    @Published var expiredMessage: String?

    private let storage: Storage
    private let transport: Transport
    private var refreshing: Task<Void, Error>?

    init(storage: Storage = .keychain(), transport: @escaping Transport = { try await URLSession.shared.data(for: $0) }) {
        self.storage = storage
        self.transport = transport
        session = storage.load()
    }

    var isSignedIn: Bool { session != nil }

    private func keep(_ next: Session?) {
        session = next
        storage.save(next)
    }

    // MARK: - Requests

    private struct ServerMessage: Decodable {
        let msg: String?
        let message: String?
        let error_description: String?
    }

    private func request(_ path: String, method: String = "GET", body: Data? = nil, token: String? = nil,
                         headers: [String: String] = [:]) async throws -> Data {
        var request = URLRequest(url: URL(string: path, relativeTo: Self.url)!)
        request.httpMethod = method
        request.httpBody = body
        request.setValue(Self.key, forHTTPHeaderField: "apikey")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }

        let data: Data, response: URLResponse
        do {
            (data, response) = try await transport(request)
        } catch {
            throw AccountError(message: "Can't reach the server — you may be offline.", isOffline: true)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let answer = try? JSONDecoder().decode(ServerMessage.self, from: data)
            throw AccountError(message: answer?.msg ?? answer?.message ?? answer?.error_description ?? "The server answered \(status).",
                               status: status)
        }
        return data
    }

    /// A request as the signed-in person; one retry with a fresh token if the first is refused.
    @discardableResult
    func api(_ path: String, method: String = "GET", body: Data? = nil, headers: [String: String] = [:]) async throws -> Data {
        do {
            return try await request(path, method: method, body: body, token: try await token(), headers: headers)
        } catch let error as AccountError where error.status == 401 && isSignedIn {
            session?.expiresAt = 0 // force a refresh
            return try await request(path, method: method, body: body, token: try await token(), headers: headers)
        }
    }

    /// The account's file storage. A file goes as `body`, with its own Content-Type in `headers`.
    @discardableResult
    func storage(_ path: String, method: String = "GET", body: Data? = nil, headers: [String: String] = [:]) async throws -> Data {
        try await api("/storage/v1/object/\(path)", method: method, body: body, headers: headers)
    }

    @discardableResult
    func rpc(_ name: String, _ arguments: [String: String] = [:]) async throws -> Data {
        try await api("/rest/v1/rpc/\(name)", method: "POST", body: try JSONEncoder().encode(arguments))
    }

    // MARK: - Session

    private struct Tokens: Decodable {
        struct User: Decodable {
            let id: String
            let email: String?
        }
        let access_token: String
        let refresh_token: String
        let expires_at: Double?
        let expires_in: Double?
        let user: User

        func session(isAdmin: Bool) -> Session {
            Session(accessToken: access_token, refreshToken: refresh_token,
                    expiresAt: expires_at ?? Date().timeIntervalSince1970 + (expires_in ?? 3600),
                    userId: user.id.lowercased(), email: user.email ?? "", isAdmin: isAdmin)
        }
    }

    private struct Membership: Decodable { let is_admin: Bool }

    /// Signs in, and checks the account is allowed into this app.
    func signIn(email: String, password: String) async throws {
        let body = try JSONEncoder().encode(["email": email.trimmingCharacters(in: .whitespacesAndNewlines), "password": password])
        let tokens: Tokens
        do {
            let data = try await request("/auth/v1/token?grant_type=password", method: "POST", body: body)
            tokens = try JSONDecoder().decode(Tokens.self, from: data)
        } catch let error as AccountError where error.status == 400 {
            throw AccountError(message: "Wrong email or password.", status: 400)
        }
        let member = try await request("/rest/v1/rpc/bird_is_member", method: "POST", body: Data("{}".utf8), token: tokens.access_token)
        guard Self.isTrue(member) else {
            _ = try? await request("/auth/v1/logout?scope=local", method: "POST", token: tokens.access_token)
            throw AccountError(message: "This account hasn't been added to the bird collector yet. Ask the person who runs it to add you.", status: 403)
        }
        let rows = try await request("/rest/v1/bird_members?select=is_admin", token: tokens.access_token)
        expiredMessage = nil
        keep(tokens.session(isAdmin: Self.isAdmin(rows)))
    }

    /// A token that is good for at least a minute, refreshing it if needed.
    /// Offline keeps the session; a refusal from the server ends it.
    private func token() async throws -> String {
        guard let session else { throw AccountError(message: "Not signed in.", status: 401) }
        if session.expiresAt - 60 > Date().timeIntervalSince1970 { return session.accessToken }
        if refreshing == nil {
            refreshing = Task {
                defer { refreshing = nil }
                do {
                    let data = try await request("/auth/v1/token?grant_type=refresh_token", method: "POST",
                                                 body: try JSONEncoder().encode(["refresh_token": session.refreshToken]))
                    let tokens = try JSONDecoder().decode(Tokens.self, from: data)
                    // Signed out while waiting: leave it that way.
                    if self.session != nil { keep(tokens.session(isAdmin: session.isAdmin)) }
                } catch let error as AccountError {
                    // Refused (signed out elsewhere, password changed, account removed): this session is over.
                    if (400..<500).contains(error.status), error.status != 429 { expire() }
                    throw error
                }
            }
        }
        try await refreshing?.value
        guard let fresh = self.session else { throw AccountError(message: "Not signed in.", status: 401) }
        return fresh.accessToken
    }

    private func expire() {
        keep(nil)
        expiredMessage = "You've been signed out. Your sightings are still on this iPhone; sign in again to sync them."
    }

    /// Re-checks membership and the admin flag (they can change while signed in).
    func isMember() async throws -> Bool {
        Self.isTrue(try await rpc("bird_is_member"))
    }

    func refreshMembership() async throws {
        guard try await isMember() else { return expire() }
        let admin = Self.isAdmin(try await api("/rest/v1/bird_members?select=is_admin"))
        if var next = session, next.isAdmin != admin {
            next.isAdmin = admin
            keep(next)
        }
    }

    func changePassword(_ password: String) async throws {
        try await api("/auth/v1/user", method: "PUT", body: try JSONEncoder().encode(["password": password]))
    }

    func signOut() async {
        let token = session?.accessToken
        keep(nil)
        if let token { _ = try? await request("/auth/v1/logout?scope=local", method: "POST", token: token) }
    }

    private static func isTrue(_ data: Data) -> Bool {
        String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) == "true"
    }

    private static func isAdmin(_ data: Data) -> Bool {
        (try? JSONDecoder().decode([Membership].self, from: data))?.first?.is_admin ?? false
    }
}

extension Account.Storage {
    /// Only on this device, and only while it's unlocked at least once since restarting.
    static func keychain(defaults: UserDefaults = .standard) -> Account.Storage {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "DownUnderBirdCollector.session",
            kSecAttrAccount as String: "supabase",
        ]
        return Account.Storage(
            load: {
                // The Keychain outlives the app: don't sign a fresh install in by surprise.
                let installed = "account.installed"
                if !defaults.bool(forKey: installed) {
                    defaults.set(true, forKey: installed)
                    SecItemDelete(query as CFDictionary)
                    return nil
                }
                var result: CFTypeRef?
                let status = SecItemCopyMatching(query.merging([kSecReturnData as String: true]) { $1 } as CFDictionary, &result)
                guard status == errSecSuccess, let data = result as? Data else { return nil }
                return try? JSONDecoder().decode(Account.Session.self, from: data)
            },
            save: { session in
                SecItemDelete(query as CFDictionary)
                guard let session, let data = try? JSONEncoder().encode(session) else { return }
                SecItemAdd(query.merging([
                    kSecValueData as String: data,
                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                ]) { $1 } as CFDictionary, nil)
            }
        )
    }
}
