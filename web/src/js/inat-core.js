// Turning iNaturalist observations into the "report" shape the Nearby screen
// uses. Pure, so it runs under `node --test`.

/** Local date as "YYYY-MM-DD". */
export function isoDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** [lat, lng] of an observation, or null when it has none. */
function coordinates(obs) {
  const point = obs.geojson?.coordinates;
  if (Array.isArray(point) && point.length === 2) return [Number(point[1]), Number(point[0])];
  const [lat, lng] = String(obs.location ?? '').split(',').map(Number);
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
}

/**
 * iNaturalist observations -> reports: { speciesCode, comName, sciName,
 * locName, obsDt, lat, lng, source: 'inat' }.
 *
 * `taxonToCode` maps iNaturalist taxon ids (as strings) to field-guide species
 * codes, covering each species and its subspecies. Birds outside the field
 * guide get a code of their own ("inat-<id>"). Identifications coarser than
 * species (a genus, "ducks") are left out.
 */
export function toReports(observations, taxonToCode, lookup = () => null) {
  const reports = [];
  for (const obs of observations ?? []) {
    const taxon = obs?.taxon;
    if (!taxon?.id || !obs.observed_on) continue;
    if (typeof taxon.rank_level === 'number' && taxon.rank_level > 10) continue;
    const ids = [taxon.id, ...[...(taxon.ancestor_ids ?? [])].reverse()].map(String);
    const code = ids.map((id) => taxonToCode.get(id)).find(Boolean);
    const species = code ? lookup(code) : null;
    const point = coordinates(obs);
    reports.push({
      speciesCode: code ?? `inat-${taxon.id}`,
      comName: species?.commonName ?? taxon.preferred_common_name ?? taxon.name,
      sciName: species?.scientificName ?? taxon.name,
      locName: obs.place_guess ?? null,
      obsDt: obs.observed_on,
      lat: point?.[0] ?? null,
      lng: point?.[1] ?? null,
      source: 'inat',
    });
  }
  return reports;
}
