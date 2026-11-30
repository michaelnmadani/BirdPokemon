import { REGIONS, emptyCriteria, matches } from '../model.js';
import { READ_ONLY } from '../mode.js';
import { latestFinds, progress } from '../rewards.js';
import { GRID_SIZES, GROUPINGS, sections } from '../sections.js';
import { h, icon, sightingPicture, speciesImage } from '../ui.js';
import { filterBar } from './filters.js';

const SHOW = [
  { id: 'all', label: 'All' },
  { id: 'collected', label: 'Collected' },
  { id: 'missing', label: 'To find' },
];

// Grouping and card size are remembered in this browser.
function readPref(key, allowed, fallback) {
  try {
    const value = localStorage.getItem(key);
    return allowed.some((o) => o.id === value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode etc. — just won't persist.
  }
}

export function collectionView(app) {
  const state = app.viewState('collection', () => ({
    criteria: emptyCriteria(),
    show: 'all',
    groupBy: readPref('collection.groupBy', GROUPINGS, 'none'),
    gridSize: readPref('collection.gridSize', GRID_SIZES, 'medium'),
  }));
  const { store } = app;
  const species = app.catalog.species(app.region);
  const have = species.filter((s) => store.isCollected(s.ebirdCode)).length;
  const region = REGIONS[app.region] ?? { name: app.region, flag: '' };

  const results = h('div.results');
  const empty = h('p.empty');

  const segmented = h('div.segmented', { role: 'tablist' }, SHOW.map((opt) =>
    h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(state.show === opt.id),
      onclick: () => {
        state.show = opt.id;
        segmented.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-selected', String(SHOW[i].id === opt.id)));
        renderGrid();
      },
    }, opt.label)));

  const groupSelect = h('select', { 'aria-label': 'Group by' },
    GROUPINGS.map((g) => h('option', { value: g.id, selected: g.id === state.groupBy }, g.label)));
  groupSelect.addEventListener('change', () => {
    state.groupBy = groupSelect.value;
    writePref('collection.groupBy', state.groupBy);
    renderGrid();
  });

  const sizePicker = h('div.size-picker', { role: 'radiogroup', 'aria-label': 'Picture size' }, GRID_SIZES.map((z) =>
    h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(state.gridSize === z.id), 'aria-label': `${z.id} pictures`,
      onclick: () => {
        state.gridSize = z.id;
        writePref('collection.gridSize', z.id);
        sizePicker.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-checked', String(GRID_SIZES[i].id === z.id)));
        applySize();
      },
    }, z.label)));

  // Grouping and picture size sit in the filter sheet, so the grid starts higher up the screen.
  const bar = filterBar(state.criteria, species, renderGrid, 'Search your collection', [
    h('label.group-by', h('span', 'Group by'), h('span.spacer'), groupSelect),
    h('div.group-by', h('span', 'Picture size'), h('span.spacer'), sizePicker),
  ]);

  function applySize() {
    const size = GRID_SIZES.find((z) => z.id === state.gridSize) ?? GRID_SIZES[1];
    results.style.setProperty('--card-min', `${size.min}px`);
    results.dataset.size = size.id;
  }
  applySize();

  function renderGrid() {
    const entries = species.filter((s) => {
      if (!matches(state.criteria, s)) return false;
      const collected = store.isCollected(s.ebirdCode);
      return state.show === 'all' || (state.show === 'collected' ? collected : !collected);
    });
    bar.update(entries.length);
    const groups = state.groupBy === 'group' ? app.catalog.groupsFor(app.region).groups : [];
    results.replaceChildren(...(entries.length ? sections(entries, state.groupBy, groups) : []).map((section) => [
      section.title ? sectionHeader(section, store) : null,
      h('div.grid', section.species.map((s) => card(app, s))),
    ]).flat().filter(Boolean));
    empty.textContent = entries.length ? '' : (state.show === 'collected'
      ? (READ_ONLY ? 'Nothing collected yet.' : 'Nothing collected yet — head to Capture and photograph your first bird.')
      : 'No species match. Try clearing filters.');
  }
  renderGrid();

  return h('section.view',
    h('header.top',
      h('h1', 'Collection'),
      READ_ONLY
        ? h('a.iconbtn', { href: '#/credits', 'aria-label': 'Credits' }, icon('info'))
        : h('a.iconbtn', { href: '#/settings', 'aria-label': 'Settings' }, icon('gear')),
    ),
    READ_ONLY ? h('p.muted.small.showcase-note', 'A read-only look at a Down Under Bird Collector collection'
      + (store.exportedAt ? `, updated ${new Date(store.exportedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}.` : '.')) : null,
    h('div.progress-card',
      h('div.row',
        h('strong', `${region.flag} ${have} of ${species.length} collected`),
        h('span.spacer'),
        h('span.muted.small', have === species.length ? 'Complete!' : `${species.length - have} to find`)),
      h('progress', { max: Math.max(species.length, 1), value: have }),
      milestoneLine(have, species.length),
    ),
    finds(app, species, have),
    segmented,
    bar.node,
    results,
    empty,
  );
}

