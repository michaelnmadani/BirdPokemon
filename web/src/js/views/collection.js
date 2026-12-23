import { REGIONS, emptyCriteria, matches } from '../model.js';
import { ACCOUNTS_ON } from '../account.js';
import { backupDue, saveBackup, snoozeReminder, unsaved } from '../backup.js';
import { READ_ONLY } from '../mode.js';
import { RARITY, milestoneSpan, progress } from '../rewards.js';
import { eggSVG } from '../egg.js';
import { galah, markup, motionOK } from '../motion.js';
import { MILESTONE_COLORS } from './badges.js';
import { groupsMatching } from '../groups.js';
import { GRID_SIZES, GROUPINGS, LAYOUTS, SORTS, sections, sortSpecies } from '../sections.js';
import { h, icon, sightingPicture, speciesImage } from '../ui.js';
import { filterBar } from './filters.js';
import { groupLink } from './groups.js';
import { speciesRow } from './guide.js';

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

export function collectionView(app, options = {}) {
  // Without rarity data there is nothing to group by it.
  const groupings = GROUPINGS.filter((g) => g.id !== 'rarity' || app.catalog.rarity.size);
  const state = app.viewState('collection', () => ({
    criteria: emptyCriteria(),
    show: 'all',
    groupBy: readPref('collection.groupBy', groupings, 'none'),
    gridSize: readPref('collection.gridSize', GRID_SIZES, 'medium'),
    layout: readPref('collection.layout', LAYOUTS, 'grid'),
    sort: readPref('collection.sort', SORTS, 'common'),
  }));
  // "#/guide" (old links, "Field guide entry" back buttons) opens the list.
  if (options.layout && state.layout !== options.layout) state.layout = options.layout;
  const { store } = app;
  const fresh = new Set(app.fresh); // just collected: these colour in as the grid appears
  app.fresh.clear();
  const species = app.catalog.species(app.region);
  const { groups: allGroups } = app.catalog.groupsFor(app.region);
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
    }, opt.label, ' ', h('span.count', { 'aria-hidden': 'true' }, { all: species.length, collected: have, missing: species.length - have }[opt.id]))));

  const groupSelect = h('select', { 'aria-label': 'Group by' },
    groupings.map((g) => h('option', { value: g.id, selected: g.id === state.groupBy }, g.label)));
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

  const sortSelect = h('select', { 'aria-label': 'Order' },
    SORTS.map((o) => h('option', { value: o.id, selected: o.id === state.sort }, o.label)));
  sortSelect.addEventListener('change', () => {
    state.sort = sortSelect.value;
    writePref('collection.sort', state.sort);
    renderGrid();
  });

  // Pictures (the collection grid) or a list with each bird's details (the field guide).
  const layoutPicker = h('div.size-picker.layout-picker', { role: 'radiogroup', 'aria-label': 'Show as' }, LAYOUTS.map((o) =>
    h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(state.layout === o.id), 'aria-label': o.label,
      onclick: () => {
        state.layout = o.id;
        writePref('collection.layout', o.id);
        layoutPicker.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-checked', String(LAYOUTS[i].id === o.id)));
        renderGrid();
      },
    }, icon(o.id === 'list' ? 'list' : 'grid'))));

  // Order, grouping and picture size sit in the filter sheet, so the birds start higher up the screen.
  const bar = filterBar(state.criteria, species, renderGrid, 'Search birds', [
    h('label.group-by', h('span', 'Order'), h('span.spacer'), sortSelect),
    h('label.group-by', h('span', 'Group by'), h('span.spacer'), groupSelect),
    h('div.group-by', h('span', 'Picture size'), h('span.spacer'), sizePicker),
  ], h('div.row.show-row', segmented, layoutPicker));

  // Bird groups: chips above the list, and any group matching the search.
  const chips = h('div.group-chips', { role: 'list', 'aria-label': 'Bird groups' },
    allGroups.filter((g) => g.kind === 'group').map((g) => groupLink(app, g, true)),
    h('a.group-chip.more', { href: '#/groups' }, 'All groups & genera ›'));
  const matchingGroups = h('div');

  function applySize() {
    const size = GRID_SIZES.find((z) => z.id === state.gridSize) ?? GRID_SIZES[1];
    results.style.setProperty('--card-min', `${size.min}px`);
    results.dataset.size = size.id;
  }
  applySize();

  function renderGrid() {
    const entries = sortSpecies(species, state.sort, app.catalog.rank).filter((s) => {
      if (!matches(state.criteria, s)) return false;
      const collected = store.isCollected(s.ebirdCode);
      return state.show === 'all' || (state.show === 'collected' ? collected : !collected);
    });
    bar.update(entries.length);
    const list = state.layout === 'list';
    chips.hidden = !list;
    const found = groupsMatching(allGroups, state.criteria.search);
    matchingGroups.replaceChildren(...(found.length
      ? [h('h3', 'Groups'), h('ul.rows', found.map((g) => h('li', groupLink(app, g)))), h('h3', 'Species')]
      : []));
    const groups = state.groupBy === 'group' ? allGroups : [];
    results.replaceChildren(...(entries.length ? sections(entries, state.groupBy, groups, app.catalog.rarity) : []).map((section) => [
      section.title ? sectionHeader(section, store) : null,
      list
        ? h('ul.rows', section.species.map((s) => h('li', speciesRow(app, s, `#/species/${encodeURIComponent(s.ebirdCode)}`))))
        : h('div.grid', section.species.map((s) => card(app, s, fresh.has(s.ebirdCode)))),
    ]).flat().filter(Boolean));
    empty.textContent = entries.length ? '' : (state.show === 'collected'
      ? (READ_ONLY ? 'Nothing collected yet.' : 'Nothing collected yet — head to Capture and photograph your first bird.')
      : 'No species match. Try clearing filters.');
  }
  renderGrid();

  return h('section.view.birds',
    h('div.scene',
      h('header.top',
        h('h1', 'Birds'),
        READ_ONLY
          ? h('a.iconbtn', { href: '#/credits', 'aria-label': 'Credits' }, icon('info'))
          : h('a.iconbtn', { href: '#/settings', 'aria-label': 'Settings' }, icon('gear')),
      ),
      h('p.tally', h('strong', String(have)), ` of ${species.length} collected`),
      perch(app, have, species.length),
    ),
    READ_ONLY ? h('p.muted.small.showcase-note', 'A read-only look at a Down Under Bird Collector collection'
      + (store.exportedAt ? `, updated ${new Date(store.exportedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}.` : '.')) : null,
    backupReminder(app),
    firstFinds(app, species, have),
    bar.node,
    chips,
    matchingGroups,
    results,
    empty,
  );
}

