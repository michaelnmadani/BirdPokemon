import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { eggColors, eggSVG } from '../../src/js/egg.js';

const strip = (svg) => svg.replace(/egg\d+/g, 'egg');

test('a species always gets the same egg, and different species different ones', () => {
  assert.equal(strip(eggSVG('galah', ['pink', 'gray'])), strip(eggSVG('galah', ['pink', 'gray'])));
  assert.notEqual(strip(eggSVG('galah', ['pink', 'gray'])), strip(eggSVG('emu1', ['pink', 'gray'])));
});

test('two eggs on one page never share clip-path ids', () => {
  const ids = [eggSVG('a', ['red']), eggSVG('a', ['red'], { half: 'top' })].flatMap((s) => [...s.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  assert.equal(new Set(ids).size, ids.length);
});

test('every species in the field guide has a drawable egg', () => {
  const list = JSON.parse(readFileSync(new URL('../../../DownUnderBirdCollector/Resources/Seeds/taxonomy_AU.json', import.meta.url), 'utf8'));
  for (const s of list) {
    for (const colour of Object.values(eggColors(s.primaryColors))) assert.match(colour, /^#[0-9a-f]{6}$/, s.commonName);
    assert.doesNotMatch(eggSVG(s.ebirdCode, s.primaryColors), /NaN|undefined/, s.commonName);
  }
  assert.match(eggSVG('mystery', []), /<rect[^>]*fill="#[0-9a-f]{6}"/, 'a bird with no colours listed still has one');
});
