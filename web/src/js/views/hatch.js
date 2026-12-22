// What happens when a sighting is saved. A new species: the bird is drawn into
// its egg, the egg drops into the nest, shakes three times, cracks, and hatches
// the bird's card. A bird you already have: just the card, quickly.
import { RARITY } from '../rewards.js';
import { featherBurst, markup, motionOK, nest, speciesEgg } from '../motion.js';
import { eggSVG } from '../egg.js';
import { MILESTONE_COLORS } from './badges.js';
import { h, sightingPicture } from '../ui.js';

const DROP_MS = 950;
const SHAKE_MS = 560;
const SHAKES = 3;
const BURST_MS = 420;

const buzz = (pattern) => navigator.vibrate?.(pattern);

/** The collectable card for a species: picture, number, name and rarity. */
export function birdCard(app, species, sighting) {
  const tier = app.catalog.rarity.get(species.ebirdCode);
  const card = h(`div.bird-card${tier ? `.tier-${tier}` : ''}`,
    h('div.bird-card-face',
      sightingPicture(app, sighting, 'full', 'bird-card-img'),
      h('span.bird-card-no', app.catalog.number(app.region, species.ebirdCode)),
      h('div.bird-card-text',
        h('strong', species.commonName),
        h('em', species.scientificName),
        tier ? h('span.tier-label', RARITY[tier].label) : null),
      h('span.sheen', { 'aria-hidden': 'true' })));
  // Tilts under a finger, and the shine moves with it.
  card.addEventListener('pointermove', (e) => {
    if (!motionOK()) return;
    const r = card.getBoundingClientRect();
    const [x, y] = [(e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5];
    card.style.setProperty('--tilt', `rotateX(${(-y * 16).toFixed(1)}deg) rotateY(${(x * 20).toFixed(1)}deg)`);
    card.style.setProperty('--shine', `${(x * 100).toFixed(0)}%`);
  });
  const settle = () => card.style.removeProperty('--tilt');
  card.addEventListener('pointerleave', settle);
  card.addEventListener('pointerup', settle);
  card.addEventListener('pointercancel', settle);
  return card;
}

/** result: { isNew, title, message, badge } */
export function hatch(app, species, sighting, { isNew, title, message, badge = null }) {
  const tier = app.catalog.rarity.get(species.ebirdCode) ?? 1;
  const animate = isNew && motionOK();
  const timers = [];

  const done = h('button.btn.primary', { type: 'button', onclick: () => dialog.close() }, 'Nice!');
  const result = h('div.hatch-result',
    birdCard(app, species, sighting),
    h('h2', title),
    h('p', message),
    isNew && tier >= 3 ? h('p.hatch-rarity', `${RARITY[tier].label} bird — ${RARITY[tier].note.toLowerCase()}.`) : null,
    badge ? h('p.badge-earned', markup('span.egg-wrap', eggSVG(badge.name, MILESTONE_COLORS[badge.name])), `Badge earned: ${badge.name}`) : null,
    h('div.hatch-actions',
      h('button.btn.ghost', { type: 'button', onclick: () => { dialog.close(); app.navigate(`species/${encodeURIComponent(species.ebirdCode)}`); } }, 'See its page'),
      done));

  const egg = h('div.hatch-egg',
    speciesEgg(species, { spec: 'div.egg-wrap.whole', cracks: true }),
    speciesEgg(species, { spec: 'div.egg-wrap.top', half: 'top' }),
    speciesEgg(species, { spec: 'div.egg-wrap.bottom', half: 'bottom' }));
  const stage = animate ? h('div.hatch-stage', { 'aria-hidden': 'true' },
    nest(egg, 'div.nest.hatch-nest'),
    sightingPicture(app, sighting, 'full', 'hatch-photo'),
    h('div.hatch-count', Array.from({ length: SHAKES }, () => h('span')))) : null;

  const dialog = h(`dialog.hatch.tier-${tier}`, { 'aria-label': title },
    h('div.hatch-rays', { 'aria-hidden': 'true' }), h('div.hatch-flash', { 'aria-hidden': 'true' }), stage, result);

  const reveal = () => {
    if (dialog.dataset.phase === 'card') return;
    timers.forEach(clearTimeout);
    dialog.dataset.phase = 'card';
    result.inert = false;
    done.focus({ preventScroll: true });
    if (isNew) {
      featherBurst(dialog, species.primaryColors);
      buzz([30, 40, 80]);
    }
  };
  const at = (ms, fn) => timers.push(setTimeout(fn, ms));

  dialog.addEventListener('close', () => { timers.forEach(clearTimeout); dialog.remove(); });
  // A tap skips ahead to the card.
  dialog.addEventListener('click', () => { if (dialog.dataset.phase !== 'card') reveal(); });
  document.body.append(dialog);

  if (animate) {
    result.inert = true;
    dialog.dataset.phase = 'drop';
    dialog.style.setProperty('--shake', `${SHAKE_MS}ms`);
    for (let i = 0; i < SHAKES; i++) {
      at(DROP_MS + i * SHAKE_MS, () => { dialog.dataset.phase = 'shake'; dialog.dataset.shake = i + 1; buzz(25); });
    }
    at(DROP_MS + SHAKES * SHAKE_MS, () => { dialog.dataset.phase = 'burst'; });
    at(DROP_MS + SHAKES * SHAKE_MS + BURST_MS, reveal);
  }
  dialog.showModal();
  if (!animate) reveal();
}
