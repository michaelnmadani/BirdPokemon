// Pure helpers for BirdNET sound identification (no browser APIs), so they
// run under node --test. Mirrored by SoundIDCore.swift on iOS.
// How the numbers below were chosen: scripts/birdnet/README.md.

export const SAMPLE_RATE = 48000;
export const WINDOW = 3 * SAMPLE_RATE; // BirdNET V2.4 listens to 3-second chunks
export const HOP = 1.5 * SAMPLE_RATE;  // a new window starts this often, so they overlap
export const MIN_CONFIDENCE = 0.25;    // listed as heard
export const POSSIBLE_CONFIDENCE = 0.1; // listed as "possibly heard" (BirdNET Analyzer's default threshold)

/** "Dacelo novaeguineae_Laughing Kookaburra" lines -> [{ sci, common, isBird }] */
export function parseLabels(text) {
  return text.split(/\r?\n/).filter(Boolean).map((line) => {
    const [sci, common = sci] = line.split('_');
    // Non-bird classes ("Engine_Engine", "Dog_Dog") repeat the same name.
    return { sci: sci.trim(), common: common.trim(), isBird: sci.trim() !== common.trim() };
  });
}

// Birds BirdNET lists under both a different scientific and common name.
const RENAMED = {
  'streptopelia chinensis': 'spilopelia chinensis', // Spotted Turtle-Dove
  'synoicus chinensis': 'excalfactoria chinensis',  // King Quail
};

/**
 * For each BirdNET class, the matching field-guide species code (by
 * scientific name, then by common name where the taxonomies differ) or null.
 */
export function mapLabels(labels, catalogSpecies) {
  const bySci = new Map();
  const byCommon = new Map();
  for (const s of catalogSpecies) {
    bySci.set(s.scientificName.toLowerCase(), s.ebirdCode);
    byCommon.set(s.commonName.toLowerCase(), s.ebirdCode);
  }
  return labels.map((l) => (l.isBird
    ? bySci.get(l.sci.toLowerCase()) ?? byCommon.get(l.common.toLowerCase()) ?? bySci.get(RENAMED[l.sci.toLowerCase()]) ?? null
    : null));
}

/** BirdNET's flat sigmoid: logits -> confidences in 0…1. */
export function sigmoid(x) {
  return 1 / (1 + Math.exp(-Math.max(-15, Math.min(15, x))));
}

/**
 * BirdNET's place model leaves its batch size open (-1), which LiteRT.js can't
 * feed: fix it at 1, in the [-1, n] shapes of the model file (4-byte aligned).
 */
export function fixBatchSize(bytes) {
  const ints = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);
  for (let i = 0; i + 2 < ints.length; i++) {
    if (ints[i] === 2 && ints[i + 1] === -1 && ints[i + 2] > 0 && ints[i + 2] < 10000) ints[i + 1] = 1;
  }
  return bytes;
}

/** Average channels to mono. */
export function mixToMono(channels) {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length;
  return out;
}

/** Linear-interpolation resample (used when the device won't record at 48 kHz). */
export function resample(samples, fromRate, toRate = SAMPLE_RATE) {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const pos = i * ratio;
    const j = Math.floor(pos);
    const frac = pos - j;
    out[i] = samples[j] * (1 - frac) + (samples[j + 1] ?? samples[j]) * frac;
  }
  return out;
}

/**
 * Split audio into 3-second windows starting every 1.5 s, so a call cut in
 * half by one window is whole in the next. A last bit no window has fully
 * covered is zero-padded if at least 1 s of it is new.
 */
export function windows(samples, size = WINDOW, hop = HOP) {
  const out = [];
  for (let start = 0; start < samples.length; start += hop) {
    const chunk = samples.subarray(start, start + size);
    const covered = start ? size - hop : 0; // already heard in the window before
    if (chunk.length === size) out.push({ start, samples: chunk });
    else if (chunk.length - covered >= SAMPLE_RATE) {
      const padded = new Float32Array(size);
      padded.set(chunk);
      out.push({ start, samples: padded });
    }
  }
  return out;
}

// ---- Weighing what was heard -------------------------------------------------

// BirdNET's scores are weighed on their own (logit) scale.
// An unlikely bird for this place and week is marked down; a likely one isn't
// marked up, which would mostly list more birds rather than the right ones.
const PLACE = { strength: 0.5, expected: 0.03, least: -6 };
/** Below this chance a bird is called unusual here. */
export const UNUSUAL = 0.01;
// A bird heard in a second window counts for a little more, a one-off for a little less.
const REPEAT = { weight: 0.25, lift: 0.5, missing: -4 };
const KEEP_LOGIT = -6;       // lower ones can't matter, even as a second window

/** BirdNET counts the year as 48 weeks, four to a month. */
export function week48(date) {
  return date.getMonth() * 4 + Math.min(4, Math.floor((date.getDate() - 1) / 7) + 1);
}

/** What to add to a bird's logit given its chance (0–1) of being here now: 0 or less. */
export function placeShift(chance) {
  if (chance == null) return 0;
  const shift = PLACE.strength * Math.log(Math.max(chance, 1e-6) / PLACE.expected);
  return Math.max(PLACE.least, Math.min(0, shift));
}

/** One logit for a bird from its logits in all the windows it was heard in. */
export function combine(logits) {
  const [best, second = -Infinity] = [...logits].sort((a, b) => b - a);
  const { weight, lift, missing } = REPEAT;
  return (1 - weight) * best + weight * Math.max(second, best + missing) + lift;
}

