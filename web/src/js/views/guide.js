// The species row shared by the Birds list, groups, the capture picker and Nearby.
import { COLORS, colourName, sizeInfo } from '../model.js';
import { colorDot, h, speciesImage } from '../ui.js';

/** One species row; `href` makes it a link, `onclick` a button. */
export function speciesRow(app, species, href, onclick) {
  const collected = app.store.isCollected(species.ebirdCode);
  const content = [
    h('div.row-img', speciesImage(app.catalog.picture(species), species.commonName, 'thumb'),
      collected ? h('span.seal.small', { 'aria-hidden': 'true' }, '✓') : null),
    h('div.row-text',
      h('strong', species.commonName),
      h('em.muted.small', species.scientificName),
      h('span.meta',
        h('span', species.familyDisplayName), ' · ', h('span', sizeInfo(species.sizeCategory).label), ' ',
        // The main colour, named: a dot alone doesn't say what it means.
        species.primaryColors.length ? [' · ', colorDot(COLORS[species.primaryColors[0]], species.primaryColors[0]), ` ${colourName(species.primaryColors[0])}`] : null),
    ),
  ];
  const label = `${species.commonName}${collected ? ', collected' : ''}`;
  return href
    ? h('a.species-row', { href, 'aria-label': label }, content)
    : h('button.species-row', { type: 'button', onclick, 'aria-label': label }, content);
}
