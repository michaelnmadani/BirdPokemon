import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  HOP, MIN_CONFIDENCE, SAMPLE_RATE, WINDOW, amrFrom3gp, amrKind, combine, findTwins, heardToLog, isHeard, isSilent, mapLabels, mergeTwins, microphones, mixToMono, noteWindow, parseLabels, placeShift,
  rank, resample, sigmoid, toLogits, week48, windows,
} from '../../src/js/soundid-core.js';
import { normalizeSpecies } from '../../src/js/model.js';

const labelsPath = new URL('../../../scripts/birdnet/australian-birds.txt', import.meta.url);
const species = JSON.parse(readFileSync(new URL('../../../DownUnderBirdCollector/Resources/Seeds/taxonomy_AU.json', import.meta.url)))
  .map(normalizeSpecies);

test('labels parse into scientific and common names', () => {
  assert.deepEqual(parseLabels('BN03311\tDacelo novaeguineae\tLaughing Kookaburra\n'), [
    { sci: 'Dacelo novaeguineae', common: 'Laughing Kookaburra' },
  ]);
});

test('labels map to field-guide species by common or scientific name', () => {
  const labels = parseLabels([
    'x\tDacelo novaeguineae\tLaughing Kookaburra',
    'x\tZanda funerea\tYellow-tailed Black Cockatoo',    // hyphens differ
    'x\tSpilopelia chinensis\tEastern Spotted Dove',     // only the scientific name agrees
    'x\tCacatua leadbeateri\tPink Cockatoo',             // both differ
    'x\tPoecile atricapillus\tBlack-capped Chickadee',
  ].join('\n'));
  assert.deepEqual(mapLabels(labels, species), ['laukoo1', 'ytblco1', 'spotd1', 'majco1', null]);
});

test('the real BirdNET label list covers nearly all Australian species', () => {
  const labels = parseLabels(readFileSync(labelsPath, 'utf8'));
  assert.equal(labels.length, 1130);
  assert.equal(new Set(mapLabels(labels, species).filter(Boolean)).size, 579);
});

test('two classes of the same bird become one', () => {
  const twins = findTwins(['a', null, 'b', 'a', null, 'a']);
  assert.deepEqual(twins, [[3, 0], [5, 0]]);
  assert.deepEqual(mergeTwins([0.1, 0.2, 0.3, 0.9, 0.5, 0.4], twins, 0), [0.9, 0.2, 0.3, 0, 0.5, 0]);
});

test('confidences become logits, and back', () => {
  const logits = toLogits([0.5, 0.92, 0, 1]);
  assert.equal(logits[0], 0);
  assert.ok(Math.abs(sigmoid(logits[1]) - 0.92) < 1e-9);
  assert.ok(logits[2] < -15 && logits[3] > 15 && logits.every(Number.isFinite));
});

