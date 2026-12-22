// Clears the start-up splash (markup in index.html, animation in app.css) once
// its animation has played and the app behind it is ready. It shows once per
// launch: reloading within a session skips it.
import { motionOK } from './motion.js';

const PLAY_MS = 2300;
const STILL_MS = 800; // reduced motion: a still picture, briefly
const splash = document.getElementById('splash');

let skip = () => {};
const played = splash
  ? new Promise((resolve) => {
    skip = resolve;
    // Counted from when the page started, not from when this script loaded.
    setTimeout(resolve, Math.max(0, (motionOK() ? PLAY_MS : STILL_MS) - performance.now()));
  })
  : Promise.resolve();
splash?.addEventListener('pointerdown', () => skip(), { once: true });

/** Resolves when the splash has gone. Call once the first screen is in place. */
export async function clearSplash({ now = false } = {}) {
  if (!splash?.isConnected) return;
  if (!now) await played;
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
