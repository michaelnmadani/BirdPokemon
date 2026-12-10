// When to remind someone to back up. Pure, so it runs under `node --test`.

export const REMIND_AFTER = 5;        // sightings not in any backup
export const SNOOZE_DAYS = 14;

/** Sightings added or changed since the last backup (all of them if there is none). */
export function unsavedCount(sightings, lastBackupAt) {
  if (!lastBackupAt) return sightings.length;
  return sightings.filter((s) => (s.updatedAt ?? s.createdAt ?? s.capturedAt) > lastBackupAt).length;
}

/** Whether to show the reminder now. Dates are ISO strings; `snoozedUntil` may be null. */
export function reminderDue({ sightings, lastBackupAt = null, snoozedUntil = null, now = new Date() }) {
  if (snoozedUntil && now.toISOString() < snoozedUntil) return false;
  return unsavedCount(sightings, lastBackupAt) >= REMIND_AFTER;
}
