import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { centreSquare, cropSquare, dequantize, latinStem, mapLabels, parseLabels, suggestions, weighByPlace } from '../../src/js/photoid-core.js';
import { normalizeSpecies } from '../../src/js/model.js';

const resources = new URL('../../../DownUnderBirdCollector/Resources/', import.meta.url);
const species = JSON.parse(readFileSync(new URL('Seeds/taxonomy_AU.json', resources))).map(normalizeSpecies);
const labels = parseLabels(readFileSync(new URL('ML/BirdPhotoClassifier_labels.txt', resources), 'utf8'));

test('labels parse into scientific and common names', () => {
  assert.equal(labels.length, 551);
  assert.deepEqual(parseLabels('Dacelo novaeguineae (Laughing Kookaburra)\nbackground\n'), [
    { sci: 'Dacelo novaeguineae', common: 'Laughing Kookaburra' },
    { sci: 'background', common: '' },
  ]);
});

test('Latin gender endings are ignored when matching', () => {
  assert.equal(latinStem('Threskiornis moluccus'), latinStem('Threskiornis molucca'));
});

test('every model class is a different field-guide species', () => {
  const codes = mapLabels(labels, species);
  assert.equal(new Set(codes.filter(Boolean)).size, 551);
  assert.ok(codes.every(Boolean));
  const codeOf = (sci) => codes[labels.findIndex((l) => l.sci === sci)];
  assert.equal(codeOf('Dacelo novaeguineae'), 'laukoo1');
  assert.equal(codeOf('Sericornis frontalis'), 'wbrsw1');
  assert.equal(codeOf('Amytornis dorotheae'), 'cargra1');
});

test('labels match renamed species and Latin gender endings', () => {
  const old = parseLabels('Threskiornis moluccus (Australian Ibis)\nArdea alba modesta (Eastern Great Egret)\nArdea alba (Great Egret)\nTurdus migratorius (American Robin)\nbackground\n');
  assert.deepEqual(mapLabels(old, species), ['auwhib1', 'greeg1', 'greeg1', null, null]);
});

test('suggestions are listed birds only, best first, flagged when unsure', () => {
  const codes = [null, 'laukoo1', 'galah', null, 'laukoo1'];
  assert.deepEqual(suggestions([0.01, 0.8, 0.06, 0.1, 0.03], codes),
    { suggestions: [{ code: 'laukoo1', confidence: 0.8 }, { code: 'galah', confidence: 0.06 }], unsure: false });
  // Best guess is a bird that isn't in the list (e.g. another region's).
  const foreign = suggestions([0.9, 0.04, 0.06, 0, 0], codes);
  assert.deepEqual(foreign.suggestions.map((s) => s.code), ['galah']);
  assert.equal(foreign.unsure, true);
  assert.deepEqual(suggestions([0.97, 0.01, 0.02, 0, 0], codes).suggestions, []);
  // The model's best guess is under 50%.
  const unsure = suggestions([0, 0.45, 0.3, 0, 0.1], codes);
  assert.deepEqual(unsure.suggestions.map((s) => s.code), ['laukoo1', 'galah']);
  assert.equal(unsure.unsure, true);
  assert.equal(suggestions([0, 0.5, 0.3, 0, 0], codes).unsure, false);
});

test('dequantize and centre crop', () => {
  assert.deepEqual(Array.from(dequantize(new Uint8Array([0, 128, 255]))), [0, 0.5, 255 / 256]);
  assert.deepEqual(centreSquare(400, 286), { sx: 57, sy: 0, size: 286 });
  assert.deepEqual(centreSquare(300, 500), { sx: 0, sy: 100, size: 300 });
});

test('a chosen area becomes a square inside the photo', () => {
  assert.deepEqual(cropSquare(400, 286), centreSquare(400, 286), 'no choice = centre square');
  assert.deepEqual(cropSquare(1000, 500, { cx: 0.5, cy: 0.5, size: 0.4 }), { sx: 400, sy: 150, size: 200 });
  assert.deepEqual(cropSquare(1000, 500, { cx: 0.02, cy: 0.99, size: 0.4 }), { sx: 0, sy: 300, size: 200 }, 'kept inside');
  assert.deepEqual(cropSquare(1000, 500, { cx: 0.5, cy: 0.5, size: 5 }), { sx: 250, sy: 0, size: 500 }, 'no bigger than the photo');
});

test('suggestions are weighed by how likely each bird is at the place', () => {
  const near = (actual, expected) => assert.ok(actual.every((v, i) => Math.abs(v - expected[i]) < 1e-6), `${[...actual]} ~ ${expected}`);
  const codes = ['here', 'rarelyhere', 'neverhere', 'notcovered', null];
  const chances = new Map([['here', 0.9], ['rarelyhere', 0.1], ['neverhere', 0]]);
  // A bird that is never there keeps a little (2%); one the place model doesn't cover counts as a coin toss.
  near(weighByPlace([0.2, 0.2, 0.2, 0.2, 0.2], codes, chances), [0.9, 0.1, 0.02, 0.5, 0.5].map((w) => w / 2.02));
  // A look-alike that lives elsewhere gives way to the local bird.
  const { suggestions: found, unsure } = suggestions(weighByPlace([0.4, 0, 0.45, 0, 0], codes, chances), codes);
  assert.deepEqual(found.map((s) => s.code), ['here']);
  assert.equal(unsure, false);
  near(weighByPlace([0, 0, 0, 0, 0], codes, chances), [0, 0, 0, 0, 0]);
});
