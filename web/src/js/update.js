// Keeps an installed copy up to date. It looks for a new version behind the
// start-up splash, and moves to it before the first screen shows. One found
// later downloads in the background; it takes over (with a reload) only when
// that can't interrupt anything: before the first tap, or while the app is in
// the background. Otherwise a small "Update now" bar appears.
import { splashNote, splashShowing } from './splash.js';
import { h } from './ui.js';

const CHECK_EVERY = 5 * 60 * 1000;
// How long opening the app may wait on a slow connection. After that it opens
// as it is, and the update carries on in the background.
const CHECK_MS = 4000; // since the page started
const DOWNLOAD_MS = 12000;
// The old version hands over once it's idle. A request that reaches it just then
// starts it up again, and the browser waits 30 s or more before it retries. So
// it's asked when the page has requested nothing for a moment.
const QUIET_MS = 400;
const QUIET_LIMIT_MS = 4000; // ask anyway after this
const UPDATED = 'updated'; // in sessionStorage, across the reload
// Screens with nothing half-done on them to lose.
const BROWSING = ['collection', 'guide', 'species', 'groups', 'group', 'sightings', 'badges', 'map', 'nearby', 'credits'];

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Resolves when nothing has finished loading for a moment. */
async function quiet() {
  const start = performance.now();
  let last = start;
  const loads = new PerformanceObserver(() => { last = performance.now(); });
  loads.observe({ type: 'resource' });
  while (performance.now() - last < QUIET_MS && performance.now() - start < QUIET_LIMIT_MS) await wait(50);
  loads.disconnect();
}

/** Has it just moved to a new version? True once. */
export function justUpdated() {
  try {
    const updated = !!sessionStorage.getItem(UPDATED);
    sessionStorage.removeItem(UPDATED);
    return updated;
  } catch {
    return false; // no storage
  }
}

/** `app` may be null (still on the sign-in screen). */
export function safeToReload(app) {
  if (!app || !BROWSING.includes(app.route().name)) return false;
  if (document.querySelector('dialog[open]')) return false;
  return (app.viewStates.get('capture')?.step ?? 'start') === 'start';
}

let touched = false;
window.addEventListener('pointerdown', () => { touched = true; }, { capture: true });
window.addEventListener('keydown', () => { touched = true; }, { capture: true });

/** Installs the app for offline use and keeps it current. Resolves when opening it needn't wait any longer. */
export async function keepUpdated(getApp) {
  const sw = navigator.serviceWorker;
  const hadVersion = !!sw.controller; // false on the very first visit: nothing to update
  // On a dead connection the browser's own check can hold up register() too, so the limit covers it all.
  const checking = sw.register('sw.js').then(async (registration) => {
    follow(registration, getApp, hadVersion);
    if (hadVersion) await registration.update().catch(() => {}); // offline
    return registration.installing ?? registration.waiting;
  }).catch((err) => console.warn('Service worker not registered:', err));
  if (!hadVersion) return;

  const worker = await Promise.race([checking, wait(CHECK_MS - performance.now())]);
  if (!worker) return;
  splashNote('Getting the latest version…');
  const failed = new Promise((resolve) => {
    worker.addEventListener('statechange', () => { if (worker.state === 'redundant') resolve(); });
  });
  await Promise.race([failed, wait(DOWNLOAD_MS)]); // it normally reloads before either
}

function follow(registration, getApp, hadVersion) {
  const sw = navigator.serviceWorker;
  let asked = false; // tapped "Update now"
  let reloading = false;
  let handingOver = false;
  let replaced = false; // the new version already runs (e.g. started from another tab)
  let lastCheck = Date.now();

  const reload = () => {
    if (reloading) return;
    reloading = true;
    try {
      sessionStorage.setItem(UPDATED, '1');
      sessionStorage.setItem('splashed', '1'); // js/splash.js: once per launch
    } catch { /* no storage: it just isn't mentioned */ }
    location.reload();
  };
  const safeNow = () => splashShowing() || (safeToReload(getApp()) && (!touched || document.hidden));
  const pending = () => replaced || !!registration.waiting;
  const apply = async () => {
    if (replaced) {
      reload();
      return;
    }
    if (handingOver) return;
    handingOver = true;
    // In the background there's nothing to wait for, and a phone may soon pause the page.
    if (!document.hidden) await quiet();
    handingOver = false;
    if (asked || safeNow()) registration.waiting?.postMessage('take-over'); // then controllerchange, below
    else offer();
  };
  const offer = () => {
    if (!hadVersion || !pending()) return;
    if (safeNow()) apply();
    else showBar(apply);
  };

  sw.addEventListener('controllerchange', () => {
    if (!hadVersion) return;
    replaced = true;
    // Asked for here, or safe anyway; a busy tab keeps going and gets the bar.
    if (asked || safeNow()) reload();
    else showBar(apply);
  });

  function showBar(onUpdate) {
    if (document.getElementById('update-bar')) return;
    document.body.append(h('div', { id: 'update-bar', role: 'status' },
      h('span', 'A new version is ready'),
      h('button.btn.small.primary', { type: 'button', onclick: () => { asked = true; onUpdate(); } }, 'Update now')));
  }

  const watch = (worker) => worker?.addEventListener('statechange', () => {
    if (worker.state === 'installed') offer();
  });
  watch(registration.installing);
  registration.addEventListener('updatefound', () => watch(registration.installing));
  offer(); // one may have been waiting since last time

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (hadVersion && pending() && safeToReload(getApp())) apply();
    } else if (Date.now() - lastCheck > CHECK_EVERY) {
      // Phones keep the app open for days: coming back counts as opening it.
      lastCheck = Date.now();
      touched = false;
      registration.update().catch(() => {}); // offline
    }
  });
}
