// Photo (or no photo) → choose species (with suggestions from the photo
// identifier) → confirm → saved. Mirrors the iOS capture flow.
import { toLocalInput } from '../dates.js';
import { readExif } from '../exif.js';
import { identifyPhoto } from '../photoid.js';
import { processPhoto } from '../images.js';
import { REGIONS, emptyCriteria, matches } from '../model.js';
import { RARITY, birdOfTheDay, unlocked } from '../rewards.js';
import { ACCOUNTS_ON } from '../account.js';
import { galah, speciesEgg } from '../motion.js';
import { formatCoord, formatDate, h, icon, speciesImage, toast } from '../ui.js';
import { hatch } from './hatch.js';
import { speciesRow } from './guide.js';
import { beginImport, discardImport, importStep } from './import.js';


function freshState() {
  return {
    step: 'start',          // 'start' | 'pick' | 'confirm' | 'import' (several photos at once)
    batch: null,            // the photos being imported (views/import.js)
    file: null,
    previewURL: null,
    source: null,           // 'camera' | 'library' | 'none' (no photo) | 'sound' (BirdNET)
    soundConfidence: null,
    photoID: null,          // { status: 'loading' | 'done' | 'failed', suggestions, unsure, message }
    crop: null,             // { cx, cy, size }: the part of the photo to identify (null = centre square)
    cropping: false,        // choosing that part
    takenAt: null,
    location: { status: 'none' },
    species: null,
    notes: '',
    search: '',
    saving: false,
    fromSpecies: false,     // started from a species page ("I saw this bird")
  };
}

// The live capture screen's redraw, so async work started elsewhere (a
// location fix for a sound sighting) can update it.
let activeRerender = null;

export function captureView(app) {
  const state = app.viewState('capture', freshState);
  const root = h('section.view.capture');

  const rerender = () => {
    root.replaceChildren(...render(app, state, rerender));
  };
  activeRerender = rerender;
  rerender();
  return root;
}

/** From "Identify by sound": go straight to saving a sighting of `species`. */
export function beginSoundSighting(app, species, confidence) {
  const state = app.viewState('capture', freshState);
  reset(app, state);
  Object.assign(state, { step: 'confirm', source: 'sound', species, takenAt: new Date(), soundConfidence: confidence });
  locate(state, () => activeRerender?.());
  app.navigate('capture');
}

/** From a species page: log a sighting of `species` here and now, without a photo. */
export function beginSpeciesSighting(app, species) {
  const state = app.viewState('capture', freshState);
  reset(app, state);
  Object.assign(state, { step: 'confirm', source: 'none', species, takenAt: new Date(), fromSpecies: true });
  locate(state, () => activeRerender?.());
  app.navigate('capture');
  // Leaving without saving abandons it, so the Capture tab starts fresh next time.
  const abandon = () => {
    if (app.route().name === 'capture') return;
    window.removeEventListener('hashchange', abandon);
    if (state.fromSpecies && state.species === species && !state.saving) reset(app, state);
  };
  setTimeout(() => window.addEventListener('hashchange', abandon), 0);
}

function reset(app, state) {
  if (state.batch) discardImport(state.batch);
  if (state.previewURL) URL.revokeObjectURL(state.previewURL);
  Object.assign(state, freshState());
}

function render(app, state, rerender) {
  switch (state.step) {
    case 'pick': return pickStep(app, state, rerender);
    case 'confirm': return confirmStep(app, state, rerender);
    case 'import': return importStep(app, state, () => { reset(app, state); rerender(); });
    default: return startStep(app, state, rerender);
  }
}

// ── Step 1: get a photo ─────────────────────────────────────────────────────

