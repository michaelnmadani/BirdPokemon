import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  HOP, SAMPLE_RATE, WINDOW, amrFrom3gp, amrKind, combine, fixBatchSize, mapLabels, mixToMono, noteWindow, parseLabels, placeShift, rank, resample, sigmoid, week48, windows,
} from '../../src/js/soundid-core.js';
import { normalizeSpecies } from '../../src/js/model.js';

const labelsPath = new URL('../../../models/birdnet/BirdNET_GLOBAL_6K_V2.4_Labels.txt', import.meta.url);
const species = JSON.parse(readFileSync(new URL('../../../DownUnderBirdCollector/Resources/Seeds/taxonomy_AU.json', import.meta.url)))
  .map(normalizeSpecies);

test('labels parse into scientific and common names, flagging non-birds', () => {
  const labels = parseLabels('Dacelo novaeguineae_Laughing Kookaburra\nEngine_Engine\n');
  assert.deepEqual(labels, [
    { sci: 'Dacelo novaeguineae', common: 'Laughing Kookaburra', isBird: true },
    { sci: 'Engine', common: 'Engine', isBird: false },
  ]);
});

test('labels map to field-guide species by scientific or common name', () => {
  const labels = parseLabels([
    'Dacelo novaeguineae_Laughing Kookaburra',
    'Calyptorhynchus funereus_Yellow-tailed Black-Cockatoo', // eBird now uses Zanda
    'Streptopelia chinensis_Spotted Dove',                   // both names differ
    'Poecile atricapillus_Black-capped Chickadee',
    'Engine_Engine',
  ].join('\n'));
  assert.deepEqual(mapLabels(labels, species), ['laukoo1', 'ytblco1', 'spotd1', null, null]);
});

test('the real BirdNET label list covers most Australian species', { skip: !existsSync(labelsPath) && 'run scripts/birdnet/fetch-model.sh' }, () => {
  const labels = parseLabels(readFileSync(labelsPath, 'utf8'));
  assert.equal(labels.length, 6522);
  const mapped = new Set(mapLabels(labels, species).filter(Boolean));
  assert.ok(mapped.size >= 365, `only ${mapped.size} species mapped`);
});

test('sigmoid', () => {
  assert.equal(sigmoid(0), 0.5);
  assert.ok(sigmoid(100) <= 1 && sigmoid(-100) >= 0);
});

test('audio helpers', () => {
  assert.deepEqual(Array.from(mixToMono([new Float32Array([1, 0]), new Float32Array([0, 1])])), [0.5, 0.5]);
  const up = resample(new Float32Array(44100).fill(0.25), 44100);
  assert.equal(up.length, SAMPLE_RATE);
  assert.ok(Math.abs(up[1000] - 0.25) < 1e-6);
  const w = windows(new Float32Array(WINDOW * 2 + SAMPLE_RATE * 1.2));
  assert.deepEqual(w.map((c) => c.start / HOP), [0, 1, 2, 3], 'a window every 1.5 s, the last one padded to cover the tail');
  assert.ok(w.every((c) => c.samples.length === WINDOW));
  assert.equal(windows(new Float32Array(WINDOW + 100)).length, 1, 'tails under a second are dropped');
  assert.equal(windows(new Float32Array(SAMPLE_RATE * 2)).length, 1, 'a short recording is padded');
  assert.equal(windows(new Float32Array(SAMPLE_RATE / 2)).length, 0);
});

test('a second window lifts a bird a little, a one-off sinks a little', () => {
  assert.equal(combine([1, 1]), 1.5);
  assert.equal(combine([1]), 0.5);
  assert.equal(combine([1, -20]), combine([1]));
  assert.ok(combine([1, 0]) > 1 && combine([1, 0]) < combine([1, 1]));
});

test('BirdNET weeks: four to a month', () => {
  assert.deepEqual([[0, 1], [0, 7], [0, 8], [0, 31], [11, 31]].map(([m, d]) => week48(new Date(2026, m, d))), [1, 1, 2, 4, 48]);
});

test('birds unlikely here are marked down, within limits; likely ones are left alone', () => {
  assert.equal(placeShift(null), 0);
  assert.equal(Math.abs(placeShift(0.9)), 0);
  assert.ok(placeShift(0.005) < -0.5 && placeShift(0.0001) < -2 && placeShift(0) >= -6);
});

test('open batch sizes in a model file are fixed at 1', () => {
  const file = new Int32Array([2, -1, 3, 7, -1, 2, 5, 3]);
  fixBatchSize(new Uint8Array(file.buffer));
  assert.deepEqual([...file], [2, 1, 3, 7, -1, 2, 5, 3]);
});

test('results combine windows, count each call once, and re-rank by place', () => {
  const heard = new Map();
  const quiet = -10;
  // Class 0 calls through three overlapping windows, then again later; class 1 once, a bit louder; class 2 isn't a bird.
  [[1, quiet, 9], [1, 1.2, 9], [1, quiet, 9]].forEach((logits, i) => noteWindow(heard, logits, i * 1.5, (k) => k !== 2));
  noteWindow(heard, [1, quiet, 9], 30, (k) => k !== 2);
  const plain = rank(heard);
  assert.deepEqual(plain.map((e) => [e.index, e.count, e.lastAt, e.unusual]), [[0, 3, 30, false], [1, 1, 1.5, false]]);
  assert.equal(plain[0].confidence, sigmoid(1.5));

  const placed = rank(heard, [0.0001, 0.8, 0.8]);
  assert.deepEqual(placed.map((e) => [e.index, e.unusual]), [[1, false], [0, true]]);
  assert.ok(placed[1].confidence < plain[0].confidence);
});

const fixtureBytes = (name) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));

test('AMR files are recognised by their header', () => {
  assert.equal(amrKind(fixtureBytes('noise-nb.amr')), 'nb');
  assert.equal(amrKind(fixtureBytes('noise-wb.amr')), 'wb');
  assert.equal(amrKind(fixtureBytes('call.wav')), null);
  assert.equal(amrKind(new Uint8Array(3)), null);
});

test('the AMR track of a 3GP recording comes out as a plain .amr file', () => {
  // noise-nb.3gp is noise-nb.amr copied into a 3GP container by ffmpeg
  assert.deepEqual(amrFrom3gp(fixtureBytes('noise-nb.3gp')), fixtureBytes('noise-nb.amr'));
  assert.equal(amrFrom3gp(fixtureBytes('noise-nb.amr')), null);
  assert.equal(amrFrom3gp(fixtureBytes('call.wav')), null);
});
