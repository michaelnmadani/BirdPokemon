// Milestones, completed bird groups and rarity counts.
import { READ_ONLY } from '../mode.js';
import { RARITY, groupProgress, milestonesFor, progress } from '../rewards.js';
import { eggSVG } from '../egg.js';
import { markup } from '../motion.js';
import { h, speciesImage } from '../ui.js';

/** Each badge is an egg of its own; the colours get richer further along. */
export const MILESTONE_COLORS = {
  'First find': ['white', 'brown'], 'Getting started': ['blue', 'black'], 'Backyard birder': ['green', 'yellow'],
  'Keen spotter': ['orange', 'red'], 'Field regular': ['pink', 'purple'], Century: ['yellow', 'brown'],
  'Seasoned birder': ['purple', 'yellow'], Twitcher: ['red', 'yellow'], Expert: ['blue', 'yellow'],
  'Master birder': ['black', 'yellow'], 'Complete collection': ['yellow', 'pink'],
};

export function badgesView(app) {
  const species = app.catalog.species(app.region);
  const have = species.filter((s) => app.store.isCollected(s.ebirdCode)).length;
  const all = milestonesFor(species.length);
  const { next, toGo } = progress(have, species.length);
  const definitions = app.catalog.groupsFor(app.region).groups;
  // Nearest to finished first.
  const groups = groupProgress(definitions, (code) => app.store.isCollected(code))
    .sort((a, b) => b.have / b.total - a.have / a.total);
  const cover = (g) => {
    const members = definitions.find((d) => d.id === g.id)?.species ?? [];
    return members.find((s) => app.store.isCollected(s.ebirdCode)) ?? members.find((s) => app.catalog.rarity.get(s.ebirdCode) === 1) ?? members[0];
  };
  const done = groups.filter((g) => g.complete).length;

  const tiers = Object.entries(RARITY).map(([tier, info]) => {
    const all = species.filter((s) => app.catalog.rarity.get(s.ebirdCode) === Number(tier));
    return { ...info, tier, total: all.length, have: all.filter((s) => app.store.isCollected(s.ebirdCode)).length };
  }).filter((t) => t.total);

  return h('section.view.badges',
    h('header.top', h('h1', 'Badges')),
    h('p.muted', next
      ? `${have} species collected — ${toGo} more for “${next.name}”.`
      : `All ${species.length} species collected. Extraordinary!`),

    h('h2', 'Milestones'),
    h('ul.egg-grid', all.map((m) => {
      const reached = have >= m.count;
      const upNext = m === all.find((x) => x.count > have);
      return h(`li.award.egg-award${reached ? '.reached' : ''}${upNext ? '.next' : ''}`,
        h('span.egg-holder', { 'aria-hidden': 'true' },
          markup('span.egg-wrap', eggSVG(m.name, MILESTONE_COLORS[m.name], { plain: !reached })),
          reached ? null : h('span.egg-count', String(m.count))),
        h('strong', m.name),
        h('span.muted.small', reached ? `✓ ${m.count} species` : upNext ? `${toGo} to go` : `${m.count} species`));
    })),

    tiers.length ? [
      h('h2', 'By rarity'),
      h('div.tier-grid', tiers.map((t) => h(`div.tier-tile.tier-${t.tier}`,
        h('strong', t.label), h('span.tier-have', String(t.have), h('small', ` / ${t.total}`)),
        h('progress', { max: t.total, value: t.have, 'aria-hidden': 'true' }),
        h('span.muted.small', t.note)))),
    ] : null,

    h('h2', `Bird groups completed (${done} of ${groups.length})`),
    h('ul.award-list', groups.map((g) => h(`li.award${g.complete ? '.reached' : ''}`,
      h('div.row-img', { 'aria-hidden': 'true' }, speciesImage(app.catalog.picture(cover(g)), '', 'thumb'), g.complete ? h('span.seal.small', '✓') : null),
      h('a.award-text', { href: `#/group/${encodeURIComponent(g.id)}` },
        h('strong', g.name),
        h('progress', { max: g.total, value: g.have }),
        h('span.muted.small', `${g.have} of ${g.total}`))))),
    READ_ONLY ? null : h('p.muted.small', 'Badges are worked out from your sightings, so deleting a sighting can take one away.'),
  );
}
