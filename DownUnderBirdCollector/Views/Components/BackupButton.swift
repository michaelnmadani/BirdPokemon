import SwiftUI

/// Writes a backup file, then opens the share sheet to put it somewhere safe.
struct BackupButton: View {
    var title = "Save a backup"
    var onSaved: () -> Void = {}

    @EnvironmentObject private var store: SightingStore
    @State private var file: BackupItem?
    @State private var isWorking = false
    @State private var error: String?

    private struct BackupItem: Identifiable {
        let url: URL
        var id: URL { url }
    }

    var body: some View {
        Button {
            Task { await save() }
        } label: {
            HStack {
                Text(title)
                if isWorking { ProgressView() }
            }
        }
        .disabled(isWorking || store.sightings.isEmpty)
        .sheet(item: $file) { item in
            ShareSheet(items: [item.url]) { completed in
                if completed {
                    BackupReminder.lastBackupAt = Date()
                    onSaved()
                }
                try? FileManager.default.removeItem(at: item.url)
                file = nil
            }
            .presentationDetents([.medium, .large])
        }
        .alert("Couldn't save a backup", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
    }

    private func save() async {
        isWorking = true
        defer { isWorking = false }
        let url = BackupReminder.newFile()
        do {
            try await store.exportBackup(to: url)
            file = BackupItem(url: url)
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    let onFinished: (Bool) -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
        controller.completionWithItemsHandler = { _, completed, _, _ in onFinished(completed) }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
