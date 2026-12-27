// "Identify by sound": listen through the microphone (or analyse a recording)
// with BirdNET and list the birds heard, ready to log as sightings.
import { MODEL_MB, Listener, SoundID, decodeFile, isAvailable, isDownloaded } from '../soundid.js';
import { MIN_CONFIDENCE, SAMPLE_RATE, WINDOW, noteWindow, rank, week48, windows } from '../soundid-core.js';
import { backButton, h, icon, speciesImage, toast } from '../ui.js';
import { beginSoundSighting } from './capture.js';

let engine = null;        // loaded once per page session
let engineLoading = null;
let listener = null;

// Draws whichever visit to this screen is showing: a download or a recording
// being analysed carries on while the person looks at something else.
let draw = null;
const rerender = () => draw?.();

function freshState() {
  return {
    mode: 'idle',           // 'idle' | 'loading' | 'listening' | 'analysing'
    progress: 0,
    heard: new Map(),       // what each window heard, unweighed (soundid-core.js)
    windowsDone: 0,
    secondsDone: 0,
    fieldGuideOnly: true,
    byPlace: true,          // weigh birds by how likely they are here at this time of year
    chances: null,          // that likelihood for each bird, once the location is known
    place: null,            // 'here' | 'sighting' (where you last logged one) | 'unknown'
    error: '',
    note: '',               // e.g. a warning about a low-quality recording
    source: '',             // 'mic' | file name
    available: null,
    downloaded: null,
    silent: false,          // listening, but no sound is arriving from the microphone
  };
}

// While listening: the sound-level meter and the "no sound" check, updated in
// place a few times a second rather than redrawing the screen.
let meterTimer = null;
const meter = { bar: null, label: null, orb: null };
let lastLevel = 0;

// The screen stays on while the microphone is listening: a phone that locks stops it.
let wakeLock = null;

async function keepAwake() {
  const mine = listener;
  if (!mine || !navigator.wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (listener !== mine) return void lock.release().catch(() => {}); // stopped while it was being granted
    wakeLock?.release().catch(() => {});
    wakeLock = lock;
  } catch {
    // Not allowed just now (battery saver, or the page isn't showing): listening carries on regardless.
  }
}

function letSleep() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

// Browsers drop the lock whenever the page is hidden, so take it again on the way back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && listener && (!wakeLock || wakeLock.released)) keepAwake();
});

async function ensureEngine(app, state) {
  if (engine) return engine;
  state.mode = 'loading';
  state.progress = 0;
  rerender();
  engineLoading ??= SoundID.load(app.catalog.species(app.region), (p) => {
    state.progress = p;
    rerender();
  });
  try {
    engine = await engineLoading;
    state.downloaded = true;
    return engine;
  } catch (err) {
    engineLoading = null;
    if (!navigator.onLine) throw new Error('sound ID has to be downloaded first, and you’re offline.');
    throw err;
  }
}

/** Which birds to show: all of them, or only field-guide species. */
function allowed(state) {
  return (i) => !state.fieldGuideOnly || engine.codes[i] !== null;
}

async function processWindow(state, samples, atSeconds) {
  const logits = await engine.classify(samples);
  // Keep every bird; the filters apply when showing results.
  noteWindow(state.heard, logits, atSeconds);
  state.windowsDone += 1;
  state.secondsDone = Math.max(state.secondsDone, atSeconds + WINDOW / SAMPLE_RATE);
}

/** Where to weigh birds for: here, else where the last sighting was logged. The location stays on the device. */
async function findPlace(app) {
  const here = await new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    // A rough, recent fix is plenty: birds don't change from one suburb to the next.
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude, from: 'here' }),
      () => resolve(null),
      { maximumAge: 60 * 60 * 1000, timeout: 10_000 },
    );
  });
  if (here) return here;
  const last = app.store.sightings.filter((s) => s.latitude != null && s.longitude != null)
    .sort((a, b) => new Date(b.takenAt) - new Date(a.takenAt))[0];
  return last ? { lat: last.latitude, lon: last.longitude, from: 'sighting' } : null;
}

