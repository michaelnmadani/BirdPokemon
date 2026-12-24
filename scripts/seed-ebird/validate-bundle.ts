/**
 * Validate (and optionally repair) a bundled taxonomy file.
 *
 * Usage:
 *   npm run validate -- --region AU          # exit 1 on any problem
 *   npm run validate -- --region AU --fix    # normalise in place
 *
 * Checks: required fields, colour/size values the apps understand, region
 * codes, and duplicate eBird codes. CI runs this so a bad edit can never ship
 * a file the iOS decoder rejects.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SEEDS_DIR, bundleExists, ebirdCodesPath, hasFlag, normalizeSpecies, parseArg, readBundle, readBundleRaw, readEbirdCodes, realEbirdCode, writeBundle } from "./lib/bundle.ts";

const fix = hasFlag("fix");
const regions = parseArg("region")
  ? [parseArg("region")!.toUpperCase()]
  : ["AU", "NZ", "GB", "US"].filter(bundleExists);

let problems = 0;

for (const region of regions) {
  const raw = readBundleRaw(region);
  const seen = new Set<string>();
  const out = [];
  let regionProblems = 0;

  for (const record of raw) {
    const { species, warnings } = normalizeSpecies(record);
    const hardErrors = warnings.filter((w) => w.startsWith("missing") || w === "no regionCodes");
    if (seen.has(species.ebirdCode)) hardErrors.push("duplicate ebirdCode");
    seen.add(species.ebirdCode);

    if (warnings.length || hardErrors.length) {
      const all = [...new Set([...warnings, ...hardErrors])];
      console.log(`${region} ${species.ebirdCode || "(no code)"}: ${all.join("; ")}`);
      regionProblems += fix ? hardErrors.length : all.length;
    }
    if (!hardErrors.includes("duplicate ebirdCode")) out.push(species);
  }

  if (fix) {
    writeBundle(region, out);
    console.log(`${region}: wrote ${out.length} species.`);
  }
  console.log(`${region}: ${raw.length} records, ${regionProblems} unresolved problem(s).`);
  problems += regionProblems;
}

// groups.json: every hand-listed species code must exist in some region.
type Group = { id: string; name: string; species?: string[]; families?: string[]; orders?: string[] };
const groups = JSON.parse(readFileSync(resolve(SEEDS_DIR, "groups.json"), "utf-8")) as Group[];
const allCodes = new Set(["AU", "NZ", "GB", "US"].filter(bundleExists).flatMap((r) => readBundleRaw(r).map((s) => s.ebirdCode as string)));
const groupIds = new Set<string>();
for (const g of groups) {
  if (!g.id || !g.name) { console.log(`groups.json: group missing id or name`); problems++; }
  if (groupIds.has(g.id)) { console.log(`groups.json: duplicate id ${g.id}`); problems++; }
  groupIds.add(g.id);
  for (const code of g.species ?? []) {
    if (!allCodes.has(code)) { console.log(`groups.json ${g.id}: unknown species code ${code}`); problems++; }
  }
}
console.log(`groups.json: ${groups.length} groups checked.`);

// merged_<REGION>.json: sightings of a removed entry move to one that exists, under its current names.
for (const region of regions) {
  const path = resolve(SEEDS_DIR, `merged_${region}.json`);
  if (!existsSync(path)) continue;
  const byCode = new Map(readBundleRaw(region).map((s) => [s.ebirdCode as string, s]));
  const merged = JSON.parse(readFileSync(path, "utf-8")) as Record<string, { code: string; commonName: string; scientificName: string }>;
  for (const [removed, kept] of Object.entries(merged)) {
    const species = byCode.get(kept.code);
    if (byCode.has(removed)) { console.log(`merged_${region}.json: ${removed} is still in the list`); problems++; }
    if (!species) { console.log(`merged_${region}.json ${removed}: unknown species code ${kept.code}`); problems++; }
    else if (species.commonName !== kept.commonName || species.scientificName !== kept.scientificName) {
      console.log(`merged_${region}.json ${removed}: names differ from ${kept.code}'s`);
      problems++;
    }
  }
  console.log(`merged_${region}.json: ${Object.keys(merged).length} merged entries checked.`);
}

// ebird_<REGION>.json: every bird can be found by its code on eBird, the one its eBird link uses.
for (const region of regions) {
  if (!existsSync(ebirdCodesPath(region))) continue;
  const codes = readEbirdCodes(region);
  const species = readBundle(region);
  const known = new Set(species.map((s) => s.ebirdCode));
  for (const [ebird, code] of Object.entries(codes)) {
    if (!known.has(code)) { console.log(`ebird_${region}.json ${ebird}: unknown species code ${code}`); problems++; }
  }
  for (const s of species) {
    const real = realEbirdCode(s);
    if (codes[real] !== s.ebirdCode) { console.log(`ebird_${region}.json: ${real} should be ${s.ebirdCode} (${s.commonName}), as in its ebirdURL`); problems++; }
  }
  console.log(`ebird_${region}.json: ${Object.keys(codes).length} eBird codes checked.`);
}

if (problems > 0) {
  console.error(fix ? "Some problems need a manual fix." : "Run with --fix to normalise.");
  process.exit(1);
}
