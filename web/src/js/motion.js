// Shared animation helpers. Everything here does nothing for people who have
// asked their phone for reduced motion.
import { COLORS } from './model.js';
import { eggSVG } from './egg.js';
import { h } from './ui.js';

export const motionOK = () => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** An element holding trusted markup (our own generated SVG, never user text). */
export function markup(spec, svg, props = {}) {
  const el = h(spec, { 'aria-hidden': 'true', ...props });
  el.innerHTML = svg;
  return el;
}

const use = (id, cls = '') => `<svg${cls ? ` class="${cls}"` : ''}><use href="icons/art.svg#${id}"/></svg>`;

/** The galah, whose wing can flap. */
export function galah(spec = 'div.galah') {
  return markup(spec, use('galah') + use('galah-wing', 'wing'));
}

/** A nest with the species' egg (or the galah) sitting in it. */
export function nest(inside, spec = 'div.nest') {
  const el = markup(spec, use('nest-back', 'nest-part'));
  el.append(inside);
  el.insertAdjacentHTML('beforeend', use('nest-front', 'nest-part'));
  return el;
}

export function speciesEgg(species, options = {}) {
  return markup(options.spec ?? 'span.egg-wrap', eggSVG(species.ebirdCode, species.primaryColors, options));
}

/** Throws feathers in a bird's colours outwards from the middle of `host`. */
export function featherBurst(host, primaryColors = [], count = 18) {
  if (!motionOK() || !host.animate) return;
  const colors = [...primaryColors.map((c) => COLORS[c]).filter(Boolean), '#f6b93b'];
  for (let i = 0; i < count; i++) {
    const el = markup('span.feather', use('feather'), { style: { color: colors[i % colors.length] } });
    host.append(el);
    const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4;
    const reach = 110 + Math.random() * 130;
    const [x, y, turn] = [Math.cos(angle) * reach, Math.sin(angle) * reach - 50, Math.random() * 540 - 270];
    // Out fast, then drift down as feathers do.
    el.animate([
      { transform: 'translate(-50%, -50%) scale(0.2)', opacity: 1 },
      { transform: `translate(calc(-50% + ${x}px), calc(-50% + ${y}px)) rotate(${turn}deg)`, opacity: 1, offset: 0.3, easing: 'ease-in-out' },
      { transform: `translate(calc(-50% + ${x + Math.random() * 60 - 30}px), calc(-50% + ${y + 260}px)) rotate(${turn + 160}deg)`, opacity: 0 },
    ], { duration: 2000 + Math.random() * 900, easing: 'cubic-bezier(0.1, 0.8, 0.3, 1)' }).finished
      .catch(() => {}).finally(() => el.remove());
  }
}
