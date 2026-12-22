import { groupByDay, toLocalInput } from '../dates.js';
import { READ_ONLY } from '../mode.js';
import { emptyCriteria, matches } from '../model.js';
import { backButton, confirmDialog, formatCoord, formatDate, h, sightingPicture, toast } from '../ui.js';
import { galah } from '../motion.js';
import { speciesRow } from './guide.js';
import { AUSTRALIA, baseMap, birdIcon, loadLeaflet, smallMap } from './map.js';

/** "Heard · No photo · Swooped the dog…" — what's worth knowing at a glance. */
function rowNote(s) {
  const parts = [];
  if (s.identifiedBy === 'sound') parts.push('Heard');
  else if (s.photoElsewhere) parts.push('Photo on another device');
  else if (s.hasPhoto === false) parts.push('No photo');
  if (s.notes) parts.push(s.notes.length > 60 ? `${s.notes.slice(0, 58).trimEnd()}…` : s.notes);
  return parts.join(' · ');
}

/**
 * One sighting row. `titled: 'date'` leads with the date instead of the
 * species name, for lists that are all one species.
 */
export function sightingRow(app, s, { titled = 'species', first = false } = {}) {
  const note = rowNote(s);
  return h('a.species-row', { href: `#/sighting/${encodeURIComponent(s.id)}` },
    h('div.row-img', sightingPicture(app, s, 'thumb', 'thumb')),
    h('div.row-text',
      h('span.title-line', h('strong', titled === 'date' ? formatDate(s.capturedAt) : s.speciesCommonName),
        first ? h('span.pill.first-find', 'First find') : null),
      titled === 'date' ? null : h('span.muted.small', formatDate(s.capturedAt)),
      note ? h('span.muted.small.row-note', note) : null,
    ),
  );
}

export function sightingsView(app) {
  const { sightings } = app.store;
  // The sighting that added each species to the collection (the list is newest first).
  const firsts = new Map([...sightings].map((s) => [s.speciesCode, s.id]));
  return h('section.view',
    h('header.top', h('h1', 'Sightings'), h('span.muted.small', `${sightings.length} total`),
      READ_ONLY ? null : h('a.btn.small', { href: '#/map' }, 'Map')),
    sightings.length
      ? groupByDay(sightings, (s) => s.capturedAt).map((group) => [
        h('h2.day-head', group.heading),
        h('ul.rows', group.items.map((s) => h('li', sightingRow(app, s, { first: firsts.get(s.speciesCode) === s.id })))),
      ])
      : h('div.empty-state',
        galah(),
        h('p', 'No sightings yet.'),
        READ_ONLY ? null : h('a.btn.primary', { href: '#/capture' }, 'Capture your first bird')),
  );
}

export function sightingDetailView(app, id, mode) {
  const s = app.store.get(id);
  if (!s) {
    return h('section.view', h('header.top', backButton(app, 'sightings')), h('p.empty', 'This sighting was deleted.'));
  }
  if (mode === 'edit' && !READ_ONLY) return sightingEditView(app, s);

  const species = app.catalog.get(s.speciesCode);
  const hasLocation = s.latitude != null && s.longitude != null;
  const mapHolder = hasLocation ? h('div.minimap') : null;

  const remove = async () => {
    const ok = await confirmDialog({
      title: 'Delete this sighting?',
      message: 'The photo will be removed too. If it’s your only sighting of this species, it leaves your collection.',
    });
    if (!ok) return;
    await app.store.delete([s.id]);
    app.navigate('sightings');
  };

  const node = h('section.view.detail',
    h('header.top', backButton(app, 'sightings'), h('span.spacer'),
      READ_ONLY ? null : h('a.btn.small', { href: `#/sighting/${encodeURIComponent(s.id)}/edit` }, 'Edit')),
    sightingPicture(app, s, 'full', s.hasPhoto === false ? 'hero' : 'photo'),
    h('h1', s.speciesCommonName),
    h('p.sci', s.speciesSciName),
    h('p.muted', formatDate(s.capturedAt)),
    s.identifiedBy === 'sound'
      ? h('p.muted.small', `Identified by sound with BirdNET${s.mlTopConfidence ? ` (${Math.round(s.mlTopConfidence * 100)}%)` : ''}.`)
      : s.photoElsewhere ? h('p.muted.small', 'The photo is on the device that took it — field guide picture shown.')
        : s.hasPhoto === false ? h('p.muted.small', 'Logged without a photo — field guide picture shown.') : null,
    species ? h('p', h('a', { href: `#/species/${encodeURIComponent(species.ebirdCode)}` }, 'Field guide entry ›')) : null,
    s.notes ? [h('h2', 'Notes'), h('p.notes', s.notes)] : null,
    hasLocation
      ? [mapHolder, h('p.muted.small', `${formatCoord(s.latitude, s.longitude, 5)}${s.locationSource === 'photo' ? ' · from the photo' : ''}`)]
      : (READ_ONLY ? null : h('p.muted', 'No location was saved for this sighting.')),
    READ_ONLY ? null : h('p.quiet-actions', h('button.link.danger', { type: 'button', onclick: remove }, 'Delete sighting')),
  );

  let map = null;
  if (mapHolder) {
    requestAnimationFrame(() => {
      smallMap(mapHolder, s, app).then((m) => { map = m; });
    });
  }
  return { node, cleanup: () => map?.remove() };
}