/**
 * Notes one window's logits in `heard`: Map<labelIndex, [{ at, logit }]>.
 * Kept unweighed, so results can be re-ranked when the location turns up.
 */
export function noteWindow(heard, logits, atSeconds, allowed = () => true) {
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] < KEEP_LOGIT || !allowed(i)) continue;
    if (!heard.has(i)) heard.set(i, []);
    heard.get(i).push({ at: atSeconds, logit: logits[i] });
  }
  return heard;
}

/**
 * What was heard, best first: [{ index, confidence, count, lastAt, unusual }].
 * `chances[index]` is the bird's chance of being here now (null = don't weigh).
 */
export function rank(heard, chances = null) {
  const out = [];
  for (const [index, windowsHeard] of heard) {
    const chance = chances?.[index];
    const shift = placeShift(chance);
    const confidence = sigmoid(combine(windowsHeard.map((w) => w.logit)) + shift);
    if (confidence < POSSIBLE_CONFIDENCE) continue;
    // Overlapping windows hear the same call twice: count it once.
    let count = 0;
    let lastAt = windowsHeard[0].at;
    let countedAt = -Infinity;
    for (const { at, logit } of windowsHeard) {
      if (sigmoid(logit + shift) < POSSIBLE_CONFIDENCE) continue;
      lastAt = at;
      if (at - countedAt >= WINDOW / SAMPLE_RATE) {
        count += 1;
        countedAt = at;
      }
    }
    out.push({ index, confidence, count: Math.max(1, count), lastAt, unusual: chance != null && chance < UNUSUAL });
  }
  return out.sort((a, b) => b.confidence - a.confidence || b.count - a.count);
}

// ---- AMR recordings (Android voice recorders, phone calls) -------------------
// Browsers can't decode AMR, so js/soundid.js decodes it with opencore-amr.

const AMR_NB_MAGIC = '#!AMR\n';
const AMR_WB_MAGIC = '#!AMR-WB\n';

const ascii = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length));

/** 'nb' / 'wb' for a raw .amr file, else null. */
export function amrKind(bytes) {
  if (ascii(bytes, 0, AMR_WB_MAGIC.length) === AMR_WB_MAGIC) return 'wb';
  if (ascii(bytes, 0, AMR_NB_MAGIC.length) === AMR_NB_MAGIC) return 'nb';
  return null;
}

/** Child boxes of an ISO-BMFF (MP4/3GP) box payload: [{ type, start, end }]. */
function boxes(view, start, end) {
  const out = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos);
    const type = ascii(new Uint8Array(view.buffer, view.byteOffset), pos + 4, 4);
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(pos + 8));
      header = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < header || pos + size > end) break;
    out.push({ type, start: pos + header, end: pos + size });
    pos += size;
  }
  return out;
}

const child = (view, box, type) => boxes(view, box.start, box.end).find((b) => b.type === type);

/**
 * The AMR track of a 3GP/3GA file (what many Android recorders save) as a
 * plain .amr file, or null if there isn't one.
 */
export function amrFrom3gp(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const moov = boxes(view, 0, bytes.length).find((b) => b.type === 'moov');
  if (!moov) return null;
  for (const trak of boxes(view, moov.start, moov.end).filter((b) => b.type === 'trak')) {
    const stbl = ['mdia', 'minf', 'stbl'].reduce((box, type) => box && child(view, box, type), trak);
    const stsd = stbl && child(view, stbl, 'stsd');
    if (!stsd) continue;
    const entry = boxes(view, stsd.start + 8, stsd.end)[0]; // skip version/flags + entry count
    const kind = { samr: 'nb', sawb: 'wb' }[entry?.type];
    if (!kind) continue;

    const stsz = child(view, stbl, 'stsz');
    const stsc = child(view, stbl, 'stsc');
    const stco = child(view, stbl, 'stco') ?? child(view, stbl, 'co64');
    if (!stsz || !stsc || !stco) return null;

    const fixedSize = view.getUint32(stsz.start + 4);
    const sampleCount = view.getUint32(stsz.start + 8);
    const sizes = Array.from({ length: sampleCount }, (_, i) => fixedSize || view.getUint32(stsz.start + 12 + i * 4));
    const is64 = stco.type === 'co64';
    const chunkCount = view.getUint32(stco.start + 4);
    const chunkOffsets = Array.from({ length: chunkCount }, (_, i) => (is64
      ? Number(view.getBigUint64(stco.start + 8 + i * 8))
      : view.getUint32(stco.start + 8 + i * 4)));
    const runs = Array.from({ length: view.getUint32(stsc.start + 4) }, (_, i) => ({
      firstChunk: view.getUint32(stsc.start + 8 + i * 12),
      samplesPerChunk: view.getUint32(stsc.start + 12 + i * 12),
    }));

    const header = new TextEncoder().encode(kind === 'wb' ? AMR_WB_MAGIC : AMR_NB_MAGIC);
    const total = sizes.reduce((a, b) => a + b, 0);
    const out = new Uint8Array(header.length + total);
    out.set(header);
    let written = header.length;
    let sample = 0;
    for (let chunk = 1; chunk <= chunkCount && sample < sampleCount; chunk++) {
      const run = runs.findLast((r) => r.firstChunk <= chunk);
      let offset = chunkOffsets[chunk - 1];
      for (let i = 0; i < (run?.samplesPerChunk ?? 0) && sample < sampleCount; i++, sample++) {
        if (offset + sizes[sample] > bytes.length) return null;
        out.set(bytes.subarray(offset, offset + sizes[sample]), written);
        written += sizes[sample];
        offset += sizes[sample];
      }
    }
    return out.subarray(0, written);
  }
  return null;
}
