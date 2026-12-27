import SwiftUI

/// Optional sign-in, so the collection follows you between devices.
struct AccountSection: View {
    @EnvironmentObject private var appState: AppState
    @EnvironmentObject private var account: Account
    @EnvironmentObject private var store: SightingStore
    @EnvironmentObject private var sync: SyncService
    @State private var isSigningIn = false
    @State private var isChangingPassword = false
    @State private var confirmDelete = false
    @State private var confirmNoPhotoCopies = false
    @State private var isWorking = false
    @State private var message: String?

    var body: some View {
        Section {
            if let session = account.session {
                LabeledContent("Signed in as", value: session.email)
                LabeledContent("Sync", value: status)
                Button("Sync now") { Task { await sync.now() } }.disabled(sync.state == .syncing)
                Toggle("Keep a copy of my photos", isOn: Binding(get: { sync.keepsPhotos }, set: { on in
                    if on { run { _ = try? await sync.keepPhotos(true) } } else { confirmNoPhotoCopies = true }
                }))
                .confirmationDialog("Stop keeping photo copies?", isPresented: $confirmNoPhotoCopies, titleVisibility: .visible) {
                    Button("Delete the copies", role: .destructive) {
                        run {
                            do {
                                try await sync.keepPhotos(false)
                                message = "Photo copies deleted from your account."
                            } catch {
                                message = "Couldn't delete the copies: \(error.localizedDescription)"
                            }
                        }
                    }
                } message: {
                    Text("The copies in your account are deleted, and new photos stay on this iPhone only. Photos already on a device stay there.")
                }
                LabeledContent("Photo copies", value: photoStatus)
                Button("Change password") { isChangingPassword = true }
                Button("Sign out") { run { await appState.signOut() } }
                Button("Delete my account data", role: .destructive) { confirmDelete = true }
            } else {
                if let expired = account.expiredMessage { Text(expired).font(.footnote) }
                Button("Sign in to sync") { isSigningIn = true }
            }
            if let message { Text(message).font(.footnote).foregroundStyle(Theme.muted) }
        } header: {
            Text("Account")
        } footer: {
            Text(account.isSignedIn
                 ? (sync.keepsPhotos
                    ? "The bird, time, place and notes of each sighting sync to your account, with a smaller copy of each photo (about 200 KB) so your photos come back if this iPhone is lost. Only your account can open them."
                    : "The bird, time, place and notes of each sighting sync to your account. Photos stay on the device that took them.")
                 : "You don't need an account: everything works on this iPhone alone. If the person who runs your collection has given you one, sign in to see your sightings on the web and your other devices.")
        }
        .disabled(isWorking)
        .sheet(isPresented: $isSigningIn) { SignInView() }
        .sheet(isPresented: $isChangingPassword) { ChangePasswordView { message = "Password changed." } }
        .confirmationDialog("Delete your account data?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete account data", role: .destructive) {
                run {
                    let secondPerson = appState.isSecondPerson
                    do {
                        try await appState.deleteAccountData()
                        message = "Your account's sightings and photo copies, and your access to this app, have been deleted."
                            + (secondPerson ? "" : " The sightings on this iPhone are still here.")
                    } catch {
                        message = "Couldn't delete it: \(error.localizedDescription)"
                    }
                }
            }
        } message: {
            Text("This permanently deletes the copy of your sightings and photos kept in your account and your access to sync. "
                 + (appState.isSecondPerson
                    ? "Someone else's collection was on this iPhone first, so without your account you can't open yours here any more. Save a backup first if you want to keep it."
                    : "Sightings and photos on this iPhone stay until you delete them."))
        }
    }

    private func run(_ work: @escaping () async -> Void) {
        isWorking = true
        message = nil
        Task {
            await work()
            isWorking = false
        }
    }

    private var status: String {
        switch sync.state {
        case .syncing: return "Syncing…"
        case .offline: return "Offline" + waiting
        case .failed(let reason): return reason
        case .idle:
            guard let last = sync.lastSyncedAt else { return "Not synced yet" }
            return sync.waiting > 0 ? "\(sync.waiting) waiting" : "Up to date, \(last.formatted(date: .omitted, time: .shortened))"
        }
    }

    private var photoStatus: String {
        guard sync.keepsPhotos else { return "Off" }
        let photos = sync.photos
        var parts: [String] = []
        if photos.total > 0 || photos.missing == 0 { parts.append("\(photos.copied) of \(photos.total) in your account") }
        if photos.missing > 0 { parts.append("\(photos.missing) not on this iPhone yet") }
        return parts.joined(separator: " · ")
    }

    private var waiting: String { sync.waiting > 0 ? ", \(sync.waiting) waiting" : "" }
}

private struct SignInView: View {
    @EnvironmentObject private var appState: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var password = ""
    @State private var isWorking = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Email", text: $email)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("Password", text: $password).textContentType(.password)
                    if let error { Text(error).font(.footnote).foregroundStyle(Theme.danger) }
                } footer: {
                    Text("Accounts are given out by the person who runs the collection. The sightings already on this iPhone will be added to your account.")
                }
                Section {
                    Button { Task { await signIn() } } label: {
                        HStack {
                            Text("Sign in").fontWeight(.bold)
                            if isWorking { ProgressView() }
                        }
                    }
                    .disabled(isWorking || email.isEmpty || password.isEmpty)
                }
            }
            .themedList()
            .navigationTitle("Sign in")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }

    private func signIn() async {
        isWorking = true
        defer { isWorking = false }
        do {
            try await appState.signIn(email: email, password: password)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct ChangePasswordView: View {
    let onChanged: () -> Void
    @EnvironmentObject private var account: Account
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var again = ""
    @State private var isWorking = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                SecureField("New password (at least 8 characters)", text: $password).textContentType(.newPassword)
                SecureField("New password again", text: $again).textContentType(.newPassword)
                if let error { Text(error).font(.footnote).foregroundStyle(Theme.danger) }
            }
            .themedList()
            .navigationTitle("Change password")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(isWorking || password.count < 8)
                }
            }
        }
    }

    private func save() async {
        guard password == again else { return error = "The two passwords don't match." }
        isWorking = true
        defer { isWorking = false }
        do {
            try await account.changePassword(password)
            onChanged()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
