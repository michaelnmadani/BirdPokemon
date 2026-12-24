// Sightings and their photos, kept in IndexedDB so everything works offline.
// Record shape matches the iOS `Sighting` model.

import { moveMerged } from './merged.js';
import { stamp } from './sync-core.js';

export const DB_NAME = 'down-under-bird-collector';
const DB_VERSION = 2; // 2: tombstones (deletions waiting to reach the account)

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

export class SightingStore extends EventTarget {
  /**
   * `dbName`: one database per signed-in person (see account.databaseName).
   * `keepTombstones`: remember deletions until they have been synced.
   * `merged`: field-guide entries that were removed, and the ones that replaced them (see merged.js).
   */
  constructor(dbName = DB_NAME, { keepTombstones = false, merged = new Map() } = {}) {
    super();
    this.dbName = dbName;
    this.keepTombstones = keepTombstones;
    this.merged = merged;
    this.tombstones = [];          // [{ id, deletedAt, sighting }]
    this.db = null;
    this.sightings = [];
    this.collected = new Set();
    this.latest = new Map();
    this.urls = new Map(); // `${id}:${kind}` -> object URL
  }

  async open() {
    const open = indexedDB.open(this.dbName, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('sightings')) db.createObjectStore('sightings', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('tombstones')) db.createObjectStore('tombstones', { keyPath: 'id' });
    };
    this.db = await request(open);
    const tx = this.db.transaction(['sightings', 'tombstones']);
    this.tombstones = await request(tx.objectStore('tombstones').getAll());
    this.#set(await this.#moveSaved(await request(tx.objectStore('sightings').getAll())));
    // Ask the browser not to evict our data under storage pressure.
    navigator.storage?.persist?.().catch(() => {});
    return this;
  }

  /** Saved sightings of birds since merged into another entry move there. */
  async #moveSaved(saved) {
    const list = saved.map((s) => moveMerged(s, this.merged));
    const moved = list.filter((s, i) => s !== saved[i]);
    if (moved.length) {
      try {
        const tx = this.db.transaction('sightings', 'readwrite');
        for (const s of moved) tx.objectStore('sightings').put(s);
        await done(tx);
      } catch (err) {
        console.warn('Couldn’t save the moved sightings; trying again next time.', err);
      }
    }
    return list;
  }

  #set(list) {
    this.sightings = list.sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : -1));
    this.collected = new Set(list.map((s) => s.speciesCode));
    this.latest = new Map();
    for (const s of this.sightings) if (!this.latest.has(s.speciesCode)) this.latest.set(s.speciesCode, s);
    this.dispatchEvent(new Event('change'));
  }

  isCollected(code) {
    return this.collected.has(code);
  }

  ofSpecies(code) {
    return this.sightings.filter((s) => s.speciesCode === code);
  }

  get(id) {
    return this.sightings.find((s) => s.id === id) ?? null;
  }

  /** draft: { species, photo: {full, thumb} | null, capturedAt: Date, coordinate, accuracy, locationSource, notes } */
  async add(draft) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const sighting = {
      id,
      userId: 'local',
      speciesCode: draft.species.ebirdCode,
      speciesCommonName: draft.species.commonName,
      speciesSciName: draft.species.scientificName,
      capturedAt: draft.capturedAt.toISOString(),
      createdAt: now,
      updatedAt: now,
      latitude: draft.coordinate?.lat ?? null,
      longitude: draft.coordinate?.lon ?? null,
      locationAccuracy: draft.accuracy ?? null,
      locationSource: draft.coordinate ? draft.locationSource : null,
      notes: draft.notes || null,
      mlTopPrediction: draft.mlTop?.code ?? null,
      mlTopConfidence: draft.mlTop?.confidence ?? null,
      identifiedBy: draft.identifiedBy ?? null,
      userOverrode: false,
      hasPhoto: Boolean(draft.photo),
    };
    const tx = this.db.transaction(['sightings', 'photos'], 'readwrite');
    tx.objectStore('sightings').put(sighting);
    if (draft.photo) tx.objectStore('photos').put({ id, full: draft.photo.full, thumb: draft.photo.thumb });
    await done(tx);
    this.#set([...this.sightings, sighting]);
    return sighting;
  }

  /**
   * Corrects a saved sighting. patch: { species?, capturedAt?: Date,
   * coordinate?: {lat, lon} | null, locationSource?, notes? } — only the keys
   * given are changed.
   */
  async update(id, patch) {
    const current = this.get(id);
    if (!current) throw new Error('That sighting no longer exists.');
    const next = { ...current, updatedAt: new Date().toISOString() };
    if (patch.species) {
      next.speciesCode = patch.species.ebirdCode;
      next.speciesCommonName = patch.species.commonName;
      next.speciesSciName = patch.species.scientificName;
      // Chosen by the person rather than an identifier, whatever it was before.
      if (next.speciesCode !== current.speciesCode) {
        next.userOverrode = true;
        next.identifiedBy = null;
      }
    }
    if (patch.capturedAt) next.capturedAt = patch.capturedAt.toISOString();
    if ('coordinate' in patch) {
      next.latitude = patch.coordinate?.lat ?? null;
      next.longitude = patch.coordinate?.lon ?? null;
      next.locationAccuracy = patch.coordinate ? (patch.accuracy ?? null) : null;
      next.locationSource = patch.coordinate ? (patch.locationSource ?? 'manual') : null;
    }
    if ('notes' in patch) next.notes = patch.notes?.trim() || null;
    const tx = this.db.transaction('sightings', 'readwrite');
    tx.objectStore('sightings').put(next);
    await done(tx);
    this.#set(this.sightings.map((s) => (s.id === id ? next : s)));
    return next;
  }

  async delete(ids) {
    const deletedAt = new Date().toISOString();
    // Only sightings the account knows about need their deletion passed on.
    const marks = this.keepTombstones
      ? this.sightings.filter((s) => ids.includes(s.id) && s.pushedAt).map((sighting) => ({ id: sighting.id, deletedAt, sighting }))
      : [];
    const tx = this.db.transaction(['sightings', 'photos', 'tombstones'], 'readwrite');
    for (const id of ids) {
      tx.objectStore('sightings').delete(id);
      tx.objectStore('photos').delete(id);
    }
    for (const mark of marks) tx.objectStore('tombstones').put(mark);
    await done(tx);
    for (const id of ids) this.#revoke(id);
    this.tombstones = [...this.tombstones.filter((t) => !ids.includes(t.id)), ...marks];
    this.#set(this.sightings.filter((s) => !ids.includes(s.id)));
  }

  // ── Sync (see sync.js): changes that came from, or went to, the account ──

  /**
   * Applies changes made on other devices. Photos here are untouched. Nothing is queued for upload,
   * except a sighting that arrives under a removed field-guide entry: it goes back under the kept one.
   */
  async applyRemote({ upserts: arrived = [], deletes = [] }) {
    const upserts = arrived.map((s) => moveMerged(s, this.merged));
    const tx = this.db.transaction(['sightings', 'photos'], 'readwrite');
    for (const s of upserts) tx.objectStore('sightings').put(s);
    for (const id of deletes) {
      tx.objectStore('sightings').delete(id);
      tx.objectStore('photos').delete(id);
    }
    await done(tx);
    for (const id of deletes) this.#revoke(id);
    const changed = new Map(upserts.map((s) => [s.id, s]));
    this.#set([
      ...this.sightings.filter((s) => !deletes.includes(s.id) && !changed.has(s.id)),
      ...upserts,
    ]);
  }

  /** Records that these sightings, as they were when uploaded, are on the account. */
  async markPushed(uploaded) {
    const tx = this.db.transaction(['sightings', 'tombstones'], 'readwrite');
    const marked = new Map();
    const deletedMeanwhile = [];
    for (const was of uploaded) {
      const now = this.get(was.id);
      if (!now) {
        // Deleted while it was going up, so the account hasn't heard.
        if (this.keepTombstones && !this.tombstones.some((t) => t.id === was.id)) {
          const mark = { id: was.id, deletedAt: new Date().toISOString(), sighting: was };
          tx.objectStore('tombstones').put(mark);
          deletedMeanwhile.push(mark);
        }
        continue;
      }
      const { restoredAt, ...next } = { ...now, pushedAt: stamp(was) }; // edited meanwhile: still pending
      tx.objectStore('sightings').put(next);
      marked.set(next.id, next);
    }
    await done(tx);
    this.tombstones = [...this.tombstones, ...deletedMeanwhile];
    // No 'change' event: nothing the screens show has changed.
    this.sightings = this.sightings.map((s) => marked.get(s.id) ?? s);
    this.latest = new Map();
    for (const s of this.sightings) if (!this.latest.has(s.speciesCode)) this.latest.set(s.speciesCode, s);
  }

  async clearTombstones(ids) {
    const tx = this.db.transaction('tombstones', 'readwrite');
    for (const id of ids) tx.objectStore('tombstones').delete(id);
    await done(tx);
    this.tombstones = this.tombstones.filter((t) => !ids.includes(t.id));
  }

  /** Gives sightings new ids: [old, new] pairs. One that's already here under its new id only leaves its photo, if that's missing. */
  async changeIds(pairs) {
    if (!pairs.length) return;
    const photos = new Map();
    for (const [old] of pairs) photos.set(old, await request(this.db.transaction('photos').objectStore('photos').get(old)));
    const ids = new Map(pairs);
    const tx = this.db.transaction(['sightings', 'photos'], 'readwrite');
    const list = new Map(this.sightings.filter((s) => !ids.has(s.id)).map((s) => [s.id, s]));
    for (const s of this.sightings.filter((x) => ids.has(x.id))) {
      const id = ids.get(s.id);
      const here = list.get(id);
      const photo = here?.hasPhoto === false || !here ? photos.get(s.id) : null;
      tx.objectStore('sightings').delete(s.id);
      tx.objectStore('photos').delete(s.id);
      if (here && !photo) continue;
      const next = here ? { ...here, hasPhoto: true, photoElsewhere: false }
        : { ...s, id, pushedAt: null, restoredAt: s.restoredAt ?? new Date().toISOString() };
      tx.objectStore('sightings').put(next);
      if (photo) tx.objectStore('photos').put({ ...photo, id });
      list.set(id, next);
    }
    await done(tx);
    for (const [old] of pairs) this.#revoke(old);
    this.#set([...list.values()]);
  }

  /** The account's copy is gone: everything here is new to it again. */
  async forgetAccount() {
    const sightings = this.sightings.map((s) => ({ ...s, pushedAt: null }));
    const tx = this.db.transaction(['sightings', 'tombstones'], 'readwrite');
    for (const s of sightings) tx.objectStore('sightings').put(s);
    tx.objectStore('tombstones').clear();
    await done(tx);
    this.tombstones = [];
    this.#set(sightings);
  }

  async deleteAll() {
    await this.delete(this.sightings.map((s) => s.id));
  }

  /** Object URL for a sighting's photo ('full' or 'thumb'), or null. */
  async photoURL(id, kind = 'thumb') {
    const key = `${id}:${kind}`;
    if (this.urls.has(key)) return this.urls.get(key);
    const record = await request(this.db.transaction('photos').objectStore('photos').get(id));
    const blob = record?.[kind] ?? record?.full;
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    this.urls.set(key, url);
    return url;
  }

  /**
   * The collection for the public read-only showcase: species, date and a
   * small thumbnail per sighting. Locations and notes are left out.
   */
  async exportShowcase() {
    const sightings = [];
    for (const s of this.sightings) {
      const record = s.hasPhoto === false ? null
        : await request(this.db.transaction('photos').objectStore('photos').get(s.id));
      sightings.push({
        id: s.id,
        speciesCode: s.speciesCode,
        speciesCommonName: s.speciesCommonName,
        speciesSciName: s.speciesSciName,
        capturedAt: s.capturedAt,
        identifiedBy: s.identifiedBy ?? null,
        mlTopConfidence: s.identifiedBy === 'sound' ? s.mlTopConfidence ?? null : null,
        hasPhoto: Boolean(record?.thumb ?? record?.full),
        thumb: record ? await blobToDataURL(record.thumb ?? record.full) : null,
      });
    }
    return { version: 1, exportedAt: new Date().toISOString(), sightings };
  }

  /** Everything needed to restore the collection elsewhere: all sightings with their photos. */
  async exportBackup() {
    const sightings = [];
    for (const s of this.sightings) {
      const record = await request(this.db.transaction('photos').objectStore('photos').get(s.id));
      sightings.push({
        ...s,
        photo: record ? { full: await blobToDataURL(record.full), thumb: record.thumb ? await blobToDataURL(record.thumb) : null } : null,
      });
    }
    return { app: 'down-under-bird-collector', kind: 'backup', version: 1, exportedAt: new Date().toISOString(), sightings };
  }

  /**
   * Adds the sightings from a backup that aren't here already (matched by
   * id), so restoring twice or onto a phone with newer sightings is safe.
   * Sightings that came from the account without their photos get them back.
   * -> { added, photos, skipped }
   */
  async importBackup(data) {
    if (data?.kind !== 'backup' || !Array.isArray(data.sightings)) throw new Error('That file isn’t a bird collection backup.');
    const usable = data.sightings.filter((s) => s?.id && s.speciesCode && s.capturedAt);
    const isHere = (s) => Boolean(this.get(s.id));
    const missingPhoto = (s) => s.photo?.full && this.get(s.id)?.hasPhoto === false;
    // Decode photos before opening the transaction (it closes if left idle).
    const photos = new Map();
    for (const s of usable.filter((s) => !isHere(s) || missingPhoto(s))) {
      if (!s.photo?.full) continue;
      photos.set(s.id, { id: s.id, full: await dataURLToBlob(s.photo.full), thumb: s.photo.thumb ? await dataURLToBlob(s.photo.thumb) : undefined });
    }
    // A restored sighting must be uploaded again, whatever account the backup came from.
    // `restoredAt`: it was wanted back then, even if the account has it as deleted (see sync-core.js).
    const restoredAt = new Date().toISOString();
    const fresh = usable.filter((s) => !isHere(s)); // looked up again: a sync may have added some meanwhile
    const records = fresh.map(({ photo, pushedAt, photoElsewhere, ...sighting }) => moveMerged({ ...sighting, restoredAt, hasPhoto: photos.has(sighting.id) }, this.merged));
    const ids = new Set(records.map((r) => r.id));
    const filled = new Map(this.sightings.filter((s) => s.hasPhoto === false && photos.has(s.id))
      .map((s) => [s.id, { ...s, hasPhoto: true, photoElsewhere: false }]));
    const tx = this.db.transaction(['sightings', 'photos', 'tombstones'], 'readwrite');
    for (const r of [...records, ...filled.values()]) {
      tx.objectStore('sightings').put(r);
      if (photos.has(r.id)) tx.objectStore('photos').put(photos.get(r.id));
    }
    for (const id of ids) tx.objectStore('tombstones').delete(id); // no longer to be deleted from the account
    await done(tx);
    this.tombstones = this.tombstones.filter((t) => !ids.has(t.id));
    this.#set([...this.sightings.map((s) => filled.get(s.id) ?? s), ...records]);
    return { added: records.length, photos: filled.size, skipped: data.sightings.length - records.length - filled.size };
  }

  #revoke(id) {
    for (const kind of ['thumb', 'full']) {
      const key = `${id}:${kind}`;
      if (this.urls.has(key)) {
        URL.revokeObjectURL(this.urls.get(key));
        this.urls.delete(key);
      }
    }
  }
}

