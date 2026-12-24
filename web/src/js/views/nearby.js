// Birds spotted within 5 km of where you are: your own sightings (always
// available, even offline) plus what other people reported in the last 30
// days — from iNaturalist (no key needed) and, with an API key, eBird.
import { getApiKey, recentNearby as ebirdNearby } from '../ebird.js';
import { toGuideReports } from '../ebird-core.js';
import { recentNearby as inatNearby } from '../inat.js';
import { RADIUS_KM, daysAgo, parseEbirdDate, summarizeNearby } from '../nearby.js';
import { formatDate, h, speciesImage } from '../ui.js';
import { baseMap, loadLeaflet, sightingPins } from './map.js';

const SHOW = [
  { id: 'all', label: 'Everything' },
  { id: 'missing', label: 'Not collected yet' },
];

function freshState() {
  return {
    center: null,         // { lat, lon, accuracy }
    locatedAt: 0,
    locStatus: 'idle',    // 'idle' | 'locating' | 'ready' | 'error'
    locMessage: '',
    // What other people reported: { status: 'idle' | 'loading' | 'ready' | 'error', reports, sources, … }
    others: { status: 'idle', reports: [], sources: [], fetchedAt: null, cached: false, message: '' },
    show: 'all',
  };
}

export function nearbyView(app) {
  const state = app.viewState('nearby', freshState);
  const root = h('section.view.nearby');
  const mapHolder = h('div.nearmap', { role: 'region', 'aria-label': 'Map of birds spotted within 5 km' });
  const body = h('div');
  let map = null;
  let layers = null;
  let fittedTo = null;
  let mine = [];
  let pins = null;
  let pinLayer = null;

  const render = () => {
    body.replaceChildren(...content(app, state, render, locate));
    drawMap();
  };

  const drawMap = async () => {
    if (!state.center) return;
    try {
      const L = await loadLeaflet();
      if (!map) {
        map = baseMap(L, mapHolder);
        layers = L.layerGroup().addTo(map);
      }
      layers.clearLayers();
      const here = [state.center.lat, state.center.lon];
      L.circle(here, { radius: RADIUS_KM * 1000, color: '#c22d5b', weight: 2, fillOpacity: 0.06 }).addTo(layers);
      L.circleMarker(here, { radius: 7, color: '#fff', weight: 2, fillColor: '#2f6fd6', fillOpacity: 1 })
        .bindTooltip('You are here').addTo(layers);
      const all = entries(app, state);
      for (const e of all) {
        if (e.report?.lat != null) {
          L.circleMarker([e.report.lat, e.report.lng], { radius: 5, color: '#8646cf', weight: 1, fillOpacity: 0.8 })
            .bindPopup(`<strong>${escapeHtml(e.name)}</strong><br>${escapeHtml(e.report.locName ?? '')}`).addTo(layers);
        }
      }
      mine = all.flatMap((e) => e.mine);
      // Only re-fit when the location changes, so panning isn't undone by updates.
      const key = here.join();
      if (fittedTo !== key) {
        // Bounds from the coordinate itself: a circle can't measure itself before the map has a view.
        map.fitBounds(L.latLng(here).toBounds(RADIUS_KM * 2000), { padding: [8, 8] });
        fittedTo = key;
      }
      // Your sightings: picture pins that merge when they would overlap.
      if (!pins) {
        pinLayer = L.layerGroup().addTo(map);
        pins = sightingPins(L, map, pinLayer, app, mine);
      } else {
        pins.update(mine);
      }
    } catch (err) {
      mapHolder.replaceChildren(h('p.empty', err.message));
    }
  };

  const locate = () => {
    if (!('geolocation' in navigator)) {
      Object.assign(state, { locStatus: 'error', locMessage: 'Location isn’t available in this browser.' });
      render();
      return;
    }
    state.locStatus = 'locating';
    render();
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.center = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy };
        state.locatedAt = Date.now();
        state.locStatus = 'ready';
        render();
        loadReports();
      },
      (err) => {
        state.locStatus = 'error';
        state.locMessage = err.code === err.PERMISSION_DENIED
          ? 'Location permission is off. Allow it to see birds spotted around you.'
          : 'Couldn’t get a location fix.';
        render();
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 120000 },
    );
  };

  const loadReports = async () => {
    state.others = { ...state.others, status: 'loading' };
    render();
    const { lat, lon } = state.center;
    // iNaturalist always; eBird too when there's a key. Either can fail without losing the other.
    const lookup = (code) => app.catalog.get(code);
    const asked = [
      ['iNaturalist', inatNearby({ lat, lon }, { km: RADIUS_KM, taxonToCode: app.catalog.inatTaxa, lookup })],
      ...(getApiKey() ? [['eBird', ebirdNearby({ lat, lon }, { km: RADIUS_KM })
        .then((found) => ({ ...found, reports: toGuideReports(found.reports, app.catalog.ebirdCodes, lookup) }))]] : []),
    ];
    const settled = await Promise.allSettled(asked.map(([, promise]) => promise));
    const good = settled.map((r, i) => (r.status === 'fulfilled' ? { name: asked[i][0], ...r.value } : null)).filter(Boolean);
    const failed = settled.map((r, i) => (r.status === 'rejected' ? `${asked[i][0]}: ${r.reason?.message ?? r.reason}` : null)).filter(Boolean);
    state.others = good.length
      ? {
        status: 'ready',
        reports: good.flatMap((g) => g.reports),
        sources: good.map((g) => g.name),
        fetchedAt: new Date(Math.min(...good.map((g) => g.fetchedAt.getTime()))),
        cached: good.some((g) => g.cached),
        message: failed.join(' '),
      }
      : { ...freshState().others, status: 'error', message: failed.join(' ') };
    render();
  };

  root.append(
    h('header.top', h('h1', 'Nearby'), h('button.btn.small', { type: 'button', onclick: locate }, 'Refresh')),
    h('p.muted.small', `Birds spotted within ${RADIUS_KM} km of where you are.`),
    mapHolder,
    body,
  );

  // Re-locate if we've never located, or the fix is more than two minutes old.
  // Otherwise reuse it, fetching other people's reports again if the last
  // results are over ten minutes old.
  if (!state.center || Date.now() - state.locatedAt > 120000) {
    locate();
  } else {
    render();
    const stale = !state.others.fetchedAt || Date.now() - state.others.fetchedAt > 600000;
    // Also when an eBird key was added or removed since the last look.
    const wantsEbird = Boolean(getApiKey());
    if (state.others.status !== 'ready' || stale || wantsEbird !== state.others.sources.includes('eBird')) loadReports();
  }

  return { node: root, cleanup: () => map?.remove() };
}

