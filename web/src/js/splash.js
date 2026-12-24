// Clears the start-up splash (markup in index.html, animation in app.css) once
// its animation has played, the app behind it is ready and js/update.js has
// looked for a new version. It shows once per
// launch: reloading within a session skips it.
import { motionOK } from './motion.js';
import { h } from './ui.js';

const PLAY_MS = 2300;
const STILL_MS = 800; // reduced motion: a still picture, briefly
const splash = document.getElementById('splash');

let showing = !!splash?.isConnected;
let holding = Promise.resolve();
// Counted from when the page started, not from when this script loaded.
const played = new Promise((resolve) => {
  setTimeout(resolve, Math.max(0, (motionOK() ? PLAY_MS : STILL_MS) - performance.now()));
});
const skipped = new Promise((resolve) => {
  splash?.addEventListener('pointerdown', resolve, { once: true });
});

/** Is it still covering the app? */
export const splashShowing = () => showing;

/** Keeps it up until `promise` settles, unless it's tapped. */
export function holdSplash(promise) {
  holding = promise.catch(() => {});
}

/** A line of text under the title. */
export function splashNote(text) {
  if (!showing) return;
  splash.classList.add('noted'); // js is running: no need to give up
  splash.append(h('p.splash-note', text, h('small', 'Tap to skip')));
}

/** Resolves when the splash has gone. Call once the first screen is in place. */
export async function clearSplash({ now = false } = {}) {
  if (!showing) return;
  if (!now) await Promise.race([skipped, Promise.all([played, holding])]);
  if (!showing) return;
  showing = false;
  try {
    sessionStorage.setItem('splashed', '1');
  } catch {
    // No storage: it shows again on the next reload.
  }
  if (now || !motionOK() || !splash.animate) {
    splash.remove();
    return;
  }
  // The whole screen breaks open like an eggshell: two copies, each clipped to one side of the crack.
  splash.classList.add('settled');
  const top = splash.cloneNode(true);
  top.removeAttribute('id');
  top.className = 'splash-half top settled';
  splash.after(top);
  splash.classList.add('splash-half', 'bottom');
  const options = { duration: 520, easing: 'cubic-bezier(0.6, 0, 0.8, 0.4)', fill: 'forwards' };
  const parts = [
    top.animate([{ transform: 'none' }, { transform: 'translateY(-62%)' }], options),
    splash.animate([{ transform: 'none' }, { transform: 'translateY(62%)' }], options),
  ];
  await Promise.allSettled(parts.map((a) => a.finished));
  top.remove();
  splash.remove();
}
