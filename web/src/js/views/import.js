// Importing several photos at once: each photo's date and place are read and
// a bird is suggested for it, the list is checked, and then all of it is
// saved. Mirrors ImportView.swift on iOS.
import { readExif } from '../exif.js';
import { previewPhoto, processPhoto } from '../images.js';
import { emptyCriteria, matches } from '../model.js';
import { identifyPhoto } from '../photoid.js';
import { unlocked } from '../rewards.js';
import { formatCoord, formatDate, h, toast } from '../ui.js';
import { speciesRow } from './guide.js';

/** More than this at once is slow to check and heavy on a phone's memory. */
export const MAX_IMPORT = 40;

/** A list to check from the photos chosen; reading and identifying them starts in the background. */
export function beginImport(app, files) {
  const batch = {
    items: files.slice(0, MAX_IMPORT).map((file, index) => ({
      file,
      number: index + 1,
      status: 'waiting',   // 'waiting' | 'ready' | 'unreadable'
      previewURL: null,
      takenAt: null,
      coordinate: null,
      suggestions: [],     // [{ code, confidence }] from the photo
      species: null,       // the bird it will be saved as: the suggestion when the identifier is sure, or the one chosen
      error: null,
    })),
    leftOut: Math.max(0, files.length - MAX_IMPORT),
    saving: null,          // { done, total } while saving
    redraw: null,          // set by the screen showing it
  };
  prepare(app, batch);
  return batch;
}

export function discardImport(batch) {
  batch.discarded = true;
  for (const item of batch.items) forget(item);
  batch.items = [];
}

function forget(item) {
  if (item.previewURL) URL.revokeObjectURL(item.previewURL);
  item.previewURL = null;
}

/** One photo after another: date and place, a small picture for the list, and a suggestion. */
async function prepare(app, batch) {
  const species = app.catalog.species(app.region);
  for (const item of [...batch.items]) {
    const gone = () => batch.discarded || !batch.items.includes(item); // discarded or left out meanwhile
    if (gone()) continue;
    try {
      const exif = readExif(await item.file.arrayBuffer());
      item.takenAt = exif.takenAt;
      item.coordinate = exif.coordinate;
      const preview = await previewPhoto(item.file);
      if (gone()) continue;
      item.previewURL = URL.createObjectURL(preview);
    } catch {
      item.status = 'unreadable';
      batch.redraw?.(item);
      continue;
    }
    try {
      const where = item.coordinate ? { ...item.coordinate, date: item.takenAt ?? new Date() } : null;
      const found = await identifyPhoto(item.file, species, null, where);
      item.suggestions = found.suggestions;
      // Only a sure suggestion is filled in; the rest are offered to choose from.
      if (!found.unsure && found.suggestions.length) item.species ??= app.catalog.get(found.suggestions[0].code) ?? null;
    } catch {
      // No suggestions (the identifier isn't available): the bird is chosen by hand.
    }
    if (gone()) {
      forget(item);
      continue;
    }
    item.status = 'ready';
    batch.redraw?.(item);
  }
}

