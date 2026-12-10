import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayGroup, groupByDay, toLocalInput } from '../../src/js/dates.js';

const now = new Date(2026, 11, 9, 15, 0); // Wed 9 Dec 2026, 3 pm

test('sightings are headed by how long ago they were', () => {
  assert.equal(dayGroup(new Date(2026, 11, 9, 0, 5), now), 'Today');
  assert.equal(dayGroup(new Date(2026, 11, 8, 23, 59), now), 'Yesterday');
  assert.equal(dayGroup(new Date(2026, 11, 4, 9), now), 'This week');
  assert.equal(dayGroup(new Date(2026, 11, 2, 9), now), 'December 2026');
  assert.equal(dayGroup(new Date(2026, 10, 28, 9), now), 'November 2026');
  assert.equal(dayGroup(new Date(2026, 11, 10, 9), now), 'Today', 'a clock slightly ahead still reads as today');
});

test('grouping keeps the order and merges neighbours', () => {
  const dates = [new Date(2026, 11, 9, 8), new Date(2026, 11, 9, 7), new Date(2026, 11, 8, 7), new Date(2026, 10, 3, 7), new Date(2026, 10, 1, 7)];
  assert.deepEqual(groupByDay(dates, (d) => d, now).map((g) => [g.heading, g.items.length]),
    [['Today', 2], ['Yesterday', 1], ['November 2026', 2]]);
});

test('local input value', () => {
  assert.equal(toLocalInput(new Date(2026, 0, 5, 7, 3)), '2026-01-05T07:03');
});
