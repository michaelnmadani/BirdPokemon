import { READ_ONLY } from '../mode.js';
import { MONTHS, RARITY, bestMonths } from '../rewards.js';
import { COLORS, artCredit, callCredit, colourName, photoCredit, sizeInfo } from '../model.js';
import { backButton, colorDot, formatDate, h, icon, sightingPicture, speciesImage } from '../ui.js';
import { speciesEgg } from '../motion.js';
import { beginSpeciesSighting } from './capture.js';
import { sightingRow } from './sightings.js';

/** "Hear its call": streams the recording; needs a connection. */
function callPlayer(species) {
  if (!species.callURL) return null;
  const audio = h('audio', { src: species.callURL, preload: 'none' });
  const text = h('span', 'Hear its call');
  const button = h('button.btn.wide.call', { type: 'button', 'aria-label': `Hear the call of the ${species.commonName}` }, icon('speaker'), text);
  const status = h('span.muted.small');
  const setPlaying = (playing) => {
    text.textContent = playing ? 'Pause' : 'Hear its call';
    button.setAttribute('aria-pressed', String(playing));
  };
  button.addEventListener('click', () => {
    if (audio.paused) {
      status.textContent = navigator.onLine ? 'Loading…' : 'Playing calls needs an internet connection.';
      audio.play().then(() => { status.textContent = ''; }).catch(() => {
        status.textContent = 'Couldn’t play this recording.';
        setPlaying(false);
      });
    } else {
      audio.pause();
    }
  });
  audio.addEventListener('play', () => setPlaying(true));
  audio.addEventListener('pause', () => setPlaying(false));
  audio.addEventListener('ended', () => setPlaying(false));
  const credit = callCredit(species);
  return h('div.call-player', button, audio, status,
    h('p.credit.left', species.callPageURL
      ? h('a', { href: species.callPageURL, target: '_blank', rel: 'noopener' }, `Recording: ${credit}`)
      : `Recording: ${credit}`));
}

function groupsBlock(app, code) {
  const groups = app.catalog.groupsFor(app.region).byCode.get(code) ?? [];
  if (!groups.length) return null;
  return h('p.group-links', h('span.muted.small', 'Groups '), groups.map((g) =>
    h('a.pill', { href: `#/group/${encodeURIComponent(g.id)}` }, g.kind === 'genus' ? `${g.name} (${g.genus})` : g.name)));
}

/** The species picture with its credit; a watercolour can be flipped to the photo it was painted from. */
function heroPicture(app, species, mine = []) {
  const art = app.catalog.art.get(species.ebirdCode);
  const own = mine.find((x) => x.hasPhoto !== false);   // newest first
  const wrap = h('div.hero-picture');
  // Your own photo leads once you have one; the field-guide picture is a tap away.
  const showOwn = () => wrap.replaceChildren(
    sightingPicture(app, own, 'full', 'hero'),
    h('div.credit-row',
      h('p.credit', `Your photo · ${formatDate(own.capturedAt, false)}`),
      h('button.link.small', { type: 'button', onclick: () => show(Boolean(art) && app.catalog.picture(species) === art.url) }, 'Show field guide picture')));
  const show = (painting) => {
    const credit = painting ? artCredit(art) : photoCredit(species);
    wrap.replaceChildren(
      speciesImage(painting ? art.url : species.thumbnailURL, species.commonName, 'hero'),
      h('div.credit-row',
        credit ? h('p.credit', painting ? credit : `Photo: ${credit} via iNaturalist`) : h('span'),
        own ? h('button.link.small', { type: 'button', onclick: showOwn }, 'Show your photo') : null,
        art ? h('button.link.small', { type: 'button', onclick: () => show(!painting) },
          painting ? 'Show photo' : 'Show watercolour') : null));
  };
  if (own) showOwn();
  else show(Boolean(art) && app.catalog.picture(species) === art.url);
  return wrap;
}

/** A short description from Wikipedia, credited. */
function about(app, species) {
  const d = app.catalog.descriptions.get(species.ebirdCode);
  if (!d?.text) return null;
  return [h('h2', 'About'),
    h('p.about', d.text),
    h('p.muted.small.about-credit', 'From ', h('a', { href: d.url, target: '_blank', rel: 'noopener' }, 'Wikipedia'), ', CC BY-SA 4.0.')];
}

const ZONES = {
  north: 'the tropical north', east: 'the east coast', southeast: 'the south-east', tasmania: 'Tasmania',
  south: 'southern South Australia', inland: 'the inland', west: 'the west',
};

