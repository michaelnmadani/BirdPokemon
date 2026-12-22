// Every species has its own egg: shell colour from its plumage, and markings
// drawn from its code, so the same bird always hatches from the same egg.
// Pure (returns SVG markup), so it runs under `node --test`.
import { COLORS } from './model.js';

const VIEW = '0 0 100 128';
const SHELL = 'M50 3C74 3 95 45 95 77c0 28-20 48-45 48S5 105 5 77C5 45 26 3 50 3z';
/** Where the shell breaks, left to right across its middle. */
export const CRACK = [[0, 62], [14, 52], [26, 68], [38, 50], [52, 70], [64, 52], [78, 68], [88, 54], [100, 64]];

/** A small repeatable random number generator seeded by a string. */
function seeded(text) {
  let n = 2166136261;
  for (const c of String(text)) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
  return () => {
    n = Math.imul(n ^ (n >>> 15), 2246822519) + 0x6d2b79f5 | 0;
    return ((n ^ (n >>> 13)) >>> 0) / 4294967296;
  };
}

function mix(hex, other, amount) {
  const parts = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [a, b] = [parts(hex), parts(other)];
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, '0')).join('')}`;
}

/** Shell and marking colours for a bird's plumage colours (most prominent first). */
export function eggColors(primaryColors = []) {
  const [first = 'pink', second = first] = primaryColors.filter((c) => COLORS[c]);
  const plain = { white: '#f3ead9', black: '#8d93ab', gray: '#aab2c8', brown: '#d9b48c' };
  const shell = plain[first] ?? mix(COLORS[first], '#ffffff', 0.45);
  const mark = second === first || second === 'white' ? mix(COLORS[first] === '#ffffff' ? '#8c5a2e' : COLORS[first], '#2a1f38', 0.45) : mix(COLORS[second], '#2a1f38', 0.2);
  return { shell, mark, shade: mix(shell, '#2a1f38', 0.28), light: mix(shell, '#ffffff', 0.55) };
}

const f = (n) => n.toFixed(1);

function markings(random, color) {
  const kind = Math.floor(random() * 4);
  let out = '';
  if (kind === 0) {          // a wreath of blotches round the top, a few strays below
    for (let i = 0; i < 26; i++) out += `<circle cx="${f(4 + random() * 92)}" cy="${f(34 + random() * 16)}" r="${f(2 + random() * 4)}" fill="${color}"/>`;
    for (let i = 0; i < 9; i++) out += `<circle cx="${f(8 + random() * 84)}" cy="${f(60 + random() * 56)}" r="${f(1 + random() * 2)}" fill="${color}"/>`;
  } else if (kind === 1) {   // big soft spots
    for (let i = 0; i < 11; i++) out += `<circle cx="${f(8 + random() * 84)}" cy="${f(16 + random() * 100)}" r="${f(4 + random() * 6)}" fill="${color}"/>`;
  } else if (kind === 2) {   // speckles, thicker towards the round end, like most real eggs
    for (let i = 0; i < 46; i++) {
      out += `<ellipse cx="${f(6 + random() * 88)}" cy="${f(12 + Math.sqrt(random()) * 108)}" rx="${f(1 + random() * 3)}" ry="${f(1 + random() * 2.4)}" fill="${color}"/>`;
    }
  } else {                   // scribbles, like a bowerbird's egg
    for (let i = 0; i < 8; i++) {
      const [x, y] = [random() * 80, 18 + random() * 88];
      out += `<path d="M${f(x)} ${f(y)}q${f(8 + random() * 8)} ${f(-12 + random() * 6)} ${f(14 + random() * 8)} ${f(random() * 6)}t${f(12 + random() * 8)} ${f(-4 + random() * 8)}" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round"/>`;
    }
  }
  return out;
}

let serial = 0;

/**
 * The egg as SVG markup. `half`: 'top' or 'bottom' for a broken shell.
 * `cracks` adds the (hidden until animated) crack line. `plain`: an unearned,
 * unmarked egg drawn in the current text colour.
 */
export function eggSVG(seed, primaryColors, { half = null, cracks = false, plain = false } = {}) {
  const id = `egg${++serial}`;
  if (plain) {
    return `<svg class="egg plain" viewBox="${VIEW}" aria-hidden="true"><path d="${SHELL}" fill="currentColor"/></svg>`;
  }
  const c = eggColors(primaryColors);
  const line = CRACK.map(([x, y]) => `${x},${y}`);
  const region = half
    ? `<clipPath id="${id}h"><polygon points="${(half === 'top' ? ['0,0', ...line, '100,0'] : ['0,128', ...line, '100,128']).join(' ')}"/></clipPath>`
    : '';
  const crack = cracks
    ? `<polyline class="crack" points="${line.join(' ')}" pathLength="1" fill="none" stroke="#2a1f38" stroke-width="3" stroke-linejoin="round"/>`
    : '';
  return `<svg class="egg" viewBox="${VIEW}" aria-hidden="true"><defs><clipPath id="${id}"><path d="${SHELL}"/></clipPath>${region}</defs>`
    + `<g${half ? ` clip-path="url(#${id}h)"` : ''}><g clip-path="url(#${id})"><rect width="100" height="128" fill="${c.shell}"/>`
    + markings(seeded(seed), c.mark)
    + `<path d="M95 60c4 40-16 66-46 66-22 0-36-12-42-30 30 22 72 14 88-36z" fill="${c.shade}" opacity=".45"/>`
    + `<ellipse cx="33" cy="36" rx="9" ry="16" transform="rotate(24 33 36)" fill="${c.light}" opacity=".85"/>${crack}</g></g></svg>`;
}