/** Search the field guide in a sheet -> the species chosen, or null. */
function chooseSpecies(app) {
  return new Promise((resolve) => {
    const all = app.catalog.species(app.region);
    const criteria = emptyCriteria();
    const list = h('ul.rows');
    const dialog = h('dialog.sheet.species-sheet');
    const draw = () => {
      criteria.search = search.value;
      const results = all.filter((s) => matches(criteria, s)).slice(0, 100);
      list.replaceChildren(...results.map((s) => h('li', speciesRow(app, s, null, () => { picked = s; dialog.close(); }))));
      if (!results.length) list.append(h('li.empty', 'No matches. Try the bird’s family, e.g. “honeyeater”.'));
    };
    let picked = null;
    const search = h('input.search', {
      type: 'search', placeholder: 'Search by name or family', 'aria-label': 'Search species',
      autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    });
    search.addEventListener('input', draw);
    dialog.append(
      h('div.sheet-head', h('h2', 'Which bird?'), h('button.btn.small', { type: 'button', onclick: () => dialog.close() }, 'Cancel')),
      search, list);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(picked); });
    draw();
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** The capture screen's step for a batch (`state.batch`). `finish` returns to the start of Capture. */
export function importStep(app, state, finish) {
  const batch = state.batch;
  const list = h('ul.import-list');
  const lead = h('p.muted.small');
  const bar = h('div.save-bar');
  const number = (item) => `Photo ${item.number}`;

  const choose = (item, species) => {
    item.species = species;
    batch.redraw(item);
  };

  const row = (item) => {
    const s = item.species;
    const title = item.status === 'waiting' ? h('span.muted', 'Identifying…')
      : item.status === 'unreadable' ? h('strong.needs', 'This photo couldn’t be opened')
        : s ? h('strong', s.commonName, app.store.isCollected(s.ebirdCode) ? null : h('span.pill.accent', 'New'))
          : h('strong.needs', 'Which bird?');
    const details = item.status === 'ready' ? h('span.muted.small',
      item.takenAt ? formatDate(item.takenAt) : 'No date in the photo: saved as now',
      ' · ', item.coordinate ? formatCoord(item.coordinate.lat, item.coordinate.lon, 3) : 'no location') : null;
    // The suggestions to pick between, the bird chosen by hand if it isn't one of them, and the whole field guide.
    const offered = item.suggestions.map(({ code, confidence }) => ({ species: app.catalog.get(code), confidence })).filter((o) => o.species);
    if (s && !offered.some((o) => o.species === s)) offered.unshift({ species: s, confidence: null });
    const choices = item.status === 'ready' ? h('div.import-choices',
      offered.map((o) => h('button.pick', { type: 'button', 'aria-pressed': String(o.species === s), onclick: () => choose(item, o.species) },
        o.species.commonName, o.confidence === null ? null : h('span.muted', ` ${Math.round(o.confidence * 100)}%`))),
      h('button.pick.other', { type: 'button', onclick: async () => {
        const picked = await chooseSpecies(app);
        if (picked) choose(item, picked);
      } }, 'Other bird…')) : null;
    const el = h('li.import-item', { 'data-status': item.status },
      item.previewURL ? h('img.import-thumb', { src: item.previewURL, alt: number(item) }) : h('span.import-thumb', { 'aria-hidden': 'true' }),
      h('div.import-text', title, details, item.error ? h('span.needs.small', item.error) : null, choices),
      h('button.btn.small.leave-out', { type: 'button', disabled: Boolean(batch.saving), 'aria-label': `Leave out ${number(item).toLowerCase()}`, onclick: () => {
        batch.items.splice(batch.items.indexOf(item), 1);
        forget(item);
        if (!batch.items.length) return finish();
        el.remove();
        drawBar();
      } }, '✕'));
    item.el = el;
    return el;
  };

  const drawBar = () => {
    const waiting = batch.items.filter((i) => i.status === 'waiting').length;
    const ready = batch.items.filter((i) => i.status === 'ready' && i.species).length;
    const undecided = batch.items.filter((i) => i.status === 'ready' && !i.species).length;
    lead.textContent = waiting
      ? `Reading ${batch.items.length - waiting + 1} of ${batch.items.length}…`
      : [
        `${ready} of ${batch.items.length} ready to save.`,
        undecided ? `Choose the bird for the other${undecided === 1 ? '' : 's'}, or leave ${undecided === 1 ? 'it' : 'them'} out.` : '',
        batch.leftOut ? `${batch.leftOut} more ${batch.leftOut === 1 ? 'wasn’t' : 'weren’t'} added: ${MAX_IMPORT} photos at a time.` : '',
      ].filter(Boolean).join(' ');
    bar.replaceChildren(h('button.btn.primary.wide', { type: 'button', disabled: Boolean(batch.saving) || waiting > 0 || !ready, onclick: save },
      batch.saving ? `Saving ${batch.saving.done + 1} of ${batch.saving.total}…` : `Save ${ready} sighting${ready === 1 ? '' : 's'}`));
  };

  // Redraws one photo's row (or all of them) and the count; the screen may have been left meanwhile.
  batch.redraw = (item) => {
    if (item?.el) item.el.replaceWith(row(item));
    else list.replaceChildren(...batch.items.map(row));
    drawBar();
  };

  const save = async () => {
    if (batch.saving) return;
    const chosen = batch.items.filter((i) => i.status === 'ready' && i.species);
    const collected = () => app.catalog.species(app.region).filter((x) => app.store.isCollected(x.ebirdCode)).length;
    const before = collected();
    batch.saving = { done: 0, total: chosen.length };
    batch.redraw();
    let saved = 0;
    const fresh = new Set();
    for (const item of chosen) {
      if (batch.discarded) return;
      try {
        const isNew = !app.store.isCollected(item.species.ebirdCode);
        await app.store.add({
          species: item.species,
          photo: await processPhoto(item.file),
          capturedAt: item.takenAt ?? new Date(),
          coordinate: item.coordinate ?? null,
          accuracy: null,
          locationSource: item.coordinate ? 'photo' : null,
          notes: '',
          identifiedBy: null,
          // The identifier's top pick, kept to measure how often people choose differently.
          mlTop: item.suggestions[0] ?? null,
        });
        if (isNew) fresh.add(item.species.ebirdCode);
        batch.items.splice(batch.items.indexOf(item), 1);
        forget(item);
        saved += 1;
      } catch (err) {
        item.error = `Couldn’t save: ${err.message}`;
      }
      batch.saving.done += 1;
      drawBar();
    }
    batch.saving = null;
    // New birds colour in on the Birds tab; there is no hatching for each one.
    for (const code of fresh) app.fresh.add(code);
    const badge = unlocked(before, collected(), app.catalog.species(app.region).length);
    toast([
      `${saved} sighting${saved === 1 ? '' : 's'} saved`,
      fresh.size ? ` — ${fresh.size} new species!` : '.',
      badge ? ` Badge earned: ${badge.name}.` : '',
    ].join(''));
    if (!batch.items.length) return finish();
    batch.redraw();
  };

  batch.redraw();
  return [
    h('header.top',
      h('button.back', { type: 'button', onclick: finish }, 'Discard'),
      h('h1', 'Import photos')),
    lead,
    list,
    h('p.muted.small', 'Suggestions are only a guide — check each bird before saving. Photos without a location are saved without one; you can add it on the sighting later.'),
    bar,
  ];
}