function entries(app, state) {
  if (!state.center) return [];
  return summarizeNearby({
    mine: app.store.sightings,
    reports: state.others.reports,
    center: state.center,
    lookup: (code) => app.catalog.get(code),
  });
}

function content(app, state, render, locate) {
  if (state.locStatus === 'locating' && !state.center) return [h('p.empty', 'Finding your location…')];
  if (state.locStatus === 'error' && !state.center) {
    return [h('div.empty-state', h('p', state.locMessage), h('button.btn.primary', { type: 'button', onclick: locate }, 'Try again'))];
  }
  if (!state.center) return [];

  const all = entries(app, state);
  const missing = all.filter((e) => !app.store.isCollected(e.code));
  const shown = state.show === 'missing' ? missing : all;

  const segmented = h('div.segmented.two', { role: 'tablist' }, SHOW.map((opt) =>
    h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(state.show === opt.id),
      onclick: () => { state.show = opt.id; render(); },
    }, opt.label)));

  return [
    h('div.progress-card',
      h('strong', `${all.length} species spotted within ${RADIUS_KM} km`),
      h('span.muted.small', missing.length ? `${missing.length} you haven’t collected yet` : all.length ? 'You’ve collected them all' : 'Nothing reported yet'),
    ),
    othersNotice(state),
    segmented,
    shown.length
      ? h('ul.rows', shown.map((e) => h('li', nearbyRow(app, e))))
      : h('p.empty', state.show === 'missing' && all.length ? 'You’ve collected everything spotted here. Nice!'
        : 'Nothing recorded within 5 km yet.'),
  ];
}

/** Where the other people's reports came from, or why there are none. */
function othersNotice(state) {
  const o = state.others;
  switch (o.status) {
    case 'loading':
      return h('p.muted.small', 'Checking what other people have spotted nearby…');
    case 'error':
      return h('p.notice', `Showing only your own sightings. ${o.message}`);
    case 'ready':
      return h('p.muted.small',
        `Includes what other people reported in the last 30 days (${o.sources.join(' and ')})`,
        o.cached ? ` — saved ${formatDate(o.fetchedAt)}, offline.` : '.',
        o.message ? ` ${o.message}` : '');
    default:
      return null;
  }
}

function nearbyRow(app, e) {
  const collected = app.store.isCollected(e.code);
  const details = [];
  if (e.mine.length) details.push(`You: ${e.mine.length} sighting${e.mine.length > 1 ? 's' : ''}`);
  if (e.report) {
    const where = e.report.locName ? ` · ${e.report.locName}` : '';
    details.push(`${e.report.source === 'inat' ? 'iNaturalist' : 'eBird'}: ${daysAgo(parseEbirdDate(e.report.obsDt))}${where}`);
  }
  const content = [
    h('div.row-img', speciesImage(app.catalog.picture(e.species), e.name, 'thumb'),
      collected ? h('span.seal.small', { 'aria-hidden': 'true' }, '✓') : null),
    h('div.row-text',
      h('span.title-line', h('strong', e.name), !collected && e.species ? h('span.pill.first-find', 'New for you') : null),
      h('em.muted.small', e.sciName ?? ''),
      details.map((d) => h('span.meta', d)),
      !e.species ? h('span.meta', 'Not in the field guide yet') : null,
    ),
  ];
  const label = `${e.name}${collected ? ', collected' : ', not collected yet'}`;
  return e.species
    ? h('a.species-row', { href: `#/species/${encodeURIComponent(e.code)}`, 'aria-label': label }, content)
    : h('div.species-row', { 'aria-label': label }, content);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
