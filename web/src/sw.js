// Service worker: precaches the whole app (and species data) at install so it
// runs with no connection, and keeps species photos once they've been seen.
// The version and precache list below are stamped in by scripts/build.mjs.

const VERSION = '__VERSION__';
// Versions with js/update.js use the "app-live-" name; plain "app-" marks an older one.
const LIVE = 'app-live-';
const APP_CACHE = `${LIVE}${VERSION}`;
const STARTED = Date.now();
const PHOTO_CACHE = 'species-photos';
const MODEL_CACHE = 'birdnet-v2.4'; // same name as js/soundid.js; also holds the photo model
const BIRDNET_DIR = '__BIRDNET_DIR__'; // from js/soundid.js
const PHOTO_MODEL_DIR = '__PHOTO_MODEL_DIR__'; // from js/photoid.js
const PRECACHE = __PRECACHE__;
const PHOTO_HOSTS = ['inaturalist-open-data.s3.amazonaws.com', 'static.inaturalist.org'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    // 'reload' skips the browser's own cache, which could still hold the last version's files.
    await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
    // Copies from before js/update.js can't ask for the new version, so take
    // over from them here. Only right after opening, when nothing is half-done:
    // otherwise it waits, as it always did, until the app is next closed.
    if (await replacingOldCopy() && Date.now() - STARTED < 20000 && !(await capturing())) await self.skipWaiting();
  })());
});

// js/update.js asks for this when a reload won't interrupt anything.
self.addEventListener('message', (event) => {
  if (event.data === 'take-over') event.waitUntil(self.skipWaiting());
});

async function replacingOldCopy() {
  return (await caches.keys()).some((key) => key.startsWith('app-') && !key.startsWith(LIVE));
}

const openWindows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

async function capturing() {
  return (await openWindows()).some(({ url }) => /#\/(capture|listen)/.test(url));
}

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const fromOldCopy = await replacingOldCopy();
    for (const key of await caches.keys()) {
      if (key.startsWith('app-') && key !== APP_CACHE) await caches.delete(key);
    }
    // Drop sound and photo models this version no longer uses.
    const models = await caches.open(MODEL_CACHE);
    for (const request of await models.keys()) {
      const folder = new URL(request.url).pathname.match(/\/models\/([^/]+)\//)?.[1];
      if (folder && ![BIRDNET_DIR, PHOTO_MODEL_DIR].includes(folder)) await models.delete(request);
    }
    await self.clients.claim();
    if (!fromOldCopy) return; // js/update.js reloads its own page
    for (const client of await openWindows()) {
      const url = new URL(client.url);
      if (url.pathname !== new URL(self.registration.scope).pathname) continue; // e.g. the read-only page
      url.searchParams.set('updated', VERSION); // same address with a #route wouldn't reload
      client.navigate(url.href).catch(() => {}); // not allowed here: it opens new next time
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin && /\/(models|vendor\/litert)\//.test(url.pathname)) {
    event.respondWith(onDemand(request));
  } else if (url.origin === self.location.origin && /\/art\//.test(url.pathname)) {
    // Watercolours: kept like species photos once seen (or all at once from Settings).
    event.respondWith(speciesPhoto(request));
  } else if (url.origin === self.location.origin) {
    event.respondWith(appShell(request));
  } else if (PHOTO_HOSTS.includes(url.hostname) && request.destination === 'image') {
    // Only photos: audio uses range requests that a cached full response would break.
    event.respondWith(speciesPhoto(request));
  }
  // Everything else (bird calls, map tiles, eBird) goes straight to the network.
});

async function appShell(request) {
  const cache = await caches.open(APP_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  try {
    return await fetch(request);
  } catch (err) {
    if (request.mode === 'navigate') {
      const shell = await cache.match('./index.html');
      if (shell) return shell;
    }
    throw err;
  }
}

// Sound and photo ID runtime and models: cached the first time they're used.
async function onDemand(request) {
  const cache = await caches.open(MODEL_CACHE);
  const cached = await cache.match(request.url);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && request.method === 'GET') cache.put(request.url, response.clone());
  return response;
}

async function speciesPhoto(request) {
  const cache = await caches.open(PHOTO_CACHE);
  const cached = await cache.match(request.url);
  if (cached) return cached;
  const response = await fetch(request.url, { mode: 'cors' });
  if (response.ok) cache.put(request.url, response.clone());
  return response;
}