test('digital silence is told from a quiet room', () => {
  assert.ok(isSilent(new Float32Array(10)));
  assert.ok(!isSilent(new Float32Array([0, 0, 1e-4])));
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

test('results combine windows, count each call once, and re-rank by place', () => {
  const heard = new Map();
  const quiet = -10;
  // Class 0 calls through three overlapping windows, then again later; class 1 once, a bit louder.
  [[1, quiet], [1, 1.2], [1, quiet]].forEach((logits, i) => noteWindow(heard, logits, i * 1.5));
  noteWindow(heard, [1, quiet], 30);
  const plain = rank(heard);
  assert.deepEqual(plain.map((e) => [e.index, e.count, e.lastAt, e.unusual]), [[0, 3, 30, false], [1, 1, 1.5, false]]);
  assert.equal(plain[0].confidence, sigmoid(1.5));

  const placed = rank(heard, [0.0001, 0.8]);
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

test('microphones are sorted into the device’s own and the others', () => {
  const mic = (label, deviceId, kind = 'audioinput') => ({ kind, label, deviceId });
  // Android Chrome: the earpiece is the phone too, and the speakerphone one is its main microphone.
  assert.deepEqual(microphones([
    mic('Default', 'default'), mic('Headset earpiece', 'ear'), mic('Speakerphone', 'spk'), mic('Bluetooth headset', 'bt'),
    mic('Wired headset', 'wire'), mic('USB audio', 'usb'), mic('Speaker', 'out', 'audiooutput'),
  ]), { builtIn: { id: 'spk', label: 'Speakerphone' }, others: [
    { id: 'bt', label: 'Bluetooth headset' }, { id: 'wire', label: 'Wired headset' }, { id: 'usb', label: 'USB audio' }] });
  // iPhone and computers
  assert.deepEqual(microphones([mic('iPhone Microphone', 'a'), mic('AirPods Pro', 'b')]),
    { builtIn: { id: 'a', label: 'iPhone Microphone' }, others: [{ id: 'b', label: 'AirPods Pro' }] });
  assert.deepEqual(microphones([
    mic('Default - MacBook Pro Microphone (Built-in)', 'default'), mic('MacBook Pro Microphone (Built-in)', 'm'),
    mic('Yeti Stereo Microphone (046d:0ab7)', 'y'), mic('External Microphone', 'x'),
  ]), { builtIn: { id: 'm', label: 'MacBook Pro Microphone (Built-in)' }, others: [
    { id: 'y', label: 'Yeti Stereo Microphone' }, { id: 'x', label: 'External Microphone' }] });
  // Before microphone access is allowed the browser gives no names: nothing to choose between.
  assert.deepEqual(microphones([mic('', ''), mic('', 'abc')]), { builtIn: null, others: [] });
  assert.deepEqual(microphones(undefined), { builtIn: null, others: [] });
});

test('Log all takes the birds heard for sure, in the field guide, each once', () => {
  const codes = ['laukoo1', 'ausrav1', null, 'galah', 'laukoo1'];
  const codes5 = [...codes, 'galah'];
  const results = [
    { index: 0, confidence: 0.93, count: 2 },
    { index: 1, confidence: MIN_CONFIDENCE, count: 4 },
    { index: 2, confidence: 0.8, count: 3 },    // not in the field guide
    { index: 3, confidence: 0.24, count: 5 },   // too faint: only possibly heard
    { index: 4, confidence: 0.5, count: 2 },    // a second label for the same bird
    { index: 5, confidence: 0.99, count: 1 },   // heard once: only possibly heard
  ];
  assert.equal(codes5.length, 6);
  assert.deepEqual(heardToLog(results, codes5), [
    { code: 'laukoo1', confidence: 0.93 },
    { code: 'ausrav1', confidence: MIN_CONFIDENCE },
  ]);
  // Not twice.
  assert.deepEqual(heardToLog(results, codes5, new Set(['laukoo1'])), [{ code: 'ausrav1', confidence: MIN_CONFIDENCE }]);
  assert.deepEqual(heardToLog([], codes), []);
});

test('a bird is heard for sure only when confident and heard more than once', () => {
  assert.equal(isHeard({ confidence: 0.93, count: 2 }), true);
  assert.equal(isHeard({ confidence: MIN_CONFIDENCE, count: 2 }), true);
  assert.equal(isHeard({ confidence: 0.99, count: 1 }), false);   // one hearing, however clear
  assert.equal(isHeard({ confidence: 0.24, count: 9 }), false);   // often, but faint
  // Two windows that overlap hear one call; two a window apart are two hearings.
  const once = rank(new Map([[0, [{ at: 0, logit: 3 }, { at: 1.5, logit: 3 }]]]));
  const twice = rank(new Map([[0, [{ at: 0, logit: 3 }, { at: 3, logit: 3 }]]]));
  assert.deepEqual([once[0].count, isHeard(once[0])], [1, false]);
  assert.deepEqual([twice[0].count, isHeard(twice[0])], [2, true]);
});
