// BirdNET+ V3.0 sound identification in the browser, via LiteRT.js (WASM).
// The models (~61 MB) download on first use and are kept in Cache Storage,
// so after that it works offline. Models: Apache-2.0, the BirdNET Team.
import { importOnline, liteRt } from './litert-runtime.js';
import { HOP, SAMPLE_RATE, WINDOW, amrFrom3gp, amrKind, findTwins, isSilent, mapLabels, mergeTwins, microphones, mixToMono, parseLabels, resample, toLogits, week48 } from './soundid-core.js';

// The service worker keeps models by URL and drops the folders of older ones
// (sw.js): a new model needs a new folder.
export const BIRDNET_DIR = 'birdnet-3.0-au2';
const file = (name) => new URL(`../models/${BIRDNET_DIR}/${name}`, import.meta.url).href;
export const MODEL_URL = file('BirdNET_V3.0_Australia_float32.tflite.gz');
// How likely each bird is at a latitude, longitude and week of the year.
const PLACES_URL = file('BirdNET_Geomodel_V4.0_Australia.tflite');
export const LABELS_URL = file('australian-birds.txt');
export const BIRDNET_LICENCE_URL = file('LICENSE-BirdNET.txt');
export const CACHE_NAME = 'birdnet-v2.4'; // the first version it held; also holds the photo model
export const MODEL_MB = 61;
const PLACES_SHARE = 10 / MODEL_MB; // of the download
const MAX_FILE_SECONDS = 10 * 60;

async function cache() {
  return 'caches' in window ? caches.open(CACHE_NAME) : null;
}

/** Is the model part of this build? false when the build skipped it, null when there's no connection to find out. */
export async function isAvailable() {
  if (await isDownloaded()) return true;
  try {
    const resp = await fetch(MODEL_URL, { method: 'HEAD' });
    return resp.ok;
  } catch {
    return null;
  }
}

export async function isDownloaded() {
  return Boolean(await (await cache())?.match(MODEL_URL));
}

export async function removeDownload() {
  if ('caches' in window) await caches.delete(CACHE_NAME);
}

/** Fetch with progress, stored in Cache Storage for offline use. */
async function cachedBytes(url, onProgress) {
  const store = await cache();
  const hit = await store?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
  const total = Number(resp.headers.get('content-length')) || 0;
  const reader = resp.body.getReader();
  const parts = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.length;
    onProgress?.(total ? received / total : 0);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const p of parts) {
    bytes.set(p, offset);
    offset += p.length;
  }
  await store?.put(url, new Response(bytes, { headers: { 'Content-Type': resp.headers.get('content-type') ?? 'application/octet-stream' } }));
  return bytes;
}

