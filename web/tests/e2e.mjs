// End-to-end check of the built web app in headless Chromium:
// browse, capture two sightings (EXIF location + live GPS), view them,
// then go offline, reload, and make sure everything still works.
//
//   npm run e2e            (builds first)
//   SCREENSHOTS=1 npm run e2e   also saves screenshots to web/test-results/
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mockSupabase } from './mock-supabase.mjs';

// Let page.route() see the service worker's requests too (species photos are
// fetched through it once it controls the page).
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS ??= '1';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = (name) => resolve(root, 'tests/fixtures', name);
// However many birds the field guide has.
const TAXONOMY = JSON.parse(readFileSync(resolve(root, '../DownUnderBirdCollector/Resources/Seeds/taxonomy_AU.json'), 'utf8'));
const TOTAL = TAXONOMY.length;
const PHOTOS = TAXONOMY.filter((s) => s.thumbnailURL).length;
// Above every port browsers refuse to open (5060, 6000 and others).
const port = 20000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}/`;
const shots = process.env.SCREENSHOTS ? resolve(root, 'test-results') : null;
if (shots) mkdirSync(shots, { recursive: true });

const server = spawn(process.execPath, [resolve(root, 'scripts/serve.mjs')], {
  env: { ...process.env, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((ok) => server.stdout.once('data', ok));

// The recording of two Australian birds doubles as the microphone, so "Start listening"
// can be tested. The tap rule is the strict one phones use.
const folderName = (file, name) => readFileSync(resolve(root, 'src/js', file), 'utf8').match(new RegExp(`${name} = '([^']+)'`))[1];
const BIRDNET_DIR = folderName('soundid.js', 'BIRDNET_DIR');
const PHOTO_MODEL_DIR = folderName('photoid.js', 'PHOTO_MODEL_DIR');
const micRecording = fixture('australian-birds.wav'); // a kookaburra for 6 s, then a raven
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  args: existsSync(micRecording)
    ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${micRecording}`,
      '--autoplay-policy=user-gesture-required']
    : [],
});
const device = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  permissions: ['geolocation'],
  geolocation: { latitude: -33.8688, longitude: 151.2093, accuracy: 12 },
  locale: 'en-AU',
  timezoneId: 'Australia/Brisbane',
};
const context = await browser.newContext(device);
// The account server (Supabase) is a stand-in shared by every "device" in these tests.
const supabaseUrl = readFileSync(resolve(root, 'src/js/config.js'), 'utf8').match(/url: '([^']+)'/)[1];
const supabase = mockSupabase(supabaseUrl);
const OWNER = { email: 'owner@example.test', password: 'owner-pass-1234' };
supabase.addUser(OWNER.email, OWNER.password, { admin: true });
supabase.addUser('stranger@example.test', 'stranger-pass-1', { member: false }); // has an account in the project, not in the app
await supabase.attach(context);
// This device keeps its photos to itself until 'A smaller copy of each photo…' switches the copies on.
await context.addInitScript(() => {
  if (!localStorage.getItem('test.photoCopies')) localStorage.setItem('photos.copy', 'off');
});
const signIn = async (onPage, { email, password }) => {
  await onPage.getByLabel('Email').fill(email);
  await onPage.getByLabel('Password', { exact: true }).fill(password);
  await onPage.getByRole('button', { name: 'Sign in' }).click();
};
/** Runs a sync on that page and returns its state once finished. */
const syncNow = (onPage) => onPage.evaluate(() => import('./js/sync.js').then((m) => m.sync.now().then(() => ({ state: m.sync.state, waiting: m.sync.waiting }))));
// Give the Laughing Kookaburra a call recording (served from a local fixture).
await context.route('**/data/taxonomy_AU.json', async (route) => {
  const resp = await route.fetch();
  const species = await resp.json();
  const kooka = species.find((s) => s.ebirdCode === 'laukoo1');
  Object.assign(kooka, { callURL: 'https://calls.test/laukoo1.wav', callAttribution: '© Test Recordist', callLicense: 'cc-by-nc', callSource: 'xeno-canto', callPageURL: 'https://xeno-canto.org/1' });
  await route.fulfill({ response: resp, json: species });
});
await context.route('https://calls.test/**', (route) => route.fulfill({ path: fixture('call.wav'), contentType: 'audio/wav' }));
const page = await context.newPage();
page.setDefaultTimeout(20000);
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => {
  // Tiles and remote photos may legitimately fail (sandboxed CI, offline step).
  // LiteRT's WASM runtime logs its start-up chatter (INFO/WARNING lines) to stderr.
  if (msg.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED|net::|^(INFO|WARNING): /.test(msg.text())) errors.push(msg.text());
});

const tab = (name) => page.locator('#tabbar').getByRole('link', { name, exact: true });
// Switch tabs and wait for the new screen, so later lookups can't hit the old one.
const go = async (name) => {
  await tab(name).click();
  await page.locator('h1', { hasText: name === 'Capture' ? /Capture|Which bird|Save sighting/ : name }).waitFor();
};

// The Birds tab as pictures (the collection grid) or as a list (the field guide).
const goBirds = async (layout) => {
  await go('Birds');
  await page.getByRole('radio', { name: layout, exact: true }).click();
};
const goGrid = () => goBirds('Pictures');
const goGuide = () => goBirds('List');

const openMap = async () => {
  await go('Sightings');
  await page.locator('header').getByRole('link', { name: 'Map', exact: true }).click();
  await page.locator('h1', { hasText: 'Map' }).waitFor();
};

const step = async (name, fn) => {
  process.stdout.write(`• ${name} … `);
  await fn();
  if (shots) await page.screenshot({ path: `${shots}/${name.replace(/\W+/g, '-').toLowerCase()}.png` });
  console.log('ok');
};

try {
  await step('Sign-in is required: no sign-up, wrong passwords and people not yet added are turned away', async () => {
    await page.goto(base);
    // The splash plays over the first screen, then clears away; a reload in the same session skips it.
    await page.locator('#splash').waitFor();
    await page.locator('#splash').waitFor({ state: 'detached', timeout: 8000 });
    assert.equal(await page.locator('.splash-half').count(), 0);
    await page.reload();
    await page.getByLabel('Email').waitFor();
    assert.equal(await page.locator('#splash').count(), 0);
    await page.getByRole('heading', { name: 'Down Under Bird Collector' }).waitFor();
    assert.ok(await page.locator('#tabbar').isHidden(), 'nothing of the app shows before signing in');
    assert.equal(await page.getByText(/sign up|create an account|register/i).count(), 0);
    await page.getByText('there’s no sign-up').waitFor();
    await signIn(page, { email: OWNER.email, password: 'not-the-password' });
    await page.getByText('Wrong email or password.').waitFor();
    await signIn(page, { email: 'stranger@example.test', password: 'stranger-pass-1' });
    await page.getByText(/hasn’t been added to the bird collector yet/).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('account.session')), null, 'no session is kept for them');
    await signIn(page, OWNER);
  });

  await step('First visit: a welcome explains the app and how to install it', async () => {
    const welcome = page.locator('dialog.welcome');
    await welcome.getByText('Add it to your home screen').waitFor();
    await welcome.getByText(new RegExp(`collect all ${TOTAL} Australian species`)).waitFor();
    await welcome.getByRole('button', { name: 'Start collecting' }).click();
    assert.equal(await welcome.count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('welcomed')), '1', 'shown only once');
  });

  await step('Collection loads the Australian list', async () => {
    await page.goto(base);
    await page.getByText(new RegExp(`0 of ${TOTAL} collected`)).waitFor();
    assert.equal(await page.locator('.card').count(), TOTAL);
  });

  await step('Collection shows uncollected birds in greyscale, groups them, and resizes', async () => {
    const filter = await page.locator('.card.hidden .card-img img').first().evaluate((img) => getComputedStyle(img).filter);
    assert.match(filter, /grayscale\(1\)/);
    // Grouping and picture size live in the "View & filter" sheet.
    await page.getByRole('button', { name: 'View & filter' }).click();
    await page.getByLabel('Group by').selectOption('group');
    await page.locator('.section-head', { hasText: 'Flightless birds' }).getByText('0 / 12').waitFor();
    assert.equal(await page.locator('.card').count(), TOTAL, 'every bird still shown once');
    await page.getByLabel('Group by').selectOption('rarity');
    assert.deepEqual(await page.locator('.section-head .section-title').allTextContents(),
      ['Common', 'Uncommon', 'Rare', 'Very rare']);
    assert.equal(await page.locator('.card').count(), TOTAL);
    if (shots) {
      await page.getByRole('button', { name: 'Done' }).click();
      await page.locator('.section-head', { hasText: 'Very rare' }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${shots}/birds-by-rarity.png` });
      await page.getByRole('button', { name: 'View & filter' }).click();
    }
    await page.getByLabel('Group by').selectOption('size');
    await page.locator('.section-head', { hasText: 'Huge' }).waitFor();
    await page.getByLabel('Group by').selectOption('colour');
    await page.locator('.section-head', { hasText: 'Grey' }).waitFor();
    const before = (await page.locator('.card').first().boundingBox()).width;
    await page.getByRole('radio', { name: 'large pictures' }).click();
    const after = (await page.locator('.card').first().boundingBox()).width;
    assert.ok(after > before * 1.2, `large cards (${after}px) should be wider than medium (${before}px)`);
    // Remembered for next time (a reload here would bypass this test's data fixtures).
    assert.deepEqual(await page.evaluate(() => [localStorage.getItem('collection.groupBy'), localStorage.getItem('collection.gridSize')]),
      ['colour', 'large']);
    await page.getByLabel('Group by').selectOption('none');
    await page.getByRole('radio', { name: 'medium pictures' }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    assert.equal(await page.locator('.section-head').count(), 0);
  });

  await step('Birds are listed most common first, or in field-guide order', async () => {
    assert.equal(await page.locator('.card .name').first().innerText(), 'Australian Magpie');
    await page.getByRole('button', { name: 'View & filter' }).click();
    await page.getByLabel('Order').selectOption('guide');
    await page.getByRole('button', { name: 'Done' }).click();
    assert.equal(await page.locator('.card .name').first().innerText(), 'Emu');
    await page.getByRole('button', { name: 'View & filter' }).click();
    await page.getByLabel('Order').selectOption('common');
    await page.getByRole('button', { name: 'Done' }).click();
    assert.deepEqual(await page.locator('#tabbar a').allTextContents(), ['Birds', 'Sightings', 'Capture', 'Nearby', 'Badges']);
    // The old field-guide address opens the list.
    await page.goto(`${base}#/guide`);
    await page.locator('.rows .species-row').first().waitFor();
    assert.equal(new URL(page.url()).hash, '#/collection');
    assert.equal(await page.locator('.card').count(), 0);
  });

  await step('Going back from a bird returns to the same place in the grid', async () => {
    await goGrid();
    await page.evaluate(() => window.scrollTo(0, 3000));
    await page.locator('.card').nth(60).click();
    await page.locator('section.species-page h1').waitFor();
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'a bird opens at the top');
    const place = await page.evaluate(() => window.dubc.scrolls.get([...window.dubc.scrolls.keys()].at(-1)));
    assert.ok(place > 500, `was ${place}px down`);
    await page.goBack();
    await page.locator('h1', { hasText: 'Birds' }).waitFor();
    await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 3, place);
    await go('Sightings');
    await go('Birds');
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'the tab itself starts at the top');
  });

  await step('Field guide search', async () => {
    await goGuide();
    await page.getByRole('searchbox').fill('kookaburra');
    await page.waitForFunction(() => document.querySelectorAll('.species-row').length >= 2);
    const names = await page.locator('.species-row strong').allTextContents();
    assert.ok(names.every((n) => /kookaburra/i.test(n)), names.join());
  });

  await step('Browse bird groups and genera', async () => {
    await page.getByRole('searchbox').fill('');
    await page.locator('.group-chip', { hasText: 'Flightless birds' }).click();
    await page.getByRole('heading', { name: /Flightless birds/ }).waitFor();
    const flightless = await page.locator('.rows .species-row strong').allTextContents();
    assert.equal(flightless.length, 12);
    for (const name of ['Emu', 'Little Penguin', 'Southern Cassowary', 'King Penguin', 'Lord Howe Rail']) assert.ok(flightless.includes(name), name);
    await goGuide();
    await page.getByRole('searchbox').fill('rosel');
    await page.locator('.group-row', { hasText: 'Rosellas' }).click();
    await page.getByText('Genus Platycercus').first().waitFor();
    await page.locator('.species-row', { hasText: 'Crimson Rosella' }).waitFor();
    await goGuide();
    await page.getByRole('searchbox').fill('kookaburra');
  });

  await step('With reduced motion there is no splash animation, and a new bird goes straight to its card', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(async () => {
      const { hatch } = await import('./js/views/hatch.js');
      const species = window.dubc.catalog.get('emu1');
      hatch(window.dubc, species, { speciesCode: 'emu1', speciesCommonName: 'Emu', hasPhoto: false }, { isNew: true, title: 'New species collected!', message: 'Emu' });
    });
    assert.equal(await page.locator('dialog.hatch').getAttribute('data-phase'), 'card');
    assert.equal(await page.locator('.hatch-stage').count() + await page.locator('.feather').count(), 0);
    await page.getByRole('button', { name: 'Nice!' }).click();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  });

  await step('Species detail shows taxonomy and photo credit slot', async () => {
    await page.locator('.species-row', { hasText: 'Laughing Kookaburra' }).click();
    await page.getByRole('heading', { name: 'Laughing Kookaburra' }).waitFor();
    await page.getByText('Not collected yet').waitFor();
    // When and where it's recorded, and its look-alike.
    await page.getByText(/Seen all year round\. Mostly recorded in the east coast and the south-east\./).waitFor();
    await page.locator('.similar .find', { hasText: 'Blue-winged Kookaburra' }).waitFor();
  });

  await step('A species page can log a sighting of that bird', async () => {
    await page.getByRole('button', { name: 'I saw this bird — log it' }).click();
    await page.getByRole('heading', { name: 'Save sighting' }).waitFor();
    await page.getByText('Laughing Kookaburra').first().waitFor();
    await page.getByText('Logged without a photo').waitFor();
    await page.goBack();
    await page.getByRole('heading', { name: 'Laughing Kookaburra' }).waitFor();
  });

  await step('Every photo and recording is credited', async () => {
    await goGrid();
    await page.getByRole('searchbox').fill(''); // the search carries over from the list
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('link', { name: 'Photo & sound credits' }).click();
    await page.getByRole('heading', { name: 'Credits' }).waitFor();
    await page.getByText(new RegExp(`${PHOTOS} species photos and \\d+ recordings by iNaturalist contributors`)).waitFor();
    await page.getByRole('searchbox', { name: 'Search credits' }).fill('kookaburra');
    const kooka = page.locator('.credit-entry', { hasText: 'Laughing Kookaburra' });
    await kooka.getByText('Photo:').waitFor();
    await kooka.getByRole('link', { name: /^CC / }).first().waitFor();
    await kooka.getByRole('link', { name: '© Test Recordist via xeno-canto' }).waitFor();
    await kooka.getByRole('link', { name: 'Laughing Kookaburra' }).click();
    await page.getByRole('heading', { name: 'Laughing Kookaburra' }).waitFor();
  });

  await step('Hear its call plays the recording', async () => {
    await page.getByText('Recording: © Test Recordist · CC BY-NC via xeno-canto').waitFor();
    await page.getByRole('button', { name: /Hear the call of the Laughing Kookaburra/ }).click();
    await page.waitForFunction(() => {
      const audio = document.querySelector('.call-player audio');
      return audio && !audio.paused && audio.currentTime > 0;
    });
    await page.getByRole('button', { name: /Hear the call/ }).click();
    await page.waitForFunction(() => document.querySelector('.call-player audio').paused);
  });

  await step('A bird photo gets identification suggestions', async () => {
    await go('Capture');
    await page.locator('#library-input').setInputFiles(fixture('kookaburra.jpg'));
    await page.getByRole('heading', { name: 'Which bird?' }).waitFor();
    const suggestion = page.locator('.suggestions .suggestion').first();
    await suggestion.waitFor({ timeout: 60_000 });
    assert.match(await suggestion.innerText(), /Laughing Kookaburra[\s\S]*\b([5-9]\d|100)%/);
    // The photo doesn't say where it was taken, so the suggestions go by the picture alone.
    assert.equal(await page.evaluate(() => window.dubc.viewState('capture').photoID.byPlace), false);
    assert.equal(await page.getByText('are favoured').count(), 0);
    // Zooming in on part of the photo identifies again from that area.
    await page.getByRole('button', { name: 'Bird small in the photo? Zoom in on it' }).click();
    await page.getByLabel('Size of the area').fill('80');
    await page.getByRole('button', { name: 'Identify this area' }).click();
    await page.getByRole('button', { name: 'Choose a different part of the photo' }).waitFor();
    assert.equal(await page.evaluate(() => window.dubc.viewState('capture').crop.size), 0.8);
    await suggestion.waitFor({ timeout: 60_000 });
    // This photo is all face already, so closer in it's a harder guess: still the first, but less sure.
    assert.match(await suggestion.innerText(), /Laughing Kookaburra[\s\S]*\b\d+%/);
    await suggestion.locator('.species-row').click();
    await page.getByRole('heading', { name: 'Save sighting' }).waitFor();
    await page.getByText('Laughing Kookaburra').first().waitFor();
    await page.getByRole('button', { name: 'Species', exact: true }).click();
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.getByText('Spot a bird?').waitFor();
  });

  await step('Photo suggestions favour the birds found where and when the photo was taken', async () => {
    // Taken with the camera, so the phone says where: the test browser is in Sydney.
    await go('Capture');
    await page.locator('#camera-input').setInputFiles(fixture('kookaburra.jpg'));
    const suggestion = page.locator('.suggestions .suggestion').first();
    await suggestion.waitFor({ timeout: 60_000 });
    await page.getByText('Birds found where and when this photo was taken are favoured.').waitFor();
    assert.match(await suggestion.innerText(), /Laughing Kookaburra[\s\S]*\b([5-9]\d|100)%/);
    assert.equal(await page.evaluate(() => window.dubc.viewState('capture').photoID.byPlace), true);
    // The place model itself: a cassowary is a bird of the far north, a kookaburra of the east.
    const chance = await page.evaluate(async () => {
      const { placeChances } = await import('./js/soundid.js');
      const species = window.dubc.catalog.species('AU');
      const code = (name) => species.find((s) => s.commonName === name).ebirdCode;
      const summer = new Date(2026, 11, 15);
      const at = async (lat, lon, name) => (await placeChances(species, { lat, lon }, summer)).get(code(name));
      return {
        cassowaryCairns: await at(-16.92, 145.77, 'Southern Cassowary'),
        cassowaryHobart: await at(-42.88, 147.33, 'Southern Cassowary'),
        kookaburraSydney: await at(-33.87, 151.21, 'Laughing Kookaburra'),
        kookaburraAlice: await at(-23.7, 133.88, 'Laughing Kookaburra'),
        // A summer visitor to Sydney.
        cuckooSummer: await at(-33.87, 151.21, 'Channel-billed Cuckoo'),
        cuckooWinter: (await placeChances(species, { lat: -33.87, lon: 151.21 }, new Date(2026, 6, 15))).get(code('Channel-billed Cuckoo')),
      };
    });
    assert.ok(chance.cassowaryCairns > 0.2 && chance.cassowaryHobart < 0.02, JSON.stringify(chance));
    assert.ok(chance.kookaburraSydney > 0.5 && chance.kookaburraAlice < chance.kookaburraSydney / 5, JSON.stringify(chance));
    assert.ok(chance.cuckooSummer > 5 * chance.cuckooWinter, JSON.stringify(chance));
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.getByText('Spot a bird?').waitFor();
  });

  await step('Capture from library uses the photo location', async () => {
    await go('Capture');
    await page.locator('#library-input').setInputFiles(fixture('bird-with-gps.jpg'));
    await page.getByRole('heading', { name: 'Which bird?' }).waitFor();
    await page.getByRole('searchbox').fill('laughing');
    await page.locator('.species-row', { hasText: 'Laughing Kookaburra' }).click();
    await page.getByText('New for your collection!').waitFor();
    await page.getByText('-27.46980, 153.02510').waitFor();
    await page.getByText('from the photo').waitFor();
    await page.getByLabel('Notes').fill('Laughing on the fence at dawn');
  });

  await step('Save celebrates a new species', async () => {
    await page.getByRole('button', { name: 'Save sighting' }).click();
    // The egg shakes in the nest, then hatches into the bird's card. "Nice!" can't be reached before that.
    await page.locator('dialog.hatch[data-phase="shake"]').waitFor();
    assert.ok(await page.locator('.hatch-result').evaluate((el) => el.inert));
    await page.locator('dialog.hatch[data-phase="card"]').waitFor();
    await page.getByText('New species collected!').waitFor();
    await page.locator('.bird-card').getByText('No. 120').waitFor();
    await page.getByText('Badge earned: First find').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Nice!');
    await page.getByRole('button', { name: 'Nice!' }).click();
    await page.getByText(new RegExp(`1 of ${TOTAL} species collected in Australia`)).waitFor();
  });

  await step('Camera capture uses live GPS', async () => {
    await page.locator('#camera-input').setInputFiles(fixture('bird-no-metadata.jpg'));
    await page.getByRole('searchbox').fill('galah');
    await page.locator('.species-row', { hasText: 'Galah' }).first().click();
    await page.getByText('-33.86880, 151.20930').waitFor();
    await page.getByText(/your location, ±12 m/).waitFor();
    await page.getByRole('button', { name: 'Save sighting' }).click();
    // A tap skips the hatching.
    await page.locator('dialog.hatch').click({ position: { x: 20, y: 20 } });
    assert.equal(await page.locator('dialog.hatch').getAttribute('data-phase'), 'card');
    await page.getByRole('button', { name: 'Nice!' }).click();
  });

  await step('Collection and sightings update', async () => {
    await goGrid();
    await page.getByText(new RegExp(`2 of ${TOTAL} collected`)).waitFor();
    await page.getByRole('tab', { name: 'Collected' }).click();
    assert.equal(await page.locator('.card.collected').count(), 2);
    // Both colour in the first time the grid shows them, and only then.
    assert.equal(await page.locator('.card.fresh').count(), 2);
    await go('Sightings');
    await goGrid();
    assert.equal(await page.locator('.card.fresh').count(), 0);
    await go('Sightings');
    await page.getByRole('heading', { name: 'Sightings' }).waitFor();
    assert.equal(await page.locator('.rows .species-row').count(), 2);
  });

  await step('Sighting detail shows notes and map', async () => {
    await page.locator('.species-row', { hasText: 'Laughing Kookaburra' }).click();
    await page.getByText('Laughing on the fence at dawn').waitFor();
    await page.locator('.minimap .leaflet-marker-icon').waitFor();
  });

  await step('A saved sighting can be corrected', async () => {
    await page.getByRole('link', { name: 'Edit' }).click();
    await page.getByRole('heading', { name: 'Edit sighting' }).waitFor();
    await page.getByLabel('Notes').fill('Laughing on the fence at dawn, then flew off');
    await page.getByLabel('When').fill('2026-10-18T06:15');
    // Change the bird, then think better of it.
    await page.getByRole('button', { name: 'Change bird' }).click();
    await page.getByRole('searchbox', { name: 'Search species' }).fill('blue-winged');
    await page.locator('button.species-row', { hasText: 'Blue-winged Kookaburra' }).click();
    await page.getByText('Blue-winged Kookaburra').first().waitFor();
    await page.getByRole('button', { name: 'Change bird' }).click();
    await page.getByRole('searchbox', { name: 'Search species' }).fill('laughing');
    await page.locator('button.species-row', { hasText: 'Laughing Kookaburra' }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('then flew off').waitFor();
    await page.getByText('18 Oct 2026, 6:15 am').waitFor();
    await page.getByRole('heading', { name: 'Laughing Kookaburra' }).waitFor();
    // Changing the bird moves it in the collection; the photo stays with the sighting.
    const moved = await page.evaluate(async () => {
      const { store, catalog } = window.dubc;
      const s = store.sightings.find((x) => x.speciesCode === 'laukoo1');
      await store.update(s.id, { species: catalog.get('emu1') });
      const asEmu = [store.isCollected('emu1'), store.isCollected('laukoo1'), store.get(s.id).userOverrode];
      await store.update(s.id, { species: catalog.get('laukoo1'), coordinate: null });
      const cleared = store.get(s.id).latitude;
      await store.update(s.id, { coordinate: { lat: -27.4698, lon: 153.0251 }, locationSource: 'photo' }); // back in Brisbane
      return { asEmu, cleared, back: store.isCollected('laukoo1') && !store.isCollected('emu1') };
    });
    assert.deepEqual(moved, { asEmu: [true, false, true], cleared: null, back: true });
  });

  await step('Map pins both sightings', async () => {
    await openMap();
    await page.waitForFunction(() => document.querySelectorAll('.bigmap .leaflet-marker-icon').length === 2);
  });

  await step('Works offline after first visit', async () => {
    await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active));
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    await page.goto(`${base}#/collection`);
    await page.getByText(new RegExp(`2 of ${TOTAL} collected`)).waitFor();
    await goGuide();
    await page.getByRole('searchbox').fill('emu');
    await page.locator('.species-row', { hasText: 'Emu' }).first().waitFor();
    await openMap();
    await page.locator('.bigmap .leaflet-marker-icon').first().waitFor();
    await context.setOffline(false);
  });

  await step('Delete a sighting', async () => {
    await go('Sightings');
    await page.locator('.species-row', { hasText: 'Galah' }).click();
    await page.getByRole('button', { name: 'Delete sighting' }).click();
    await page.locator('dialog').getByRole('button', { name: 'Delete' }).click();
    await page.getByText('1 total').waitFor();
    await goGrid();
    await page.getByText(new RegExp(`1 of ${TOTAL} collected`)).waitFor();
  });

  await step('Log a sighting without a photo at the current location', async () => {
    await go('Capture');
    await page.getByRole('button', { name: 'Log without a photo' }).click();
    await page.getByText('Choose the species you saw or heard.').waitFor();
    await page.getByRole('searchbox').fill('emu');
    await page.locator('.species-row', { hasText: 'Emu' }).first().click();
    await page.getByText('-33.86880, 151.20930').waitFor();
    await page.getByText('Logged without a photo').waitFor();
    assert.ok(await page.getByLabel('When').inputValue());
    await page.getByRole('button', { name: 'Save sighting' }).click();
    await page.getByText('New species collected!').waitFor();
    await page.getByRole('button', { name: 'Nice!' }).click();
    await go('Sightings');
    await page.locator('.species-row', { hasText: 'Emu' }).click();
    await page.getByText('Logged without a photo — field guide picture shown.').waitFor();
    await page.locator('.minimap .leaflet-marker-icon').waitFor();
    await goGrid();
    await page.getByText(new RegExp(`2 of ${TOTAL} collected`)).waitFor();
  });

  await step('A location that arrives late goes to the sighting it was for, and no other', async () => {
    const fix = (lat, lon) => page.evaluate(([latitude, longitude]) => window.fixes.shift()({ coords: { latitude, longitude, accuracy: 9 } }), [lat, lon]);
    await page.evaluate(() => {
      window.fixes = [];
      navigator.geolocation.getCurrentPosition = (ok) => window.fixes.push(ok);
    });
    const before = await page.evaluate(() => window.dubc.store.sightings.map((s) => s.id));
    const added = () => page.evaluate((ids) => window.dubc.store.sightings.filter((s) => !ids.includes(s.id))
      .map((s) => [s.latitude, s.longitude, s.locationSource]), before);

    // Given up for a photo that knows where it was taken: the phone's own place must not replace that.
    await go('Capture');
    await page.getByRole('button', { name: 'Log without a photo' }).click();
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.locator('#library-input').setInputFiles(fixture('bird-with-gps.jpg'));
    await page.getByRole('searchbox').fill('emu');
    await page.locator('.species-row', { hasText: 'Emu' }).first().click();
    await fix(-12.46, 130.85);
    await page.getByText('-27.46980, 153.02510').waitFor();
    await page.getByRole('button', { name: 'Save sighting' }).click();
    await page.getByRole('button', { name: 'Nice!' }).click();
    assert.deepEqual(await added(), [[-27.4698, 153.0251, 'photo']]);

    // Saved before the phone knows where it is: the place is added when it does.
    await go('Capture');
    await page.getByRole('button', { name: 'Log without a photo' }).click();
    await page.getByRole('searchbox').fill('emu');
    await page.locator('.species-row', { hasText: 'Emu' }).first().click();
    await page.getByText('Getting your location…').waitFor();
    await page.getByRole('button', { name: 'Save sighting' }).click();
    await page.getByRole('button', { name: 'Nice!' }).click();
    const second = async () => (await added()).filter((s) => s[2] !== 'photo');
    assert.deepEqual(await second(), [[null, null, null]]);
    await fix(-12.46, 130.85);
    await page.waitForFunction(() => window.dubc.store.sightings.some((s) => s.latitude === -12.46));
    assert.deepEqual(await second(), [[-12.46, 130.85, 'device']]);
    await page.evaluate(async (ids) => {
      delete navigator.geolocation.getCurrentPosition;
      const { store } = window.dubc;
      await store.delete(store.sightings.map((s) => s.id).filter((id) => !ids.includes(id)));
    }, before);
  });

  // iNaturalist taxon ids for the birds in the canned responses below.
  const inatTaxa = JSON.parse(readFileSync(resolve(root, '../DownUnderBirdCollector/Resources/Seeds/inat_AU.json'), 'utf8'));
  const taxonOf = (code) => Number(Object.keys(inatTaxa).find((id) => inatTaxa[id] === code));
  let inatUrl = '';
  let inatResults = [];
  await context.route('https://api.inaturalist.org/**', (route) => {
    inatUrl = route.request().url();
    route.fulfill({
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ total_results: inatResults.length, page: 1, per_page: 200, results: inatResults }),
    });
  });

  await step('Nearby shows your sightings within 5 km', async () => {
    await go('Nearby');
    await page.getByText(/1 species spotted within 5 km/).waitFor();
    await page.locator('.species-row', { hasText: 'Emu' }).getByText('You: 1 sighting').waitFor();
    assert.equal(await page.locator('.species-row', { hasText: 'Laughing Kookaburra' }).count(), 0, 'Brisbane sighting is far away');
    await page.getByText('Includes what other people reported in the last 30 days (iNaturalist).').waitFor();
    assert.equal(await page.getByText('eBird key').count(), 0, 'no key is asked for');
  });

  await step('Nearby lists what others reported on iNaturalist, with no key', async () => {
    const bird = (code, name, sci, extra = {}) => ({
      observed_on: '2026-10-18', place_guess: 'Hyde Park, Sydney', location: '-33.873,151.211', geojson: { type: 'Point', coordinates: [151.211, -33.873] },
      quality_grade: 'research', taxon: { id: taxonOf(code), name: sci, rank: 'species', rank_level: 10, preferred_common_name: name, ancestor_ids: [48460, 1, 2, 355675, 3] }, ...extra,
    });
    inatResults = [
      bird('rainbowlor1', 'Rainbow Lorikeet', 'Trichoglossus moluccanus'),
      bird('sufrewr1', 'Superb Fairywren', 'Malurus cyaneus', { observed_on: '2026-10-19', place_guess: 'The Domain' }),
      // A subspecies, matched through its species; and a bird that isn't in the field guide.
      { ...bird('emu1', 'Emu', 'Dromaius novaehollandiae'), taxon: { id: 999999001, name: 'Dromaius novaehollandiae novaehollandiae', rank: 'subspecies', rank_level: 5, ancestor_ids: [3, taxonOf('emu1')] } },
      { ...bird('emu1', 'x', 'x'), taxon: { id: 999999002, name: 'Avis incognita', rank: 'species', rank_level: 10, preferred_common_name: 'Mystery Bird', ancestor_ids: [3] } },
      // Too far away, and only identified to genus: both left out.
      bird('noimin1', 'Noisy Miner', 'Manorina melanocephala', { location: '-27.47,153.02', geojson: { type: 'Point', coordinates: [153.02, -27.47] } }),
      { ...bird('emu1', 'x', 'x'), taxon: { id: 999999003, name: 'Anas', rank: 'genus', rank_level: 20, preferred_common_name: 'Dabbling Ducks', ancestor_ids: [3] } },
    ];
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.getByText(/4 species spotted within 5 km/).waitFor();
    const asked = new URL(inatUrl).searchParams;
    assert.deepEqual([asked.get('lat'), asked.get('lng'), asked.get('radius'), asked.get('iconic_taxa'), asked.get('quality_grade')], ['-33.87', '151.21', '6', 'Aves', 'research']);
    assert.match(asked.get('d1'), /^\d{4}-\d{2}-\d{2}$/);
    await page.locator('.species-row', { hasText: 'Rainbow Lorikeet' }).getByText(/iNaturalist: .* · Hyde Park, Sydney/).waitFor();
    await page.locator('.species-row', { hasText: 'Emu' }).getByText('You: 1 sighting').waitFor();
    await page.locator('.species-row', { hasText: 'Mystery Bird' }).getByText('Not in the field guide yet').waitFor();
    assert.equal(await page.locator('.species-row', { hasText: 'Noisy Miner' }).count(), 0, 'reports outside 5 km are dropped');
    assert.equal(await page.locator('.species-row', { hasText: 'Dabbling Ducks' }).count(), 0);
    await page.getByRole('tab', { name: 'Not collected yet' }).click();
    const missing = await page.locator('.rows .species-row strong').allTextContents();
    assert.deepEqual(missing.sort(), ['Mystery Bird', 'Rainbow Lorikeet', 'Superb Fairywren']);
    await page.locator('.nearmap .leaflet-interactive').first().waitFor();
  });

  await step('An eBird key (optional, in Settings) adds eBird reports', async () => {
    let requestedUrl = '';
    await context.route('https://api.ebird.org/**', (route) => {
      requestedUrl = route.request().url();
      route.fulfill({
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        // eBird's own codes, which aren't the field guide's.
        body: JSON.stringify([
          { speciesCode: 'ausibi1', comName: 'Australian White Ibis', sciName: 'Threskiornis molucca', locName: 'The Domain', obsDt: '2026-10-19 16:40', howMany: 3, lat: -33.866, lng: 151.216 },
          // Newer than the iNaturalist report of the same bird, so this one is shown.
          { speciesCode: 'railor5', comName: 'Rainbow Lorikeet', sciName: 'Trichoglossus moluccanus', locName: 'Botanic Garden', obsDt: '2026-10-20 08:15', lat: -33.864, lng: 151.217 },
          { speciesCode: 'noimin1', comName: 'Noisy Miner', sciName: 'Manorina melanocephala', locName: 'Far away', obsDt: '2026-10-19 09:00', lat: -27.47, lng: 153.02 },
        ]),
      });
    });
    await page.goto(`${base}#/settings`);
    await page.locator('details.advanced summary').click();
    await page.getByLabel('eBird API key').fill('test-key-123');
    await page.getByRole('button', { name: 'Save key' }).click();
    await go('Nearby');
    await page.getByText(/5 species spotted within 5 km/).waitFor();
    await page.getByText('Includes what other people reported in the last 30 days (iNaturalist and eBird).').waitFor();
    assert.match(requestedUrl, /dist=6/);
    assert.match(requestedUrl, /lat=-33\.87&lng=151\.21/);
    assert.match(requestedUrl, /key=test-key-123/);
    await page.getByRole('tab', { name: 'Everything' }).click();
    await page.locator('.species-row', { hasText: 'Australian White Ibis' }).getByText(/eBird: .* · The Domain/).waitFor();
    await page.locator('.species-row', { hasText: 'Rainbow Lorikeet' }).getByText(/eBird: .* · Botanic Garden/).waitFor();
    assert.equal(await page.locator('.species-row', { hasText: 'Noisy Miner' }).count(), 0, 'reports outside 5 km are dropped');
    await context.unroute('https://api.ebird.org/**');
  });

  const hasBirdnet = existsSync(resolve(root, 'dist/models', BIRDNET_DIR));
  if (hasBirdnet) {
    await step('Identify birds by sound in a recording (BirdNET)', async () => {
      await go('Capture');
      await page.getByRole('link', { name: /Identify by sound/ }).click();
      await page.getByRole('heading', { name: 'Identify by sound' }).waitFor();
      const analyse = async () => {
        await page.locator('#sound-file').setInputFiles(micRecording);
        await page.getByText('12s of audio analysed from australian-birds.wav.').waitFor({ timeout: 120_000 });
      };
      const bird = (name) => page.locator('.species-row', { hasText: name });
      await analyse();
      await page.getByRole('heading', { name: 'Heard', exact: true }).waitFor();
      for (const name of ['Laughing Kookaburra', 'Australian Raven']) {
        await bird(name).getByRole('button', { name: 'Log it' }).waitFor();
        assert.ok(parseInt(await bird(name).locator('.meta').first().textContent(), 10) > 80, `${name} is heard clearly`);
      }
      assert.equal(await page.locator('ul.rows:not(.possible) .species-row').count(), 2, 'and nothing else');
      assert.equal(await page.getByText(/rarely found here/i).count(), 0);
      if (shots) await page.screenshot({ path: `${shots}/sound-id-results.png` });

      // The app reuses a location for an hour, so moving the browser wouldn't be noticed.
      const moveTo = (latitude, longitude) => page.evaluate((coords) => {
        navigator.geolocation.getCurrentPosition = (found) => found({ coords });
      }, { latitude, longitude });
      // The same recording "heard" in Darwin, where these are rare or absent…
      await moveTo(-12.46, 130.84);
      await analyse();
      await bird('Australian Raven').getByText('Rarely found here at this time of year').waitFor();
      // …and in London: left out, and it says so.
      await moveTo(51.5, -0.13);
      await analyse();
      await page.getByText(/^2 possible matches left out: rarely found here/).waitFor();
      assert.equal(await page.locator('ul.rows .species-row').count(), 0);
      if (shots) await page.screenshot({ path: `${shots}/sound-id-placed.png`, fullPage: true });
      await page.getByLabel('Favour birds found here at this time of year').uncheck();
      await bird('Laughing Kookaburra').waitFor();
      assert.equal(await page.getByText(/rarely found here/i).count(), 0);
      await page.getByLabel('Favour birds found here at this time of year').check();
      await page.evaluate(() => { delete navigator.geolocation.getCurrentPosition; });
      // Kookaburras: at home in Sydney, not in Darwin.
      const chance = (lat, lon) => page.evaluate(async ([la, lo]) => {
        const { SoundID } = await import('./js/soundid.js');
        window.testEngine ??= await SoundID.load(window.dubc.catalog.species('AU'));
        const chances = await window.testEngine.chances({ lat: la, lon: lo }, 47);
        return chances[window.testEngine.codes.indexOf('laukoo1')];
      }, [lat, lon]);
      assert.ok(await chance(-33.87, 151.2) > 0.5);
      assert.ok(await chance(-12.4, 130.9) < 0.05);
    });

    await step('Listen through the microphone: sound level, and birds heard live', async () => {
      await context.grantPermissions(['microphone']);
      // A stand-in for the screen lock (this test browser refuses real ones), to see it is held only while listening.
      await page.evaluate(() => {
        window.screenLocks = 0;
        Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
          request: async () => {
            window.screenLocks += 1;
            const lock = { released: false, release: async () => { if (!lock.released) { lock.released = true; window.screenLocks -= 1; } } };
            return lock;
          },
        } });
      });
      await page.getByRole('button', { name: /Start listening/ }).click();
      await page.getByText('Hearing sound').waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => window.screenLocks === 1);
      assert.ok(parseFloat(await page.locator('.level-bar').evaluate((e) => e.style.width)) > 10, 'the level meter moves');
      for (const name of ['Laughing Kookaburra', 'Australian Raven']) {
        await page.locator('.species-row', { hasText: name }).waitFor({ timeout: 60_000 });
      }
      assert.equal(await page.getByText('No sound is reaching the app').count(), 0);
      await page.getByRole('button', { name: /Stop listening/ }).click();
      await page.waitForFunction(() => window.screenLocks === 0);
    });

    await step('The phone’s own microphone is used unless another is chosen', async () => {
      // A phone with a Bluetooth headset connected, as Android names them. The stand-in notes which microphone is asked for.
      await page.evaluate(() => {
        const media = navigator.mediaDevices;
        const open = media.getUserMedia.bind(media);
        window.micsAsked = [];
        window.micsConnected = ['Headset earpiece:ear', 'Speakerphone:spk', 'Bluetooth headset:bt'];
        media.getUserMedia = ({ audio: { deviceId, ...audio } }) => {
          window.micsAsked.push(deviceId?.exact ?? null);
          return open({ audio });
        };
        media.enumerateDevices = async () => window.micsConnected.map((m) => ({ kind: 'audioinput', label: m.split(':')[0], deviceId: m.split(':')[1], groupId: '' }));
        media.dispatchEvent(new Event('devicechange'));
      });
      const choice = page.getByRole('radiogroup', { name: 'Microphone' });
      await choice.getByRole('radio', { name: 'Phone microphone', checked: true }).waitFor();
      assert.equal(await choice.getByRole('radio').count(), 2, 'the earpiece and the speakerphone are both the phone');
      await page.getByRole('button', { name: /Start listening/ }).click();
      await page.locator('.species-row', { hasText: 'Laughing Kookaburra' }).waitFor({ timeout: 60_000 });
      assert.deepEqual(await page.evaluate(() => window.micsAsked), ['spk']);

      // Changing microphone carries on listening, with what was heard kept.
      const heardFor = () => page.evaluate(() => window.dubc.viewState('listen').secondsDone);
      const before = await heardFor();
      await choice.getByRole('radio', { name: 'Bluetooth headset' }).click();
      await choice.getByRole('radio', { name: 'Bluetooth headset', checked: true }).waitFor();
      await page.waitForFunction(() => window.micsAsked.at(-1) === 'bt');
      await page.locator('.species-row', { hasText: 'Laughing Kookaburra' }).waitFor();
      await page.waitForFunction((n) => window.dubc.viewState('listen').secondsDone > n, before, { timeout: 30_000 });

      // Unplugged: back to the phone's own, by name while the headset was there and by itself once it has gone.
      await page.evaluate(() => {
        window.micsConnected.pop();
        navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      });
      await page.getByText('Microphone: phone microphone.').waitFor();
      assert.equal(await page.evaluate(() => window.dubc.viewState('listen').microphone), null);
      await page.waitForFunction(() => window.micsAsked.length === 3 && window.micsAsked.at(-1) === null);
    });

    await step('A heard bird’s call can be played to check it, and listening pauses meanwhile', async () => {
      const heardFor = () => page.evaluate(() => window.dubc.viewState('listen').secondsDone);
      await page.getByText(/Listening… \d+s analysed/).waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Play the call of the Laughing Kookaburra' }).click();
      await page.getByText('Paused while the call plays').waitFor();
      await page.waitForTimeout(700); // a window already being analysed finishes
      const paused = await heardFor();
      await page.waitForTimeout(1600);
      assert.equal(await heardFor(), paused, 'nothing is analysed while the call can be heard');
      // Once the call has ended and left the microphone's last few seconds, listening carries on.
      await page.getByText(/Listening… \d+s analysed/).waitFor({ timeout: 30_000 });
      await page.waitForFunction((n) => window.dubc.viewState('listen').secondsDone > n, paused, { timeout: 30_000 });
      // Birds outside the field guide have no recording to play.
      assert.equal(await page.locator('.species-row.heard:has-text("Not in the field guide") .play-call').count(), 0);
      await page.getByRole('button', { name: /Stop listening/ }).click();
    });

    await step('Every bird heard can be logged at once, without the possibly heard ones', async () => {
      const names = (list) => page.locator(`${list} .species-row strong`).allInnerTexts();
      // With one bird heard there is nothing to add together.
      assert.equal(await page.locator('.heard-head + .rows .species-row').count(), 1);
      assert.equal(await page.getByRole('button', { name: /^Log all/ }).count(), 0);
      await page.getByRole('button', { name: /Start listening/ }).click();
      for (const name of ['Laughing Kookaburra', 'Australian Raven']) {
        await page.locator('.heard-head + .rows .species-row', { hasText: name }).waitFor({ timeout: 60_000 });
      }
      await page.getByRole('button', { name: /Stop listening/ }).click();
      const heard = await names('.heard-head + .rows');
      const possible = await names('.rows.possible');
      assert.ok(heard.includes('Laughing Kookaburra') && heard.includes('Australian Raven'), `heard: ${heard}`);
      const before = await page.evaluate(() => window.dubc.store.sightings.map((s) => s.id));
      await page.getByRole('button', { name: `Log all ${heard.length}`, exact: true }).click();
      await page.getByText(new RegExp(`^${heard.length} sightings saved`)).waitFor();
      const added = await page.evaluate((ids) => window.dubc.store.sightings.filter((s) => !ids.includes(s.id)), before);
      assert.deepEqual(added.map((s) => s.speciesCommonName).sort(), [...heard].sort());
      assert.ok(added.every((s) => !possible.includes(s.speciesCommonName)));
      for (const s of added) {
        assert.equal(s.identifiedBy, 'sound');
        assert.equal(s.mlTopPrediction, s.speciesCode);
        assert.ok(s.mlTopConfidence >= 0.25 && s.hasPhoto === false);
        assert.ok(Math.abs(s.latitude + 33.8688) < 0.001 && s.locationSource === 'device', 'logged where the phone is');
      }
      // Each is marked, so a second tap can't log them twice.
      assert.equal(await page.locator('.heard-head + .rows .logged').count(), heard.length);
      assert.equal(await page.locator('.heard-head + .rows').getByRole('button', { name: 'Log it' }).count(), 0);
      assert.equal(await page.getByRole('button', { name: /^Log all/ }).count(), 0);
      // Put the collection back as it was for the checks that follow.
      await page.evaluate(async (ids) => {
        const mine = window.dubc.store.sightings.filter((s) => !ids.includes(s.id));
        for (const s of mine) window.dubc.fresh.delete(s.speciesCode);
        await window.dubc.store.delete(mine.map((s) => s.id));
      }, before);
    });

    await step('Voice-recorder AMR files (raw and 3GP) are analysed, with a quality warning', async () => {
      for (const [file, rate] of [['noise-nb.amr', '8 kHz'], ['noise-wb.amr', '16 kHz'], ['noise-nb.3gp', '8 kHz']]) {
        await page.locator('#sound-file').setInputFiles(fixture(file));
        await page.getByText(`4s of audio analysed from ${file}.`).waitFor({ timeout: 60_000 });
        await page.getByText(`This recording is voice-call quality (${rate})`).waitFor();
      }
      // A full-quality recording clears the warning again.
      await page.locator('#sound-file').setInputFiles(fixture('call.wav'));
      await page.getByText(/of audio analysed from call\.wav\./).waitFor({ timeout: 60_000 });
      assert.equal(await page.getByText(/voice-call quality/).count(), 0);
    });

    await step('Log a bird identified by sound', async () => {
      // Press "Log it" the way the Heard list does, for a kookaburra heard at 87%.
      await page.evaluate(async () => {
        const { beginSoundSighting } = await import('./js/views/capture.js');
        beginSoundSighting(window.dubc, window.dubc.catalog.get('laukoo1'), 0.87);
      });
      await page.getByText('Identified by sound with BirdNET (87% confidence).').waitFor();
      await page.getByText('-33.86880, 151.20930').waitFor();
      await page.getByRole('button', { name: 'Save sighting' }).click();
      await page.getByText('Another Laughing Kookaburra for your log.').waitFor();
      await page.getByRole('button', { name: 'Nice!' }).click();
      await go('Sightings');
      await page.locator('.species-row', { hasText: 'Laughing Kookaburra' }).first().click();
      await page.getByText('Identified by sound with BirdNET (87%).').waitFor();
    });

    await step('Sound ID copes with no signal, and with leaving while it downloads', async () => {
      const context4 = await browser.newContext({ ...device, serviceWorkers: 'block', permissions: ['geolocation', 'microphone'] });
      try {
        await supabase.attach(context4);
        const app = await context4.newPage();
        app.setDefaultTimeout(20000);
        await app.goto(base);
        await signIn(app, OWNER);
        await app.locator('dialog.welcome').getByRole('button', { name: 'Start collecting' }).click();
        const start = app.getByRole('button', { name: /Start listening/ });
        await context4.setOffline(true);
        await app.goto(`${base}#/listen`);
        await start.click();
        await app.getByText('sound ID has to be downloaded first').waitFor();
        assert.equal(await app.getByText('isn’t included').count(), 0);
        await context4.setOffline(false);
        let release;
        const held = new Promise((ok) => { release = ok; });
        await context4.route('**/*_float32.tflite.gz', async (route) => { await held; await route.continue(); });
        await start.click();
        await app.getByText(/Loading BirdNET/).waitFor();
        await app.goto(`${base}#/sightings`);
        await app.locator('h1', { hasText: 'Sightings' }).waitFor();
        await app.goto(`${base}#/listen`);
        await app.getByText(/Loading BirdNET/).waitFor();
        release();
        await app.getByText(/Loading BirdNET/).waitFor({ state: 'detached', timeout: 60_000 });
        await start.click();
        await app.getByRole('button', { name: /Stop listening/ }).waitFor({ timeout: 30_000 });
        assert.equal(await app.getByText('Couldn’t start listening').count(), 0);
      } finally {
        await context4.close();
      }
    });
  } else {
    console.log('- skipped sound ID (run scripts/birdnet/fetch-model.sh, then build)');
  }

  await step('Settings reports offline readiness', async () => {
    await goGrid();
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByText('Ready to use offline').waitFor();
    if (hasBirdnet) await page.getByText('Downloaded — works offline').waitFor();

    await context.route(/^https:\/\/[^/]*inaturalist[^/]*\/.*\.(jpe?g|png)/i, (route) => route.fulfill({
      path: fixture('kookaburra.jpg'), contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*' },
    }));
    await page.getByRole('button', { name: /Download species photos/ }).click();
    await page.getByText('All species photos saved for offline use.').waitFor();
    await page.getByText(new RegExp(`${PHOTOS} of ${PHOTOS} species photos saved`)).waitFor();
  });

  await step('Sightings sync to the account, without their photos', async () => {
    assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    const local = await page.evaluate(() => window.dubc.store.sightings.map((s) => s.id));
    const rows = supabase.rowsOf(OWNER.email).filter((r) => !r.deleted_at);
    assert.deepEqual(rows.map((r) => r.id).sort(), local.sort(), 'every sighting is in the account');
    const kooka = rows.find((r) => r.notes?.includes('then flew off'));
    assert.ok(kooka, 'notes are synced');
    assert.deepEqual([kooka.species_code, kooka.has_photo, kooka.latitude, kooka.location_source], ['laukoo1', true, -27.4698, 'photo']);
    assert.ok(rows.some((r) => r.identified_by === 'sound' && r.has_photo === false));
    assert.ok(rows.every((r) => JSON.stringify(r).length < 1500), 'rows are small: no photo data is sent');
    assert.ok(rows.every((r) => !Object.keys(r).some((k) => /photo|thumb|image|blob/i.test(k) && k !== 'has_photo')));
    await page.goto(`${base}#/settings`);
    await page.getByText(OWNER.email).waitFor();
    await page.getByText(/✓ Synced/).waitFor();
  });

  await step('A second device gets the sightings without the photos; edits and deletions travel both ways', async () => {
    const species = await page.evaluate(() => new Set(window.dubc.store.sightings.map((s) => s.speciesCode)).size);
    const context2 = await browser.newContext(device);
    await supabase.attach(context2);
    const page2 = await context2.newPage();
    await page2.goto(base);
    await signIn(page2, OWNER);
    await page2.locator('dialog.welcome').getByRole('button', { name: 'Start collecting' }).click();
    await page2.getByText(new RegExp(`${species} of ${TOTAL} collected`)).waitFor();
    await page2.goto(`${base}#/sightings`);
    const row = page2.locator('.species-row', { hasText: 'then flew off' });
    await row.getByText(/Photo on another device/).waitFor();
    await row.click();
    await page2.getByText('The photo is on the device that took it').waitFor();
    // Edit it there, and log a new sighting there.
    await page2.getByRole('link', { name: 'Edit' }).click();
    await page2.getByLabel('Notes').fill('Laughing on the fence at dawn, then flew off (noted on the tablet)');
    await page2.getByRole('button', { name: 'Save changes' }).click();
    await page2.getByText('(noted on the tablet)').waitFor();
    const added = await page2.evaluate(async () => {
      const { store, catalog } = window.dubc;
      return (await store.add({ species: catalog.get('emu1'), photo: null, capturedAt: new Date(), coordinate: null, notes: 'From the tablet' })).id;
    });
    assert.deepEqual(await syncNow(page2), { state: 'idle', waiting: 0 });
    await syncNow(page);
    const first = await page.evaluate(async (id) => {
      const { store } = window.dubc;
      const edited = store.sightings.find((s) => s.notes?.includes('(noted on the tablet)'));
      return { edited: Boolean(edited), keepsItsPhoto: Boolean(edited) && edited.hasPhoto !== false && Boolean(await store.photoURL(edited.id, 'full')), gotTheNewOne: Boolean(store.get(id)) };
    }, added);
    assert.deepEqual(first, { edited: true, keepsItsPhoto: true, gotTheNewOne: true });
    // A change that arrives while something is being edited leaves the typing alone.
    await page.goto(`${base}#/sighting/${added}/edit`);
    await page.getByLabel('Notes').fill('Half a sentence');
    await page2.evaluate(async (id) => window.dubc.store.update(id, { notes: 'Changed on the tablet' }), added);
    await syncNow(page2);
    await syncNow(page);
    assert.equal(await page.evaluate((id) => window.dubc.store.get(id).notes, added), 'Changed on the tablet');
    assert.equal(await page.getByLabel('Notes').inputValue(), 'Half a sentence');
    await goGrid();
    // Delete it on the first device: it goes from the second too.
    await page.evaluate((id) => window.dubc.store.delete([id]), added);
    await syncNow(page);
    await syncNow(page2);
    assert.equal(await page2.evaluate((id) => Boolean(window.dubc.store.get(id)), added), false);
    // Saved without signal: waits, then uploads.
    await context2.setOffline(true);
    const offline = await page2.evaluate(async () => {
      const { store, catalog } = window.dubc;
      const { id } = await store.add({ species: catalog.get('emu1'), photo: null, capturedAt: new Date(), coordinate: null, notes: 'No signal here' });
      const { sync } = await import('./js/sync.js');
      await sync.now().catch(() => {});
      return { id, state: sync.state, waiting: sync.waiting };
    });
    assert.deepEqual([offline.state, offline.waiting], ['offline', 1]);
    await context2.setOffline(false);
    assert.deepEqual(await syncNow(page2), { state: 'idle', waiting: 0 });
    assert.ok(supabase.rowsOf(OWNER.email).some((r) => r.id === offline.id && !r.deleted_at));
    await page2.evaluate((id) => window.dubc.store.delete([id]), offline.id);
    await syncNow(page2);
    await syncNow(page);
    await context2.close();
  });

  await step('The admin adds, allows and removes people; they get their own collection and no People screen', async () => {
    await page.goto(`${base}#/settings`);
    await page.getByRole('link', { name: 'People who can sign in' }).click();
    await page.getByRole('heading', { name: 'People' }).waitFor();
    await page.getByRole('heading', { name: 'Can sign in (1)' }).waitFor();
    // Someone with an account in the project (made in the Supabase dashboard, say) is let in with one tap.
    await page.locator('.person', { hasText: 'stranger@example.test' }).getByRole('button', { name: 'Allow' }).click();
    await page.getByRole('heading', { name: 'Can sign in (2)' }).waitFor();
    // A new person gets an account with a temporary password.
    await page.getByLabel('Email of the person to add').fill('friend@example.test');
    await page.getByLabel('Temporary password').fill('friend-pass-2026');
    await page.getByRole('button', { name: 'Add person' }).click();
    const made = page.locator('dialog', { hasText: 'Account created' });
    await made.getByText('friend-pass-2026').waitFor();
    await made.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('heading', { name: 'Can sign in (3)' }).waitFor();

    const context3 = await browser.newContext(device);
    await supabase.attach(context3);
    const page3 = await context3.newPage();
    await page3.goto(base);
    await signIn(page3, { email: 'friend@example.test', password: 'friend-pass-2026' });
    await page3.locator('dialog.welcome').getByRole('button', { name: 'Start collecting' }).click();
    await page3.getByText(new RegExp(`0 of ${TOTAL} collected`)).waitFor();
    await page3.goto(`${base}#/settings`);
    await page3.getByText('friend@example.test').waitFor();
    assert.equal(await page3.getByRole('link', { name: 'People who can sign in' }).count(), 0);
    await page3.goto(`${base}#/people`);
    await page3.getByText('Only an admin can manage people.').waitFor();
    // They can change their own password.
    await page3.goto(`${base}#/settings`);
    await page3.getByRole('button', { name: 'Change password' }).click();
    await page3.getByLabel('New password').fill('my-own-pass-77');
    await page3.locator('dialog').getByRole('button', { name: 'Change', exact: true }).click();
    await page3.getByText('Password changed.').waitFor();
    assert.equal(supabase.users.get('friend@example.test').password, 'my-own-pass-77');

    // They can delete their account's copy of everything; what's on the phone stays there.
    const mine = await page3.evaluate(async () => {
      const { store, catalog } = window.dubc;
      const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 48 });
      const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg'));
      return (await store.add({ species: catalog.get('emu1'), photo: { full: blob, thumb: blob }, capturedAt: new Date(), coordinate: null, notes: '' })).id;
    });
    assert.deepEqual(await syncNow(page3), { state: 'idle', waiting: 0 });
    assert.deepEqual(supabase.photosOf('friend@example.test'), [mine], 'the copy of their photo is in their own folder');
    const notTheirs = `${supabase.users.get(OWNER.email).id}/11111111-1111-4111-8111-111111111111.jpg`;
    supabase.photos.set(notTheirs, Buffer.from('someone else’s photo'));
    const refusedElsewhere = await page3.evaluate(async (path) => {
      const { account } = await import('./js/account.js');
      const tries = [
        account.storage(`authenticated/bird-photos/${path}`, { blob: true }),
        account.storage(`bird-photos/${path}`, { method: 'POST', body: new Blob(['x'], { type: 'image/jpeg' }), headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'true' } }),
      ];
      return (await Promise.allSettled(tries)).map((t) => t.status);
    }, notTheirs);
    assert.deepEqual(refusedElsewhere, ['rejected', 'rejected'], 'nobody reaches another person’s photos');
    supabase.sightings.set('mine', { id: 'mine', user_id: supabase.users.get('friend@example.test').id });
    const others = supabase.sightings.size - supabase.rowsOf('friend@example.test').length;
    await page3.getByRole('button', { name: 'Delete my account data' }).click();
    await page3.locator('dialog').getByRole('button', { name: 'Delete account data' }).click();
    await page3.getByRole('button', { name: 'Sign in' }).waitFor();
    assert.equal(supabase.sightings.size, others);
    assert.deepEqual([supabase.photosOf('friend@example.test'), [...supabase.photos.keys()]], [[], [notTheirs]], 'their photo copies are deleted too, and only theirs');
    supabase.photos.delete(notTheirs);
    assert.equal(supabase.users.get('friend@example.test').member, false);
    // Let back in by the admin, as "other accounts" can be.
    supabase.users.get('friend@example.test').member = true;
    await signIn(page3, { email: 'friend@example.test', password: 'my-own-pass-77' });
    await page3.getByText(new RegExp(`1 of ${TOTAL} collected`)).waitFor(); // the sighting on the phone

    // Removed by the admin: signed out the next time the app checks.
    await page.locator('.person', { hasText: 'friend@example.test' }).getByRole('button', { name: 'Remove' }).click();
    await page.locator('dialog').getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('heading', { name: 'Can sign in (2)' }).waitFor();
    await page3.reload();
    await page3.getByText(/You’ve been signed out/).waitFor();
    await context3.close();
    await page.locator('.person', { hasText: 'stranger@example.test' }).getByRole('button', { name: 'Remove' }).click();
    await page.locator('dialog').getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('heading', { name: 'Can sign in (1)' }).waitFor();
  });

  await step('A big upload reaches other devices in full, and an old tab doesn\'t sign anyone out', async () => {
    const MANY = { email: 'many@example.test', password: 'many-pass-1234' };
    const { id: many } = supabase.addUser(MANY.email, MANY.password);
    const row = (n, at) => ({
      id: `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`, user_id: many, species_code: 'galah', species_common_name: 'Galah', species_sci_name: 'Eolophus roseicapilla',
      captured_at: '2026-11-01T00:00:00.000Z', created_at: '2026-11-01T00:00:00.000Z', client_updated_at: at, updated_at: at, has_photo: false, deleted_at: null,
    });
    // As many as the server can take in a few seconds: more than one page within the overlap that a sync re-reads.
    const start = Date.parse('2026-11-02T00:00:00Z');
    for (let n = 0; n < 1100; n++) supabase.sightings.set(row(n).id, row(n, new Date(start + n).toISOString()));
    const context5 = await browser.newContext(device);
    try {
      await supabase.attach(context5);
      const app = await context5.newPage();
      app.setDefaultTimeout(20000);
      await app.goto(base);
      await signIn(app, MANY);
      await app.waitForFunction(() => window.dubc?.store?.sightings.length === 1100);
      const late = row(5000, '2026-11-03T00:00:00.000Z');
      supabase.sightings.set(late.id, late);
      assert.deepEqual(await syncNow(app), { state: 'idle', waiting: 0 });
      assert.equal(await app.evaluate((id) => Boolean(window.dubc.store.get(id)), late.id), true, 'and later changes still arrive');

      // Another tab renews the sign-in, twice; the token this one holds no longer works.
      const tab2 = await context5.newPage();
      await tab2.goto(base);
      await tab2.waitForFunction(() => window.dubc?.store?.sightings.length === 1101);
      await syncNow(tab2);
      const renew = (onPage) => onPage.evaluate(async () => {
        const { account } = await import('./js/account.js');
        account.session.expires_at = 0;
        await account.token();
        return account.signedIn;
      });
      assert.deepEqual([await renew(tab2), await renew(tab2), await renew(app), await renew(tab2)], [true, true, true, true]);
      assert.deepEqual(await syncNow(app), { state: 'idle', waiting: 0 });
    } finally {
      await context5.close();
      for (const [id, r] of supabase.sightings) if (r.user_id === many) supabase.sightings.delete(id);
      supabase.users.delete(MANY.email);
    }
  });

  await step('A reminder to back up photos appears once five are only on this phone', async () => {
    await goGrid();
    assert.equal(await page.getByText('Back up your photos').count(), 0, 'not for a handful');
    const added = await page.evaluate(async () => {
      const { store, catalog } = window.dubc;
      const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 });
      const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg'));
      const ids = [];
      // Sightings without a photo are in the account already and don't count; photos are only here.
      for (let i = 0; i < 6; i++) ids.push((await store.add({ species: catalog.get('emu1'), photo: null, capturedAt: new Date(), coordinate: null, notes: '' })).id);
      for (let i = 0; i < 5; i++) ids.push((await store.add({ species: catalog.get('emu1'), photo: { full: blob, thumb: blob }, capturedAt: new Date(), coordinate: null, notes: '' })).id);
      return ids;
    });
    await page.getByText('Back up your photos').waitFor();
    await page.getByText(/photos are saved only on this phone \(sighting details are in your account/).waitFor();
    await page.getByRole('button', { name: 'Later' }).click();
    await go('Sightings');
    await goGrid();
    assert.equal(await page.getByText('Back up your photos').count(), 0, 'snoozed');
    await page.evaluate(async (ids) => {
      await window.dubc.store.delete(ids);
      localStorage.removeItem('backup.snoozedUntil');
    }, added);
  });

  await step('A smaller copy of each photo is kept in the account, and comes back on a new device', async () => {
    const KEEP = 'Keep a copy of my photos in my account';
    const mine = () => supabase.photosOf(OWNER.email).sort();
    assert.deepEqual(mine(), [], 'nothing is copied while it is switched off');
    await page.evaluate(() => localStorage.setItem('test.photoCopies', '1'));
    await page.goto(`${base}#/settings`);
    await page.getByText('Off — photos stay on this device').waitFor();
    await page.getByLabel(KEEP).check();
    const withPhoto = await page.evaluate(() => window.dubc.store.sightings.filter((s) => s.hasPhoto !== false).map((s) => s.id).sort());
    assert.ok(withPhoto.length >= 1, 'a photo saved in the earlier steps');
    await page.getByText(`${withPhoto.length} of ${withPhoto.length} in your account`).waitFor();
    assert.deepEqual(mine(), withPhoto);
    for (const file of supabase.photos.values()) {
      assert.ok(file.length < 400_000, 'copies are small');
      assert.deepEqual([...file.subarray(0, 3)], [0xff, 0xd8, 0xff], 'and are JPEG pictures');
    }

    // A large photo goes up reduced; the one on this device stays as it was.
    const big = await page.evaluate(async () => {
      const { store, catalog } = window.dubc;
      const canvas = Object.assign(document.createElement('canvas'), { width: 2048, height: 1536 });
      const ctx = canvas.getContext('2d');
      for (let i = 0; i < 4000; i++) { // detail, so the file has a realistic size
        ctx.fillStyle = `hsl(${(i * 47) % 360} 70% ${30 + (i % 50)}%)`;
        ctx.fillRect((i * 613) % 2048, (i * 331) % 1536, 90, 60);
      }
      const full = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.92));
      const { id } = await store.add({ species: catalog.get('emu1'), photo: { full, thumb: full }, capturedAt: new Date(), coordinate: null, notes: 'A large photo' });
      return { id, size: full.size };
    });
    assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    const copy = supabase.photos.get(`${supabase.users.get(OWNER.email).id}/${big.id}.jpg`);
    assert.ok(copy && copy.length < big.size / 2, `the copy (${copy?.length}) is much smaller than the photo (${big.size})`);
    assert.equal(await page.evaluate(async (id) => (await window.dubc.store.photo(id)).size, big.id), big.size);

    // A new device gets every photo back.
    const tablet = await browser.newContext(device);
    await supabase.attach(tablet);
    const page6 = await tablet.newPage();
    await page6.goto(base);
    await signIn(page6, OWNER);
    await page6.locator('dialog.welcome').getByRole('button', { name: 'Start collecting' }).click();
    await page6.goto(`${base}#/settings`);
    await page6.getByText(`${withPhoto.length + 1} of ${withPhoto.length + 1} in your account`).waitFor();
    const arrived = await page6.evaluate(async (id) => {
      const { store } = window.dubc;
      const sizes = [];
      for (const kind of ['full', 'thumb']) {
        const img = new Image();
        img.src = await store.photoURL(id, kind);
        await img.decode();
        sizes.push(img.naturalWidth, img.naturalHeight);
      }
      const s = store.get(id);
      return { sizes, here: [s.hasPhoto, s.photoElsewhere], elsewhere: store.sightings.filter((x) => x.photoElsewhere).length };
    }, big.id);
    assert.deepEqual(arrived, { sizes: [1280, 960, 400, 300], here: [true, false], elsewhere: 0 });
    await page6.goto(`${base}#/sightings`);
    await page6.locator('.species-row', { hasText: 'A large photo' }).waitFor();
    assert.equal(await page6.getByText('Photo on another device').count(), 0);
    assert.deepEqual(await syncNow(page6), { state: 'idle', waiting: 0 });
    assert.deepEqual(mine(), [...withPhoto, big.id].sort(), 'a photo that came from the account isn’t sent back');

    // Deleting a sighting, on any device, deletes the copy of its photo.
    await page6.evaluate((id) => window.dubc.store.delete([id]), big.id);
    await syncNow(page6);
    assert.deepEqual(mine(), withPhoto);
    await syncNow(page);
    assert.equal(await page.evaluate((id) => Boolean(window.dubc.store.get(id)), big.id), false);

    // Switching it off deletes the copies; the photos stay on the devices that have them.
    await page.goto(`${base}#/settings`);
    await page.getByText(/smaller copy of each photo are saved to your account/).waitFor();
    await page.getByLabel(KEEP).uncheck();
    await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click();
    await page.getByLabel(KEEP).and(page.locator(':checked')).waitFor(); // changed their mind
    await page.getByLabel(KEEP).uncheck();
    await page.locator('dialog').getByRole('button', { name: 'Delete the copies' }).click();
    await page.getByText('Photo copies deleted from your account.').waitFor();
    await page.getByText('Off — photos stay on this device').waitFor();
    assert.deepEqual(mine(), []);
    const kept = (onPage) => onPage.evaluate(() => window.dubc.store.sightings.filter((s) => s.hasPhoto !== false).length);
    assert.deepEqual([await kept(page), await kept(page6)], [withPhoto.length, withPhoto.length]);
    await page.evaluate(async () => {
      const { store, catalog } = window.dubc;
      const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 48 });
      const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg'));
      await store.add({ species: catalog.get('emu1'), photo: { full: blob, thumb: blob }, capturedAt: new Date(), coordinate: null, notes: 'Taken while off' });
    });
    assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    assert.deepEqual(mine(), [], 'new photos stay on the device while it is off');
    // Back on: every photo is copied again.
    await page.getByLabel(KEEP).check();
    await page.getByText(`${withPhoto.length + 1} of ${withPhoto.length + 1} in your account`).waitFor();
    assert.equal(mine().length, withPhoto.length + 1);
    const extra = await page.evaluate(() => window.dubc.store.sightings.filter((s) => s.notes === 'Taken while off').map((s) => s.id));
    await page.evaluate((ids) => window.dubc.store.delete(ids), extra);
    await syncNow(page);
    assert.deepEqual(mine(), withPhoto);
    await tablet.close();
    await goGrid();
  });

  await step('Several photos are imported together, each with its own date, place and suggestion', async () => {
    const before = await page.evaluate(() => window.dubc.store.sightings.map((s) => s.id));
    await go('Capture');
    await page.getByText('Choose several photos to import them together.').waitFor();
    await page.locator('#library-input').setInputFiles(['kookaburra.jpg', 'bird-with-gps.jpg', 'bird-no-metadata.jpg'].map(fixture));
    await page.getByRole('heading', { name: 'Import photos' }).waitFor();
    const items = page.locator('.import-item');
    assert.equal(await items.count(), 3);
    await page.getByText(/\d of 3 ready to save\./).waitFor({ timeout: 90_000 });
    // The kookaburra is recognised, so it is filled in, with the other suggestions to pick from.
    await items.nth(0).locator('strong', { hasText: 'Laughing Kookaburra' }).waitFor();
    assert.match(await items.nth(0).locator('.pick[aria-pressed="true"]').innerText(), /^Laughing Kookaburra \d+%$/);
    // The second photo says where it was taken; its bird is chosen from the field guide.
    await items.nth(1).getByText('-27.470, 153.025').waitFor();
    await items.nth(1).getByRole('button', { name: 'Other bird…' }).click();
    await page.locator('dialog.species-sheet').getByRole('searchbox').fill('galah');
    await page.locator('dialog.species-sheet .species-row', { hasText: 'Galah' }).first().click();
    await items.nth(1).locator('strong', { hasText: 'Galah' }).waitFor();
    assert.equal(await items.nth(1).locator('.pick[aria-pressed="true"]').innerText(), 'Galah');
    // The third is left out.
    await items.nth(2).getByText('no location').waitFor();
    await page.getByRole('button', { name: 'Leave out photo 3' }).click();
    assert.equal(await items.count(), 2);
    await page.getByText('2 of 2 ready to save.').waitFor();
    await page.getByRole('button', { name: 'Save 2 sightings' }).click();
    await page.getByText(/2 sightings saved/).waitFor();
    await page.getByText('Spot a bird?').waitFor();
    assert.equal(await page.locator('dialog.hatch').count(), 0, 'no hatching for an import');
    const added = await page.evaluate((ids) => window.dubc.store.sightings.filter((s) => !ids.includes(s.id)), before);
    assert.deepEqual(added.map((s) => s.speciesCode).sort(), ['galah1', 'laukoo1']);
    const galah = added.find((s) => s.speciesCode === 'galah1');
    assert.deepEqual([galah.latitude, galah.longitude, galah.locationSource, galah.hasPhoto], [-27.4698, 153.0251, 'photo', true]);
    assert.equal(added.find((s) => s.speciesCode === 'laukoo1').mlTopPrediction, 'laukoo1');
    // One photo alone still goes through the usual steps.
    await page.locator('#library-input').setInputFiles(fixture('kookaburra.jpg'));
    await page.getByRole('heading', { name: 'Which bird?' }).waitFor();
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.evaluate((ids) => window.dubc.store.delete(ids), added.map((s) => s.id));
  });

  await step('Sightings of a removed duplicate bird move to the bird that was kept', async () => {
    // As an older version of the app saved and uploaded it.
    const id = await page.evaluate(async () => (await window.dubc.store.add({
      species: { ebirdCode: 'whibros1', commonName: 'White-browed Scrubwren (AU)', scientificName: 'Sericornis frontalis' },
      photo: null, capturedAt: new Date(), coordinate: null, notes: 'From before',
    })).id);
    await syncNow(page);
    const onAccount = () => supabase.rowsOf(OWNER.email).find((r) => r.id === id);
    assert.equal(onAccount().species_code, 'whibros1');
    await page.reload();
    await page.waitForFunction(() => window.dubc);
    const moved = await page.evaluate((x) => window.dubc.store.get(x), id);
    assert.deepEqual([moved.speciesCode, moved.speciesCommonName, moved.notes], ['wbrsw1', 'White-browed Scrubwren', 'From before']);
    assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    assert.deepEqual([onAccount().species_code, onAccount().species_common_name], ['wbrsw1', 'White-browed Scrubwren']);
    // The same from a backup made before the change.
    const restored = await page.evaluate(async () => {
      const { store } = window.dubc;
      const old = { id: crypto.randomUUID(), speciesCode: 'spigra1', speciesCommonName: 'Spinifex Grasswren', speciesSciName: 'Amytornis purnelli',
        capturedAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', photo: null };
      const { added } = await store.importBackup({ kind: 'backup', sightings: [old] });
      const { speciesCode, speciesCommonName } = store.get(old.id);
      await store.delete([old.id]);
      return { added, speciesCode, speciesCommonName };
    });
    assert.deepEqual(restored, { added: 1, speciesCode: 'dusgrw1', speciesCommonName: 'Dusky Grasswren' });
    await page.evaluate((x) => window.dubc.store.delete([x]), id);
    await syncNow(page);
  });

  await step('A backup restores every sighting after they are deleted', async () => {
    const before = await page.evaluate(() => window.dubc.store.sightings.length);
    assert.ok(before >= 2);
    const result = await page.evaluate(async () => {
      const { store } = window.dubc;
      const backup = JSON.parse(JSON.stringify(await store.exportBackup()));
      const again = await store.importBackup(backup);          // nothing new: all skipped
      await store.deleteAll();
      const emptied = store.sightings.length;
      const restored = await store.importBackup(backup);
      const photo = await store.photoURL(store.sightings.find((s) => s.hasPhoto).id, 'full');
      const rejected = await store.importBackup({ sightings: [] }).then(() => false, () => true);
      return { again, emptied, restored, photo: Boolean(photo), rejected, withPlace: backup.sightings.some((s) => s.latitude != null) };
    });
    assert.deepEqual(result.again, { added: 0, photos: 0, skipped: before });
    assert.equal(result.emptied, 0);
    assert.deepEqual(result.restored, { added: before, photos: 0, skipped: 0 });
    assert.ok(result.photo, 'photos come back');
    assert.ok(result.withPlace, 'locations are in the backup');
    assert.ok(result.rejected, 'other files are refused');

    // They stay, here and on the account, also when it had already heard of the deletion.
    const live = () => supabase.rowsOf(OWNER.email).filter((r) => !r.deleted_at).length;
    const count = () => page.evaluate(() => window.dubc.store.sightings.length);
    for (let i = 0; i < 3; i++) await syncNow(page);
    assert.deepEqual([await count(), live()], [before, before]);
    const backup = await page.evaluate(async () => {
      const data = JSON.stringify(await window.dubc.store.exportBackup());
      await window.dubc.store.deleteAll();
      return data;
    });
    await syncNow(page);
    assert.deepEqual([await count(), live()], [0, 0]);
    await page.evaluate((data) => window.dubc.store.importBackup(JSON.parse(data)), backup);
    for (let i = 0; i < 3; i++) assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    assert.deepEqual([await count(), live()], [before, before]);

    // Deleted, restored and deleted again before a sync, in an app opened since the upload: the account still hears of it.
    await page.reload();
    await page.waitForFunction((n) => window.dubc?.store?.sightings.length === n, before);
    assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    const waiting = await page.evaluate(async (data) => {
      const { store } = window.dubc;
      await store.deleteAll();
      await store.importBackup(JSON.parse(data));
      await store.deleteAll();
      return store.tombstones.length;
    }, backup);
    assert.equal(waiting, before);
    assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    assert.deepEqual([await count(), live()], [0, 0]);
    await page.evaluate((data) => window.dubc.store.importBackup(JSON.parse(data)), backup);
    for (let i = 0; i < 2; i++) assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    assert.deepEqual([await count(), live()], [before, before]);
    await page.goto(`${base}#/settings`);
    await page.getByRole('button', { name: 'Save a backup' }).waitFor();
    await page.getByText('Restore from a backup').waitFor();

    // Chrome on Android offers to share the file and then refuses: it is downloaded instead.
    await page.evaluate(() => {
      navigator.canShare = () => true;
      navigator.share = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
    });
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save a backup' }).click()]);
    assert.match(download.suggestedFilename(), /^bird-collection-backup-\d{4}-\d\d-\d\d\.json$/);
    assert.equal(JSON.parse(readFileSync(await download.path(), 'utf8')).sightings.length, before);
    await page.evaluate(() => { delete navigator.canShare; delete navigator.share; });

    // On a new phone the sightings arrive from the account without photos: the backup brings those.
    const newPhone = await browser.newContext(device);
    try {
      await supabase.attach(newPhone);
      // It doesn't take photo copies from the account, so its photos can only come from the backup.
      await newPhone.addInitScript(() => localStorage.setItem('photos.copy', 'off'));
      const app = await newPhone.newPage();
      await app.goto(base);
      await signIn(app, OWNER);
      await app.waitForFunction((n) => window.dubc?.store?.sightings.length === n, before);
      const photos = () => app.evaluate(() => window.dubc.store.sightings.filter((s) => s.hasPhoto).length);
      assert.equal(await photos(), 0);
      await app.goto(`${base}#/settings`);
      const withPhotos = JSON.parse(backup).sightings.filter((s) => s.photo).length;
      await app.locator('#restore-input').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(backup) });
      await app.getByText(`Restored ${withPhotos} missing photo`).waitFor();
      assert.equal(await photos(), withPhotos);
      assert.ok(await app.evaluate(() => window.dubc.store.photoURL(window.dubc.store.sightings.find((s) => s.hasPhoto).id, 'full')));
      assert.deepEqual(await syncNow(app), { state: 'idle', waiting: 0 });
      assert.equal(live(), before);
    } finally {
      await newPhone.close();
    }
  });

  await step('A backup from another person\'s account gets its own copy, and never blocks syncing', async () => {
    const mine = () => supabase.rowsOf(OWNER.email).filter((r) => !r.deleted_at);
    const before = mine().length;
    const theirs = [1, 2].map((n) => ({ id: `00000000-0000-4000-9000-00000000000${n}`, speciesCode: 'galah1', speciesCommonName: 'Galah', speciesSciName: 'Eolophus roseicapilla',
      capturedAt: `2026-11-0${n}T00:00:00.000Z`, createdAt: `2026-11-0${n}T00:00:00.000Z`, updatedAt: `2026-11-0${n}T00:00:00.000Z`, notes: 'Theirs', photo: null }));
    for (const s of theirs) supabase.sightings.set(s.id, { id: s.id, user_id: 'someone-else', client_updated_at: s.updatedAt, updated_at: s.updatedAt, notes: 'Theirs' });
    const restoreAndSync = async () => {
      await page.evaluate((sightings) => window.dubc.store.importBackup({ kind: 'backup', sightings }), theirs);
      assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
      return page.evaluate(() => window.dubc.store.sightings.filter((s) => s.notes === 'Theirs').map((s) => s.id).sort());
    };
    const ids = await restoreAndSync();
    assert.equal(ids.length, 2);
    assert.ok(theirs.every((s) => !ids.includes(s.id)), 'under new ids');
    assert.equal(mine().length, before + 2);
    assert.deepEqual(theirs.map((s) => supabase.sightings.get(s.id).user_id), ['someone-else', 'someone-else']);
    assert.deepEqual(await restoreAndSync(), ids, 'restoring it again adds nothing');

    // Deleted while it's being uploaded: the account hears of that too.
    await page.evaluate(async ([id]) => {
      const { account } = await import('./js/account.js');
      const { store } = window.dubc;
      const { api } = account;
      account.api = async (path, options) => {
        const answer = await api.call(account, path, options);
        if (options?.method === 'POST' && path.includes('bird_sightings')) {
          account.api = api;
          await store.delete([id]);
        }
        return answer;
      };
      await store.forgetAccount(); // everything goes up again, as if new
    }, ids);
    for (let i = 0; i < 2; i++) await syncNow(page);
    assert.equal(mine().length, before + 1);
    assert.equal(await page.evaluate((id) => Boolean(window.dubc.store.get(id)), ids[0]), false);
    await page.evaluate((id) => window.dubc.store.delete([id]), ids[1]);
    assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    assert.equal(mine().length, before);
    assert.equal(supabase.sightings.get(ids[1]).notes, null, 'its notes are gone from the account');

    // The upload arrived but the answer didn't, and then it's deleted: it stays deleted. One that isn't ours has nothing to delete.
    const lost = await page.evaluate(async (foreign) => {
      const { account } = await import('./js/account.js');
      const { sync } = await import('./js/sync.js');
      const { store, catalog } = window.dubc;
      const { api } = account;
      const { id } = await store.add({ species: catalog.get('emu1'), photo: null, capturedAt: new Date(), coordinate: null, notes: 'Patchy signal' });
      account.api = async (path, options) => {
        const answer = await api.call(account, path, options);
        if (options?.method === 'POST' && path.includes('bird_sightings')) {
          account.api = api;
          throw Object.assign(new Error('The connection was lost'), { offline: true });
        }
        return answer;
      };
      await sync.now().catch(() => {});
      await store.importBackup({ kind: 'backup', sightings: [foreign] });
      store.sending([foreign.id]);
      await store.delete([id, foreign.id]);
      return id;
    }, theirs[0]);
    assert.equal(supabase.sightings.get(lost).deleted_at, null, 'the account has it');
    for (let i = 0; i < 2; i++) assert.deepEqual(await syncNow(page), { state: 'idle', waiting: 0 });
    assert.equal(await page.evaluate((id) => Boolean(window.dubc.store.get(id)), lost), false);
    assert.equal(mine().length, before);
    assert.deepEqual([supabase.sightings.get(theirs[0].id).user_id, supabase.sightings.get(theirs[0].id).notes], ['someone-else', 'Theirs']);
  });

  await step('Badges show milestones, rarity and group progress', async () => {
    await goGrid();
    await page.getByRole('link', { name: /more for “Getting started”/ }).click();
    await page.getByRole('heading', { name: 'Badges' }).waitFor();
    assert.equal(await page.locator('.award.reached', { hasText: 'First find' }).count(), 1);
    assert.equal(await page.locator('.award.reached', { hasText: 'Getting started' }).count(), 0);
    await page.getByRole('heading', { name: 'By rarity' }).waitFor();
    await page.getByRole('heading', { name: /Bird groups completed \(0 of/ }).waitFor();
  });

  await step('Installed copies update themselves, without interrupting a capture', async () => {
    // A copy of the built app whose version can be changed while it's "installed".
    const site = mkdtempSync(join(tmpdir(), 'birds-'));
    const publish = (build, change = {}) => {
      cpSync(resolve(root, 'dist'), site, { recursive: true, filter: (src) => !/[\\/]dist[\\/]models([\\/]|$)/.test(src) });
      for (const [file, edit] of Object.entries({
        'index.html': (text) => text.replace(/data-build="[^"]*"/, `data-build="${build}"`),
        'sw.js': (text) => text.replace(/const VERSION = '[^']*'/, `const VERSION = '${build}'`),
        ...change,
      })) writeFileSync(join(site, file), edit(readFileSync(join(site, file), 'utf8')));
    };
    // Before js/update.js: a plain cache name, no takeover, and a page that can't ask for one.
    publish('v1', {
      'sw.js': (text) => text.replace(/const VERSION = '[^']*'/, "const VERSION = 'v1'")
        .replace("const LIVE = 'app-live-'", "const LIVE = 'app-'").replace(/if \(await replacingOldCopy.*/, ''),
      'js/update.js': () => 'export const keepUpdated = async () => { navigator.serviceWorker.register("sw.js"); }; export const justUpdated = () => false;',
    });
    const updatePort = port + 1000;
    const updateBase = `http://127.0.0.1:${updatePort}/`;
    const updateServer = spawn(process.execPath, [resolve(root, 'scripts/serve.mjs')], {
      env: { ...process.env, PORT: String(updatePort), DIST: site },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise((ok) => updateServer.stdout.once('data', ok));
    const phone = await browser.newContext(device);
    try {
      await supabase.attach(phone);
      let app = await phone.newPage();
      const onBuild = async (build, ready = () => !!window.dubc) => {
        await app.waitForFunction((b) => document.documentElement.dataset.build === b, build, { timeout: 15000 });
        await app.waitForFunction(ready, null, { timeout: 15000 });
      };
      const reopen = async (context = phone) => {
        await app.close();
        app = await context.newPage();
        await app.goto(updateBase);
      };
      await app.goto(updateBase);
      await signIn(app, OWNER);
      await onBuild('v1');
      await app.waitForFunction(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller));

      // Models it has downloaded: BirdNET 2.4, which is no longer used, and ones that still are.
      const models = ['models/birdnet/BirdNET_GLOBAL_6K_V2.4_Model_FP32.tflite', `models/${BIRDNET_DIR}/BirdNET_V3.0_Australia_float32.tflite.gz`, `models/${PHOTO_MODEL_DIR}/BirdPhotoClassifier.tflite`, 'vendor/litert/runtime.wasm'];
      await app.evaluate(async (paths) => {
        const store = await caches.open('birdnet-v2.4');
        for (const path of paths) await store.put(new URL(path, location.href).href, new Response('x'));
      }, models);

      // An older copy moves to the new version by itself, the first time it's opened.
      publish('v2');
      await reopen();
      await onBuild('v2');
      assert.equal(new URL(app.url()).search, '');
      assert.deepEqual(await app.evaluate(() => caches.keys().then((keys) => keys.filter((k) => k.startsWith('app-')))), ['app-live-v2']);
      assert.deepEqual(await app.evaluate(async () => (await (await caches.open('birdnet-v2.4')).keys()).map((r) => new URL(r.url).pathname.slice(1))),
        models.slice(1), 'only the old sound model is dropped');

      // From then on: behind the splash, before the first screen shows, and it says so…
      publish('v3');
      await app.close();
      app = await phone.newPage();
      const seen = [];
      await app.exposeFunction('noteSeen', (what) => seen.push(what));
      await app.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
        const { build } = document.documentElement.dataset;
        const splash = document.getElementById('splash');
        if (!splash) { window.noteSeen(`${build} open`); return; }
        new MutationObserver(() => {
          if (document.querySelector('.splash-note')) window.noteSeen(`${build} updating`);
          if (!document.getElementById('splash') || document.querySelector('.splash-half')) window.noteSeen(`${build} open`);
        }).observe(document.body, { childList: true, subtree: true });
      }));
      await app.goto(updateBase);
      await onBuild('v3');
      await app.getByText('Updated to the latest version').waitFor();
      assert.ok(seen.includes('v2 updating'), 'the splash says it is updating');
      assert.ok(!seen.includes('v2 open'), `the old version never opens (${seen})`);

      // …it opens as it is when there's nothing new, no signal, or a site that doesn't answer.
      const opensAsIs = async (why) => {
        await reopen();
        await app.locator('#splash').waitFor({ state: 'detached', timeout: 9000 });
        await onBuild('v3');
        assert.equal(await app.getByText('Updated to the latest version').count(), 0, why);
      };
      await opensAsIs('nothing new');
      await phone.setOffline(true);
      await opensAsIs('no signal');
      await phone.setOffline(false);
      publish('v4');
      updateServer.kill('SIGSTOP');
      try {
        await opensAsIs('no answer');
      } finally {
        updateServer.kill('SIGCONT');
      }
      await reopen();
      await onBuild('v4');

      // …also when it comes back after a while in the background.
      publish('v5');
      await app.evaluate(() => {
        const now = Date.now;
        Date.now = () => now() + 10 * 60 * 1000;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await onBuild('v5');

      // …but never in the middle of a capture, where it asks instead.
      await app.locator('#splash').waitFor({ state: 'detached' });
      await app.locator('#tabbar').getByText('Capture').click();
      publish('v6');
      await app.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
      await app.getByText('A new version is ready').waitFor();
      assert.equal(await app.evaluate(() => document.documentElement.dataset.build), 'v5');
      if (shots) await app.screenshot({ path: `${shots}/update-ready.png` });
      await app.getByRole('button', { name: 'Update now' }).click();
      await onBuild('v6');
      assert.equal(await app.evaluate(() => !!window.dubc.store), true);

      // Signed out, it updates before the sign-in screen shows.
      await app.close();
      const signedOut = await browser.newContext(device);
      try {
        await supabase.attach(signedOut);
        app = await signedOut.newPage();
        await app.goto(updateBase);
        await app.waitForFunction(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller));
        publish('v7');
        await reopen(signedOut);
        await onBuild('v7', () => true);
        await app.getByRole('button', { name: 'Sign in' }).waitFor();
        assert.equal(await app.locator('#update-bar').count(), 0);
      } finally {
        await signedOut.close();
      }
    } finally {
      await phone.close();
      updateServer.kill();
      rmSync(site, { recursive: true, force: true });
    }
  });

  await step('Signing out returns to the sign-in screen', async () => {
    await page.goto(`${base}#/settings`);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.locator('dialog').getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('heading', { name: 'Down Under Bird Collector' }).waitFor();
    assert.ok(await page.locator('#tabbar').isHidden());
    assert.equal(await page.evaluate(() => localStorage.getItem('account.session')), null);
    assert.ok(supabase.calls.includes('POST /auth/v1/logout'));
  });

  assert.deepEqual(errors, [], `Console/page errors:\n${errors.join('\n')}`);
  console.log('\nAll end-to-end checks passed.');
} catch (err) {
  if (shots) await page.screenshot({ path: `${shots}/failure.png`, fullPage: true }).catch(() => {});
  console.error('\nFAILED:', err.message);
  if (errors.length) console.error('Page errors:', errors);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
}