/** "3 more for Backyard birder" with a link to the badges page. */
function milestoneLine(have, total) {
  const { next, toGo } = progress(have, total);
  return h('a.milestone', { href: '#/badges' },
    h('span', next ? `${toGo} more for “${next.name}”` : 'Every species collected!'),
    h('span.muted.small', 'Badges ›'));
}

/**
 * A strip above the grid: your latest finds, or — while the collection is
 * nearly empty — common birds to start with, in colour.
 */
function finds(app, species, have) {
  const tile = (s, picture, note) => h('a.find', { href: `#/species/${encodeURIComponent(s.ebirdCode)}` },
    picture, h('span.name', s.commonName), note ? h('span.muted.small', note) : null);
  if (have >= 3) {
    const latest = latestFinds(app.store.sightings).map(({ code, sighting }) => ({ s: app.catalog.get(code), sighting })).filter((x) => x.s);
    return h('div.finds', h('h2', 'Latest finds'),
      h('div.find-strip', latest.map(({ s, sighting }) => tile(s, sightingPicture(app, sighting, 'thumb', 'find-img')))));
  }
  if (READ_ONLY) return null;
  const inRegion = new Set(species.map((s) => s.ebirdCode));
  const starters = app.catalog.common.filter((s) => inRegion.has(s.ebirdCode) && !app.store.isCollected(s.ebirdCode)).slice(0, 8);
  if (!starters.length) return null;
  return h('div.finds', h('h2', 'Good first finds'),
    h('p.muted.small', 'Birds turn from grey to colour as you collect them. These are the ones people spot most often.'),
    h('div.find-strip', starters.map((s) => tile(s, speciesImage(app.catalog.picture(s), s.commonName, 'find-img')))));
}

function sectionHeader(section, store) {
  const have = section.species.filter((s) => store.isCollected(s.ebirdCode)).length;
  return h('h2.section-head',
    section.swatch ? h('span.swatch', { style: { background: section.swatch }, 'aria-hidden': 'true' }) : null,
    h('span.section-title', section.title),
    h('span.muted.small', `${have} / ${section.species.length}`));
}

function card(app, species) {
  const collected = app.store.isCollected(species.ebirdCode);
  const latest = app.store.latest.get(species.ebirdCode);
  const image = collected && latest
    ? sightingPicture(app, latest, 'thumb', 'card-img')
    : speciesImage(app.catalog.picture(species), species.commonName, 'card-img');
  return h(`a.card${collected ? '.collected' : '.hidden'}`, {
    href: `#/species/${encodeURIComponent(species.ebirdCode)}`,
    'aria-label': `${species.commonName}, ${collected ? 'collected' : 'not collected yet'}`,
  },
  image,
  collected ? h('span.seal', { 'aria-hidden': 'true' }, '✓') : null,
  h('span.name', species.commonName));
}
