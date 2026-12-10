import { Catalog } from './catalog.js';
import { READ_ONLY } from './mode.js';
import { maybeWelcome } from './install.js';
import { ShowcaseStore, SightingStore, DB_NAME } from './store.js';
import { ACCOUNTS_ON, account } from './account.js';
import { sync } from './sync.js';
import { leaveNotice, signInFirst } from './views/login.js';
import { peopleView } from './views/people.js';
import { h, toast } from './ui.js';
import { collectionView } from './views/collection.js';
import { speciesView } from './views/species.js';
import { groupView, groupsView } from './views/groups.js';
import { captureView } from './views/capture.js';
import { sightingsView, sightingDetailView } from './views/sightings.js';
import { mapView } from './views/map.js';
import { nearbyView } from './views/nearby.js';
import { listenView } from './views/listen.js';
import { settingsView } from './views/settings.js';
import { creditsView } from './views/credits.js';
import { badgesView } from './views/badges.js';

// "Birds" is the collection and the field guide in one: pictures or a list.
const TABS = [
  { route: 'collection', label: 'Birds', icon: 'grid' },
  { route: 'sightings', label: 'Sightings', icon: 'list' },
  { route: 'capture', label: 'Capture', icon: 'camera' },
  { route: 'nearby', label: 'Nearby', icon: 'pin' },
  { route: 'badges', label: 'Badges', icon: 'star' },
];

const SHOWCASE_TABS = TABS.filter((tab) => ['collection', 'sightings', 'badges'].includes(tab.route));
// Screens that make sense without capturing or saving anything.
const SHOWCASE_ROUTES = ['collection', 'guide', 'species', 'groups', 'group', 'sightings', 'sighting', 'credits', 'badges'];

const ROUTES = {
  collection: collectionView,
  // The field guide is now the Birds list: old links land there.
  guide: (app) => {
    history.replaceState(null, '', '#/collection');
    return collectionView(app, { layout: 'list' });
  },
  species: speciesView,
  groups: groupsView,
  group: groupView,
  capture: captureView,
  sightings: sightingsView,
  sighting: sightingDetailView,
  map: mapView,
  nearby: nearbyView,
  listen: listenView,
  settings: settingsView,
  credits: creditsView,
  badges: badgesView,
  people: peopleView,
};

// Which tab a detail screen belongs to, for highlighting.
const TAB_FOR = { guide: 'collection', species: 'collection', groups: 'collection', group: 'collection', sighting: 'sightings', map: 'sightings', listen: 'capture', settings: 'collection', credits: 'collection', people: 'collection' };

function readPref(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode etc. — preference just won't persist.
  }
}

class App {
  constructor(catalog, store) {
    this.catalog = catalog;
    this.store = store;
    this.viewStates = new Map();
    this.main = document.getElementById('view');
    this.tabbar = document.getElementById('tabbar');
    const saved = readPref('region', 'AU');
    this.region = catalog.regions.includes(saved) ? saved : (catalog.regions[0] ?? 'AU');
    this.cleanup = null;
  }

  /** Per-screen state that survives navigation (filters, search, capture progress). */
  viewState(key, init) {
    if (!this.viewStates.has(key)) this.viewStates.set(key, init());
    return this.viewStates.get(key);
  }

  setRegion(code) {
    this.region = code;
    writePref('region', code);
  }

  navigate(path) {
    if (location.hash === `#/${path}`) this.render();
    else location.hash = `#/${path}`;
  }

  route() {
    const [name, ...params] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
    const allowed = ROUTES[name] && (!READ_ONLY || SHOWCASE_ROUTES.includes(name));
    return allowed ? { name, params } : { name: 'collection', params: [] };
  }

  render() {
    const { name, params } = this.route();
    this.cleanup?.();
    this.cleanup = null;
    const result = ROUTES[name](this, ...params);
    const node = result instanceof Node ? result : result.node;
    this.cleanup = result.cleanup ?? null;
    this.main.replaceChildren(node);
    this.renderTabs(TAB_FOR[name] ?? name);
    const heading = node.querySelector('h1');
    document.title = heading ? `${heading.textContent} · Down Under Bird Collector` : 'Down Under Bird Collector';
    if (!this.keepScroll) window.scrollTo(0, 0);
    this.keepScroll = false;
  }

  renderTabs(active) {
    // Static markup (labels are constants), so a template string is safe here.
    this.tabbar.innerHTML = (READ_ONLY ? SHOWCASE_TABS : TABS).map((tab) => {
      const classes = ['tab', tab.route === active ? 'active' : '', tab.route === 'capture' ? 'capture' : ''].join(' ').trim();
      const current = tab.route === active ? ' aria-current="page"' : '';
      return `<a class="${classes}" href="#/${tab.route}"${current}>`
        + `<svg class="icon" aria-hidden="true"><use href="icons/sprite.svg#${tab.icon}"/></svg>`
        + `<span>${tab.label}</span></a>`;
    }).join('');
  }
}

async function boot() {
  const status = document.getElementById('boot-status');
  try {
    const catalog = await new Catalog().load();
    // With accounts on, nothing opens until someone has signed in (once per device: the session is kept).
    if (ACCOUNTS_ON && !account.signedIn) {
      await signInFirst(document.getElementById('view'), document.getElementById('tabbar'));
    }
    const store = await (READ_ONLY
      ? new ShowcaseStore()
      : new SightingStore(account.databaseName(DB_NAME), { keepTombstones: ACCOUNTS_ON })).open();
    const app = new App(catalog, store);
    window.addEventListener('hashchange', () => app.render());
    store.addEventListener('change', () => {
      // The capture flow manages its own updates; everything else re-renders.
      if (app.route().name !== 'capture') {
        app.keepScroll = true;
        app.render();
      }
    });
    if (!location.hash) history.replaceState(null, '', '#/collection');
    app.render();
    status?.remove();
    window.dubc = app; // handy for debugging in the console
    if (!READ_ONLY) maybeWelcome(app);
    if (ACCOUNTS_ON) {
      sync.start(store);
      // Signed out elsewhere, password changed, or removed by the admin: back to the sign-in screen.
      account.addEventListener('expired', () => {
        leaveNotice('You’ve been signed out. Sign in again to carry on — your sightings on this phone are safe.');
        location.reload();
      });
      account.refreshMembership().catch(() => {}); // offline: carry on with what we knew
    }
  } catch (err) {
    console.error(err);
    if (status) status.textContent = `Couldn't start: ${err.message}`;
  }

  if (READ_ONLY) return; // the showcase is a plain web page: no install, no offline cache

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            toast('An update is ready — reopen the app to use it.');
          }
        });
      });
    }).catch((err) => console.warn('Service worker not registered:', err));
  }

  window.addEventListener('offline', () => toast('You’re offline — everything still works.'));
}

boot();
