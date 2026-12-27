// Adding the app to the home screen, and the first-run welcome that explains
// why it matters: an installed app keeps its data, while a browser may clear a
// website's saved data after a few weeks without a visit.
import { ACCOUNTS_ON } from './account.js';
import { galah, nest } from './motion.js';
import { h } from './ui.js';

let installEvent = null; // Chrome/Android's deferred install prompt
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installEvent = event;
});
window.addEventListener('appinstalled', () => { installEvent = null; });

export const isInstalled = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** A button (where the browser can install directly) or the steps to follow. Null once installed. */
export function installHelp() {
  if (isInstalled()) return null;
  if (installEvent) {
    const button = h('button.btn.primary.wide', { type: 'button' }, 'Add to home screen');
    button.addEventListener('click', async () => {
      const event = installEvent;
      if (!event) return;
      event.prompt();
      await event.userChoice.catch(() => {});
      installEvent = null;
      button.remove();
    });
    return button;
  }
  return h('p.install-steps', isApple()
    ? 'In Safari, tap Share, then “Add to Home Screen”.'
    : 'In your browser’s menu (⋮), tap “Add to Home screen” or “Install app”.');
}

const WELCOMED = 'welcomed';

/** Shown once, to people starting with an empty collection. */
export function maybeWelcome(app, startedEmpty) {
  let seen = true;
  try {
    seen = localStorage.getItem(WELCOMED) === '1';
    localStorage.setItem(WELCOMED, '1');
  } catch {
    return; // no storage: don't nag on every visit
  }
  if (seen || !startedEmpty) return;
  const total = app.catalog.species(app.region).length;
  const help = installHelp();
  const dialog = h('dialog.sheet.confirm.welcome',
    h('div.scene', nest(galah())),
    h('h2', 'Welcome'),
    h('p', `Photograph birds, or record their calls, to collect all ${total} Australian species.`),
    h('ul.welcome-points',
      h('li', 'Each new bird hatches from its own egg and lights up in your collection.'),
      h('li', 'It identifies birds on your phone and works without signal.'),
      h('li', ACCOUNTS_ON
        ? 'Sighting details and a smaller copy of each photo are saved to your account. You can keep photos on this phone only, in Settings.'
        : 'Your collection is saved on this phone only — nothing is uploaded.')),
    help ? h('div.welcome-install',
      h('strong', 'Add it to your home screen'),
      h('p.muted.small', 'It opens like an app, and your collection stays put: browsers can clear a website’s saved data after a few weeks without a visit, but not an installed app’s.'),
      help) : null,
    h('div.row.end', h('button.btn.primary', { type: 'button', onclick: () => dialog.close() }, 'Start collecting')));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