/** When and where it's recorded in Australia, from iNaturalist sightings. */
function whenWhere(app, species) {
  const f = app.catalog.facts.get(species.ebirdCode);
  if (!f?.zones) return null;
  const season = f.months ? bestMonths(f.months) : null;
  const places = (f.zones ?? []).map((z) => ZONES[z]).filter(Boolean);
  const list = places.length > 1 ? `${places.slice(0, -1).join(', ')} and ${places.at(-1)}` : places[0];
  return [h('h2', 'When and where'),
    h('div.card-list.when',
      f.months ? h('div.months', { role: 'img', 'aria-label': season ? `Seen most ${season}` : 'Seen all year' },
        f.months.map((m, i) => h('div.month', h('span.bar', { style: { height: `${Math.max(6, m)}%` } }), h('span.muted', MONTHS[i][0])))) : null,
      h('p', f.months ? (season ? `Seen most ${season.includes(' to ') ? `from ${season}` : `in ${season}`}. ` : 'Seen all year round. ') : '',
        list ? `Mostly recorded in ${list}.` : ''),
      h('p.muted.small', `From ${f.n.toLocaleString('en-AU')} iNaturalist sightings in Australia. Places also reflect where people go birdwatching.`))];
}

/** Birds the photo identifier most often mixes up with this one. */
function lookAlikes(app, species) {
  const birds = (app.catalog.facts.get(species.ebirdCode)?.similar ?? []).map((code) => app.catalog.get(code)).filter(Boolean);
  if (!birds.length) return null;
  return [h('h2', 'Looks similar'),
    h('div.find-strip.similar', birds.map((s) => h('a.find', { href: `#/species/${encodeURIComponent(s.ebirdCode)}` },
      speciesImage(app.catalog.picture(s), s.commonName, 'find-img'), h('span.name', s.commonName))))];
}

export function speciesView(app, code) {
  const species = app.catalog.get(code);
  if (!species) {
    return h('section.view', h('header.top', h('a.back', { href: '#/collection' }, icon('back'), h('span', 'Birds'))), h('p.empty', 'Species not found.'));
  }
  const collected = app.store.isCollected(code);
  const mine = app.store.ofSpecies(code);
  const size = sizeInfo(species.sizeCategory);
  const rarity = RARITY[app.catalog.rarity.get(code)];

  return h('section.view.detail.species-page',
    h('header.top', backButton(app, 'collection')),
    heroPicture(app, species, mine),
    h('div.species-title',
      h('span.muted.small.species-no', app.catalog.number(app.region, code)),
      h('h1', species.commonName),
      h('p.sci', species.scientificName),
      h('div.pills',
        collected ? h('span.pill.accent', '✓ Collected') : h('span.pill', 'Not collected yet'),
        rarity ? h(`span.pill.rarity-${app.catalog.rarity.get(code)}`, { title: rarity.note }, rarity.label) : null)),
    READ_ONLY ? null : h('button.btn.primary.wide.log-sighting', { type: 'button', onclick: () => beginSpeciesSighting(app, species) },
      collected ? 'Log another sighting' : 'I saw this bird — log it'),
    callPlayer(species),
    h('dl.stats',
      h('div', h('dt', 'Size'), h('dd', size.label, h('span.muted.small', size.length))),
      species.primaryColors.length ? h('div', h('dt', 'Colours'), h('dd.stat-colors',
        h('span', species.primaryColors.map((c) => colorDot(COLORS[c], c, 20))),
        h('span.muted.small', species.primaryColors.map(colourName).join(', ')))) : null,
      h('div', h('dt', 'Collector egg'), h('dd', speciesEgg(species)))),
    // Your own sightings come before the reference material.
    mine.length ? h('h2', READ_ONLY ? 'Sightings' : 'Your sightings') : null,
    mine.length ? h('ul.rows', mine.map((s) => h('li', sightingRow(app, s, { titled: 'date' })))) : null,
    groupsBlock(app, code),
    about(app, species),
    whenWhere(app, species),
    lookAlikes(app, species),
    h('h2', 'Taxonomy'),
    h('dl.facts',
      h('dt', 'Family'), h('dd', species.familyDisplayName),
      h('dt', 'Order'), h('dd', species.order),
    ),
    h('p.links',
      h('a', { href: species.ebirdURL, target: '_blank', rel: 'noopener' }, 'Read more on eBird ↗'),
      species.wikipediaURL ? h('a', { href: species.wikipediaURL, target: '_blank', rel: 'noopener' }, 'Wikipedia ↗') : null,
    ),
  );
}
