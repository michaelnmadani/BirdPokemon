import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromRow, mergeRemote, ownId, pending, photoPath, photosToFetch, photosToSend, stamp, toRow } from '../../src/js/sync-core.js';

const local = (over = {}) => ({
  id: 'a', userId: 'local', speciesCode: 'emu1', speciesCommonName: 'Emu', speciesSciName: 'Dromaius novaehollandiae',
  capturedAt: '2026-12-01T01:00:00.000Z', createdAt: '2026-12-01T01:00:05.000Z', updatedAt: '2026-12-01T01:00:05.000Z',
  latitude: -33.87, longitude: 151.21, locationAccuracy: 12, locationSource: 'device', notes: 'By the dam',
  mlTopPrediction: 'emu1', mlTopConfidence: 0.9, identifiedBy: null, userOverrode: false, hasPhoto: true, ...over,
});

test('a sighting is pending until its latest change is uploaded', () => {
  const s = local();
  assert.deepEqual(pending([s]), [s]);
  assert.deepEqual(pending([{ ...s, pushedAt: stamp(s) }]), []);
  assert.equal(pending([{ ...s, pushedAt: stamp(s), updatedAt: '2026-12-02T00:00:00.000Z' }]).length, 1, 'edited since');
});

test('rows carry every detail except the photo itself', () => {
  const row = toRow(local());
  assert.equal(row.has_photo, true);
  assert.equal(row.client_updated_at, '2026-12-01T01:00:05.000Z');
  assert.equal(row.deleted_at, null);
  assert.ok(!Object.keys(row).some((k) => /photo|thumb|full/.test(k) && k !== 'has_photo'));
  assert.equal(toRow(local({ hasPhoto: false })).has_photo, false);
  assert.equal(toRow(local({ hasPhoto: false, photoElsewhere: true })).has_photo, true, 'a photo on another device is not forgotten');
  const gone = toRow(local(), '2026-12-05T00:00:00.000Z');
  assert.deepEqual([gone.deleted_at, gone.client_updated_at], ['2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z']);
  assert.deepEqual([gone.latitude, gone.longitude, gone.location_accuracy, gone.location_source, gone.notes], [null, null, null, null, null], 'a deletion wipes the place and notes');
  assert.equal(toRow(local({ notes: '🦜'.repeat(5000) })).notes, '🦜'.repeat(4000), 'the server takes at most 4000 characters');
});

test('a sighting from someone else\'s backup always gets the same new id', async () => {
  const id = await ownId('U1', 'AB0D3F1E-0000-4000-8000-00000000000A');
  assert.equal(id, 'f81f8412-f694-83cd-8781-2449a2b8b28a', 'as in the iPhone app (SyncTests.swift)');
  assert.equal(await ownId('u1', 'ab0d3f1e-0000-4000-8000-00000000000a'), id);
  assert.notEqual(await ownId('u2', 'ab0d3f1e-0000-4000-8000-00000000000a'), id);
});

test('a sighting from another device arrives without its photo', () => {
  const row = { ...toRow(local()), user_id: 'u1', client_updated_at: '2026-12-01T01:00:05+00:00' };
  const arrived = fromRow(row);
  assert.deepEqual([arrived.hasPhoto, arrived.photoElsewhere, arrived.notes, arrived.latitude], [false, true, 'By the dam', -33.87]);
  assert.equal(arrived.pushedAt, arrived.updatedAt, 'nothing to upload');
  assert.deepEqual(pending([arrived]), []);
  const kept = fromRow(row, local());
  assert.deepEqual([kept.hasPhoto, kept.photoElsewhere], [true, false], 'this device keeps its own photo');
});

