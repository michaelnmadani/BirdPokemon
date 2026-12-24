import { REGIONS } from '../model.js';
import { getApiKey, setApiKey } from '../ebird.js';
import { MODEL_MB, isAvailable, isDownloaded, removeDownload } from '../soundid.js';
import { ACCOUNTS_ON, account } from '../account.js';
import { lastBackupAt, saveBackup, unsaved } from '../backup.js';
import { sync } from '../sync.js';
import { installHelp, isInstalled } from '../install.js';
import { backButton, confirmDialog, formatDate, h, toast } from '../ui.js';

const PHOTO_CACHE = 'species-photos';

export function settingsView(app) {
  const species = app.catalog.species(app.region);
  const photoURLs = [...new Set(app.catalog.regions.flatMap((r) => app.catalog.species(r))
    .flatMap((s) => [s.thumbnailURL, app.catalog.art.get(s.ebirdCode)?.url]).filter(Boolean))];

  const regionPicker = app.catalog.regions.length > 1
    ? (() => {
      const select = h('select', { 'aria-label': 'Region' },
        app.catalog.regions.map((code) => h('option', { value: code, selected: code === app.region }, `${REGIONS[code]?.flag ?? ''} ${REGIONS[code]?.name ?? code}`)));
      select.addEventListener('change', () => { app.setRegion(select.value); app.render(); });
      return select;
    })()
    : h('span', `${REGIONS[app.region]?.flag ?? ''} ${REGIONS[app.region]?.name ?? app.region}`);

  const offlineStatus = h('span.muted');
  const storageStatus = h('span.muted');
  const photoStatus = h('span.muted');

  const updateStatus = async () => {
    offlineStatus.textContent = navigator.serviceWorker?.controller ? '✓ Ready to use offline' : 'Not installed yet — reload once while online';
    const estimate = await navigator.storage?.estimate?.();
    storageStatus.textContent = estimate ? `${(estimate.usage / 1e6).toFixed(1)} MB used` : '';
    if ('caches' in window) {
      const cache = await caches.open(PHOTO_CACHE);
      const saved = new Set((await cache.keys()).map((request) => request.url));
      photoStatus.textContent = `${photoURLs.filter((url) => saved.has(url)).length} of ${photoURLs.length} species photos saved for offline`;
    }
  };
  updateStatus();

  const downloadButton = h('button.btn.small', { type: 'button' }, 'Download species photos (~25 MB)');
  downloadButton.addEventListener('click', async () => {
    downloadButton.disabled = true;
    const cache = await caches.open(PHOTO_CACHE);
    let done = 0;
    let failed = 0;
    const queue = [...photoURLs];
    const worker = async () => {
      while (queue.length) {
        const url = queue.shift();
        try {
          if (!(await cache.match(url))) {
            const resp = await fetch(url, { mode: 'cors' });
            if (resp.ok) await cache.put(url, resp);
            else failed++;
          }
        } catch {
          failed++;
        }
        done++;
        photoStatus.textContent = `Saving photos… ${done} / ${photoURLs.length}`;
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    // Photos that have since been replaced in the field guide only take up space.
    const current = new Set(photoURLs);
    if (!failed) for (const request of await cache.keys()) if (!current.has(request.url)) await cache.delete(request);
    downloadButton.disabled = false;
    toast(failed ? `${failed} photos couldn’t be downloaded — try again online.` : 'All species photos saved for offline use.');
    updateStatus();
  });

  const deleteAll = async () => {
    if (!app.store.sightings.length) return toast('There are no sightings to delete.');
    const ok = await confirmDialog({ title: 'Delete all sightings?', message: 'This removes every sighting and photo saved in this browser and can’t be undone.', confirm: 'Delete everything' });
    if (!ok) return;
    await app.store.deleteAll();
    toast('All sightings deleted.');
  };

  const multiRegion = app.catalog.regions.length > 1;
  const regionCard = h('div.card-list', h('div.item', h('span', 'Region'), regionPicker),
    multiRegion ? null : h('p.muted.small', 'New Zealand, the UK and the US are planned for later versions.'));

  return h('section.view.settings',
    h('header.top', backButton(app, 'collection'), h('h1', 'Settings')),

    ACCOUNTS_ON ? [h('h2', 'Account'), accountCard(app)] : null,

    h('h2', 'Your collection'),
    h('div.card-list',
      h('div.item', h('span', 'Species collected'), h('strong', `${species.filter((s) => app.store.isCollected(s.ebirdCode)).length} of ${species.length}`)),
      h('div.item', h('span', 'Sightings'), h('strong', String(app.store.sightings.length))),
      h('p.muted.small', ACCOUNTS_ON
        ? 'Sighting details are saved to your account and follow you to other devices. Photos stay on the device that took them — a backup file keeps those safe.'
        : 'Your sightings are saved on this device, in this browser only. Save a backup now and then so you can’t lose them.'),
    ),

    h('h2', 'Backup'),
    backupCard(app),

    multiRegion ? [h('h2', 'Region'), regionCard] : null,

    app.catalog.hasArt ? [h('h2', 'Bird pictures'), pictureStyleCard(app)] : null,

    h('h2', 'Use without signal'),
    h('div.card-list',
      h('div.item', h('span', 'App'), offlineStatus),
      h('div.item', h('span', 'Photos'), photoStatus),
      downloadButton,
      h('p.muted.small', 'Species photos you’ve already looked at are kept automatically. Download them all before heading somewhere without signal.'),
    ),

    h('h2', 'Sound ID'),
    soundCard(app),

    isInstalled() ? null : [
      h('h2', 'Add to your home screen'),
      h('div.card-list',
        h('p.muted.small', 'The app then opens full-screen, works without a connection, and keeps your collection even if you don’t open it for a while.'),
        installHelp()),
    ],

    h('details.advanced',
      h('summary', 'Advanced'),
      multiRegion ? null : [h('h3', 'Region'), regionCard],
      h('h3', 'More nearby reports (eBird)'),
      ebirdKeyCard(),
      h('h3', 'Storage'),
      h('div.card-list', h('div.item', h('span', 'Used on this device'), storageStatus)),
      h('h3', 'Public showcase page'),
      showcaseCard(app),
      h('h3', 'Start again'),
      h('div.card-list',
        h('p.muted.small', 'Removes every sighting and photo saved in this browser. This can’t be undone.'),
        h('button.btn.danger.wide', { type: 'button', onclick: deleteAll }, 'Delete all sightings')),
    ),

    h('h2', 'About'),
    h('a.btn.wide', { href: '#/credits' }, 'Photo, painting & sound credits'),
    h('a.btn.wide', { href: 'privacy.html', target: '_blank', rel: 'noopener' }, 'Privacy policy'),
    h('p.muted.small', 'This is the web test version of Down Under Bird Collector. Species data from eBird (Cornell Lab of Ornithology). Species photos by iNaturalist contributors, credited on each species page. Map © OpenStreetMap contributors. Bird calls from xeno-canto and iNaturalist recordists, credited under each player. Photo suggestions by a MobileNet V2 model trained on iNaturalist photos (Google, Apache-2.0), retrained for Australian birds. Sound ID by BirdNET+ V3.0 (the BirdNET Team, Cornell Lab of Ornithology & Chemnitz University of Technology), licensed Apache-2.0.'),
    app.catalog.issues.length ? h('ul.issues', app.catalog.issues.map((i) => h('li', i))) : null,
    h('p.muted.small', `Build ${document.documentElement.dataset.build ?? 'dev'}`),
  );
}

function pictureStyleCard(app) {
  const options = [['watercolour', 'Watercolour'], ['photo', 'Photo']];
  const group = h('div.segmented.two', { role: 'radiogroup', 'aria-label': 'Bird pictures' }, options.map(([id, label]) =>
    h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(app.catalog.pictureStyle === id), 'aria-selected': String(app.catalog.pictureStyle === id),
      onclick: () => {
        app.catalog.setPictureStyle(id);
        group.querySelectorAll('button').forEach((b, i) => {
          b.setAttribute('aria-checked', String(options[i][0] === id));
          b.setAttribute('aria-selected', String(options[i][0] === id));
        });
      },
    }, label)));
  return h('div.card-list',
    group,
    h('p.muted.small', `Watercolours of ${app.catalog.art.size} species, painted from the field guide photos. Species without one show the photo. Your own sightings always show your photos.`));
}

