// Pure helpers for photo identification (no browser APIs), so they run under
// node --test. Mirrors PhotoIDCore.swift on iOS.
//
// The model is Google's MobileNet V2 iNaturalist bird model (Apache-2.0) with
// its last layer retrained for the field guide (scripts/photo-model/): one
// class per Australian species that has iNaturalist photos (551 of 554). It
// only suggests; the user always confirms.

export const INPUT_SIZE = 224;
export const MIN_CONFIDENCE = 0.05;
export const MAX_SUGGESTIONS = 3;
/** Below this, the best guess is shown as "not sure" (on test photos, a best
 *  guess at 50% or more was right 88% of the time). */
export const SURE_CONFIDENCE = 0.5;

/** Weighing by place: each bird's share is multiplied by its chance (0–1) of
 *  being where the photo was taken in that week of the year, from BirdNET's
 *  place model — no less than `least`, and `unknown` for a bird that model
 *  doesn't cover. On 2,013 photos posted after this model was trained, that
 *  took the first suggestion from 59% right to 67%, and the top three from 74%
 *  to 81%; a best guess at 50% or more stayed right 88% of the time. */
export const PLACE = { least: 0.02, unknown: 0.5 };

/** "Dacelo novaeguineae (Laughing Kookaburra)" lines -> [{ sci, common }] ("background" has no common name). */
export function parseLabels(text) {
  return text.split(/\r?\n/).filter((l) => l.trim()).map((line) => {
    const m = line.trim().match(/^(.+?) \((.+)\)$/);
    return m ? { sci: m[1], common: m[2] } : { sci: line.trim(), common: '' };
  });
}

/** Genus + species epithet without its Latin gender ending ("moluccus" ~ "molucca"). */
export function latinStem(sci) {
  const [genus, epithet = ''] = sci.toLowerCase().split(/\s+/);
  return `${genus} ${epithet.replace(/(us|um|a|is|e)$/, '')}`;
}

const words = (name) => new Set(name.toLowerCase().match(/[a-z]+/g) ?? []);

/**
 * For each model class, the matching field-guide species code or null: by
 * scientific and common name together (the catalog has a few variants sharing
 * a scientific name, e.g. "White-browed Scrubwren (AU)"), then scientific name,
 * then common name, then the same Latin stem when the common names share a
 * word (Australian Ibis ~ Australian White Ibis).
 */
export function mapLabels(labels, catalogSpecies) {
  const byBoth = new Map();
  const bySci = new Map();
  const byCommon = new Map();
  const byStem = new Map();
  const both = (sci, common) => `${sci.toLowerCase()}|${common.toLowerCase()}`;
  for (const s of catalogSpecies) {
    byBoth.set(both(s.scientificName, s.commonName), s);
    bySci.set(s.scientificName.toLowerCase(), s);
    byCommon.set(s.commonName.toLowerCase(), s);
    byStem.set(latinStem(s.scientificName), s);
  }
  return labels.map(({ sci, common }) => {
    const exact = byBoth.get(both(sci, common)) ?? bySci.get(sci.toLowerCase())
      ?? (common && byCommon.get(common.toLowerCase()));
    if (exact) return exact.ebirdCode;
    const stem = byStem.get(latinStem(sci));
    const shared = stem && [...words(common)].some((w) => words(stem.commonName).has(w));
    return shared ? stem.ebirdCode : null;
  });
}

/** Model output (uint8, scale 1/256) -> probabilities. */
export function dequantize(bytes) {
  return Float32Array.from(bytes, (b) => b / 256);
}

/**
 * Field-guide suggestions from the model's probabilities, best first:
 * { suggestions: [{ code, confidence }], unsure } — `unsure` when the best
 * guess is below `sure`, or when the model's overall best guess is a bird
 * that isn't in the species list it was given (e.g. another region's).
 */
export function suggestions(probs, codes, { min = MIN_CONFIDENCE, max = MAX_SUGGESTIONS, sure = SURE_CONFIDENCE } = {}) {
  let best = 0;
  let bestKnown = 0;
  const found = [];
  for (let i = 0; i < probs.length; i++) {
    best = Math.max(best, probs[i]);
    if (!codes[i]) continue;
    bestKnown = Math.max(bestKnown, probs[i]);
    if (probs[i] >= min) found.push({ code: codes[i], confidence: probs[i] });
  }
  found.sort((a, b) => b.confidence - a.confidence);
  // Several classes can map to one species; keep the best of each.
  const seen = new Set();
  const unique = found.filter((s) => !seen.has(s.code) && seen.add(s.code));
  return { suggestions: unique.slice(0, max), unsure: best > bestKnown || bestKnown < sure };
}

/** `probs` weighed by `chances` (Map: species code -> 0–1; see PLACE), adding up to 1 again. */
export function weighByPlace(probs, codes, chances, { least = PLACE.least, unknown = PLACE.unknown } = {}) {
  const weighed = Float32Array.from(probs, (p, i) => {
    const chance = codes[i] ? chances.get(codes[i]) : undefined;
    return p * (chance === undefined ? unknown : Math.max(chance, least));
  });
  const total = weighed.reduce((sum, p) => sum + p, 0);
  return total > 0 ? weighed.map((p) => p / total) : Float32Array.from(probs);
}

/** Centre square of a width × height image: { sx, sy, size }. */
export function centreSquare(width, height) {
  const size = Math.min(width, height);
  return { sx: Math.floor((width - size) / 2), sy: Math.floor((height - size) / 2), size };
}

/**
 * The square to identify. `crop` is the area the user chose — { cx, cy } its
 * centre as fractions of the width and height, `size` its side as a fraction
 * of the shorter side — or null for the centre square. Kept inside the image.
 */
export function cropSquare(width, height, crop = null) {
  if (!crop) return centreSquare(width, height);
  const size = Math.max(1, Math.round(Math.min(width, height) * Math.min(1, Math.max(0.05, crop.size))));
  const clamp = (v, max) => Math.min(Math.max(0, Math.round(v)), max);
  return { sx: clamp(crop.cx * width - size / 2, width - size), sy: clamp(crop.cy * height - size / 2, height - size), size };
}
