// Birds spotted within 5 km of where you are: your own sightings (always
// available, even offline) plus recent eBird reports (with an API key).
import { EBirdError, getApiKey, recentNearby, setApiKey } from '../ebird.js';
import { RADIUS_KM, daysAgo, parseEbirdDate, summarizeNearby } from '../nearby.js';
import { formatDate, h, speciesImage, toast } from '../ui.js';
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
    ebird: { status: 'idle', reports: [], fetchedAt: null, cached: false, message: '' },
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
    body.replaceChildren(...content(app, state, render, locate, loadReports));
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
      L.circle(here, { radius: RADIUS_KM * 1000, color: '#1f5a46', weight: 2, fillOpacity: 0.06 }).addTo(layers);
      L.circleMarker(here, { radius: 7, color: '#fff', weight: 2, fillColor: '#2f6fd6', fillOpacity: 1 })
        .bindTooltip('You are here').addTo(layers);
      const all = entries(app, state);
      for (const e of all) {
        if (e.report?.lat != null) {
          L.circleMarker([e.report.lat, e.report.lng], { radius: 5, color: '#c8662b', weight: 1, fillOpacity: 0.8 })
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
    if (!getApiKey()) {
      state.ebird = { ...freshState().ebird, status: 'nokey' };
      render();
      return;
    }
    state.ebird = { ...state.ebird, status: 'loading' };
    render();
    try {
      const result = await recentNearby(state.center, { km: RADIUS_KM });
      state.ebird = { status: 'ready', message: '', ...result };
    } catch (err) {
      state.ebird = { ...freshState().ebird, status: 'error', message: err instanceof EBirdError ? err.message : String(err) };
    }
    render();
  };

  root.append(
    h('header.top', h('h1', 'Nearby'), h('button.btn.small', { type: 'button', onclick: locate }, 'Refresh')),
    h('p.muted.small', `Birds spotted within ${RADIUS_KM} km of where you are.`),
    mapHolder,
    body,
  );

  // Re-locate if we've never located, or the fix is more than two minutes old.
  // Otherwise reuse it, fetching eBird reports if a key was added since or
  // the last results are over ten minutes old.
  if (!state.center || Date.now() - state.locatedAt > 120000) {
    locate();
  } else {
    render();
    const stale = !state.ebird.fetchedAt || Date.now() - state.ebird.fetchedAt > 600000;
    if (getApiKey() ? state.ebird.status !== 'ready' || stale : state.ebird.status !== 'nokey') loadReports();
  }

  return { node: root, cleanup: () => map?.remove() };
}

function entries(app, state) {
  if (!state.center) return [];
  return summarizeNearby({
    mine: app.store.sightings,
    reports: state.ebird.reports,
    center: state.center,
    lookup: (code) => app.catalog.get(code),
  });
}

function content(app, state, render, locate, loadReports) {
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
      h('span.muted.small', `${missing.length} you haven’t collected yet`),
    ),
    ebirdNotice(state, loadReports),
    segmented,
    shown.length
      ? h('ul.rows', shown.map((e) => h('li', nearbyRow(app, e))))
      : h('p.empty', state.show === 'missing' && all.length ? 'You’ve collected everything spotted here. Nice!'
        : state.ebird.status === 'nokey' ? 'You haven’t logged a sighting within 5 km yet.' : 'Nothing recorded within 5 km yet.'),
  ];
}

/** Without a key the list only has your own sightings: explain the benefit and take the key right here. */
function keyCard(loadReports) {
  const input = h('input.search', {
    type: 'text', placeholder: 'Paste your eBird key', 'aria-label': 'eBird key',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const save = () => {
    const key = input.value.trim();
    if (!key) return toast('Paste your eBird key first.');
    setApiKey(key);
    toast('Key saved — checking what’s been seen nearby.');
    loadReports();
  };
  return h('div.notice.key-card',
    h('strong', 'See what other birdwatchers are spotting here'),
    h('p', 'So far this shows only your own sightings. Add a free eBird key to list every bird reported within 5 km in the last 30 days, and which ones you still need.'),
    h('ol',
      h('li', h('a', { href: 'https://ebird.org/api/keygen', target: '_blank', rel: 'noopener' }, 'Get a key from eBird ↗'), ' (free account, about a minute)'),
      h('li', 'Paste it here:')),
    h('div.row', input, h('button.btn.small.primary', { type: 'button', onclick: save }, 'Save')),
    h('p.muted.small', 'Kept only in this browser. You can change it in Settings.'));
}

function ebirdNotice(state, loadReports) {
  const e = state.ebird;
  switch (e.status) {
    case 'nokey':
      return keyCard(loadReports);
    case 'loading':
      return h('p.muted.small', 'Checking eBird for recent reports…');
    case 'error':
      return h('p.notice', e.message);
    case 'ready':
      return h('p.muted.small', `Includes eBird reports from the last 30 days${e.cached ? ` (saved ${formatDate(e.fetchedAt)}, offline)` : ''}.`);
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
    details.push(`eBird: ${daysAgo(parseEbirdDate(e.report.obsDt))}${where}`);
  }
  const content = [
    h('div.row-img', speciesImage(app.catalog.picture(e.species), e.name, 'thumb'),
      collected ? h('span.seal.small', { 'aria-hidden': 'true' }, '✓') : null),
    h('div.row-text',
      h('strong', e.name),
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