/** A nudge to back up once several sightings exist only in this browser. */
function backupReminder(app) {
  if (READ_ONLY || !backupDue(app.store)) return null;
  const waiting = unsaved(app.store);
  const card = h('div.notice.backup-reminder',
    h('strong', ACCOUNTS_ON ? 'Back up your photos' : 'Back up your collection'),
    h('p', ACCOUNTS_ON
      ? `${waiting} photo${waiting === 1 ? ' is' : 's are'} saved only on this phone (sighting details are in your account, photos aren’t). A backup file keeps them safe if the phone is lost.`
      : `${waiting} sighting${waiting === 1 ? ' is' : 's are'} saved only on this phone. A backup file keeps them safe if the phone is lost or the browser’s data is cleared.`),
    h('div.row',
      h('button.btn.small', { type: 'button', onclick: () => { snoozeReminder(); card.remove(); } }, 'Later'),
      h('span.spacer'),
      h('button.btn.small.primary', { type: 'button', onclick: async () => { if (await saveBackup(app)) card.remove(); } }, 'Save a backup')));
  return card;
}

/**
 * The way to the next badge, drawn as a branch: the galah walks along it as
 * birds are collected, towards the egg of the next badge.
 */
function perch(app, have, total) {
  const { next, toGo } = progress(have, total);
  const { from, to } = milestoneSpan(have, total);
  const share = next ? (have - from) / (to - from) : 1;
  const bird = galah();
  const place = (x) => bird.style.setProperty('--at', String(x));
  const memory = app.viewState('perch', () => ({ have: null, share: 0 }));
  if (motionOK() && memory.have !== null && memory.have !== have) {
    // Walk over from where it was (or hop back to the start for a new badge).
    place(have > memory.have && share < memory.share ? 0 : memory.share);
    bird.classList.add('walk');
    requestAnimationFrame(() => requestAnimationFrame(() => place(share)));
  } else {
    place(share);
  }
  Object.assign(memory, { have, share });
  const leaves = Array.from({ length: 9 }, (_, i) => h(`i${(i + 1) / 10 <= share ? '.grown' : ''}`, { style: { left: `${(i + 1) * 10}%` } }));
  return h('a.milestone', { href: '#/badges' },
    h('div.perch', { 'aria-hidden': 'true' }, h('div.perch-branch', leaves), bird,
      next ? markup('span.egg-wrap.perch-egg', eggSVG(next.name, MILESTONE_COLORS[next.name])) : null),
    h('span.milestone-text', next ? `${toGo} more for “${next.name}”` : 'Every species collected!', h('span', { 'aria-hidden': 'true' }, ' ›')));
}