/** The file inside a .gz, or the bytes as they are if the server already unpacked it. */
async function unzip(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** One run of a model: Float32Array out. */
async function run(Tensor, model, values, shape) {
  const input = new Tensor(values, shape);
  try {
    const results = await model.run(input);
    const output = await results[0].moveTo('wasm');
    const numbers = Float32Array.from(output.toTypedArray());
    output.delete();
    return numbers;
  } finally {
    input.delete();
  }
}

// The place model (10 MB) is shared by sound ID and photo ID, which uses it
// without the rest.
let placesBytes = null;
let placesModel = null;
const again = (forget) => (err) => { forget(); throw err; };

function fetchPlaces(onProgress) {
  placesBytes ??= cachedBytes(PLACES_URL, onProgress).catch(again(() => { placesBytes = null; }));
  return placesBytes;
}

/** Starts downloading the place model, so it's here by the time it is asked for. */
export function preparePlaces() {
  if (!placesModel) fetchPlaces().catch(() => {});
}

function loadPlaces(onProgress) {
  placesModel ??= (async () => {
    const [{ loadAndCompile }, bytes] = await Promise.all([liteRt(), fetchPlaces(onProgress)]);
    const model = await loadAndCompile(bytes, { accelerator: 'wasm' });
    placesBytes = null; // the compiled model is enough
    return model;
  })().catch(again(() => { placesModel = null; }));
  return placesModel;
}

/**
 * How likely each field-guide bird is at a place on a date: Map(species code
 * -> 0–1), for the birds BirdNET's place model covers. Throws when that model
 * can't be had (no connection and not downloaded yet, or a build without it).
 */
export async function placeChances(catalogSpecies, { lat, lon }, date = new Date()) {
  const [{ Tensor }, model, labelBytes] = await Promise.all([liteRt(), loadPlaces(), cachedBytes(LABELS_URL)]);
  const codes = mapLabels(parseLabels(new TextDecoder().decode(labelBytes)), catalogSpecies);
  const chances = await run(Tensor, model, new Float32Array([lat, lon, week48(date)]), [1, 3]);
  const byCode = new Map();
  codes.forEach((code, i) => {
    if (code) byCode.set(code, Math.max(byCode.get(code) ?? 0, chances[i]));
  });
  return byCode;
}

export class SoundID {
  /** Loads runtime, model and labels. `catalogSpecies` maps classes to field-guide codes. */
  static async load(catalogSpecies, onProgress) {
    const { loadAndCompile, Tensor } = await liteRt();
    const done = { model: 0, places: 0 };
    const progress = (part) => (p) => {
      done[part] = p;
      onProgress?.(done.model * (1 - PLACES_SHARE) + done.places * PLACES_SHARE);
    };
    const [modelBytes, labelBytes, places] = await Promise.all([
      cachedBytes(MODEL_URL, progress('model')),
      cachedBytes(LABELS_URL),
      // Not essential: without it, birds aren't weighed by place.
      loadPlaces(progress('places')).catch((err) => { console.warn('Place model not loaded:', err); return null; }),
    ]);
    progress('places')(1); // photo ID may have fetched it already
    const model = await loadAndCompile(await unzip(modelBytes), { accelerator: 'wasm' });
    const labels = parseLabels(new TextDecoder().decode(labelBytes));
    return new SoundID(model, places, Tensor, labels, mapLabels(labels, catalogSpecies));
  }

  constructor(model, places, Tensor, labels, codes) {
    this.model = model;
    this.places = places;
    this.Tensor = Tensor;
    this.labels = labels;
    this.codes = codes;
    this.twins = findTwins(codes);
  }

  /** One 3-second, 32 kHz mono window -> logits (Float32Array, one per class). */
  async classify(samples) {
    // On pure digital silence BirdNET guesses at a few birds.
    if (isSilent(samples)) return new Float32Array(this.labels.length).fill(-Infinity);
    const confidences = await run(this.Tensor, this.model, samples, [1, WINDOW]);
    return mergeTwins(toLogits(confidences), this.twins, -Infinity);
  }

  /** Each class's chance (0–1) of being at a place in a week (1–48), or null without the place model. */
  async chances({ lat, lon }, week) {
    if (!this.places) return null;
    const chances = await run(this.Tensor, this.places, new Float32Array([lat, lon, week]), [1, 3]);
    return mergeTwins(chances, this.twins, 0);
  }
}

const TOO_LONG = 'Recordings longer than 10 minutes aren’t supported.';

/**
 * Decode an audio file to 32 kHz mono: { samples, sourceRate }. `sourceRate`
 * is the recording's own rate — AMR voice recordings are 8 or 16 kHz, so
 * high-pitched calls are missing from them.
 */
export async function decodeFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // AMR (raw, or inside the 3GP/3GA files Android recorders make) — browsers can't decode it.
  const amr = amrKind(bytes) ? bytes : (/\.(3gp|3ga|3gpp)$/i.test(file.name) || isIsoMedia(bytes)) ? amrFrom3gp(bytes) : null;
  if (amr) {
    const { default: decodeAmr } = await importOnline(new URL('../vendor/amr/decode-amr.js', import.meta.url).href);
    const { channelData, sampleRate } = await decodeAmr(amr);
    if (!channelData.length) throw new Error('The AMR recording has no audio in it.');
    if (channelData[0].length / sampleRate > MAX_FILE_SECONDS) throw new Error(TOO_LONG);
    return { samples: resample(channelData[0], sampleRate), sourceRate: sampleRate };
  }

  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  let buffer;
  try {
    buffer = await ctx.decodeAudioData(bytes.buffer);
  } catch {
    const type = file.name.includes('.') ? `.${file.name.split('.').pop()}` : 'This';
    throw new Error(`${type} files can’t be read here. Use a WAV, MP3, M4A/AAC, OGG, FLAC or AMR recording.`);
  }
  if (buffer.duration > MAX_FILE_SECONDS) throw new Error(TOO_LONG);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  return { samples: resample(mixToMono(channels), buffer.sampleRate), sourceRate: buffer.sampleRate };
}

/** MP4-family file (3GP, M4A, …): starts with an 'ftyp' box. */
function isIsoMedia(bytes) {
  return String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp';
}

/** The microphones connected now: { builtIn, others } (soundid-core.js). Nameless until access is allowed. */
export async function listMicrophones() {
  return microphones(await navigator.mediaDevices?.enumerateDevices?.().catch(() => []) ?? []);
}

/**
 * Opens the microphone with id `wanted`, or this device's own when none is
 * asked for: { stream, microphones, using }. `using` is null when it ended up
 * with the device's own, also because the one asked for has been unplugged.
 */
