import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isoDate, toReports } from '../../src/js/inat-core.js';

const taxa = new Map([['12001', 'laukoo1'], ['990', 'galah']]);
const lookup = (code) => ({ laukoo1: { commonName: 'Laughing Kookaburra', scientificName: 'Dacelo novaeguineae' } })[code] ?? null;

test('observations become reports, matched to field-guide species', () => {
  const reports = toReports([
    { observed_on: '2026-12-01', place_guess: 'Hyde Park, Sydney', geojson: { coordinates: [151.21, -33.87] },
      taxon: { id: 12001, name: 'Dacelo novaeguineae', rank_level: 10, preferred_common_name: 'Laughing Kookaburra', ancestor_ids: [1, 3, 12000] } },
    // A subspecies counts as its species (matched through its ancestors); coordinates from "location".
    { observed_on: '2026-11-30', location: '-33.9,151.2',
      taxon: { id: 555, name: 'Eolophus roseicapilla albiceps', rank_level: 5, ancestor_ids: [1, 3, 990] } },
    // Not in the field guide: kept under its own code and iNaturalist's name.
    { observed_on: '2026-11-29', taxon: { id: 777, name: 'Avis incognita', rank_level: 10, preferred_common_name: 'Mystery Bird', ancestor_ids: [1, 3] } },
    // Only identified to genus, or missing a date: left out.
    { observed_on: '2026-11-29', taxon: { id: 12000, name: 'Dacelo', rank_level: 20, ancestor_ids: [1, 3] } },
    { taxon: { id: 12001, name: 'Dacelo novaeguineae', rank_level: 10 } },
    null,
  ], taxa, lookup);
  assert.deepEqual(reports, [
    { speciesCode: 'laukoo1', comName: 'Laughing Kookaburra', sciName: 'Dacelo novaeguineae', locName: 'Hyde Park, Sydney', obsDt: '2026-12-01', lat: -33.87, lng: 151.21, source: 'inat' },
    { speciesCode: 'galah', comName: 'Eolophus roseicapilla albiceps', sciName: 'Eolophus roseicapilla albiceps', locName: null, obsDt: '2026-11-30', lat: -33.9, lng: 151.2, source: 'inat' },
    { speciesCode: 'inat-777', comName: 'Mystery Bird', sciName: 'Avis incognita', locName: null, obsDt: '2026-11-29', lat: null, lng: null, source: 'inat' },
  ]);
  assert.deepEqual(toReports(undefined, taxa), []);
});

test('dates are local YYYY-MM-DD', () => {
  assert.equal(isoDate(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});