function startStep(app, state, rerender) {
  const species = app.catalog.species(app.region);
  const have = species.filter((s) => app.store.isCollected(s.ebirdCode)).length;

  const onFile = (source) => async (event) => {
    const files = [...(event.target.files ?? [])];
    const file = files[0];
    event.target.value = '';
    if (!file) return;
    if (files.length > 1) {
      // Several photos: checked as a list and saved together.
      state.batch = beginImport(app, files);
      state.step = 'import';
      rerender();
      return;
    }
    const exif = readExif(await file.arrayBuffer());
    state.file = file;
    state.previewURL = URL.createObjectURL(file);
    state.source = source;
    state.takenAt = exif.takenAt;
    state.step = 'pick';
    if (exif.coordinate) {
      state.location = { status: 'found', coordinate: exif.coordinate, source: 'photo' };
    } else if (source === 'camera') {
      locate(state, rerender);
    }
    rerender();
  };

  const cameraInput = h('input.visually-hidden', { type: 'file', accept: 'image/*', capture: 'environment', id: 'camera-input' });
  cameraInput.addEventListener('change', onFile('camera'));
  const libraryInput = h('input.visually-hidden', { type: 'file', accept: 'image/*', multiple: true, id: 'library-input' });
  libraryInput.addEventListener('change', onFile('library'));

  // Seen or heard but not photographed: log it here and now.
  const withoutPhoto = () => {
    state.source = 'none';
    state.takenAt = new Date();
    state.step = 'pick';
    locate(state, rerender);
    rerender();
  };

  return [
    h('div.scene.capture-scene',
      h('header.top', h('h1', 'Capture')),
      h('div.capture-lead',
        h('div', h('h2', 'Spot a bird?'),
          h('p', `${have} of ${species.length} species collected${REGIONS[app.region] ? ` in ${REGIONS[app.region].name}` : ''}`)),
        galah())),
    // Photo and sound are equal ways in.
    h('div.choices',
      h('label.choice.photo', { for: 'camera-input' },
        h('span.choice-icon.viewfinder', icon('camera')), h('strong', 'Take a photo'), h('span.small', 'Identify it from a picture')),
      h('a.choice.sound', { href: '#/listen' },
        h('span.choice-icon.ripples', icon('mic')), h('strong', 'Identify by sound'), h('span.small', 'Listen for its call'))),
    cameraInput,
    h('div.pair',
      h('label.btn', { for: 'library-input' }, 'Choose from photos'),
      h('button.btn', { type: 'button', onclick: withoutPhoto }, 'Log without a photo')),
    libraryInput,
    h('p.muted.small.import-tip', 'Choose several photos to import them together.'),
    todaysBird(app, species),
  ];
}

/** A bird to look for today (one you haven't collected), linking to its page. */
function todaysBird(app, species) {
  const bird = birdOfTheDay(species, (code) => app.store.isCollected(code), app.catalog.rarity);
  if (!bird) return null;
  const rarity = RARITY[app.catalog.rarity.get(bird.ebirdCode)];
  return h('a.today', { href: `#/species/${encodeURIComponent(bird.ebirdCode)}` },
    speciesImage(app.catalog.picture(bird), bird.commonName, 'today-img'),
    h('span.today-text',
      h('span.small', 'Bird to find today'),
      h('strong', bird.commonName),
      h('span.small', [bird.familyDisplayName, rarity?.label].filter(Boolean).join(' · '))),
    speciesEgg(bird));
}

// ── Step 2: which species? ──────────────────────────────────────────────────

// How long suggestions wait for the phone to say where it is.
const LOCATION_WAIT = 4000;

/**
 * Where and when the photo was taken, for weighing the suggestions:
 * { lat, lon, date }, a promise of it while the phone is still finding out
 * where it is, or null when the place isn't known.
 */
function photoPlace(state) {
  const date = state.takenAt ?? new Date();
  const at = (coordinate) => (coordinate ? { ...coordinate, date } : null);
  const loc = state.location;
  if (loc.status === 'found') return at(loc.coordinate);
  if (loc.status !== 'locating') return null;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, LOCATION_WAIT, null);
    loc.onPlace = (coordinate) => { clearTimeout(timer); resolve(at(coordinate)); };
  });
}

/** Starts identifying the photo once; redraws when the suggestions arrive. */
function startPhotoID(app, state, rerender) {
  if (!state.file || state.photoID) return;
  state.photoID = { status: 'loading' };
  const file = state.file;
  identifyPhoto(file, app.catalog.species(app.region), state.crop, photoPlace(state))
    .then((result) => {
      if (state.file !== file) return; // photo discarded meanwhile
      state.photoID = { status: 'done', ...result };
    })
    .catch((err) => {
      if (state.file !== file) return;
      state.photoID = { status: 'failed', message: err.message };
    })
    .finally(() => {
      if (state.file === file && state.step === 'pick') rerender();
    });
}

