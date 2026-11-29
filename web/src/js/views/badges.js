// Milestones, completed bird groups and rarity counts.
import { READ_ONLY } from '../mode.js';
import { RARITY, groupProgress, milestonesFor, progress } from '../rewards.js';
import { backButton, h } from '../ui.js';

export function badgesView(app) {
  const species = app.catalog.species(app.region);
  const have = species.filter((s) => app.store.isCollected(s.ebirdCode)).length;
  const { next, toGo } = progress(have, species.length);
  const groups = groupProgress(app.catalog.groupsFor(app.region).groups, (code) => app.store.isCollected(code));
  const done = groups.filter((g) => g.complete).length;

  const tiers = Object.entries(RARITY).map(([tier, info]) => {
    const all = species.filter((s) => app.catalog.rarity.get(s.ebirdCode) === Number(tier));
    return { ...info, tier, total: all.length, have: all.filter((s) => app.store.isCollected(s.ebirdCode)).length };
  }).filter((t) => t.total);

  return h('section.view.badges',
    h('header.top', backButton(app, 'collection'), h('h1', 'Badges')),
    h('p.muted', next
      ? `${have} species collected — ${toGo} more for “${next.name}”.`
      : `All ${species.length} species collected. Extraordinary!`),

    h('h2', 'Milestones'),
    h('ul.award-list', milestonesFor(species.length).map((m) => {
      const reached = have >= m.count;
      return h(`li.award${reached ? '.reached' : ''}`,
        h('span.award-mark', { 'aria-hidden': 'true' }, reached ? '✓' : String(m.count)),
        h('span.award-text', h('strong', m.name), h('span.muted.small', `${m.count} species${reached ? ' — reached' : ''}`)));
    })),

    tiers.length ? [
      h('h2', 'By rarity'),
      h('div.card-list', tiers.map((t) => h('div.item.rarity-row',
        h('span', h('span.pill', { className: `pill rarity-${t.tier}` }, t.label), h('span.muted.small', ` ${t.note}`)),
        h('strong', `${t.have} / ${t.total}`)))),
    ] : null,

    h('h2', `Bird groups completed (${done} of ${groups.length})`),
    h('ul.award-list', groups.map((g) => h(`li.award${g.complete ? '.reached' : ''}`,
      h('span.award-mark', { 'aria-hidden': 'true' }, g.complete ? '✓' : ''),
      h('a.award-text', { href: `#/group/${encodeURIComponent(g.id)}` },
        h('strong', g.name),
        h('progress', { max: g.total, value: g.have }),
        h('span.muted.small', `${g.have} of ${g.total}`))))),
    READ_ONLY ? null : h('p.muted.small', 'Badges are worked out from your sightings, so deleting a sighting can take one away.'),
  );
}
