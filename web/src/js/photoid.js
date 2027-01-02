// Photo identification in the browser: Google's MobileNet V2 iNaturalist bird
// model (Apache-2.0) retrained for the field guide's species, run with
// LiteRT.js (see photoid-core.js). Given where and when the photo was taken,
// the suggestions are weighed by BirdNET's place model. The user always confirms.
import { liteRt } from './litert-runtime.js';
import { INPUT_SIZE, cropSquare, dequantize, mapLabels, parseLabels, suggestions, weighByPlace } from './photoid-core.js';
import { placeChances, preparePlaces } from './soundid.js';

// Bump with each new model: the service worker keeps models by URL, and
// deletes other photo-model folders when it updates.
export const PHOTO_MODEL_DIR = 'photo-au5';
const MODEL_URL = new URL(`../models/${PHOTO_MODEL_DIR}/BirdPhotoClassifier.tflite`, import.meta.url).href;
const LABELS_URL = new URL(`../models/${PHOTO_MODEL_DIR}/BirdPhotoClassifier_labels.txt`, import.meta.url).href;

// How long suggestions wait for the place model: it is 10 MB to download the
// first time. Later than this, they come without it and the download goes on.
const PLACE_WAIT = 6000;

let loading = null;

async function fetchBytes(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`download failed (${resp.status})`);
  return new Uint8Array(await resp.arrayBuffer());
}

function load(catalogSpecies) {
  loading ??= (async () => {
    const { loadAndCompile, Tensor } = await liteRt();
    const [modelBytes, labelBytes] = await Promise.all([fetchBytes(MODEL_URL), fetchBytes(LABELS_URL)]);
    const model = await loadAndCompile(modelBytes, { accelerator: 'wasm' });
    const labels = parseLabels(new TextDecoder().decode(labelBytes));
    return { model, Tensor, codes: mapLabels(labels, catalogSpecies) };
  })().catch((err) => {
    loading = null;
    throw err;
  });
  return loading;
}

/** The photo's centre square (or the chosen `crop`) at 224 × 224, as RGB bytes. */
async function pixels(file, crop) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const { sx, sy, size } = cropSquare(bitmap.width, bitmap.height, crop);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = INPUT_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, size, size, 0, 0, INPUT_SIZE, INPUT_SIZE);
  bitmap.close?.();
  const rgba = ctx.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
  const rgb = new Uint8Array(INPUT_SIZE * INPUT_SIZE * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4) {
    rgb[j++] = rgba[i];
    rgb[j++] = rgba[i + 1];
    rgb[j++] = rgba[i + 2];
  }
  return rgb;
}

/** Each bird's chance of being at `where` ({ lat, lon, date }, or a promise of it), or null when that can't be told. */
async function chancesAt(catalogSpecies, where) {
  const at = await where;
  if (!at) return null;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, PLACE_WAIT, null); });
  // Fails with no connection before the model has been downloaded, and in a build without it.
  const chances = placeChances(catalogSpecies, at, at.date ?? new Date()).catch(() => null);
  return Promise.race([chances, late]).finally(() => clearTimeout(timer));
}

/**
 * -> { suggestions: [{ code, confidence }], unsure, byPlace } for a photo file
 * (see cropSquare for `crop`). `where` is where and when it was taken —
 * { lat, lon, date }, or a promise of it — or null if that isn't known;
 * `byPlace` says whether the suggestions were weighed by it.
 */
export async function identifyPhoto(file, catalogSpecies, crop = null, where = null) {
  if (where) preparePlaces(); // downloads beside the photo model, the first time
  const { model, Tensor, codes } = await load(catalogSpecies);
  const input = new Tensor(await pixels(file, crop), [1, INPUT_SIZE, INPUT_SIZE, 3]);
  let probs;
  try {
    const results = await model.run(input);
    const output = await results[0].moveTo('wasm');
    probs = dequantize(Uint8Array.from(output.toTypedArray()));
    output.delete();
  } finally {
    input.delete();
  }
  const chances = await chancesAt(catalogSpecies, where);
  return { ...suggestions(chances ? weighByPlace(probs, codes, chances) : probs, codes), byPlace: Boolean(chances) };
}