/** Who is signed in, whether everything is synced, and the way out. */
function accountCard(app) {
  const status = h('span.muted');
  const showStatus = () => {
    const waiting = sync.waiting;
    status.textContent = sync.state === 'syncing' ? 'Syncing…'
      : sync.state === 'offline' ? `Offline — ${waiting ? `${waiting} change${waiting === 1 ? '' : 's'} will upload when you’re back online` : 'everything is saved'}`
        : sync.state === 'error' ? `Couldn’t sync: ${sync.message}`
          : waiting ? `${waiting} change${waiting === 1 ? '' : 's'} waiting to upload`
            : sync.lastSyncedAt ? `✓ Synced ${formatDate(sync.lastSyncedAt)}` : 'Not synced yet';
  };
  showStatus();
  sync.addEventListener('change', showStatus);

  const syncNow = h('button.btn.small', { type: 'button' }, 'Sync now');
  syncNow.addEventListener('click', async () => {
    syncNow.disabled = true;
    await sync.now().catch(() => {});
    syncNow.disabled = false;
    showStatus();
  });

  const changePassword = async () => {
    const input = h('input.search', { type: 'password', autocomplete: 'new-password', 'aria-label': 'New password', placeholder: 'At least 8 characters' });
    const dialog = h('dialog.sheet.confirm',
      h('h2', 'Change password'),
      input,
      h('div.row.end',
        h('button.btn', { type: 'button', onclick: () => dialog.close('cancel') }, 'Cancel'),
        h('button.btn.primary', { type: 'button', onclick: () => dialog.close('ok') }, 'Change')));
    dialog.addEventListener('close', async () => {
      const password = input.value;
      dialog.remove();
      if (dialog.returnValue !== 'ok') return;
      if (password.length < 8) return toast('The password needs at least 8 characters.');
      try {
        await account.changePassword(password);
        toast('Password changed.');
      } catch (err) {
        toast(err.offline ? 'Changing your password needs a connection.' : `Couldn’t change it: ${err.message}`);
      }
    });
    document.body.append(dialog);
    dialog.showModal();
  };

  const signOut = async () => {
    const waiting = sync.waiting;
    const ok = await confirmDialog({
      title: 'Sign out?',
      message: waiting
        ? `${waiting} change${waiting === 1 ? ' hasn’t' : 's haven’t'} been uploaded yet. They stay on this phone and upload the next time you sign in here.`
        : 'Your sightings and photos stay on this phone for the next time you sign in.',
      confirm: 'Sign out',
      destructive: false,
    });
    if (!ok) return;
    await account.signOut();
    location.hash = '#/collection';
    location.reload();
  };

  const deleteData = async () => {
    const ok = await confirmDialog({
      title: 'Delete your account data?',
      message: 'This permanently deletes the copy of your sightings kept in your account, and your access to this app. You’ll be signed out. '
        + 'Save a backup first if you want to keep your collection.',
      confirm: 'Delete account data',
    });
    if (!ok) return;
    const userId = account.user.id;
    await sync.stop();
    try {
      await account.rpc('bird_delete_my_data');
    } catch (err) {
      sync.resume();
      toast(err.offline ? 'Deleting your account data needs a connection.' : `Couldn’t delete it: ${err.message}`);
      return;
    }
    sync.forget(userId);
    await app.store.forgetAccount();
    await account.signOut();
    location.hash = '#/collection';
    location.reload();
  };

  return h('div.card-list',
    h('div.item', h('span', 'Signed in as'), h('strong.account-email', account.user?.email ?? '')),
    h('div.item', h('span', 'Sync'), status),
    h('div.row.account-actions',
      syncNow,
      h('button.btn.small', { type: 'button', onclick: changePassword }, 'Change password'),
      h('span.spacer'),
      h('button.btn.small', { type: 'button', onclick: signOut }, 'Sign out')),
    account.isAdmin ? h('a.btn.wide', { href: '#/people' }, 'People who can sign in') : null,
    h('p.quiet-actions', h('button.link.danger', { type: 'button', onclick: deleteData }, 'Delete my account data')));
}

