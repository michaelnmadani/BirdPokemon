// Saving a backup file and remembering when, so the app can remind people
// whose sightings exist only in this browser.
import { ACCOUNTS_ON } from './account.js';
import { SNOOZE_DAYS, reminderDue, unsavedCount } from './backup-core.js';
import { isoDate } from './inat-core.js';
import { sync } from './sync.js';
import { h, toast } from './ui.js';

const LAST = 'backup.lastAt';
const SNOOZE = 'backup.snoozedUntil';

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode etc. — the reminder just comes back.
  }
}

// With an account, sighting details are synced; only photos without a copy in the account live solely on this device.
const atRisk = (store) => (ACCOUNTS_ON
  ? store.sightings.filter((s) => s.hasPhoto !== false && !(sync.keepsPhotos && s.photoCopied))
  : store.sightings);

export const lastBackupAt = () => read(LAST);
export const unsaved = (store) => unsavedCount(atRisk(store), read(LAST));
export const backupDue = (store) => reminderDue({ sightings: atRisk(store), lastBackupAt: read(LAST), snoozedUntil: read(SNOOZE) });
export const snoozeReminder = () => write(SNOOZE, new Date(Date.now() + SNOOZE_DAYS * 86400000).toISOString());

/** Hands a file to the phone's share sheet, or downloads it. Throws an AbortError when the person changes their mind. */
async function saveFile(file, title) {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return;
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      // Chrome on Android says it can share a .json file and then refuses to: download it.
    }
  }
  const url = URL.createObjectURL(file);
  const link = h('a', { href: url, download: file.name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  toast(`Saved ${file.name} to your downloads.`);
}

/** Shares or downloads one file with every sighting. -> true when it was saved. */
export async function saveBackup(app) {
  if (!app.store.sightings.length) {
    toast('There are no sightings to back up yet.');
    return false;
  }
  try {
    const data = await app.store.exportBackup();
    const name = `bird-collection-backup-${isoDate(new Date())}.json`;
    await saveFile(new File([JSON.stringify(data)], name, { type: 'application/json' }), 'Bird collection backup');
    write(LAST, data.exportedAt);
    return true;
  } catch (err) {
    if (err.name !== 'AbortError') toast(`Couldn’t save a backup: ${err.message}`);
    return false;
  }
}
