import { backButton, confirmDialog, formatCoord, formatDate, h, icon, sightingPicture } from '../ui.js';
import { READ_ONLY } from '../mode.js';
import { smallMap } from './map.js';

export function sightingRow(app, s) {
  return h('a.species-row', { href: `#/sighting/${encodeURIComponent(s.id)}` },
    h('div.row-img', sightingPicture(app, s, 'thumb', 'thumb')),
    h('div.row-text',
      h('strong', s.speciesCommonName),
      h('span.muted.small', formatDate(s.capturedAt)),
      READ_ONLY ? null : h('span.muted.small', s.latitude != null ? formatCoord(s.latitude, s.longitude) : 'No location'),
    ),
  );
}

export function sightingsView(app) {
  const { sightings } = app.store;
  return h('section.view',
    h('header.top', h('h1', 'Sightings'), h('span.muted.small', `${sightings.length} total`),
      READ_ONLY ? null : h('a.btn.small', { href: '#/map' }, 'Map')),
    sightings.length
      ? h('ul.rows', sightings.map((s) => h('li', sightingRow(app, s))))
      : h('div.empty-state',
        h('div.big-icon', icon('bird')),
        h('p', 'No sightings yet.'),
        READ_ONLY ? null : h('a.btn.primary', { href: '#/capture' }, 'Capture your first bird')),
  );
}

export function sightingDetailView(app, id) {
  const s = app.store.get(id);
  if (!s) {
    return h('section.view', h('header.top', backButton(app, 'sightings')), h('p.empty', 'This sighting was deleted.'));
  }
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
    h('header.top', backButton(app, 'sightings')),
    sightingPicture(app, s, 'full', s.hasPhoto === false ? 'hero' : 'photo'),
    h('h1', s.speciesCommonName),
    h('p.sci', s.speciesSciName),
    h('p.muted', formatDate(s.capturedAt)),
    s.identifiedBy === 'sound'
      ? h('p.muted.small', `Identified by sound with BirdNET${s.mlTopConfidence ? ` (${Math.round(s.mlTopConfidence * 100)}%)` : ''}.`)
      : s.hasPhoto === false ? h('p.muted.small', 'Logged without a photo — field guide picture shown.') : null,
    species ? h('p', h('a', { href: `#/species/${encodeURIComponent(species.ebirdCode)}` }, 'Field guide entry ›')) : null,
    hasLocation
      ? [mapHolder, h('p.muted.small', `${formatCoord(s.latitude, s.longitude, 5)}${s.locationSource === 'photo' ? ' · from the photo' : ''}`)]
      : (READ_ONLY ? null : h('p.muted', 'No location was saved for this sighting.')),
    s.notes ? [h('h2', 'Notes'), h('p.notes', s.notes)] : null,
    READ_ONLY ? null : h('button.btn.danger.wide', { type: 'button', onclick: remove }, 'Delete sighting'),
  );

  let map = null;
  if (mapHolder) {
    requestAnimationFrame(() => {
      smallMap(mapHolder, s, app).then((m) => { map = m; });
    });
  }
  return { node, cleanup: () => map?.remove() };
}