/** Save every sighting (with photos, places and notes) to a file, and load one back. */
function backupCard(app) {
  const status = h('p.muted.small');
  const showStatus = () => {
    const last = lastBackupAt();
    const waiting = unsaved(app.store);
    status.textContent = !app.store.sightings.length ? ''
      : !last ? 'Not backed up yet.'
        : `Last backup ${formatDate(last)}${waiting ? ` — ${waiting} sighting${waiting === 1 ? '' : 's'} since then.` : ' — up to date.'}`;
  };
  showStatus();
  const save = h('button.btn.wide', { type: 'button' }, 'Save a backup');
  save.addEventListener('click', async () => {
    save.disabled = true;
    await saveBackup(app);
    save.disabled = false;
    showStatus();
  });

  const input = h('input.visually-hidden', { type: 'file', accept: 'application/json,.json', id: 'restore-input' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const { added, photos, skipped } = await app.store.importBackup(JSON.parse(await file.text()));
      const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
      const restored = [added && count(added, 'sighting'), photos && count(photos, 'missing photo')].filter(Boolean).join(' and ');
      toast(restored
        ? `Restored ${restored}${skipped ? ` (${skipped} already here)` : ''}.`
        : 'Everything in that backup is already here.');
      app.render();
    } catch (err) {
      toast(err instanceof SyntaxError ? 'That file isn’t a bird collection backup.' : `Couldn’t restore: ${err.message}`);
    }
  });

  return h('div.card-list',
    h('p.muted.small', 'A backup is one file with every sighting: photos, places and notes. Keep it somewhere safe (Files, Drive, email). Restoring adds whatever is missing and never deletes anything.'),
    status,
    save,
    h('label.btn.wide', { for: 'restore-input' }, 'Restore from a backup'), input);
}