/** Works out each bird's chance of being here now; the results re-rank when it's known. */
async function weighByPlace(app, state) {
  const place = await findPlace(app);
  try {
    state.chances = place && await engine.chances(place, week48(new Date()));
  } catch (err) {
    console.warn('Couldn’t weigh birds by place:', err);
    state.chances = null;
  }
  state.place = state.chances ? place.from : 'unknown';
  rerender();
}

const ranked = (state) => rank(state.heard, state.byPlace ? state.chances : null);

export function listenView(app) {
  const state = app.viewState('listen', freshState);
  const root = h('section.view.listen');
  draw = () => root.replaceChildren(...render(app, state).flat(3).filter(Boolean));

  if (state.available === null) {
    Promise.all([isAvailable(), isDownloaded()]).then(([available, downloaded]) => {
      Object.assign(state, { available, downloaded });
      rerender();
    });
  }
  rerender();
  return { node: root, cleanup: () => stopListening(state) };
}

function stopListening(state) {
  clearInterval(meterTimer);
  meterTimer = null;
  listener?.stop();
  listener = null;
  letSleep();
  state.silent = false;
  if (state.mode === 'listening') state.mode = 'idle';
}

/** Updates the level meter, and flags silence after a few quiet seconds. */
function watchMicrophone(state) {
  clearInterval(meterTimer);
  meterTimer = setInterval(() => {
    if (!listener) return;
    const level = listener.level();
    lastLevel = level;
    if (meter.orb) meter.orb.style.setProperty('--level', level.toFixed(2));
    if (meter.bar) meter.bar.style.width = `${Math.round(level * 100)}%`;
    if (meter.label) meter.label.textContent = level > 0.15 ? 'Hearing sound' : 'Quiet';
    const silent = listener.silentFor() > 4;
    if (silent !== state.silent) {
      state.silent = silent;
      rerender();
    }
  }, 150);
}

async function startListening(app, state) {
  // Before anything else, while this still counts as the tap: phones only let
  // an audio engine start inside one.
  stopListening(state);
  const mine = new Listener();
  listener = mine;
  mine.prepare();
  // Leaving the screen stops the listener, also one that is still getting ready.
  const left = () => {
    if (listener === mine) return false;
    mine.stop();
    state.mode = 'idle';
    rerender();
    return true;
  };
  try {
    await ensureEngine(app, state);
    if (left()) return;
    state.heard = new Map();
    state.windowsDone = 0;
    state.secondsDone = 0;
    state.error = '';
    state.note = '';
    state.source = 'mic';
    state.silent = false;
    await mine.start(async (samples, at) => {
      await processWindow(state, samples, at);
      rerender();
    });
    if (left()) return;
    state.mode = 'listening';
    keepAwake();
    weighByPlace(app, state); // doesn't hold up listening
    watchMicrophone(state);
  } catch (err) {
    if (left()) return;
    stopListening(state);
    state.mode = 'idle';
    state.error = err.name === 'NotAllowedError'
      ? 'Microphone access is off. Allow it to identify birds by sound.'
      : `Couldn’t start listening: ${err.message}`;
  }
  rerender();
}

async function analyseFile(app, state, file) {
  try {
    await ensureEngine(app, state);
    Object.assign(state, { mode: 'analysing', heard: new Map(), windowsDone: 0, secondsDone: 0, error: '', note: '', source: file.name, progress: 0 });
    rerender();
    const { samples, sourceRate } = await decodeFile(file);
    state.note = lowQualityNote(sourceRate);
    state.fileSeconds = samples.length / SAMPLE_RATE;
    weighByPlace(app, state);
    const chunks = windows(samples);
    for (const [i, chunk] of chunks.entries()) {
      await processWindow(state, chunk.samples, chunk.start / SAMPLE_RATE);
      state.progress = (i + 1) / chunks.length;
      rerender();
    }
    state.mode = 'idle';
    if (!ranked(state).some((e) => allowed(state)(e.index))) toast('No birds recognised in that recording.');
  } catch (err) {
    state.mode = 'idle';
    state.error = `Couldn’t analyse that recording: ${err.message}`;
  }
  rerender();
}

/** Voice-recorder formats (AMR) keep only low frequencies, where few birds sing. */
export function lowQualityNote(sourceRate) {
  if (sourceRate >= 22050) return '';
  const khz = (n) => `${Number((n / 1000).toFixed(1))} kHz`;
  return `This recording is voice-call quality (${khz(sourceRate)}), so sounds above ${khz(sourceRate / 2)} were lost — `
    + 'many songbirds call higher than that and won’t be recognised. For best results record in M4A or WAV '
    + '(on Android, set your recorder to high quality).';
}

