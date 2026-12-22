import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestMonths, birdOfTheDay, dayNumber, groupProgress, milestoneSpan, milestonesFor, progress, unlocked } from '../../src/js/rewards.js';

test('milestones end with the whole list', () => {
  assert.equal(milestonesFor(500).at(-1).count, 500);
  assert.deepEqual(milestonesFor(12).map((m) => m.count), [1, 5, 10, 12]);
});

test('progress names the next milestone', () => {
  assert.deepEqual(progress(0, 500).next.count, 1);
  const p = progress(7, 500);
  assert.equal(p.next.name, 'Backyard birder');
  assert.equal(p.toGo, 3);
  assert.deepEqual(p.reached.map((m) => m.count), [1, 5]);
  assert.equal(progress(500, 500).next, null);
});

test('a milestone unlocks only when it is crossed', () => {
  assert.equal(unlocked(9, 10, 500).name, 'Backyard birder');
  assert.equal(unlocked(10, 11, 500), null);
  assert.equal(unlocked(0, 1, 500).name, 'First find');
  assert.equal(unlocked(499, 500, 500).name, 'Complete collection');
});

test('group progress covers curated groups only', () => {
  const groups = [
    { id: 'a', name: 'A', kind: 'group', species: [{ ebirdCode: 'x' }, { ebirdCode: 'y' }] },
    { id: 'g', name: 'G', kind: 'genus', species: [{ ebirdCode: 'x' }] },
  ];
  assert.deepEqual(groupProgress(groups, (c) => c === 'x'), [{ id: 'a', name: 'A', have: 1, total: 2, complete: false }]);
  assert.equal(groupProgress(groups, () => true)[0].complete, true);
});

test('bird of the day is an uncollected, common bird and stable for the day', () => {
  const species = ['a', 'b', 'c', 'd'].map((ebirdCode) => ({ ebirdCode }));
  const rarity = new Map([['a', 1], ['b', 1], ['c', 3], ['d', 2]]);
  const morning = new Date(2026, 10, 29, 6);
  const evening = new Date(2026, 10, 29, 22);
  const pick = birdOfTheDay(species, (c) => c === 'a', rarity, morning);
  assert.equal(pick.ebirdCode, 'b', 'the only uncollected common bird');
  assert.equal(birdOfTheDay(species, (c) => c === 'a', rarity, evening), pick);
  assert.equal(dayNumber(new Date(2026, 10, 30, 0, 1)) - dayNumber(evening), 1);
  assert.equal(birdOfTheDay(species, (c) => c !== 'c', rarity, morning).ebirdCode, 'c', 'falls back to rarer birds');
  assert.equal(birdOfTheDay(species, () => true, rarity), null);
  assert.ok(birdOfTheDay(species, () => false, new Map(), morning), 'works without rarity data');
  // Collecting a different bird doesn't change today's pick.
  const many = Array.from({ length: 30 }, (_, i) => ({ ebirdCode: `s${i}` }));
  const common = new Map(many.map((s) => [s.ebirdCode, 1]));
  const today = birdOfTheDay(many, () => false, common, morning).ebirdCode;
  for (const other of many.map((s) => s.ebirdCode).filter((c) => c !== today)) {
    assert.equal(birdOfTheDay(many, (c) => c === other, common, morning).ebirdCode, today);
  }
  assert.notEqual(birdOfTheDay(many, (c) => c === today, common, morning).ebirdCode, today, 'collecting it moves on to the next');
});

test('the stretch to the next badge runs from the last milestone reached', () => {
  assert.deepEqual(milestoneSpan(0, 500), { from: 0, to: 1 });
  assert.deepEqual(milestoneSpan(26, 500), { from: 25, to: 50 });
  assert.deepEqual(milestoneSpan(450, 500), { from: 400, to: 500 });
  assert.deepEqual(milestoneSpan(500, 500), { from: 500, to: 500 });
});

test('best months finds the busy season, even across the new year', () => {
  assert.equal(bestMonths([10, 10, 20, 30, 50, 80, 100, 90, 60, 30, 20, 10]), 'Jun to Aug');
  assert.equal(bestMonths([90, 80, 20, 10, 10, 10, 10, 10, 10, 30, 75, 100]), 'Nov to Feb');
  assert.equal(bestMonths([10, 10, 10, 100, 10, 10, 10, 10, 10, 10, 10, 10]), 'Apr');
  assert.equal(bestMonths(new Array(12).fill(100)), null);
  assert.equal(bestMonths([60, 55, 62, 80, 63, 60, 63, 72, 100, 99, 80, 60]), null, 'a resident with a mild spring bump');
});