/** While the collection is nearly empty: common birds to start with, in colour. */
function firstFinds(app, species, have) {
  if (have >= 3 || READ_ONLY) return null;
  const inRegion = new Set(species.map((s) => s.ebirdCode));
  const starters = app.catalog.common.filter((s) => inRegion.has(s.ebirdCode) && !app.store.isCollected(s.ebirdCode)).slice(0, 8);
  if (!starters.length) return null;
  return h('div.finds', h('h2', 'Good first finds'),
    h('p.muted.small', 'Birds light up in colour as you collect them. These are the ones people spot most often.'),
    h('div.find-strip', starters.map((s) => h('a.find', { href: `#/species/${encodeURIComponent(s.ebirdCode)}` },
      speciesImage(app.catalog.picture(s), s.commonName, 'find-img'), h('span.name', s.commonName)))));
}

function sectionHeader(section, store) {
  const have = section.species.filter((s) => store.isCollected(s.ebirdCode)).length;
  return h('h2.section-head',
    section.swatch ? h('span.swatch', { style: { background: section.swatch }, 'aria-hidden': 'true' }) : null,
    h('span.section-title', section.title),
    h('span.muted.small', `${have} / ${section.species.length}`));
}

function card(app, species, fresh) {
  const collected = app.store.isCollected(species.ebirdCode);
  const latest = app.store.latest.get(species.ebirdCode);
  const tier = app.catalog.rarity.get(species.ebirdCode);
  const image = collected && latest
    ? sightingPicture(app, latest, 'thumb', 'card-img')
    : speciesImage(app.catalog.picture(species), species.commonName, 'card-img');
  const rarity = tier ? RARITY[tier].label.toLowerCase() : null;
  return h(`a.card${collected ? '.collected' : '.hidden'}${tier ? `.tier-${tier}` : ''}${fresh ? '.fresh' : ''}`, {
    href: `#/species/${encodeURIComponent(species.ebirdCode)}`,
    'aria-label': [species.commonName, rarity, collected ? 'collected' : 'not collected yet'].filter(Boolean).join(', '),
  },
  image,
  collected ? h('span.seal', { 'aria-hidden': 'true' }, '✓') : null,
  h('span.name', species.commonName),
  h('span.card-foot', { 'aria-hidden': 'true' },
    h('span', app.catalog.number(app.region, species.ebirdCode).replace('No. ', '')),
    tier ? h('span.pips', Array.from({ length: tier }, () => h('i'))) : null));
}
