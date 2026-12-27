// Keeps this device's sightings in step with the account: pulls what changed
// elsewhere, then uploads what changed here. Then the photos: a smaller copy
// of each goes to the account's file storage, and photos missing here come
// back from it (unless that is switched off on this device).
// Everything works offline; changes wait and go up when there's a connection.
import { account } from './account.js';
import { reducedPhoto, thumbnail } from './images.js';
import { PHOTO_BUCKET, mergeRemote, ownId, pending, photoPath, photosToFetch, photosToSend, restored, toRow } from './sync-core.js';

const PAGE = 500;
const BATCH = 100;
// Re-read a little before the last change seen, in case two changes landed out of order.
const OVERLAP_MS = 5000;
const PHOTO_PAGE = 1000;
const PHOTOS = 'photos.copy';              // 'off' on a device that keeps its photos to itself
const LOOK_AGAIN_MS = 15 * 60 * 1000;      // before asking again for photos the account didn't have
/** The file (or the whole store of them) isn't in the account. Older servers answer 400 for that. */
const notThere = (err) => err.status === 404 || (err.status === 400 && /not found/i.test(err.message));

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
    // Without storage the next sync just re-reads everything.
  }
}

class Sync extends EventTarget {
  constructor() {
    super();
    this.store = null;
    this.state = 'idle';      // 'idle' | 'syncing' | 'offline' | 'error'
    this.message = '';
    this.lastSyncedAt = null;
    this.timer = null;
    this.running = null;
    this.again = false;
    this.given = new Set(); // ids given to sightings from someone else's backup
    this.absent = new Set();     // sightings whose photo the account didn't have when last asked
    this.absentSince = 0;
    this.unreadable = new Set(); // photos here that couldn't be made into a copy
    this.quiet = false;          // a change to the store made by the sync itself
  }

  get waiting() {
    return this.store ? pending(this.store.sightings).length + this.store.tombstones.length : 0;
  }

  /** Whether the account keeps a copy of this device's photos, and photos missing here come back from it. */
  get keepsPhotos() {
    return read(PHOTOS) !== 'off';
  }

  /** { total: photos on this device, copied: those with a copy in the account, missing: photos not on this device } */
  get photos() {
    const sightings = this.store?.sightings ?? [];
    const here = sightings.filter((s) => s.hasPhoto !== false);
    return { total: here.length, copied: here.filter((s) => s.photoCopied).length, missing: photosToFetch(sightings).length };
  }

  /** Switches the photo copies on, or off: then the copies in the account are deleted. Throws when they can't be, and stays on. */
  async keepPhotos(on) {
    if (on) {
      try {
        localStorage.removeItem(PHOTOS);
      } catch {
        // Without storage it was never off.
      }
      this.dispatchEvent(new Event('change'));
      this.soon(0);
      return;
    }
    write(PHOTOS, 'off'); // a run in progress stops copying
    try {
      await this.running?.catch(() => {});
      await this.removePhotoCopies();
    } catch (err) {
      await this.keepPhotos(true);
      throw err;
    }
    this.dispatchEvent(new Event('change'));
  }

  /** Deletes every copy of a photo from the account. The photos on this and other devices stay. */
  async removePhotoCopies() {
    const paths = [...await this.#listPhotos()].map((id) => photoPath(account.user.id, id));
    for (let i = 0; i < paths.length; i += BATCH) await this.#deletePhotos(paths.slice(i, i + BATCH));
    await this.store.markPhotosCopied(this.store.sightings.filter((s) => s.photoCopied).map((s) => s.id), false);
  }

  #set(state, message = '') {
    this.state = state;
    this.message = message;
    this.dispatchEvent(new Event('change'));
  }

