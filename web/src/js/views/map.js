// Map of sightings using a vendored copy of Leaflet (cached for offline use).
// Map tiles come from OpenStreetMap and need a connection; pins always show.
import { clusterPoints } from '../nearby.js';
import { backButton, formatDate, h } from '../ui.js';

let leafletPromise;
export function loadLeaflet() {
  leafletPromise ??= new Promise((resolve, reject) => {
    if (window.L) return resolve(window.L);
    const script = document.createElement('script');
    script.src = 'vendor/leaflet/leaflet.js';
    script.onload = () => resolve(window.L);
    script.onerror = () => reject(new Error('Map library failed to load'));
    document.head.append(script);
  });
  return leafletPromise;
}

export const AUSTRALIA = [[-43.8, 112.9], [-10.5, 153.8]];

export function baseMap(L, el) {
  const map = L.map(el, { zoomControl: true, attributionControl: true });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  return map;
}

export function birdIcon(L) {
  return L.divIcon({ className: 'pin', html: '<span><svg class="icon" aria-hidden="true"><use href="icons/sprite.svg#bird"/></svg></span>', iconSize: [32, 32], iconAnchor: [16, 30], popupAnchor: [0, -26] });
}

/** A round pin showing the bird (your photo, else the field-guide picture). */
function pictureIcon(L, url) {
  if (!url) return birdIcon(L);
  const span = h('span', h('img', { src: url, alt: '', crossorigin: 'anonymous' }));
  return L.divIcon({ className: 'pin photo', html: span.outerHTML, iconSize: [40, 40], iconAnchor: [20, 38], popupAnchor: [0, -34] });
}

function countIcon(L, count) {
  return L.divIcon({ className: 'pin cluster', html: `<span>${count}</span>`, iconSize: [40, 40], iconAnchor: [20, 20], popupAnchor: [0, -18] });
}

const popupFor = (s) => h('div',
  h('strong', s.speciesCommonName), h('br'),
  h('span', formatDate(s.capturedAt)), h('br'),
  h('a', { href: `#/sighting/${encodeURIComponent(s.id)}` }, 'View sighting ›'));

/**
 * Draws `sightings` on `layer` as picture pins. Pins that would overlap at the
 * current zoom merge into a numbered pin: tapping it zooms in, or lists the
 * sightings when they are at the same spot. Redrawn whenever the zoom changes;
 * `update(list)` swaps in a new list.
 */
export function sightingPins(L, map, layer, app, initial) {
  let sightings = initial;
  const draw = () => {
    layer.clearLayers();
    const zoom = map.getZoom();
    const points = sightings.map((s) => map.project([s.latitude, s.longitude], zoom));
    for (const group of clusterPoints(points, 38)) {
      const members = group.map((i) => sightings[i]);
      if (members.length === 1) {
        const s = members[0];
        const marker = L.marker([s.latitude, s.longitude], {
          icon: pictureIcon(L, app.catalog.picture(app.catalog.get(s.speciesCode))), title: s.speciesCommonName,
        }).bindPopup(popupFor(s)).addTo(layer);
        // Your own photo replaces the field-guide picture once it has loaded.
        if (s.hasPhoto !== false) {
          app.store.photoURL(s.id, 'thumb').then((url) => { if (url && layer.hasLayer(marker)) marker.setIcon(pictureIcon(L, url)); }).catch(() => {});
        }
        continue;
      }
      const bounds = L.latLngBounds(members.map((s) => [s.latitude, s.longitude]));
      const marker = L.marker(bounds.getCenter(), { icon: countIcon(L, members.length), title: `${members.length} sightings` }).addTo(layer);
      const sameSpot = map.project(bounds.getNorthEast(), map.getMaxZoom()).distanceTo(map.project(bounds.getSouthWest(), map.getMaxZoom())) < 38;
      if (sameSpot || zoom >= map.getMaxZoom()) {
        marker.bindPopup(h('div.pin-list',
          h('strong', `${members.length} sightings here`),
          h('ul', members.slice(0, 8).map((s) => h('li', h('a', { href: `#/sighting/${encodeURIComponent(s.id)}` }, s.speciesCommonName), ` · ${formatDate(s.capturedAt, false)}`))),
          members.length > 8 ? h('span.muted.small', `and ${members.length - 8} more`) : null));
      } else {
        marker.on('click', () => map.fitBounds(bounds, { padding: [50, 50] }));
      }
    }
  };
  map.on('zoomend', draw);
  draw();
  return { update(list) { sightings = list; draw(); } };
}

export async function smallMap(el, sighting, app = null) {
  const L = await loadLeaflet();
  const map = baseMap(L, el);
  const point = [sighting.latitude, sighting.longitude];
  map.setView(point, 14);
  if (app) sightingPins(L, map, L.layerGroup().addTo(map), app, [sighting]);
  else L.marker(point, { icon: birdIcon(L) }).addTo(map);
  return map;
}

export function mapView(app) {
  const located = app.store.sightings.filter((s) => s.latitude != null && s.longitude != null);
  const holder = h('div.bigmap', { role: 'region', 'aria-label': 'Map of your sightings' });
  const note = h('p.mapnote', located.length
    ? (navigator.onLine ? '' : 'Offline: map tiles need internet, but your pins still show.')
    : app.store.sightings.length ? 'None of your sightings have a location yet.' : 'Your sightings will appear here.');

  let map = null;
  requestAnimationFrame(async () => {
    try {
      const L = await loadLeaflet();
      map = baseMap(L, holder);
      const bounds = located.map((s) => [s.latitude, s.longitude]);
      if (bounds.length) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
      else map.fitBounds(AUSTRALIA);
      sightingPins(L, map, L.layerGroup().addTo(map), app, located);
    } catch (err) {
      holder.replaceChildren(h('p.empty', err.message));
    }
  });

  return {
    node: h('section.view.mapview', h('header.top', backButton(app, 'sightings', 'Sightings'), h('h1', 'Map'), h('span.muted.small', `${located.length} pinned`)), holder, note),
    cleanup: () => map?.remove(),
  };
}
