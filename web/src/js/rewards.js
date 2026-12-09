// Collecting rewards: milestones, completed groups, rarity and the bird of
// the day. Pure functions so they run under `node --test`.

export const MILESTONES = [
  { count: 1, name: 'First find' },
  { count: 5, name: 'Getting started' },
  { count: 10, name: 'Backyard birder' },
  { count: 25, name: 'Keen spotter' },
  { count: 50, name: 'Field regular' },
  { count: 100, name: 'Century' },
  { count: 150, name: 'Seasoned birder' },
  { count: 200, name: 'Twitcher' },
  { count: 300, name: 'Expert' },
  { count: 400, name: 'Master birder' },
];

/** Rarity tiers, from how often each species is recorded in Australia (data/rarity_AU.json). */
export const RARITY = {
  1: { label: 'Common', note: 'Seen often across Australia' },
  2: { label: 'Uncommon', note: 'Takes some looking' },
  3: { label: 'Rare', note: 'A good find' },
  4: { label: 'Very rare', note: 'A special find' },
};

/** Milestones for a region of `total` species; the last one is the whole list. */
export function milestonesFor(total) {
  return [...MILESTONES.filter((m) => m.count < total), { count: total, name: 'Complete collection' }];
}

/** -> { reached: [milestone], next: milestone | null, toGo } */
export function progress(have, total) {
  const all = milestonesFor(total);
  const next = all.find((m) => m.count > have) ?? null;
  return { reached: all.filter((m) => m.count <= have), next, toGo: next ? next.count - have : 0 };
}

/** The milestone reached by going from `before` to `after` species, if any. */
export function unlocked(before, after, total) {
  return milestonesFor(total).filter((m) => m.count > before && m.count <= after).pop() ?? null;
}

/** Curated groups with their progress: [{ id, name, have, total, complete }]. */
export function groupProgress(groups, isCollected) {
  return groups.filter((g) => g.kind === 'group').map((g) => {
    const have = g.species.filter((s) => isCollected(s.ebirdCode)).length;
    return { id: g.id, name: g.name, have, total: g.species.length, complete: have === g.species.length };
  });
}

/** Days since 1 Jan 1970 in local time, so the pick changes at local midnight. */
export function dayNumber(date = new Date()) {
  return Math.floor((date.getTime() - date.getTimezoneOffset() * 60000) / 86400000);
}

/**
 * A bird to look for today: one you haven't collected, the same all day.
 * Prefers common birds (rarity 1, then 2) so it's findable. Each list is
 * walked from today's starting point to the first bird not yet collected, so
 * collecting other birds doesn't change today's pick. Null when everything is
 * collected.
 */
export function birdOfTheDay(species, isCollected, rarity = new Map(), date = new Date()) {
  const day = dayNumber(date);
  const pools = [1, 2].map((tier) => species.filter((s) => rarity.get(s.ebirdCode) === tier));
  for (const pool of [...pools, species]) {
    for (let i = 0; i < pool.length; i++) {
      const bird = pool[(day + i) % pool.length];
      if (!isCollected(bird.ebirdCode)) return bird;
    }
  }
  return null;
}

/** The most recently collected species, newest first: [{ code, sighting }]. */
export function latestFinds(sightings, max = 6) {
  // First sighting of each species = when it was collected.
  const first = new Map();
  for (const s of sightings) {
    const seen = first.get(s.speciesCode);
    if (!seen || s.capturedAt < seen.capturedAt) first.set(s.speciesCode, s);
  }
  return [...first.values()].sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : -1)).slice(0, max)
    .map((sighting) => ({ code: sighting.speciesCode, sighting }));
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Jun to Aug" for the busiest run of months (shares of the peak month,
 * 0–100), wrapping over the new year. Null when the bird is around all year:
 * no month falls below half the peak.
 */
export function bestMonths(months) {
  const busy = months.map((m) => m >= 70);
  if (Math.min(...months) >= 50 || !busy.some(Boolean)) return null;
  // Longest run of busy months, treating December and January as neighbours.
  let best = { start: 0, length: 0 };
  for (let start = 0; start < 12; start++) {
    if (!busy[start] || busy[(start + 11) % 12]) continue;
    let length = 0;
    while (busy[(start + length) % 12]) length++;
    if (length > best.length) best = { start, length };
  }
  const first = MONTHS[best.start];
  const last = MONTHS[(best.start + best.length - 1) % 12];
  return best.length === 1 ? first : `${first} to ${last}`;
}
