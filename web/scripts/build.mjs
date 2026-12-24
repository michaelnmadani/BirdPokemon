// Builds web/dist: copies the app, the bundled species data (shared with the
// iOS app) and Leaflet, then stamps the service worker with a content hash and
// the list of files to precache. No dependencies beyond Node itself.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const dist = join(root, 'dist');
const seeds = resolve(root, '../DownUnderBirdCollector/Resources/Seeds');
const leaflet = join(root, 'node_modules/leaflet/dist');
const litert = join(root, 'node_modules/@litertjs');
const birdnet = resolve(root, '../models/birdnet');

if (!existsSync(leaflet)) {
  console.error('Leaflet not found — run `npm install` in web/ first.');
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
cpSync(src, dist, { recursive: true });

// Species data: every taxonomy_<REGION>.json the iOS app ships.
mkdirSync(join(dist, 'data'), { recursive: true });
const regions = [];
for (const file of readdirSync(seeds).sort()) {
  if (/^(rarity|facts|descriptions|inat|ebird|merged)_[A-Z]{2}\.json$/.test(file)) cpSync(join(seeds, file), join(dist, 'data', file));
  const match = file.match(/^taxonomy_([A-Z]{2})\.json$/);
  if (!match) continue;
  cpSync(join(seeds, file), join(dist, 'data', file));
  regions.push(match[1]);
}
writeFileSync(join(dist, 'data/regions.json'), JSON.stringify(regions));
cpSync(join(seeds, 'groups.json'), join(dist, 'data/groups.json'));

// Leaflet (BSD-2-Clause) for the map screen.
mkdirSync(join(dist, 'vendor/leaflet'), { recursive: true });
for (const file of ['leaflet.js', 'leaflet.css']) cpSync(join(leaflet, file), join(dist, 'vendor/leaflet', file));
cpSync(join(leaflet, 'images'), join(dist, 'vendor/leaflet/images'), { recursive: true });
cpSync(resolve(root, 'node_modules/leaflet/LICENSE'), join(dist, 'vendor/leaflet/LICENSE'));

// LiteRT.js (Apache-2.0) runs BirdNET in the browser. Only the two WASM
// builds it picks between without cross-origin isolation are shipped.
mkdirSync(join(dist, 'vendor/litert'), { recursive: true });
cpSync(join(litert, 'core/dist/index.js'), join(dist, 'vendor/litert/litert.js'));
cpSync(join(litert, 'wasm-utils/dist/index.js'), join(dist, 'vendor/litert/wasm-utils.js'));
for (const variant of ['litert_wasm_internal', 'litert_wasm_compat_internal']) {
  for (const ext of ['js', 'wasm']) cpSync(join(litert, `core/wasm/${variant}.${ext}`), join(dist, `vendor/litert/${variant}.${ext}`));
}

// AMR decoder (opencore-amr in WASM, Apache-2.0) for voice-recorder files.
const amr = join(root, 'node_modules/@audio/decode-amr');
mkdirSync(join(dist, 'vendor/amr/src'), { recursive: true });
cpSync(join(amr, 'decode-amr.js'), join(dist, 'vendor/amr/decode-amr.js'));
cpSync(join(amr, 'src/amr.wasm.js'), join(dist, 'vendor/amr/src/amr.wasm.js'));
cpSync(join(amr, 'LICENSE'), join(dist, 'vendor/amr/LICENSE'));

// Photo identification model (Apache-2.0), kept in the repo. Its folder is
// versioned (PHOTO_MODEL_DIR in js/photoid.js) because the service worker keeps
// models by URL: a new folder makes phones fetch the new model.
const photoModel = resolve(root, '../DownUnderBirdCollector/Resources/ML');
const photoDir = readFileSync(join(src, 'js/photoid.js'), 'utf8').match(/PHOTO_MODEL_DIR = '([\w-]+)'/)[1];
mkdirSync(join(dist, 'models', photoDir), { recursive: true });
for (const f of ['BirdPhotoClassifier.tflite', 'BirdPhotoClassifier_labels.txt', 'LICENSE-BirdPhotoClassifier.txt']) {
  cpSync(join(photoModel, f), join(dist, 'models', photoDir, f));
}

// BirdNET models (Apache-2.0), fetched by scripts/birdnet/fetch-model.sh. Their
// folder is versioned too (BIRDNET_DIR in js/soundid.js).
const birdnetDir = readFileSync(join(src, 'js/soundid.js'), 'utf8').match(/BIRDNET_DIR = '([\w.-]+)'/)[1];
const birdnetFiles = ['BirdNET_V3.0_Australia_float32.tflite.gz', 'BirdNET_Geomodel_V4.0_Australia.tflite',
  'australian-birds.txt', 'LICENSE-BirdNET.txt'];
const hasBirdnet = birdnetFiles.every((f) => existsSync(join(birdnet, f)));
if (hasBirdnet) {
  mkdirSync(join(dist, 'models', birdnetDir), { recursive: true });
  for (const f of birdnetFiles) cpSync(join(birdnet, f), join(dist, 'models', birdnetDir, f));
} else {
  console.warn('BirdNET model not found — building without sound ID (run scripts/birdnet/fetch-model.sh).');
}

// Watercolours painted by scripts/artwork/watercolour.py (none until it has been run).
const artRoot = resolve(root, '../DownUnderBirdCollector/Resources/Art');
let paintings = 0;
for (const region of existsSync(artRoot) ? readdirSync(artRoot) : []) {
  const manifest = join(artRoot, `art_${region}.json`);
  if (!statSync(join(artRoot, region)).isDirectory() || !existsSync(manifest)) continue;
  cpSync(manifest, join(dist, 'data', `art_${region}.json`));
  cpSync(join(artRoot, region), join(dist, 'art', region), { recursive: true });
  paintings += Object.keys(JSON.parse(readFileSync(manifest, 'utf8')).species ?? {}).length;
}
// Always there, even if empty: the app would otherwise ask the site for it, and wait, every time it opens.
for (const region of regions) {
  const manifest = join(dist, 'data', `art_${region}.json`);
  if (!existsSync(manifest)) writeFileSync(manifest, '{"species":{}}\n');
}

// The privacy policy page both apps link to, from PRIVACY.md (headings, lists,
// paragraphs, bold, italics and links are all it uses).
const escapeText = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (t) => escapeText(t)
  .replace(/\[([^\]]+)\]\((https:[^)\s]+)\)/g, '<a href="$2">$1</a>')
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[^\w*])[*_]([^*_]+)[*_](?!\w)/g, '$1<em>$2</em>');
const policy = readFileSync(resolve(root, '../PRIVACY.md'), 'utf8').trim().split(/\n{2,}/).map((block) => {
  const heading = block.match(/^(#{1,2}) (.+)$/);
  if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
  if (block.startsWith('- ')) {
    return `<ul>${block.split(/\n(?=- )/).map((item) => `<li>${inline(item.slice(2).replace(/\s+/g, ' '))}</li>`).join('')}</ul>`;
  }
  return `<p>${inline(block.replace(/\s+/g, ' '))}</p>`;
}).join('\n');
writeFileSync(join(dist, 'privacy.html'), `<!doctype html>
<html lang="en-AU"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy policy · Down Under Bird Collector</title>
<style>body{font:17px/1.6 system-ui,sans-serif;max-width:42rem;margin:0 auto;padding:24px 20px 60px;color:#251d33;background:#eef0f5}h1,h2{line-height:1.25}a{color:#c22d5b}
@media(prefers-color-scheme:dark){body{color:#f4eff9;background:#17121f}a{color:#ff86a6}}</style>
${policy}
</html>
`);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

// Big sound-ID files and the watercolours are cached on first use (or via
// Settings → Download species photos) instead of at install.
const onDemand = (f) => /[\\/](models|vendor[\\/]litert|art)[\\/]/.test(relative(dist, f).replace(/^/, '/'));
const files = walk(dist).filter((f) => !f.endsWith('sw.js') && !f.endsWith('LICENSE') && !onDemand(f)).sort();
const swPath = join(dist, 'sw.js');
const hash = createHash('sha256').update(readFileSync(swPath));
for (const f of files) hash.update(relative(dist, f)).update(readFileSync(f));
const version = hash.digest('hex').slice(0, 12);

const precache = ['./', ...files.map((f) => `./${relative(dist, f).split('\\').join('/')}`)];
writeFileSync(swPath, readFileSync(swPath, 'utf8')
  .replace('__VERSION__', version)
  .replace('__BIRDNET_DIR__', birdnetDir)
  .replace('__PHOTO_MODEL_DIR__', photoDir)
  .replace('__PRECACHE__', JSON.stringify(precache, null, 2)));

const indexPath = join(dist, 'index.html');
writeFileSync(indexPath, readFileSync(indexPath, 'utf8').replace('__BUILD__', version));

const size = files.reduce((n, f) => n + statSync(f).size, 0);
// Read-only showcase at view/: the same app without capture, sound/photo ID or
// saving, showing the collection exported to web/showcase/showcase.json.
const view = join(dist, 'view');
const showcase = JSON.parse(readFileSync(join(root, 'showcase/showcase.json'), 'utf8'));
if (!Array.isArray(showcase.sightings)) throw new Error('showcase/showcase.json needs a "sightings" list');
const skip = new Set(['view', 'models', 'sw.js', 'manifest.webmanifest']);
mkdirSync(view);
for (const name of readdirSync(dist).filter((n) => !skip.has(n))) {
  cpSync(join(dist, name), join(view, name), {
    recursive: true,
    filter: (src) => !/^vendor[\\/](litert|amr)([\\/]|$)/.test(relative(dist, src)),
  });
}
writeFileSync(join(view, 'data/showcase.json'), JSON.stringify(showcase));
writeFileSync(join(view, 'index.html'), readFileSync(join(view, 'index.html'), 'utf8')
  .replace('<html lang="en-AU"', '<html lang="en-AU" data-readonly')
  .replace('<title>Down Under Bird Collector</title>', '<title>Bird collection · Down Under Bird Collector</title>')
  .replace(/\s*<link rel="manifest"[^>]*>/, '')
  .replace('Loading your collection…', 'Loading the collection…'));

console.log(`Built web/dist (${regions.join(', ')} data, ${precache.length} precached files, ${(size / 1e6).toFixed(2)} MB, sound ID ${hasBirdnet ? 'included' : 'not included'}, showcase with ${showcase.sightings.length} sightings, version ${version}).`);