async function dataURLToBlob(dataURL) {
  if (!/^data:image\//.test(dataURL)) throw new Error('The backup has a photo that isn’t an image.');
  return (await fetch(dataURL)).blob();
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Read-only store for the showcase: sightings come from an exported showcase.json. */
export class ShowcaseStore extends EventTarget {
  constructor(url = 'data/showcase.json', { merged = new Map() } = {}) {
    super();
    this.url = url;
    this.merged = merged;
    this.sightings = [];
    this.collected = new Set();
    this.latest = new Map();
    this.exportedAt = null;
  }

  async open() {
    try {
      const data = await (await fetch(this.url)).json();
      this.exportedAt = data.exportedAt ?? null;
      this.sightings = (data.sightings ?? [])
        .filter((s) => s?.id && s.speciesCode && s.capturedAt)
        .map((s) => moveMerged({ ...s, latitude: null, longitude: null, notes: null, hasPhoto: Boolean(s.thumb) }, this.merged))
        .sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : -1));
    } catch {
      this.sightings = []; // no export published yet
    }
    this.collected = new Set(this.sightings.map((s) => s.speciesCode));
    for (const s of this.sightings) if (!this.latest.has(s.speciesCode)) this.latest.set(s.speciesCode, s);
    return this;
  }

  isCollected(code) { return this.collected.has(code); }
  ofSpecies(code) { return this.sightings.filter((s) => s.speciesCode === code); }
  get(id) { return this.sightings.find((s) => s.id === id) ?? null; }
  async photoURL(id) { return this.get(id)?.thumb ?? null; }
}