function photoSuggestions(app, state, choose) {
  const id = state.photoID;
  if (!id) return null;
  if (id.status === 'loading') return h('p.identifying', h('span.pulse', { 'aria-hidden': 'true' }), ' Identifying the bird…');
  if (id.status === 'failed') return h('p.muted.small', `Photo identification isn’t available right now (${id.message}). Choose the species below.`);
  if (!id.suggestions.length) {
    return h('p.notice', 'Couldn’t recognise this bird, so choose it below. A photo where the bird fills more of the frame may work better.');
  }
  return h('div.suggestions',
    h('h2', id.unsure ? 'Possible matches' : 'Suggested from your photo'),
    id.unsure ? h('p.muted.small', 'Not sure about this one — compare with your photo before choosing.') : null,
    h('ul.rows', id.suggestions.map(({ code, confidence }) => {
      const s = app.catalog.get(code);
      return s ? h('li.suggestion', speciesRow(app, s, null, () => choose(s)), h('span.pct', `${Math.round(confidence * 100)}%`)) : null;
    })),
    h('p.muted.small', `${id.byPlace ? 'Birds found where and when this photo was taken are favoured. ' : ''}Suggestions are only a guide — pick the bird you actually saw.`));
}

/**
 * Choosing the part of the photo to identify: a square to drag over the bird
 * and a slider for its size. Only the identifier uses it; the saved photo is
 * the whole picture.
 */
function cropper(state, rerender) {
  const crop = { cx: 0.5, cy: 0.5, size: 0.6, ...state.crop };
  const box = h('div.crop-box');
  const img = h('img', { src: state.previewURL, alt: 'Your photo', draggable: false });
  const stage = h('div.crop-stage', img, box);

  const place = () => {
    const w = img.naturalWidth || 1;
    const hgt = img.naturalHeight || 1;
    const side = crop.size * Math.min(w, hgt);
    const bw = side / w;
    const bh = side / hgt;
    crop.cx = Math.min(Math.max(crop.cx, bw / 2), 1 - bw / 2);
    crop.cy = Math.min(Math.max(crop.cy, bh / 2), 1 - bh / 2);
    Object.assign(box.style, {
      width: `${bw * 100}%`, height: `${bh * 100}%`, left: `${(crop.cx - bw / 2) * 100}%`, top: `${(crop.cy - bh / 2) * 100}%`,
    });
  };
  img.addEventListener('load', place);
  place();

  const moveTo = (event) => {
    const rect = stage.getBoundingClientRect();
    crop.cx = (event.clientX - rect.left) / rect.width;
    crop.cy = (event.clientY - rect.top) / rect.height;
    place();
  };
  stage.addEventListener('pointerdown', (event) => { stage.setPointerCapture(event.pointerId); moveTo(event); });
  stage.addEventListener('pointermove', (event) => { if (stage.hasPointerCapture(event.pointerId)) moveTo(event); });

  const size = h('input', { type: 'range', min: '15', max: '100', value: String(Math.round(crop.size * 100)), 'aria-label': 'Size of the area' });
  size.addEventListener('input', () => { crop.size = Number(size.value) / 100; place(); });

  const finish = (apply) => {
    if (apply) {
      state.crop = { cx: crop.cx, cy: crop.cy, size: crop.size };
      state.photoID = null; // identify again, from this area
    }
    state.cropping = false;
    rerender();
  };
  return h('div.cropper',
    h('p.muted.small', 'Drag the square over the bird and set its size, so the bird fills it.'),
    stage,
    h('label.crop-size', h('span.muted.small', 'Smaller'), size, h('span.muted.small', 'Larger')),
    h('div.row',
      h('button.btn.small', { type: 'button', onclick: () => finish(false) }, 'Cancel'),
      h('span.spacer'),
      h('button.btn.small.primary', { type: 'button', onclick: () => finish(true) }, 'Identify this area')));
}

