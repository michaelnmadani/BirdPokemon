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

// Wikipedia's page under the guide's name is about the overseas species, since the
// Australian birds were split from it. Same list as AUSTRALIAN in scripts/photo-model/taxa.py.
const AUSTRALIAN: Record<string, string> = {
  "Himantopus himantopus": "Himantopus leucocephalus", "Ardea intermedia": "Ardea plumifera",
  "Bubulcus ibis": "Eastern cattle egret", "Butorides striata": "Little heron",
  "Tyto alba": "Eastern barn owl", "Anthus novaeseelandiae": "Anthus australis",
  "Cinnyris jugularis": "Cinnyris frenatus", "Todiramphus chloris": "Todiramphus sordidus",
  "Eclectus roratus": "Eclectus polychloros",
};

type Description = { text: string; url: string };
type Page = { title: string; extract?: string; missing?: boolean; pageprops?: { disambiguation?: string } };
type QueryResult = {
  query?: { normalized?: { from: string; to: string }[]; redirects?: { from: string; to: string }[]; pages?: Page[] };
};

/** One line of an extract, with what Wikipedia's plain text leaves behind of a pronunciation removed. */
function tidy(line: string): string {
  return line
    .replace(/\s+/g, " ")
    .replace(/\s*\([^)]*(pronounced|IPA|\/)[^)]*\)/gi, "")
    // The plain text drops the pronunciation itself but not what was around it: "(Pandion haliaetus; )".
    .replace(/\((?:\s*[;,])+\s*/g, "(")
    .replace(/(?:\s*[;,])+\s*\)/g, ")")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\s*\(\)/g, "")
    .trim();
}

/** A full stop that does not end a sentence: inside a number ("7.1 in") or after an initial ("R. dryas", "A. i. hedleyi"). */
const INSIDE = String.raw`[.!?](?!\s|$)|(?<=(?<!\p{L})\p{L})\.(?=\s)`;
const SENTENCE = new RegExp(String.raw`(?:[^.!?]|${INSIDE})+(?:(?<!(?<!\p{L})\p{L})[.!?]+(?=\s)|[.!?]+$)`, "gu");

/**
 * The first sentences of an extract, up to about `max` characters, ending at a full stop.
 * A line break ends a sentence. The plain text puts each item of a bulleted list on a line of
 * its own with no punctuation, so a line that does not end like a sentence is left out, and so is
 * the "It includes three sub-species:" that led up to it.
 */
export function shorten(extract: string, max = 320): string {
  const lines = extract.split(/\s*\n\s*/).map(tidy).filter(Boolean);
  const prose = lines.filter((line) => /[.!?:]["'”’)\]]*$/.test(line));
  const sentences = (prose.length ? prose : lines).flatMap((line) => line.match(SENTENCE) ?? []).map((s) => s.trim());
  if (!sentences.length) return lines.join(" ");
  let text = "";
  for (const s of sentences) {
    if (text && text.length + 1 + s.length > max) break;
    text += (text ? " " : "") + s;
  }
  return text;
}

/** GET with retries: Wikipedia answers 429 when asked too fast. */
async function getJSON(url: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const resp = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
    if (resp.ok) return resp.json();
    if (attempt >= 5 || (resp.status !== 429 && resp.status < 500)) throw new Error(`Wikipedia ${resp.status}`);
    const wait = Number(resp.headers.get("retry-after")) || 2 ** attempt * 2;
    console.warn(`Wikipedia ${resp.status}; waiting ${wait}s`);
    await sleep(wait * 1000);
  }
}

/** Intro text for up to 20 titles in one request: asked-for title -> page (following redirects). */
async function intros(titles: string[]): Promise<Map<string, Page>> {
  const url = new URL("https://en.wikipedia.org/w/api.php");
  for (const [k, v] of Object.entries({
    action: "query", format: "json", formatversion: "2", redirects: "1", prop: "extracts|pageprops", ppprop: "disambiguation",
    exintro: "1", explaintext: "1", exlimit: "20", titles: titles.join("|"),
  })) url.searchParams.set(k, v);
  const data = (await getJSON(url.href)) as QueryResult;
  const step = new Map<string, string>();
  for (const r of [...(data.query?.normalized ?? []), ...(data.query?.redirects ?? [])]) step.set(r.from, r.to);
  const byTitle = new Map((data.query?.pages ?? []).map((p) => [p.title, p]));
  const found = new Map<string, Page>();
  for (const asked of titles) {
    let title = asked;
    for (let hops = 0; step.has(title) && hops < 4; hops++) title = step.get(title)!;
    const page = byTitle.get(title);
    if (page) found.set(asked, page);
  }
  return found;
}

/** A page about this bird: an article (not a list of meanings) that mentions birds or the species. */
function usable(page: Page | undefined, scientificName: string): page is Page {
  if (!page || page.missing || !page.extract || page.pageprops?.disambiguation !== undefined) return false;
  const text = page.extract.toLowerCase();
  return /\b(bird|species|parrot|duck|owl|honeyeater|seabird|wader)\b/.test(text) || text.includes(scientificName.toLowerCase());
}

const binomial = (s: { scientificName: string }) => s.scientificName.split(/\s+/).slice(0, 2).join(" ");
const australian = (s: { scientificName: string }) => AUSTRALIAN[binomial(s)] ?? binomial(s);
const plainName = (s: { commonName: string }) => s.commonName.replace(/\s*\(.*\)$/, "");
const pageURL = (title: string) => `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

// Only when run as the script: the tests import shorten() from this file.
if (process.argv[1]?.endsWith("fetch-descriptions.ts")) {
  const species = readBundle(region).slice(0, limit);
  const done: Record<string, Description> = existsSync(out) && !refresh ? JSON.parse(readFileSync(out, "utf8")) : {};
  let added = 0;
  // Scientific names first (unambiguous), then common names for whatever is left.
  for (const titleOf of [australian, plainName]) {
    const todo = species.filter((s) => !done[s.ebirdCode]);
    for (let i = 0; i < todo.length; i += 20) {
      const batch = todo.slice(i, i + 20);
      try {
        const pages = await intros([...new Set(batch.map(titleOf))]);
        for (const s of batch) {
          const page = pages.get(titleOf(s));
          if (!usable(page, s.scientificName)) continue;
          done[s.ebirdCode] = { text: shorten(page.extract!), url: pageURL(page.title) };
          added++;
        }
      } catch (err) {
        console.warn(`${titleOf(batch[0])}…: ${(err as Error).message}`);
      }
      await sleep(1000);
    }
  }
  const missing = species.filter((s) => !done[s.ebirdCode]).map((s) => s.commonName);
  const sorted = Object.fromEntries(Object.entries(done).sort(([x], [y]) => x.localeCompare(y)));
  writeFileSync(out, `${JSON.stringify(sorted, null, 1)}\n`);
  console.log(`${region}: ${added} descriptions added, ${Object.keys(sorted).length} in total; none found for ${missing.length}: ${missing.join(", ")}`);
}
