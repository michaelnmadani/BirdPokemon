import Foundation

/// When to remind someone to back up. Mirrors `web/src/js/backup-core.js`.
enum BackupReminder {
    static let remindAfter = 5 // sightings not in any backup
    static let snoozeDays = 14.0
    static let lastKey = "backup.lastAt"
    static let snoozeKey = "backup.snoozedUntil"

    /// Sightings added or changed since the last backup (all of them if there is none).
    static func unsaved(_ sightings: [Sighting], lastBackupAt: Date?) -> Int {
        guard let last = lastBackupAt.map(ISOTime.string) else { return sightings.count }
        return sightings.filter { SyncCore.stamp($0) > last }.count
    }

    static func isDue(_ sightings: [Sighting], lastBackupAt: Date?, snoozedUntil: Date?, now: Date = Date()) -> Bool {
        if let snoozedUntil, now < snoozedUntil { return false }
        return unsaved(sightings, lastBackupAt: lastBackupAt) >= remindAfter
    }

    static var lastBackupAt: Date? {
        get { UserDefaults.standard.object(forKey: lastKey) as? Date }
        set { UserDefaults.standard.set(newValue, forKey: lastKey) }
    }

    static var snoozedUntil: Date? {
        get { UserDefaults.standard.object(forKey: snoozeKey) as? Date }
        set { UserDefaults.standard.set(newValue, forKey: snoozeKey) }
    }

    static func snooze() { snoozedUntil = Date(timeIntervalSinceNow: snoozeDays * 86_400) }

    /// A dated file name in the temporary folder.
    static func newFile() -> URL {
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US_POSIX")
        day.dateFormat = "yyyy-MM-dd" // here, not in Greenwich
        return FileManager.default.temporaryDirectory.appendingPathComponent("bird-collection-backup-\(day.string(from: Date())).json")
    }
}