function pickStep(app, state, rerender) {
  const species = app.catalog.species(app.region);
  startPhotoID(app, state, rerender);
  const choose = (s) => {
    state.species = s;
    state.step = 'confirm';
    rerender();
    window.scrollTo(0, 0);
  };
  const list = h('ul.rows');
  const criteria = emptyCriteria();

  const renderList = () => {
    criteria.search = state.search;
    const results = species.filter((s) => matches(criteria, s)).slice(0, 200);
    list.replaceChildren(...results.map((s) => h('li', speciesRow(app, s, null, () => choose(s)))));
    if (!results.length) list.append(h('li.empty', 'No matches. Try the bird’s family, e.g. “honeyeater”.'));
  };

  const search = h('input.search', {
    type: 'search', placeholder: 'Search by name or family', value: state.search, 'aria-label': 'Search species',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  search.addEventListener('input', () => { state.search = search.value; renderList(); });
  renderList();

  return [
    h('header.top',
      h('button.back', { type: 'button', onclick: () => { reset(app, state); rerender(); } }, 'Discard'),
      h('h1', 'Which bird?')),
    ...(state.cropping ? [cropper(state, rerender)] : [
      state.previewURL ? h(`div.scan${state.photoID?.status === 'loading' ? '.scanning' : ''}`,
        h('img.preview.compact', { src: state.previewURL, alt: 'Your photo' })) : null,
      state.previewURL ? h('p.crop-link', h('button.link', { type: 'button', onclick: () => { state.cropping = true; rerender(); } },
        state.crop ? 'Choose a different part of the photo' : 'Bird small in the photo? Zoom in on it')) : null,
      photoSuggestions(app, state, choose),
    ]),
    h('p.muted.small', state.previewURL ? 'Choose the species you photographed.' : 'Choose the species you saw or heard.'),
    search,
    list,
  ];
}

// ── Step 3: confirm and save ────────────────────────────────────────────────

function confirmStep(app, state, rerender) {
  const s = state.species;
  const isNew = !app.store.isCollected(s.ebirdCode);
  const hasPhoto = Boolean(state.file);
  const takenAt = state.takenAt ?? new Date();

  // Without a photo there's no timestamp to read, so let people adjust it.
  const when = hasPhoto
    ? h('span', formatDate(takenAt))
    : h('input', { type: 'datetime-local', value: toLocalInput(takenAt), max: toLocalInput(new Date()), 'aria-label': 'When' });
  if (!hasPhoto) {
    when.addEventListener('change', () => {
      const picked = new Date(when.value);
      if (!Number.isNaN(picked.getTime())) state.takenAt = picked;
    });
  }

  const notes = h('textarea', { rows: 3, placeholder: 'What was the bird doing?', 'aria-label': 'Notes' });
  notes.value = state.notes;
  notes.addEventListener('input', () => { state.notes = notes.value; });

  const save = async () => {
    if (state.saving) return;
    state.saving = true;
    rerender();
    try {
      const photo = hasPhoto ? await processPhoto(state.file) : null;
      const looking = state.location.status === 'locating' ? state.location : null;
      const loc = state.location.status === 'found' ? state.location : null;
      const sighting = await app.store.add({
        species: s,
        photo,
        capturedAt: state.takenAt ?? takenAt,
        coordinate: loc?.coordinate ?? null,
        accuracy: loc?.accuracy ?? null,
        locationSource: loc?.source ?? null,
        notes: state.notes.trim(),
        identifiedBy: state.source === 'sound' ? 'sound' : null,
        // The identifier's top pick, kept to measure how often people choose differently.
        mlTop: state.source === 'sound'
          ? { code: s.ebirdCode, confidence: state.soundConfidence }
          : (state.photoID?.suggestions?.[0] ?? null),
      });
      if (looking) {
        // Saved before the phone knew where it was: the place is added when it does.
        const addPlace = ({ coordinate, accuracy, source }) => {
          if (app.store.get(sighting.id)?.latitude !== null) return; // deleted, or placed by hand since
          app.store.update(sighting.id, { coordinate, accuracy, locationSource: source }).catch(() => {});
        };
        if (state.location.status === 'found') addPlace(state.location);
        else looking.onFix = addPlace;
      }
      const total = app.catalog.species(app.region).length;
      const have = app.catalog.species(app.region).filter((x) => app.store.isCollected(x.ebirdCode)).length;
      reset(app, state);
      const badge = isNew ? unlocked(have - 1, have, total) : null;
      if (isNew) app.fresh.add(s.ebirdCode);
      hatch(app, s, sighting, isNew
        ? { isNew, badge, title: 'New species collected!', message: `${s.commonName} is now in your collection — ${have} of ${total}.` }
        : { isNew, title: 'Sighting saved', message: `Another ${s.commonName} for your log.` });
      rerender();
    } catch (err) {
      state.saving = false;
      toast(`Couldn’t save: ${err.message}`);
      rerender();
    }
  };

  return [
    h('header.top',
      state.source === 'sound'
        ? h('a.back', { href: '#/listen' }, icon('back'), h('span', 'Sounds'))
        : state.fromSpecies
          ? h('button.back', { type: 'button', onclick: () => history.back() }, icon('back'), h('span', 'Back'))
          : h('button.back', { type: 'button', onclick: () => { state.step = 'pick'; rerender(); } }, icon('back'), h('span', 'Species')),
      h('h1', 'Save sighting')),
    hasPhoto
      ? h('img.preview', { src: state.previewURL, alt: 'Your photo' })
      : speciesImage(app.catalog.picture(s), s.commonName, 'preview-species'),
    h('div.form',
      h('div.field.species-field',
        h('div', h('span.label', 'Species'),
          h('strong', s.commonName), h('em.muted.small', s.scientificName),
          h(`span.pill${isNew ? '.accent' : ''}`, isNew ? 'New for your collection!' : 'Already in your collection')),
        isNew ? speciesEgg(s) : null),
      h('label.field', h('span.label', 'When'), when),
      hasPhoto ? null : h('p.muted.small', state.source === 'sound'
        ? `Identified by sound with BirdNET (${Math.round((state.soundConfidence ?? 0) * 100)}% confidence).`
        : 'Logged without a photo — the field guide picture stands in for it.'),
      h('div.field', h('span.label', 'Where'), locationBlock(state, rerender),
        h('span.muted.small', ACCOUNTS_ON
          ? 'Saved with this sighting in your account. Other people in the app can’t see it.'
          : 'Locations are only stored with your sightings, in this browser.')),
      h('label.field', h('span.label', 'Notes'), notes),
    ),
    // Stays above the tab bar while the form scrolls.
    h('div.save-bar', h('button.btn.primary.wide', { type: 'button', onclick: save, disabled: state.saving }, state.saving ? 'Saving…' : 'Save sighting')),
  ];
}

function locationBlock(state, rerender) {
  const loc = state.location;
  const useCurrent = h('button.btn.small', { type: 'button', onclick: () => locate(state, rerender) }, 'Use my current location');
  switch (loc.status) {
    case 'locating':
      return h('span.muted', 'Getting your location…');
    case 'found':
      return h('div',
        h('span.mono', formatCoord(loc.coordinate.lat, loc.coordinate.lon, 5)), ' ',
        h('span.muted.small', loc.source === 'photo' ? 'from the photo' : `your location${loc.accuracy ? `, ±${Math.round(loc.accuracy)} m` : ''}`), ' ',
        h('button.link', { type: 'button', onclick: () => { state.location = { status: 'none' }; rerender(); } }, 'Remove'));
    case 'error':
      return h('div', h('span.muted', loc.message), ' ', useCurrent);
    default:
      return h('div',
        h('span.muted', state.source === 'library' ? 'This photo has no location. ' : 'No location. '),
        useCurrent);
  }
}

function locate(state, rerender) {
  // Location only shows on the Save step; redrawing the species picker
  // mid-typing would drop keyboard focus.
  const refresh = () => {
    if (state.step === 'confirm') rerender();
  };
  if (!('geolocation' in navigator)) {
    state.location = { status: 'error', message: 'Location isn’t available in this browser.' };
    refresh();
    return;
  }
  const looking = { status: 'locating', onFix: null, onPlace: null };
  state.location = looking;
  refresh();
  // The answer can take a while: by then this capture may be saved (`onFix`), or given up for another one.
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const fix = {
        status: 'found',
        coordinate: { lat: pos.coords.latitude, lon: pos.coords.longitude },
        accuracy: pos.coords.accuracy,
        source: 'device',
      };
      looking.onFix?.(fix);
      looking.onPlace?.(fix.coordinate);
      if (state.location !== looking) return;
      state.location = fix;
      refresh();
    },
    (err) => {
      looking.onPlace?.(null);
      if (state.location !== looking) return;
      state.location = {
        status: 'error',
        message: err.code === err.PERMISSION_DENIED ? 'Location permission is off.' : 'Couldn’t get a location fix.',
      };
      refresh();
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
  );
}