async function openMicrophone(wanted) {
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  const open = (id) => navigator.mediaDevices.getUserMedia({ audio: id ? { ...audio, deviceId: { exact: id } } : audio });
  const close = (stream) => stream.getTracks().forEach((t) => t.stop());
  // The device's own is asked for by name only when something else is connected,
  // which the browser would otherwise prefer. Alone, the browser's choice is it.
  const own = (known) => (known.others.length ? known.builtIn?.id ?? null : null);

  let known = await listMicrophones();
  const named = Boolean(known.builtIn || known.others.length);
  let id = wanted ?? own(known);
  let stream;
  try {
    stream = await open(id);
  } catch (err) {
    if (!id || err.name === 'NotAllowedError') throw err;
    id = wanted ? own(known) : null;
    stream = await open(id).catch(() => open(null));
  }
  if (!named) {
    // First use: the names came with the permission just given. A headset may have been picked.
    known = await listMicrophones();
    const better = wanted ? null : own(known);
    if (better && stream.getAudioTracks()[0]?.getSettings?.().deviceId !== better) {
      close(stream);
      stream = await open(better).catch(() => open(null));
    }
  }
  return { stream, microphones: known, using: wanted && id === wanted ? wanted : null, byName: Boolean(id) || !own(known) };
}

/**
 * Microphone listener: calls onWindow(samples, startSeconds) with the last
 * 3 seconds of audio, every 1.5 s. Skipped (not queued) while busy.
 *
 * Phones are fussy about audio, so:
 * - `prepare()` must run straight from the tap that starts listening, before
 *   any await: iPhone Safari only lets an audio engine start inside a tap, and
 *   one created later (after the model loads, after the permission prompt)
 *   stays paused and hears nothing.
 * - The audio engine runs at the device's own rate and the audio is resampled
 *   to 32 kHz here; forcing a rate can give silence (Safari) or an error
 *   (Firefox) when the microphone runs at another rate.
 * - `level()` and `silentFor()` let the screen show whether sound is arriving.
 * - It listens through the device's own microphone unless another is asked for
 *   (`start(onWindow, { microphone: id })`): a connected headset's is made for
 *   speech close by, and Bluetooth ones lose the high notes birds sing in.
 */
export class Listener {
  prepare() {
    this.ctx ??= new AudioContext();
    this.ctx.resume?.().catch(() => {});
  }

  async start(onWindow, { microphone = null } = {}) {
    this.prepare();
    const opened = await openMicrophone(microphone);
    this.stream = opened.stream;
    this.microphones = opened.microphones; // { builtIn, others }, now with their names
    this.microphone = opened.using;        // the id asked for, or null for the device's own
    this.settled = opened.byName;          // false: the browser chose, and may move to a headset connected later
    await this.ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
    const source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'mic-tap');
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    source.connect(this.node).connect(mute).connect(this.ctx.destination);
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});

    const rate = this.ctx.sampleRate;
    const needed = Math.round((WINDOW / SAMPLE_RATE) * rate);
    const hop = Math.round((HOP / SAMPLE_RATE) * rate);
    let pending = [];
    let pendingLength = 0;
    let elapsed = 0;
    let busy = false;
    this.startedAt = performance.now();
    this.lastBlockAt = 0;      // when audio last arrived at all
    this.lastSoundAt = 0;      // when it last had any signal in it
    this.recentRms = 0;
    this.node.port.onmessage = async ({ data }) => {
      const now = performance.now();
      this.lastBlockAt = now;
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / (data.length || 1));
      if (rms > 1e-6) this.lastSoundAt = now;
      this.recentRms = Math.max(rms, this.recentRms * 0.97); // quick rise, slow fall

      pending.push(data);
      pendingLength += data.length;
      if (pendingLength < needed) return;
      const joined = new Float32Array(pendingLength);
      let offset = 0;
      for (const p of pending) {
        joined.set(p, offset);
        offset += p.length;
      }
      const chunk = joined.slice(0, needed);
      pending = [joined.slice(hop)];
      pendingLength = pending[0].length;
      const startAt = elapsed;
      elapsed += HOP / SAMPLE_RATE;
      if (busy) return;
      busy = true;
      try {
        await onWindow(resample(chunk, rate), startAt);
      } finally {
        busy = false;
      }
    };
  }

  /** Sound level now, 0–1 (about −70 dB to −20 dB, where birdsong usually sits). */
  level() {
    if (!this.recentRms) return 0;
    const db = 20 * Math.log10(this.recentRms);
    return Math.min(1, Math.max(0, (db + 70) / 50));
  }

  /**
   * Seconds since the microphone last delivered real sound — counted from the
   * start while it has delivered none. Silence means a stopped audio engine
   * or a microphone that another app or the system has muted.
   */
  silentFor() {
    if (!this.startedAt) return 0;
    return (performance.now() - Math.max(this.lastSoundAt, this.startedAt)) / 1000;
  }

  /** Try to get a paused audio engine going again (call from a tap). */
  resume() {
    return this.ctx?.resume?.().catch(() => {});
  }

  get state() {
    return this.ctx?.state ?? 'closed';
  }

  stop() {
    if (this.node) this.node.port.onmessage = null;
    this.node?.port.close();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.node = this.stream = this.ctx = null;
    this.startedAt = 0;
  }
}
