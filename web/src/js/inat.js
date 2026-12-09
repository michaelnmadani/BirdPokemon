// Recent bird sightings near a point from iNaturalist: research-grade
// observations from the last 30 days. No account or key is needed. The last
// result is cached so the Nearby screen still has something offline.
import { isoDate, toReports } from './inat-core.js';

const CACHE_STORAGE = 'inatNearbyCache';
const PER_PAGE = 200; // the API's maximum
const MAX_PAGES = 2;

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** -> { reports, fetchedAt: Date, cached: boolean } */
export async function recentNearby(center, { km = 5, days = 30, taxonToCode = new Map(), lookup } = {}) {
  const url = new URL('https://api.inaturalist.org/v1/observations');
  // Rounded to ~1 km: plenty for a 5 km search, and less precise than your actual spot.
  url.searchParams.set('lat', center.lat.toFixed(2));
  url.searchParams.set('lng', center.lon.toFixed(2));
  // +1 km covers the rounding; the app then keeps only reports within `km` of you.
  url.searchParams.set('radius', String(km + 1));
  url.searchParams.set('iconic_taxa', 'Aves');
  url.searchParams.set('quality_grade', 'research');
  url.searchParams.set('d1', isoDate(new Date(Date.now() - days * 86400000)));
  url.searchParams.set('order_by', 'observed_on');
  url.searchParams.set('order', 'desc');
  url.searchParams.set('per_page', String(PER_PAGE));
  try {
    const observations = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      url.searchParams.set('page', String(page));
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`iNaturalist returned ${resp.status}`);
      const data = await resp.json();
      observations.push(...(data.results ?? []));
      if (observations.length >= (data.total_results ?? 0) || !(data.results ?? []).length) break;
    }
    const reports = toReports(observations, taxonToCode, lookup);
    const fetchedAt = new Date();
    storage()?.setItem(CACHE_STORAGE, JSON.stringify({ center, reports, fetchedAt: fetchedAt.toISOString() }));
    return { reports, fetchedAt, cached: false };
  } catch (err) {
    const cached = cachedNear(center);
    if (cached) return cached;
    throw new Error(/returned/.test(err.message) ? err.message : 'Couldn’t reach iNaturalist — you may be offline.');
  }
}

function cachedNear(center) {
  try {
    const raw = JSON.parse(storage()?.getItem(CACHE_STORAGE) ?? 'null');
    if (!raw) return null;
    // Only reuse it if it was fetched for (roughly) the same place.
    if (Math.abs(raw.center.lat - center.lat) > 0.02 || Math.abs(raw.center.lon - center.lon) > 0.02) return null;
    return { reports: raw.reports, fetchedAt: new Date(raw.fetchedAt), cached: true };
  } catch {
    return null;
  }
}
