// Live check that iNaturalist still answers the Nearby request in the shape
// js/inat-core.js expects. Run by CI as a non-blocking step (the browser tests
// use canned responses, so this is what notices an API change).
//   node scripts/check-inat.mjs
import { readFileSync } from 'node:fs';
import { isoDate, toReports } from '../src/js/inat-core.js';

const taxa = new Map(Object.entries(JSON.parse(readFileSync(new URL('../../DownUnderBirdCollector/Resources/Seeds/inat_AU.json', import.meta.url), 'utf8'))));
const url = new URL('https://api.inaturalist.org/v1/observations');
for (const [k, v] of Object.entries({
  lat: '-33.87', lng: '151.21', radius: '6', iconic_taxa: 'Aves', quality_grade: 'research',
  d1: isoDate(new Date(Date.now() - 30 * 86400000)), order_by: 'observed_on', order: 'desc', per_page: '200', page: '1',
})) url.searchParams.set(k, v);

const resp = await fetch(url, { headers: { 'User-Agent': 'DownUnderBirdCollector-Check/1.0 (github.com/michaelnmadani/BirdPokemon)' } });
if (!resp.ok) throw new Error(`iNaturalist returned ${resp.status}`);
const data = await resp.json();
const reports = toReports(data.results, taxa);
const inGuide = reports.filter((r) => !r.speciesCode.startsWith('inat-'));
const located = reports.filter((r) => r.lat != null && r.lng != null);
console.log(`${data.total_results} observations near Sydney in 30 days; ${data.results.length} on this page -> ${reports.length} reports, `
  + `${inGuide.length} matched to the field guide, ${located.length} with coordinates, ${new Set(inGuide.map((r) => r.speciesCode)).size} species.`);
console.log('First:', JSON.stringify(reports[0]));
if (!reports.length || inGuide.length < reports.length * 0.8 || located.length < reports.length * 0.8) {
  throw new Error('The response no longer matches what the app expects.');
}
