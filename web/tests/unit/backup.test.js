import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reminderDue, unsavedCount } from '../../src/js/backup-core.js';

const at = (day) => new Date(2026, 11, day).toISOString();
const sightings = [1, 2, 3, 4, 5, 6].map((day) => ({ createdAt: at(day), capturedAt: at(day) }));

test('sightings since the last backup are counted, including edited ones', () => {
  assert.equal(unsavedCount(sightings, null), 6);
  assert.equal(unsavedCount(sightings, at(4)), 2);
  const edited = [...sightings.slice(0, 5), { createdAt: at(1), updatedAt: at(9) }];
  assert.equal(unsavedCount(edited, at(5)), 1, 'an old sighting edited after the backup counts');
});

test('the reminder waits for five unsaved sightings and respects a snooze', () => {
  const now = new Date(2026, 11, 10);
  assert.equal(reminderDue({ sightings, now }), true);
  assert.equal(reminderDue({ sightings: sightings.slice(0, 4), now }), false);
  assert.equal(reminderDue({ sightings, lastBackupAt: at(3), now }), false, 'three unsaved is not enough');
  assert.equal(reminderDue({ sightings, snoozedUntil: at(20), now }), false);
  assert.equal(reminderDue({ sightings, snoozedUntil: at(9), now }), true, 'the snooze ran out');
});