  /** Start syncing `store`: now, after every change, and when a connection returns. */
  start(store) {
    this.store = store;
    this.lastSyncedAt = read(`sync.lastAt.${account.user.id}`);
    store.addEventListener('change', () => { if (!this.quiet) this.soon(); });
    window.addEventListener('online', () => this.soon(500));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.soon(500); });
    this.soon(0);
  }

  /** Stop for good, once any run in progress has finished (before deleting the account's data). */
  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running?.catch(() => {});
  }

  /** Undoes stop(). */
  resume() {
    this.stopped = false;
    this.soon(0);
  }

  /** Forget how far this person's sync had got, so the next one reads everything. */
  forget(userId) {
    try {
      localStorage.removeItem(`sync.cursor.${userId}`);
      localStorage.removeItem(`sync.lastAt.${userId}`);
    } catch {
      // No storage: nothing was remembered.
    }
  }

  /** Sync shortly, batching a burst of changes into one run. */
  soon(delay = 2500) {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.now().catch(() => {}), delay);
  }

  /** Sync now. Resolves when done; a request made while one is running waits for a fresh run. */
  now() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.#run();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  async #run() {
    if (!this.store || !account.signedIn) return;
    if (!navigator.onLine) return this.#set('offline');
    this.#set('syncing');
    try {
      const compared = new Set(restored(this.store.sightings).map((s) => s.id));
      await this.#pull({ everything: compared.size > 0 });
      await this.#push(compared);
      this.lastSyncedAt = new Date().toISOString();
      write(`sync.lastAt.${account.user.id}`, this.lastSyncedAt);
      try {
        await this.#photos();
      } catch (err) {
        if (!err.offline) err.message = `Photo copies: ${err.message}`; // the sightings themselves are in step
        throw err;
      }
      this.#set('idle');
    } catch (err) {
      if (err.offline) this.#set('offline');
      else this.#set('error', err.message);
      throw err;
    }
  }

  /** `everything`: not only what changed since the last sync. */
  async #pull({ everything = false } = {}) {
    const cursorKey = `sync.cursor.${account.user.id}`;
    const start = everything ? null : read(cursorKey);
    let after = start && new Date(new Date(start).getTime() - OVERLAP_MS).toISOString();
    for (;;) {
      const since = after ? `&updated_at=gt.${encodeURIComponent(after)}` : '';
      const rows = await account.api(`/rest/v1/bird_sightings?select=*${since}&order=updated_at.asc&limit=${PAGE}`);
      if (!rows.length) break;
      // Something deleted here but not yet uploaded stays deleted unless the server's copy is newer.
      const gone = new Map(this.store.tombstones.map((t) => [t.id, t.deletedAt]));
      const fresh = rows.filter((r) => !gone.has(r.id) || new Date(r.client_updated_at).toISOString() > gone.get(r.id));
      const revived = fresh.filter((r) => gone.has(r.id)).map((r) => r.id);
      if (revived.length) await this.store.clearTombstones(revived);
      const { upserts, deletes } = mergeRemote(this.store.sightings, fresh);
      if (upserts.length || deletes.length) await this.store.applyRemote({ upserts, deletes });
      // The next page starts exactly where this one ended: with the overlap, 500 sightings
      // uploaded within those seconds would come back as the same page again and again.
      after = rows.at(-1).updated_at;
      write(cursorKey, after);
      if (rows.length < PAGE) break;
    }
  }

  /** `compared`: the restored sightings that #pull has checked against the account. Later ones wait for the next run. */
  async #push(compared) {
    const user = account.user.id;
    const tombstones = [...this.store.tombstones];
    for (let i = 0; i < tombstones.length; i += BATCH) {
      const batch = tombstones.slice(i, i + BATCH);
      await this.#upload(batch.map((t) => toRow(t.sighting, t.deletedAt))); // one that isn't ours has nothing to delete
      // The copy of its photo goes too, whether or not this device still makes copies.
      const photos = batch.filter((t) => t.sighting.hasPhoto !== false || t.sighting.photoElsewhere).map((t) => photoPath(user, t.id));
      if (photos.length) await this.#deletePhotos(photos);
      await this.store.clearTombstones(batch.map((t) => t.id));
    }
    const changed = pending(this.store.sightings).filter((s) => !s.restoredAt || compared.has(s.id));
    this.store.sending(changed.map((s) => s.id));
    for (let i = 0; i < changed.length; i += BATCH) {
      const batch = changed.slice(i, i + BATCH);
      const refused = await this.#upload(batch.map((s) => toRow(s)));
      await this.store.markPushed(batch.filter((s) => !refused.has(s.id)));
      if (!refused.size) continue;
      const taken = [];
      for (const [id, err] of refused) {
        if (this.given.has(id)) throw err; // not even under an id of our own
        const own = await ownId(user, id);
        this.given.add(own);
        taken.push([id, own]);
      }
      await this.store.changeIds(taken);
      this.again = true; // they go up under their new ids
    }
  }

  /** Copies of photos taken here go up; photos missing here come down. Stops early when another sync is wanted. */
  async #photos() {
    const user = account.user.id;
    const interrupted = () => this.again || this.stopped || !this.keepsPhotos;
    for (const s of photosToSend(this.store.sightings)) {
      if (interrupted()) return;
      if (this.unreadable.has(s.id)) continue;
      let copy;
      try {
        copy = await reducedPhoto(await this.store.photo(s.id));
      } catch {
        this.unreadable.add(s.id); // tried again the next time the app opens
        continue;
      }
      await account.storage(`${PHOTO_BUCKET}/${photoPath(user, s.id)}`, {
        method: 'POST', body: copy, headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
      });
      await this.store.markPhotosCopied([s.id]);
      this.dispatchEvent(new Event('change'));
    }

    if (Date.now() - this.absentSince > LOOK_AGAIN_MS) {
      this.absent.clear();
      this.absentSince = Date.now();
    }
    const missing = photosToFetch(this.store.sightings).filter((s) => !this.absent.has(s.id));
    if (!missing.length || interrupted()) return;
    const there = await this.#listPhotos(); // one question rather than one per photo
    for (const s of missing) {
      if (interrupted()) return;
      let photo = null;
      try {
        if (there.has(s.id)) {
          const full = await account.storage(`authenticated/${PHOTO_BUCKET}/${photoPath(user, s.id)}`, { blob: true });
          photo = { id: s.id, full, thumb: await thumbnail(full).catch(() => null) };
        }
      } catch (err) {
        if (!notThere(err)) throw err;
      }
      if (!photo?.thumb) {
        this.absent.add(s.id); // still only on the device that took it
        continue;
      }
      this.quiet = true; // nothing to upload because of it
      try {
        await this.store.addPhotos([photo]);
      } finally {
        this.quiet = false;
      }
      this.dispatchEvent(new Event('change'));
    }
  }

  /** -> Set of the ids of the sightings whose photo has a copy in the account. */
  async #listPhotos() {
    const ids = new Set();
    for (let offset = 0; ; offset += PHOTO_PAGE) {
      let page;
      try {
        page = await account.storage(`list/${PHOTO_BUCKET}`, {
          method: 'POST', body: { prefix: account.user.id, limit: PHOTO_PAGE, offset, sortBy: { column: 'name', order: 'asc' } },
        });
      } catch (err) {
        if (!notThere(err)) throw err;
        page = [];
      }
      for (const file of page ?? []) if (file.name?.endsWith('.jpg')) ids.add(file.name.slice(0, -4));
      if ((page?.length ?? 0) < PHOTO_PAGE) return ids;
    }
  }

  async #deletePhotos(paths) {
    try {
      await account.storage(PHOTO_BUCKET, { method: 'DELETE', body: { prefixes: paths } });
    } catch (err) {
      if (!notThere(err)) throw err;
    }
  }

  /**
   * -> Map of the ids that belong to someone else's account (this device has their backup) to the server's refusal.
   * One of those makes the server refuse the whole batch, so then the rows go one by one.
   */
  async #upload(rows) {
    const upsert = (some) => account.api('/rest/v1/bird_sightings?on_conflict=id', {
      method: 'POST', body: some, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    });
    const refused = new Map();
    try {
      await upsert(rows);
    } catch (err) {
      // Someone who was removed is refused too.
      if (err.status !== 403 || await account.rpc('bird_is_member') !== true) throw err;
      for (const row of rows) {
        try {
          await upsert([row]);
        } catch (one) {
          if (one.status !== 403) throw one;
          refused.set(row.id, one);
        }
      }
    }
    return refused;
  }
}

export const sync = new Sync();
