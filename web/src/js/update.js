// Keeps an installed copy up to date. A new version downloads in the
// background; it takes over (with a reload) only when that can't interrupt
// anything: straight after opening, or while the app is in the background.
// Otherwise a small "Update now" bar appears.
import { h } from './ui.js';

const CHECK_EVERY = 30 * 60 * 1000;
// Screens with nothing half-done on them to lose.
const BROWSING = ['collection', 'guide', 'species', 'groups', 'group', 'sightings', 'badges', 'map', 'nearby', 'credits'];

/** `app` may be null (still on the sign-in screen). */
export function safeToReload(app) {
  if (!app || !BROWSING.includes(app.route().name)) return false;
  if (document.querySelector('dialog[open]')) return false;
  return (app.viewStates.get('capture')?.step ?? 'start') === 'start';
}

export function keepUpdated(registration, getApp) {
  const sw = navigator.serviceWorker;
  const hadVersion = !!sw.controller; // false on the very first visit: nothing to update
  let touched = false;
  let asked = false; // tapped "Update now"
  let reloading = false;
  let replaced = false; // the new version already runs (e.g. started from another tab)
  let lastCheck = Date.now();
  window.addEventListener('pointerdown', () => { touched = true; }, { once: true, capture: true });
  window.addEventListener('keydown', () => { touched = true; }, { once: true, capture: true });

  const reload = () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  };
  const pending = () => replaced || !!registration.waiting;
  const apply = () => {
    if (replaced) reload();
    else registration.waiting?.postMessage('take-over'); // then controllerchange, below
  };
  const offer = () => {
    if (!hadVersion || !pending()) return;
    if (safeToReload(getApp()) && (!touched || document.hidden)) apply();
    else showBar(apply);
  };

  sw.addEventListener('controllerchange', () => {
    if (!hadVersion) return;
    replaced = true;
    // Asked for here, or safe anyway; a busy tab keeps going and gets the bar.
    if (asked || (safeToReload(getApp()) && (!touched || document.hidden))) reload();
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
      // Phones keep the app open for days, so look again when it comes back.
      lastCheck = Date.now();
      registration.update().catch(() => {}); // offline
    }
  });
}