/** Correct a saved sighting: the bird, when, where and the notes. */
function sightingEditView(app, s) {
  const back = () => (history.length > 1 ? history.back() : app.navigate(`sighting/${encodeURIComponent(s.id)}`));
  const original = s.latitude != null ? { lat: s.latitude, lon: s.longitude } : null;
  const draft = {
    species: app.catalog.get(s.speciesCode) ?? { ebirdCode: s.speciesCode, commonName: s.speciesCommonName, scientificName: s.speciesSciName },
    coordinate: original,
    moved: false,
    choosing: false,
    search: '',
  };

  // ── The bird ──
  const speciesField = h('div.field');
  const renderSpecies = () => {
    if (!draft.choosing) {
      speciesField.replaceChildren(
        h('span.label', 'Bird'),
        h('strong', draft.species.commonName), h('em.muted.small', draft.species.scientificName),
        h('button.btn.small', { type: 'button', onclick: () => { draft.choosing = true; renderSpecies(); } }, 'Change bird'));
      return;
    }
    const list = h('ul.rows');
    const criteria = emptyCriteria();
    const renderList = () => {
      criteria.search = draft.search;
      const results = app.catalog.species(app.region).filter((x) => matches(criteria, x)).slice(0, 40);
      list.replaceChildren(...results.map((x) => h('li', speciesRow(app, x, null, () => {
        draft.species = x;
        draft.choosing = false;
        renderSpecies();
      }))));
      if (!results.length) list.append(h('li.empty', 'No matches.'));
    };
    const search = h('input.search', {
      type: 'search', placeholder: 'Search by name or family', value: draft.search, 'aria-label': 'Search species',
      autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    });
    search.addEventListener('input', () => { draft.search = search.value; renderList(); });
    renderList();
    speciesField.replaceChildren(
      h('span.label', 'Which bird was it?'), search, list,
      h('button.btn.small', { type: 'button', onclick: () => { draft.choosing = false; renderSpecies(); } }, 'Keep it as it was'));
    search.focus();
  };
  renderSpecies();

  // ── When ──
  const when = h('input', { type: 'datetime-local', value: toLocalInput(new Date(s.capturedAt)), max: toLocalInput(new Date()), 'aria-label': 'When' });

  // ── Where: tap the map, use the current location, or remove it ──
  const mapHolder = h('div.minimap', { role: 'region', 'aria-label': 'Map: tap to set where you saw it' });
  const whereText = h('span.muted.small');
  let map = null;
  let marker = null;
  let leaflet = null;
  const showLocation = (recentre = false) => {
    whereText.textContent = draft.coordinate
      ? `${formatCoord(draft.coordinate.lat, draft.coordinate.lon, 5)}${draft.moved ? ' · moved' : ''}`
      : 'No location. Tap the map to add one.';
    if (!map || !leaflet) return;
    if (!draft.coordinate) {
      marker?.remove();
      marker = null;
      return;
    }
    const point = [draft.coordinate.lat, draft.coordinate.lon];
    if (marker) marker.setLatLng(point);
    else marker = leaflet.marker(point, { icon: birdIcon(leaflet) }).addTo(map);
    if (recentre) map.setView(point, Math.max(map.getZoom(), 14));
  };
  const setCoordinate = (coordinate, source, accuracy = null) => {
    Object.assign(draft, { coordinate, moved: true, source, accuracy });
    showLocation(source === 'device');
  };
  const useCurrent = () => {
    if (!('geolocation' in navigator)) return toast('Location isn’t available in this browser.');
    whereText.textContent = 'Getting your location…';
    navigator.geolocation.getCurrentPosition(
      (pos) => setCoordinate({ lat: pos.coords.latitude, lon: pos.coords.longitude }, 'device', pos.coords.accuracy),
      (err) => { toast(err.code === err.PERMISSION_DENIED ? 'Location permission is off.' : 'Couldn’t get a location fix.'); showLocation(); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  };
  requestAnimationFrame(async () => {
    try {
      leaflet = await loadLeaflet();
      map = baseMap(leaflet, mapHolder);
      if (draft.coordinate) map.setView([draft.coordinate.lat, draft.coordinate.lon], 14);
      else map.fitBounds(AUSTRALIA);
      map.on('click', (event) => setCoordinate({ lat: event.latlng.lat, lon: event.latlng.lng }, 'manual'));
      showLocation();
    } catch (err) {
      mapHolder.replaceChildren(h('p.empty', err.message));
    }
  });
  showLocation();

  // ── Notes ──
  const notes = h('textarea', { rows: 3, placeholder: 'What was the bird doing?', 'aria-label': 'Notes' });
  notes.value = s.notes ?? '';

  const saveButton = h('button.btn.primary.wide', { type: 'button' }, 'Save changes');
  saveButton.addEventListener('click', async () => {
    const picked = new Date(when.value);
    if (Number.isNaN(picked.getTime())) return toast('Choose a date and time.');
    saveButton.disabled = true;
    try {
      const patch = { species: draft.species, capturedAt: picked, notes: notes.value };
      if (draft.moved) Object.assign(patch, { coordinate: draft.coordinate, locationSource: draft.source, accuracy: draft.accuracy });
      await app.store.update(s.id, patch);
      toast('Sighting updated.');
      back();
    } catch (err) {
      saveButton.disabled = false;
      toast(`Couldn’t save: ${err.message}`);
    }
  });

  const node = h('section.view.capture',
    h('header.top', h('button.back', { type: 'button', onclick: back }, 'Cancel'), h('h1', 'Edit sighting')),
    h('div.form',
      speciesField,
      h('label.field', h('span.label', 'When'), when),
      h('div.field', h('span.label', 'Where'), mapHolder, whereText,
        h('div.row',
          h('button.btn.small', { type: 'button', onclick: useCurrent }, 'Use my current location'),
          h('button.btn.small', { type: 'button', onclick: () => setCoordinate(null, null) }, 'Remove location'))),
      h('label.field', h('span.label', 'Notes'), notes),
    ),
    h('div.save-bar', saveButton),
  );
  return { node, cleanup: () => map?.remove() };
}
