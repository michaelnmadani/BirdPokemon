/**
 * Fetch a one- or two-sentence description of each species from Wikipedia
 * (text is CC BY-SA 4.0) for the species page, into
 * Resources/Seeds/descriptions_<REGION>.json: { code: { text, url } }.
 *
 * Usage:
 *   npm run fetch-descriptions -- --region AU [--limit 20] [--refresh]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasFlag, parseArg, readBundle } from "./lib/bundle.ts";
import { USER_AGENT, sleep } from "./lib/inat.ts";

const region = (parseArg("region") ?? "AU").toUpperCase();
const limit = parseArg("limit") ? parseInt(parseArg("limit")!, 10) : Infinity;
const refresh = hasFlag("refresh");
const out = join(dirname(fileURLToPath(import.meta.url)), `../../DownUnderBirdCollector/Resources/Seeds/descriptions_${region}.json`);

type Description = { text: string; url: string };
type Summary = { type?: string; extract?: string; description?: string; content_urls?: { desktop?: { page?: string } } };

/** The first sentences of an extract, up to about `max` characters, ending at a full stop. */
export function shorten(extract: string, max = 320): string {
  const clean = extract.replace(/\s+/g, " ").replace(/\s*\([^)]*(pronounced|IPA|\/)[^)]*\)/gi, "").trim();
  const sentences = clean.match(/[^.!?]+[.!?]+(?=\s|$)/g) ?? [clean];
  let text = "";
  for (const s of sentences) {
    if (text && (text + s).length > max) break;
    text += s;
  }
  return text.trim();
}

async function summary(title: string): Promise<Summary | null> {
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}?redirect=true`;
  const resp = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`Wikipedia ${resp.status}`);
  return (await resp.json()) as Summary;
}

/** A page about this bird: a standard article that mentions birds or the species. */
function usable(s: Summary | null, scientificName: string): s is Summary {
  if (!s || s.type !== "standard" || !s.extract || !s.content_urls?.desktop?.page) return false;
  const text = `${s.description ?? ""} ${s.extract}`.toLowerCase();
  return /\b(bird|species|parrot|duck|owl|honeyeater|seabird|wader)\b/.test(text) || text.includes(scientificName.toLowerCase());
}

const species = readBundle(region).slice(0, limit);
const done: Record<string, Description> = existsSync(out) && !refresh ? JSON.parse(readFileSync(out, "utf8")) : {};
let added = 0;
const missing: string[] = [];
for (const s of species) {
  if (done[s.ebirdCode]) continue;
  try {
    // Scientific name first (unambiguous), then the common name without "(AU)"-style suffixes.
    const common = s.commonName.replace(/\s*\(.*\)$/, "");
    let page = await summary(s.scientificName.split(/\s+/).slice(0, 2).join(" "));
    if (!usable(page, s.scientificName)) page = await summary(common);
    if (usable(page, s.scientificName)) {
      done[s.ebirdCode] = { text: shorten(page.extract!), url: page.content_urls!.desktop!.page! };
      added++;
    } else {
      missing.push(s.commonName);
    }
  } catch (err) {
    console.warn(`${s.commonName}: ${(err as Error).message}`);
    missing.push(s.commonName);
  }
  await sleep(120);
}
const sorted = Object.fromEntries(Object.entries(done).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(out, `${JSON.stringify(sorted, null, 1)}\n`);
console.log(`${region}: ${added} descriptions added, ${Object.keys(sorted).length} in total; none found for ${missing.length}: ${missing.join(", ")}`);
