// Sync rules between this device and the account's copy of the sightings.
// Pure, so it runs under `node --test`.
//
// A row holds a sighting's details and says whether it has a photo
// (`has_photo`). The photo itself is not in the row: a smaller copy is kept in
// the account's file storage, at `photoPath`, unless that is switched off.
// The newest edit of a sighting wins, judged by when a device last changed it.

export const PHOTO_BUCKET = 'bird-photos';

/** Where the account keeps the copy of a sighting's photo. */
export const photoPath = (userId, id) => `${userId}/${id}.jpg`;

/** Photos on this device with no copy in the account yet. A sighting goes up before its photo. */
export const photosToSend = (sightings) => sightings.filter((s) => s.hasPhoto !== false && !s.photoCopied && Boolean(s.pushedAt));

/** Sightings whose photo isn't on this device. */
export const photosToFetch = (sightings) => sightings.filter((s) => s.hasPhoto === false && s.photoElsewhere === true);

/** When this device last changed a sighting. */
export const stamp = (s) => s.updatedAt ?? s.createdAt ?? s.capturedAt;

/** Sightings changed here since they were last uploaded. */
export const pending = (sightings) => sightings.filter((s) => s.pushedAt !== stamp(s));

/**
 * Restored from a backup and not on the account yet. The account may know it
 * as deleted, or have a newer edit, so its copy has to be read first.
 */
export const restored = (sightings) => sightings.filter((s) => s.restoredAt);

/**
 * The id this account uses for a sighting whose own id belongs to someone
 * else's account (their backup was restored here). Always the same one, so
 * restoring that backup again doesn't add everything twice.
 */
export async function ownId(userId, id) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${userId}:${id}`.toLowerCase())));
  digest[6] = (digest[6] & 0x0f) | 0x80; // a UUID of version 8: made its own way
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = [...digest.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * Local sighting -> row for the server (every column, so nothing is left stale).
 * A deleted sighting's place and notes are wiped from the account too.
 */
export function toRow(s, deletedAt = null) {
  const kept = deletedAt ? {} : s;
  return {
    id: s.id,
    species_code: s.speciesCode,
    species_common_name: s.speciesCommonName,
    species_sci_name: s.speciesSciName ?? null,
    captured_at: s.capturedAt,
    created_at: s.createdAt ?? s.capturedAt,
    client_updated_at: deletedAt ?? stamp(s),
    latitude: kept.latitude ?? null,
    longitude: kept.longitude ?? null,
    location_accuracy: kept.locationAccuracy ?? null,
    location_source: kept.locationSource ?? null,
    // One the server finds too long would hold up everything else. The whole text stays here.
    notes: kept.notes ? [...kept.notes].slice(0, 4000).join('') : null,
    ml_top_prediction: s.mlTopPrediction ?? null,
    ml_top_confidence: s.mlTopConfidence ?? null,
    identified_by: s.identifiedBy ?? null,
    user_overrode: Boolean(s.userOverrode),
    // True when a photo exists on this device or the one that took it.
    has_photo: s.hasPhoto !== false || s.photoElsewhere === true,
    deleted_at: deletedAt,
  };
}

const iso = (value) => (value ? new Date(value).toISOString() : null);

/**
 * Server row -> local sighting. `local` is this device's copy, if any: its
 * photo stays. Without one, a photo that exists is on another device.
 */
export function fromRow(row, local = null) {
  const hasLocalPhoto = Boolean(local) && local.hasPhoto !== false;
  const at = iso(row.client_updated_at);
  return {
    id: row.id,
    userId: row.user_id ?? local?.userId ?? 'local',
    speciesCode: row.species_code,
    speciesCommonName: row.species_common_name,
    speciesSciName: row.species_sci_name ?? null,
    capturedAt: iso(row.captured_at),
    createdAt: iso(row.created_at),
    updatedAt: at,
    pushedAt: at, // in step with the server
    latitude: row.latitude ?? null,
    longitude: row.longitude ?? null,
    locationAccuracy: row.location_accuracy ?? null,
    locationSource: row.location_source ?? null,
    notes: row.notes ?? null,
    mlTopPrediction: row.ml_top_prediction ?? null,
    mlTopConfidence: row.ml_top_confidence ?? null,
    identifiedBy: row.identified_by ?? null,
    userOverrode: Boolean(row.user_overrode),
    hasPhoto: hasLocalPhoto,
    photoElsewhere: !hasLocalPhoto && Boolean(row.has_photo),
    photoCopied: hasLocalPhoto && Boolean(local.photoCopied), // known only to this device
  };
}

/**
 * What to change on this device given rows from the server.
 * -> { upserts: [sighting], deletes: [id] }
 * A row replaces the local copy only when it is newer; a local copy that is
 * newer (edited offline) is kept and will be uploaded.
 */
export function mergeRemote(localSightings, rows) {
  const byId = new Map(localSightings.map((s) => [s.id, s]));
  const upserts = [];
  const deletes = [];
  for (const row of rows ?? []) {
    const local = byId.get(row.id) ?? null;
    const remoteAt = iso(row.client_updated_at);
    if (local && stamp(local) > remoteAt) continue; // this device has the newer edit
    if (row.deleted_at) {
      // Restored from a backup since it was deleted: it stays, and just newer than the deletion so the account takes it back.
      if (local?.restoredAt > remoteAt) upserts.push({ ...local, updatedAt: new Date(Date.parse(remoteAt) + 1).toISOString() });
      else if (local) deletes.push(row.id);
      continue;
    }
    if (local && stamp(local) === remoteAt && local.pushedAt === remoteAt) continue; // already in step
    upserts.push(fromRow(row, local));
  }
  return { upserts, deletes };
}