/** Export the collection for the public read-only page (web/showcase in the repo). */
function showcaseCard(app) {
  const button = h('button.btn.wide', { type: 'button' }, 'Export my collection');
  button.addEventListener('click', async () => {
    if (!app.store.sightings.length) return toast('There are no sightings to export yet.');
    button.disabled = true;
    try {
      const data = await app.store.exportShowcase();
      const file = new File([JSON.stringify(data)], 'showcase.json', { type: 'application/json' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Bird collection showcase' });
      } else {
        const url = URL.createObjectURL(file);
        const link = h('a', { href: url, download: file.name });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        toast('Saved showcase.json to your downloads.');
      }
    } catch (err) {
      if (err.name !== 'AbortError') toast(`Couldn’t export: ${err.message}`);
    }
    button.disabled = false;
  });
  return h('div.card-list',
    h('p.muted.small', 'Makes the file for your public read-only page: each sighting’s bird, date and a small photo. Locations and notes are not included.'),
    button);
}

function soundCard(app) {
  const status = h('span.muted', 'Checking…');
  const remove = h('button.btn.small', { type: 'button', hidden: true }, 'Remove download');
  const refresh = async () => {
    const [available, downloaded] = await Promise.all([isAvailable(), isDownloaded()]);
    status.textContent = !available ? 'Not included in this build'
      : downloaded ? '✓ Downloaded — works offline' : `Downloads on first use (${MODEL_MB} MB)`;
    remove.hidden = !downloaded;
  };
  remove.addEventListener('click', async () => {
    await removeDownload();
    toast('Sound ID model removed. It downloads again next time you use it.');
    refresh();
  });
  refresh();
  return h('div.card-list',
    h('div.item', h('span', 'Model'), status),
    h('p.muted.small', 'Identifies birds from their calls on your device — audio is never uploaded. ',
      h('a', { href: '#/listen' }, 'Identify by sound')),
    remove,
  );
}

function ebirdKeyCard() {
  const input = h('input.search', {
    type: 'password', placeholder: 'Paste your eBird API key', value: getApiKey(),
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'eBird API key',
  });
  const save = () => {
    setApiKey(input.value.trim());
    toast(input.value.trim() ? 'eBird key saved — Nearby will include eBird reports too.' : 'eBird key removed.');
  };
  return h('div.card-list',
    h('p.muted.small', 'Nearby already lists recent sightings from iNaturalist. With a free personal eBird key it adds eBird’s reports too. Get one at ',
      h('a', { href: 'https://ebird.org/api/keygen', target: '_blank', rel: 'noopener' }, 'ebird.org/api/keygen'),
      '. It’s stored only in this browser.'),
    input,
    h('div.row',
      h('button.btn.small', { type: 'button', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; } }, 'Show'),
      h('span.spacer'),
      h('button.btn.small.primary', { type: 'button', onclick: save }, 'Save key')),
  );
}
