import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { moveMerged } from '../../src/js/merged.js';
import { mergeRemote, pending, stamp, toRow } from '../../src/js/sync-core.js';

const seed = (name) => JSON.parse(readFileSync(new URL(`../../../DownUnderBirdCollector/Resources/Seeds/${name}_AU.json`, import.meta.url)));
const merged = new Map(Object.entries(seed('merged')));
const saved = (over = {}) => ({
  id: 'a', speciesCode: 'whibros1', speciesCommonName: 'White-browed Scrubwren (AU)', speciesSciName: 'Sericornis frontalis',
  capturedAt: '2026-12-01T01:00:00.000Z', createdAt: '2026-12-01T01:00:05.000Z', updatedAt: '2026-12-01T01:00:05.000Z',
  pushedAt: '2026-12-01T01:00:05.000Z', notes: 'By the dam', mlTopPrediction: null, ...over,
});

test('a sighting of a removed duplicate moves to the kept bird', () => {
  const moved = moveMerged(saved(), merged);
  assert.deepEqual([moved.speciesCode, moved.speciesCommonName], ['wbrsw1', 'White-browed Scrubwren']);
  assert.deepEqual([moved.id, moved.notes, moved.capturedAt], ['a', 'By the dam', '2026-12-01T01:00:00.000Z'], 'the rest stays');
  assert.equal(pending([moved]).length, 1, 'the account is told');
  assert.equal(moveMerged(moved, merged), moved, 'only once');
  const other = saved({ speciesCode: 'emu1' });
  assert.equal(moveMerged(other, merged), other, 'other birds are untouched');
});

test('a move never beats a real edit made elsewhere, and devices agree on it', () => {
  const moved = moveMerged(saved(), merged);
  const edited = { ...toRow(saved({ notes: 'Edited on the tablet' })), client_updated_at: '2026-12-01T01:00:09.000Z' };
  assert.equal(mergeRemote([moved], [edited]).upserts[0].notes, 'Edited on the tablet');
  assert.equal(stamp(moveMerged(saved(), merged)), stamp(moved));
  const pushed = { ...moved, pushedAt: stamp(moved) };
  assert.deepEqual(mergeRemote([pushed], [toRow(moved)]), { upserts: [], deletes: [] }, 'already in step');
});

test('removed entries are gone from every data file and their replacements exist', () => {
  const species = new Map(seed('taxonomy').map((s) => [s.ebirdCode, s]));
  assert.equal(merged.size, 4);
  for (const [removed, kept] of merged) {
    assert.ok(!species.has(removed), removed);
    assert.equal(species.get(kept.code)?.commonName, kept.commonName);
    assert.equal(species.get(kept.code)?.scientificName, kept.scientificName);
  }
  const { tiers, common, order } = seed('rarity');
  const facts = seed('facts');
  const used = [...Object.keys(tiers), ...common, ...order, ...Object.keys(facts), ...Object.values(facts).flatMap((f) => f.similar ?? []),
    ...Object.keys(seed('descriptions')), ...Object.values(seed('inat'))];
  assert.deepEqual([...new Set(used)].filter((code) => !species.has(code)), []);
});

test('no bird is listed twice, and every bird has its data', () => {
  const species = seed('taxonomy');
  for (const key of ['ebirdCode', 'commonName', 'scientificName']) {
    assert.equal(new Set(species.map((s) => s[key].toLowerCase())).size, species.length, key);
  }
  const mapped = new Set(Object.values(seed('inat')));
  assert.deepEqual(species.filter((s) => !mapped.has(s.ebirdCode)).map((s) => s.commonName), []);
});