test('a photo goes to the account after its sighting, and comes back where it is missing', () => {
  const at = '2026-12-01T01:00:05.000Z';
  const sightings = [
    local({ id: 'new' }),                                                     // its sighting isn't in the account yet
    local({ id: 'waiting', pushedAt: at }),
    local({ id: 'copied', pushedAt: at, photoCopied: true }),
    local({ id: 'elsewhere', pushedAt: at, hasPhoto: false, photoElsewhere: true }),
    local({ id: 'none', pushedAt: at, hasPhoto: false }),
  ];
  assert.deepEqual(photosToSend(sightings).map((s) => s.id), ['waiting']);
  assert.deepEqual(photosToFetch(sightings).map((s) => s.id), ['elsewhere']);
  assert.equal(photoPath('user-1', 'sighting-1'), 'user-1/sighting-1.jpg', 'each person has their own folder');
  // An edit made on another device doesn't send the photo again.
  const row = { ...toRow(local()), user_id: 'u1', client_updated_at: '2026-12-03T00:00:00+00:00', notes: 'Edited elsewhere' };
  assert.equal(fromRow(row, local({ photoCopied: true })).photoCopied, true);
  assert.equal(fromRow(row, local()).photoCopied, false);
  assert.equal(fromRow(row).photoCopied, false, 'a photo that isn’t here has no copy made here');
});

test('the newest edit wins, in both directions', () => {
  const mine = local({ pushedAt: '2026-12-01T01:00:05.000Z' });
  const newer = { ...toRow(mine), notes: 'Edited on the tablet', client_updated_at: '2026-12-03T00:00:00+00:00' };
  const { upserts, deletes } = mergeRemote([mine], [newer]);
  assert.equal(upserts[0].notes, 'Edited on the tablet');
  assert.equal(upserts[0].hasPhoto, true);
  assert.deepEqual(deletes, []);

  const editedHere = local({ updatedAt: '2026-12-04T00:00:00.000Z', notes: 'Edited offline' });
  assert.deepEqual(mergeRemote([editedHere], [newer]), { upserts: [], deletes: [] }, 'the local edit is newer and stays');

  assert.deepEqual(mergeRemote([mine], [{ ...toRow(mine), client_updated_at: '2026-12-01T01:00:05+00:00' }]), { upserts: [], deletes: [] }, 'already in step');
});

test('a sighting restored from a backup beats an earlier deletion, but not a newer edit or a later deletion', () => {
  const back = local({ restoredAt: '2026-12-10T00:00:00.000Z' });
  const deleted = toRow(local(), '2026-12-06T00:00:00.000Z');
  const { upserts, deletes } = mergeRemote([back], [deleted]);
  assert.deepEqual(deletes, []);
  assert.deepEqual(upserts, [{ ...back, updatedAt: '2026-12-06T00:00:00.001Z' }]);
  assert.equal(pending(upserts).length, 1, 'goes back up');

  const edited = { ...toRow(local()), notes: 'Edited since', client_updated_at: '2026-12-05T00:00:00.000Z' };
  const kept = mergeRemote([back], [edited]).upserts[0];
  assert.deepEqual([kept.notes, kept.hasPhoto, kept.restoredAt], ['Edited since', true, undefined]);

  const later = toRow(local(), '2026-12-11T00:00:00.000Z');
  assert.deepEqual(mergeRemote([back], [later]), { upserts: [], deletes: ['a'] });
});

test('deletions and new sightings carry across', () => {
  const mine = local({ pushedAt: '2026-12-01T01:00:05.000Z' });
  const deleted = { ...toRow(mine, '2026-12-06T00:00:00.000Z') };
  assert.deepEqual(mergeRemote([mine], [deleted]), { upserts: [], deletes: ['a'] });
  assert.deepEqual(mergeRemote([], [deleted]), { upserts: [], deletes: [] }, 'nothing to delete here');
  const fresh = { ...toRow(local({ id: 'b' })), user_id: 'u1' };
  assert.deepEqual(mergeRemote([mine], [fresh]).upserts.map((s) => s.id), ['b']);
  assert.deepEqual(mergeRemote([mine], undefined), { upserts: [], deletes: [] });
});
