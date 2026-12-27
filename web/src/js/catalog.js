// Loads the bundled species lists (the same JSON the iOS app ships).
import { buildGroups } from './groups.js';
import { normalizeSpecies } from './model.js';

export class Catalog {
  constructor() {
    this.byRegion = new Map();
    this.byCode = new Map();
    this.issues = [];
    this.groupDefinitions = [];
    this.groupCache = new Map();
    this.numbers = new Map(); // region -> Map(code -> place in the list)
    this.rarity = new Map();       // species code -> 1 (common) … 4 (very rare)
    this.common = [];              // the most often recorded species, commonest first
    this.rank = new Map();         // species code -> 0 for the most often recorded, 1 for the next…
    this.facts = new Map();        // species code -> { similar, months, zones, n } (scripts/photo-model/facts.py)
    this.descriptions = new Map(); // species code -> { text, url } from Wikipedia
    this.inatTaxa = new Map();     // iNaturalist taxon id -> species code (scripts/photo-model/taxa.py)
    this.ebirdCodes = new Map();   // eBird's own species code -> species code (ebird-core.js)
    this.merged = new Map();       // removed species code -> { code, commonName, scientificName } that replaced it (merged.js)
  }

  async load() {
    const regions = await (await fetch('data/regions.json')).json();
    try {
      this.groupDefinitions = await (await fetch('data/groups.json')).json();
    } catch (err) {
      this.issues.push(`Bird groups unavailable (${err.message})`);
    }
    for (const code of regions) {
      try {
        const raw = await (await fetch(`data/taxonomy_${code}.json`)).json();
        const species = raw.map(normalizeSpecies).filter(Boolean);
        if (species.length < raw.length) this.issues.push(`${code}: skipped ${raw.length - species.length} unreadable species`);
        this.byRegion.set(code, species);
        for (const s of species) if (!this.byCode.has(s.ebirdCode)) this.byCode.set(s.ebirdCode, s);
      } catch (err) {
        this.issues.push(`${code}: couldn't load species list (${err.message})`);
      }
      await this.loadRarity(code);
      await this.loadOptional(`data/facts_${code}.json`, this.facts);
      await this.loadOptional(`data/descriptions_${code}.json`, this.descriptions);
      await this.loadOptional(`data/inat_${code}.json`, this.inatTaxa);
      await this.loadOptional(`data/ebird_${code}.json`, this.ebirdCodes);
      await this.loadOptional(`data/merged_${code}.json`, this.merged);
    }
    return this;
  }

  /** How often each species is recorded (scripts/photo-model/rarity.py), if this build has it. */
  async loadRarity(region) {
    try {
      const resp = await fetch(`data/rarity_${region}.json`);
      if (!resp.ok) return;
      const data = await resp.json();
      for (const [code, tier] of Object.entries(data.tiers ?? {})) this.rarity.set(code, tier);
      this.common.push(...(data.common ?? []).map((code) => this.byCode.get(code)).filter(Boolean));
      (data.order ?? []).forEach((code, i) => { if (!this.rank.has(code)) this.rank.set(code, i); });
    } catch {
      // No rarity data — the app just doesn't show rarity.
    }
  }

  /** Fills `map` from a { code: value } file that a build may not have. */
  async loadOptional(url, map) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) return;
      for (const [code, value] of Object.entries(await resp.json())) map.set(code, value);
    } catch {
      // Not in this build — the species page just leaves that part out.
    }
  }

  /** The field guide picture for a species (null when it has none). */
  picture(species) {
    return species?.thumbnailURL ?? null;
  }

  get regions() {
    return [...this.byRegion.keys()].filter((code) => this.byRegion.get(code).length > 0);
  }

  species(region) {
    return this.byRegion.get(region) ?? [];
  }

  get(code) {
    return this.byCode.get(code) ?? null;
  }

  /** "No. 012": a species' place in the region's field-guide order. */
  number(region, code) {
    if (!this.numbers.has(region)) this.numbers.set(region, new Map(this.species(region).map((s, i) => [s.ebirdCode, i + 1])));
    const n = this.numbers.get(region).get(code);
    return n ? `No. ${String(n).padStart(3, '0')}` : '';
  }

  /** { groups, byCode } for a region, computed once. */
  groupsFor(region) {
    if (!this.groupCache.has(region)) {
      this.groupCache.set(region, buildGroups(this.groupDefinitions, this.byRegion.get(region) ?? []));
    }
    return this.groupCache.get(region);
  }

  group(region, id) {
    return this.groupsFor(region).groups.find((g) => g.id === id) ?? null;
  }
}