let restart = () => {};

function render(app, state) {
  restart = () => startListening(app, state);
  const header = h('header.top', backButton(app, 'capture', 'Capture'), h('h1', 'Identify by sound'));
  const credit = h('p.muted.small', 'Powered by ', h('a', { href: 'https://birdnet.cornell.edu', target: '_blank', rel: 'noopener' }, 'BirdNET+ 3.0'),
    ' (the BirdNET Team, Cornell Lab of Ornithology & Chemnitz University of Technology). Runs on your device — audio is never uploaded.');

  if (state.available === false) {
    return [header, h('p.notice', 'Sound identification isn’t included in this build of the web app.'), credit];
  }

  const busy = state.mode === 'loading' || state.mode === 'analysing';
  // AMR / 3GP voice recordings are listed explicitly: some phones don't count them as audio/*.
  const fileInput = h('input.visually-hidden', {
    type: 'file', accept: 'audio/*,.amr,.awb,.3gp,.3ga,.m4a', id: 'sound-file', disabled: busy || state.mode === 'listening',
  });
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) analyseFile(app, state, file);
  });

  const toggle = h('input', { type: 'checkbox', checked: state.fieldGuideOnly });
  toggle.addEventListener('change', () => {
    state.fieldGuideOnly = toggle.checked;
    rerender();
  });

  const placeToggle = h('input', { type: 'checkbox', checked: state.byPlace });
  placeToggle.addEventListener('change', () => {
    state.byPlace = placeToggle.checked;
    rerender();
  });

  // Rings round the microphone that swell with the sound coming in.
  const live = state.mode === 'listening';
  if (!live) lastLevel = 0;
  meter.orb = h(`div.orb${live ? '.live' : ''}`, { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('span', icon('mic')));
  meter.orb.style.setProperty('--level', lastLevel.toFixed(2));

  const listenButton = state.mode === 'listening'
    ? h('button.btn.danger.wide', { type: 'button', onclick: () => { stopListening(state); rerender(); } }, '■ Stop listening')
    : h('button.btn.primary.wide', { type: 'button', disabled: busy, onclick: () => startListening(app, state) }, icon('mic'), 'Start listening');

  return [
    header,
    meter.orb,
    state.downloaded === false && state.mode !== 'loading'
      ? h('p.notice', `The first time, sound ID downloads a ${MODEL_MB} MB model. After that it works offline.`)
      : null,
    listenButton,
    h('label.btn.wide', { for: 'sound-file', 'aria-disabled': String(busy || state.mode === 'listening') }, 'Analyse a recording'),
    fileInput,
    h('label.check.inline', toggle, h('span', 'Only birds in the field guide')),
    h('label.check.inline', placeToggle, h('span', 'Favour birds found here at this time of year')),
    placeNote(state),
    status(state),
    state.error ? h('p.notice', state.error) : null,
    state.note && state.mode !== 'analysing' ? h('p.notice', state.note) : null,
    results(app, state),
    credit,
  ];
}

function placeNote(state) {
  if (!state.byPlace || !state.windowsDone) return null;
  if (state.place === 'sighting') return h('p.muted.small', 'Using the place of your last sighting, as your location isn’t available.');
  if (state.place === 'unknown') return h('p.muted.small', 'Your location isn’t available, so every bird counts as equally likely.');
  return null;
}

