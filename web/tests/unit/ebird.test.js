import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toGuideReports } from '../../src/js/ebird-core.js';

test('eBird reports are matched through eBird\'s own codes', () => {
  // As in the real data: eBird's "litwat1" is the Western Wattlebird, but the guide uses it for the Little Wattlebird.
  const ebirdToCode = new Map([['litwat1', 'weswat1'], ['litwat2', 'litwat1']]);
  const guide = {
    litwat1: { commonName: 'Little Wattlebird', scientificName: 'Anthochaera chrysoptera' },
    weswat1: { commonName: 'Western Wattlebird', scientificName: 'Anthochaera lunulata' },
    galah1: { commonName: 'Galah', scientificName: 'Eolophus roseicapilla' },
  };
  const report = (speciesCode, comName) => ({ speciesCode, comName, sciName: 'x', locName: 'Park', obsDt: '2026-12-01 08:00', lat: -33.9, lng: 151.2 });
  const reports = toGuideReports([report('litwat1', 'a'), report('litwat2', 'b'), report('galah1', 'Some other bird')], ebirdToCode, (code) => guide[code] ?? null);
  assert.deepEqual(reports.map((r) => [r.speciesCode, r.comName, r.sciName]), [
    ['weswat1', 'Western Wattlebird', 'Anthochaera lunulata'],
    ['litwat1', 'Little Wattlebird', 'Anthochaera chrysoptera'],
    // Not one of eBird's codes for a guide bird, even though the guide has that code.
    ['ebird-galah1', 'Some other bird', 'x'],
  ]);
  assert.equal(reports[0].locName, 'Park');
  assert.deepEqual(toGuideReports(undefined, ebirdToCode), []);
});
