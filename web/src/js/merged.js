// Field-guide entries that turned out to be a second entry for another bird
// were removed; data/merged_<REGION>.json says which entry replaced each. A
// sighting saved under a removed one (on this device, on the account or in a
// backup) moves to the bird that was kept. Pure, so it runs under
// `node --test`. Mirrored by MergedSpecies.swift on iOS.
import { stamp } from './sync-core.js';

/** `merged`: Map(removed code -> { code, commonName, scientificName }). */
export function moveMerged(sighting, merged) {
  const kept = merged.get(sighting.speciesCode);
  if (!kept) return sighting;
  const at = Date.parse(stamp(sighting));
  return {
    ...sighting,
    speciesCode: kept.code,
    speciesCommonName: kept.commonName,
    speciesSciName: kept.scientificName,
    mlTopPrediction: merged.get(sighting.mlTopPrediction)?.code ?? sighting.mlTopPrediction ?? null,
    // Counts as a change, so the account gets it. Only a millisecond newer, so
    // it never beats a real edit from another device, and every device that
    // moves the same sighting gives it the same time.
    updatedAt: new Date(Number.isNaN(at) ? Date.now() : at + 1).toISOString(),
  };
}