function status(state) {
  switch (state.mode) {
    case 'loading':
      return h('div.progress-card', h('span', `Loading BirdNET… ${Math.round(state.progress * 100)}%`),
        h('progress', { max: 1, value: state.progress }));
    case 'listening': {
      meter.bar = h('span.level-bar');
      meter.label = h('span.muted.small', 'Quiet');
      return [
        h('p.listening', h('span.pulse', { 'aria-hidden': 'true' }), ` Listening… ${Math.round(state.secondsDone)}s analysed`),
        h('div.level', { role: 'img', 'aria-label': 'Microphone sound level' }, h('span.level-track', meter.bar), meter.label),
        state.silent ? h('div.notice.mic-silent',
          h('strong', 'No sound is reaching the app from the microphone.'),
          h('p', 'Tap below to restart it. If it stays silent: close other apps that use the microphone (calls, voice recorders, video), '
            + 'check the browser is allowed to use the microphone, and on iPhone make sure you’re not on a call.'),
          h('button.btn.small.primary', { type: 'button', onclick: () => { listener?.resume(); restart(); } }, 'Restart the microphone'))
          : null,
      ];
    }
    case 'analysing':
      return h('div.progress-card', h('span', `Analysing ${state.source}… ${Math.round(state.progress * 100)}%`),
        h('progress', { max: 1, value: state.progress }));
    default:
      if (!state.windowsDone) return null;
      return h('p.muted.small', state.source && state.source !== 'mic'
        ? `${durationText(state.fileSeconds ?? state.secondsDone)} of audio analysed from ${state.source}.`
        : `${Math.round(state.secondsDone)}s of audio analysed.`);
  }
}

function results(app, state) {
  if (!engine) return null;
  const birds = ranked(state);
  const leftOut = leftOutNote(state, birds);
  if (!birds.length) return leftOut;
  const shown = birds.filter((e) => allowed(state)(e.index));
  if (!shown.length) {
    return [h('p.muted.small', `No field-guide birds heard. ${birds.length} other bird${birds.length === 1 ? '' : 's'} — untick “Only birds in the field guide” to see ${birds.length === 1 ? 'it' : 'them'}.`), leftOut];
  }
  const heard = shown.filter((e) => e.confidence >= MIN_CONFIDENCE);
  const possible = shown.filter((e) => e.confidence < MIN_CONFIDENCE);
  return [
    heard.length ? [h('h2', 'Heard'), h('ul.rows', heard.map((entry) => h('li', resultRow(app, entry))))] : null,
    possible.length ? [
      h('h2', 'Possibly heard'),
      h('p.muted.small', 'Faint or brief — BirdNET isn’t sure. Get closer or keep listening to confirm.'),
      h('ul.rows.possible', possible.map((entry) => h('li', resultRow(app, entry)))),
    ] : null,
    leftOut,
  ];
}

/** Says when a match was dropped only because the bird isn't found here now. */
function leftOutNote(state, birds) {
  if (!state.byPlace || !state.chances) return null;
  const listed = new Set(birds.map((e) => e.index));
  const n = rank(state.heard).filter((e) => e.confidence >= MIN_CONFIDENCE && !listed.has(e.index) && allowed(state)(e.index)).length;
  return n ? h('p.muted.small', `${n} possible match${n === 1 ? '' : 'es'} left out: rarely found here at this time of year. Untick “Favour birds found here at this time of year” to see ${n === 1 ? 'it' : 'them'}.`) : null;
}

function resultRow(app, entry) {
  const label = engine.labels[entry.index];
  const code = engine.codes[entry.index];
  const species = code ? app.catalog.get(code) : null;
  const percent = Math.round(entry.confidence * 100);
  const collected = code && app.store.isCollected(code);
  return h('div.species-row.heard',
    h('div.row-img', speciesImage(app.catalog.picture(species), label.common, 'thumb'),
      collected ? h('span.seal.small', { 'aria-hidden': 'true' }, '✓') : null),
    h('div.row-text',
      species ? h('a', { href: `#/species/${encodeURIComponent(code)}` }, h('strong', species.commonName)) : h('strong', label.common),
      h('em.muted.small', label.sci),
      h('span.meta', `${percent}% · heard ${entry.count}× · at ${formatSeconds(entry.lastAt)}`),
      entry.unusual ? h('span.meta', 'Rarely found here at this time of year') : null,
      species ? null : h('span.meta', 'Not in the field guide'),
      h('span.confidence', { style: { width: `${percent}%` } }),
    ),
    species
      ? h('button.btn.small.primary', { type: 'button', onclick: () => beginSoundSighting(app, species, entry.confidence) }, 'Log it')
      : null,
  );
}

/** 4 -> "4s", 120 -> "2 min", 75 -> "1 min 15s" */
export function durationText(seconds) {
  const t = Math.round(seconds);
  return t < 60 ? `${t}s` : `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60}s` : ''}`;
}

function formatSeconds(s) {
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}
