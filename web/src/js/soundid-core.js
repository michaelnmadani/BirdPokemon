// Pure helpers for BirdNET sound identification (no browser APIs), so they
// run under node --test. Mirrored by SoundIDCore.swift on iOS.
// How the numbers below were chosen: scripts/birdnet/README.md.

export const SAMPLE_RATE = 32000;
export const WINDOW = 3 * SAMPLE_RATE; // BirdNET is fed 3-second chunks
export const HOP = 1.5 * SAMPLE_RATE;  // a new window starts this often, so they overlap
export const MIN_CONFIDENCE = 0.25;    // listed as heard, once heard often enough
export const MIN_HEARINGS = 2;         // separate hearings before a bird is listed as heard
export const POSSIBLE_CONFIDENCE = 0.1; // listed as "possibly heard" (BirdNET Analyzer's default threshold)

/** The model's classes, from scripts/birdnet/australian-birds.txt: BirdNET's id, scientific and common name. */
export function parseLabels(text) {
  return text.split(/\r?\n/).filter(Boolean).map((line) => {
    const [, sci, common] = line.split('\t');
    return { sci, common };
  });
}

// Australian birds that BirdNET lists under both a different scientific and
// common name, mostly because it counts them as separate from their overseas
// relatives. BirdNET's name -> the field guide's.
const RENAMED = {
  'anarhynchus mongolus': 'charadrius mongolus',       // Lesser Sand Plover
  'anthus australis': 'anthus novaeseelandiae',        // Australasian Pipit
  'ardea coromanda': 'bubulcus ibis',                  // Cattle Egret
  'ardea plumifera': 'ardea intermedia',               // Intermediate Egret
  'butorides atricapilla': 'butorides striata',        // Striated Heron
  'cacatua leadbeateri': 'lophochroa leadbeateri',     // Major Mitchell's Cockatoo
  'cinnyris frenatus': 'cinnyris jugularis',           // Olive-backed Sunbird
  'eclectus polychloros': 'eclectus roratus',          // Eclectus Parrot
  'himantopus leucocephalus': 'himantopus himantopus', // Black-winged Stilt
  'todiramphus sordidus': 'todiramphus chloris',       // Collared Kingfisher
  'tyto javanica': 'tyto alba',                        // Barn Owl
};

const plain = (name) => name.toLowerCase().replace(/[^a-z]/g, ''); // "Sea-Eagle" = "Sea Eagle"

/**
 * For each BirdNET class, the matching field-guide species code (by common
 * name, then by scientific name) or null.
 */
export function mapLabels(labels, catalogSpecies) {
  const bySci = new Map();
  const byCommon = new Map();
  for (const s of catalogSpecies) {
    bySci.set(s.scientificName.toLowerCase(), s.ebirdCode);
    byCommon.set(plain(s.commonName), s.ebirdCode);
  }
  return labels.map(({ sci, common }) => byCommon.get(plain(common))
    ?? bySci.get(sci.toLowerCase()) ?? bySci.get(RENAMED[sci.toLowerCase()]) ?? null);
}

/** Classes that are the same field-guide bird, as [extra, first] pairs of indexes. */
export function findTwins(codes) {
  const first = new Map();
  const twins = [];
  codes.forEach((code, i) => {
    if (code === null) return;
    if (first.has(code)) twins.push([i, first.get(code)]);
    else first.set(code, i);
  });
  return twins;
}

/** Moves each extra class's value to the first one if it's higher, so a bird is listed once. Changes `values`. */
export function mergeTwins(values, twins, empty) {
  for (const [extra, first] of twins) {
    values[first] = Math.max(values[first], values[extra]);
    values[extra] = empty;
  }
  return values;
}

/** BirdNET gives confidences (0…1); they are weighed as logits. */
export function toLogits(confidences) {
  return confidences.map((p) => {
    const c = Math.min(1 - 1e-7, Math.max(1e-7, p));
    return Math.log(c / (1 - c));
  });
}

/** Logits -> confidences in 0…1. */
export function sigmoid(x) {
  return 1 / (1 + Math.exp(-Math.max(-15, Math.min(15, x))));
}

/** Nothing but digital zeros: even a quiet room has some noise. */
export function isSilent(samples) {
  return samples.every((x) => Math.abs(x) < 1e-6);
}

/** Average channels to mono. */
export function mixToMono(channels) {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length;
  return out;
}

/** Linear-interpolation resample to BirdNET's rate. */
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

// Scores are weighed as logits, where confidence isn't squashed near 0 and 1.
// An unlikely bird for this place and week is marked down; a likely one isn't
// marked up, which would mostly list more birds rather than the right ones.
const PLACE = { strength: 0.5, expected: 0.1, least: -6 };
/** Below this chance a bird is called unusual here. */
export const UNUSUAL = 0.03;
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
export function noteWindow(heard, logits, atSeconds) {
  for (let i = 0; i < logits.length; i++) {
    if (logits[i] < KEEP_LOGIT) continue;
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

// ── Microphones ─────────────────────────────────────────────────────────────

// Names browsers give microphones. Android Chrome calls the phone's own
// "Speakerphone" and "Headset earpiece", and the rest "Bluetooth headset",
// "Wired headset" and "USB audio"; iPhones say "iPhone Microphone"; computers
// "Built-in" or "Internal". "Headset earpiece" is the phone, not a headset.
const OUTSIDE_MIC = /bluetooth|airpods|buds\b|headphone|headset(?! earpiece)|hands-?free|wired|usb|external|line in/i;
const OWN_MIC = /speakerphone|earpiece|iphone|ipad|\bphone\b|built-?in|internal|macbook|imac|microphone array/i;

/**
 * The browser's list of devices (`enumerateDevices()`), sorted into this
 * device's own microphone and the others: { builtIn: { id, label } | null,
 * others: [{ id, label }] }. Names are blank until microphone access is
 * allowed, and nameless ones are left out, so both are empty before then.
 */
export function microphones(devices) {
  const inputs = (devices ?? []).filter((d) => d.kind === 'audioinput' && d.label && d.deviceId
    && d.deviceId !== 'default' && d.deviceId !== 'communications'); // those two repeat another entry
  const own = inputs.filter((d) => OWN_MIC.test(d.label) && !OUTSIDE_MIC.test(d.label));
  const entry = (d) => ({ id: d.deviceId, label: d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '') });
  const builtIn = own.find((d) => /speakerphone/i.test(d.label)) ?? own[0] ?? null;
  return { builtIn: builtIn && entry(builtIn), others: inputs.filter((d) => !own.includes(d)).map(entry) };
}

/**
 * Heard for sure: confident, and heard more than once. One hearing, however
 * clear, is only "possibly heard": a single window is where BirdNET mistakes
 * one bird, or a noise, for another.
 */
export function isHeard({ confidence, count }) {
  return confidence >= MIN_CONFIDENCE && count >= MIN_HEARINGS;
}

/**
 * The birds "Log all" saves, from the ranked results: those heard for sure
 * (never the possibly heard), in the field guide (`codes[index]`), not logged
 * already, each once.
 */
export function heardToLog(results, codes, logged = new Set()) {
  const birds = new Map();
  for (const result of results) {
    const code = codes[result.index];
    if (code && isHeard(result) && !logged.has(code) && !birds.has(code)) birds.set(code, { code, confidence: result.confidence });
  }
  return [...birds.values()];
}
