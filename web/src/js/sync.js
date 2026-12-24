// Keeps this device's sightings in step with the account: pulls what changed
// elsewhere, then uploads what changed here. Photos are never uploaded.
// Everything works offline; changes wait and go up when there's a connection.
import { account } from './account.js';
import { mergeRemote, ownId, pending, restored, toRow } from './sync-core.js';

const PAGE = 500;
const BATCH = 100;
// Re-read a little before the last change seen, in case two changes landed out of order.
const OVERLAP_MS = 5000;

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
  }

  get waiting() {
    return this.store ? pending(this.store.sightings).length + this.store.tombstones.length : 0;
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
    store.addEventListener('change', () => this.soon());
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
    let cursor = everything ? null : read(cursorKey);
    for (;;) {
      const since = cursor ? `&updated_at=gt.${encodeURIComponent(new Date(new Date(cursor).getTime() - OVERLAP_MS).toISOString())}` : '';
      const rows = await account.api(`/rest/v1/bird_sightings?select=*${since}&order=updated_at.asc&limit=${PAGE}`);
      if (!rows.length) break;
      // Something deleted here but not yet uploaded stays deleted unless the server's copy is newer.
      const gone = new Map(this.store.tombstones.map((t) => [t.id, t.deletedAt]));
      const fresh = rows.filter((r) => !gone.has(r.id) || new Date(r.client_updated_at).toISOString() > gone.get(r.id));
      const revived = fresh.filter((r) => gone.has(r.id)).map((r) => r.id);
      if (revived.length) await this.store.clearTombstones(revived);
      const { upserts, deletes } = mergeRemote(this.store.sightings, fresh);
      if (upserts.length || deletes.length) await this.store.applyRemote({ upserts, deletes });
      const last = rows.at(-1).updated_at;
      // A full page that ends where it began would loop forever; a short page is the end.
      if (rows.length < PAGE || last === cursor) {
        cursor = last;
        break;
      }
      cursor = last;
    }
    if (cursor) write(cursorKey, cursor);
  }

  /** `compared`: the restored sightings that #pull has checked against the account. Later ones wait for the next run. */
  async #push(compared) {
    const user = account.user.id;
    const upsert = (rows) => account.api('/rest/v1/bird_sightings?on_conflict=id', {
      method: 'POST', body: rows, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    });
    const tombstones = [...this.store.tombstones];
    for (let i = 0; i < tombstones.length; i += BATCH) {
      const batch = tombstones.slice(i, i + BATCH);
      await upsert(batch.map((t) => toRow(t.sighting, t.deletedAt)));
      await this.store.clearTombstones(batch.map((t) => t.id));
    }
    const changed = pending(this.store.sightings).filter((s) => !s.restoredAt || compared.has(s.id));
    for (let i = 0; i < changed.length; i += BATCH) {
      const batch = changed.slice(i, i + BATCH);
      try {
        await upsert(batch.map((s) => toRow(s)));
        await this.store.markPushed(batch);
      } catch (err) {
        // The server refuses a whole batch if one id belongs to another account, or if this person was removed.
        if (err.status !== 403 || await account.rpc('bird_is_member') !== true) throw err;
        const taken = [];
        for (const s of batch) {
          try {
            await upsert([toRow(s)]);
            await this.store.markPushed([s]);
          } catch (one) {
            const id = await ownId(user, s.id);
            if (one.status !== 403 || this.given.has(s.id)) throw one;
            this.given.add(id);
            taken.push([s.id, id]);
          }
        }
        await this.store.changeIds(taken);
        this.again = true; // they go up under their new ids
      }
    }
  }
}

export const sync = new Sync();
