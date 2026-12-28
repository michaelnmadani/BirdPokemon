import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeColor, normalizeSpecies, bucketSize, newToGuide, realEbirdCode } from "./bundle.ts";
import { cleanAttribution, photoCreditFor, photoSize } from "./inat.ts";
import { parseCsv } from "./csv.ts";
import { licenceFromUrl } from "../fetch-calls.ts";
import { shorten } from "../fetch-descriptions.ts";

test("birds already in the guide are recognised by eBird's own code", () => {
  const bird = (speciesCode: string) => ({ speciesCode });
  // eBird's "litwat2" is in the guide as "litwat1"; "litwat1" is a different bird there.
  const { fresh, blocked } = newToGuide([bird("litwat2"), bird("comnod1"), bird("litwat1")], new Set(["litwat1"]), { litwat2: "litwat1" });
  assert.deepEqual(fresh.map((b) => b.speciesCode), ["comnod1"]);
  assert.deepEqual(blocked.map((b) => b.speciesCode), ["litwat1"]);
  assert.equal(realEbirdCode({ ebirdURL: "https://ebird.org/species/litwat2" }), "litwat2");
});

test("colour aliases fold onto the app palette", () => {
  assert.equal(normalizeColor("Rufous"), "orange");
  assert.equal(normalizeColor("grey"), "gray");
  assert.equal(normalizeColor("streaked"), null);
  assert.equal(normalizeColor("blue"), "blue");
});

test("normalizeSpecies dedupes colours and fixes unknown sizes", () => {
  const { species, warnings } = normalizeSpecies({
    ebirdCode: "x1", commonName: "X", scientificName: "X x", order: "O", family: "F",
    sizeCategory: "giant", primaryColors: ["buff", "brown", "streaked"], regionCodes: ["AU"],
  });
  assert.deepEqual(species.primaryColors, ["brown"]);
  assert.equal(species.sizeCategory, "medium");
  assert.equal(species.ebirdURL, "https://ebird.org/species/x1");
  assert.ok(warnings.some((w) => w.includes("streaked")));
});

test("size buckets match the iOS SizeCategory boundaries", () => {
  assert.equal(bucketSize(9.9), "tiny");
  assert.equal(bucketSize(10), "small");
  assert.equal(bucketSize(35), "large");
  assert.equal(bucketSize(60), "huge");
  assert.equal(bucketSize(null), null);
});

test("iNat attribution is reduced to the photographer credit", () => {
  assert.equal(cleanAttribution("(c) Jane Doe, some rights reserved (CC BY-NC)"), "© Jane Doe");
  assert.equal(cleanAttribution("Jane Doe, no rights reserved (CC0)"), "Jane Doe");
  assert.equal(cleanAttribution(null), null);
  assert.equal(photoSize("https://x/photos/1/square.jpg", "medium"), "https://x/photos/1/medium.jpg");
});

test("CSV parser handles quotes and commas", () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","he said ""hi"""\r\n1,2\n'), [["a", "b"], ["x, y", 'he said "hi"'], ["1", "2"]]);
});

test("xeno-canto licence URLs map to licence codes", () => {
  assert.equal(licenceFromUrl("//creativecommons.org/licenses/by-nc-sa/4.0/"), "cc-by-nc-sa");
  assert.equal(licenceFromUrl("https://creativecommons.org/licenses/by/4.0/"), "cc-by");
  assert.equal(licenceFromUrl("//creativecommons.org/publicdomain/zero/1.0/"), "cc0");
});

test("CC0 photos are credited to their observer", () => {
  const cc0 = { id: 1, url: "x", license_code: "cc0", attribution: "no rights reserved" };
  assert.equal(photoCreditFor(cc0, { login: "birdo", name: "Jo Bird" }), "Jo Bird");
  assert.equal(photoCreditFor(cc0, { login: "birdo", name: "" }), "birdo");
  assert.equal(photoCreditFor({ ...cc0, attribution: "(c) Jane Doe, some rights reserved (CC BY)" }, { login: "x" }), "© Jane Doe");
  assert.equal(photoCreditFor(cc0, null), null);
});

test("descriptions are the first whole sentences of the Wikipedia intro", () => {
  const first = "The emu (Dromaius novaehollandiae) is a species of flightless bird endemic to Australia.";
  const second = "It is the tallest native bird.";
  assert.equal(shorten(`${first}  ${second}`), `${first} ${second}`);
  assert.equal(shorten(`${first} ${second}`, 100), first);
  assert.equal(shorten(`${first} ${second} It ranges over most of the`), `${first} ${second}`);
  assert.equal(shorten("The emu (/ˈiːmjuː/; pronounced EE-myoo) is a bird."), "The emu is a bird.");
});

test("a full stop inside a number or after an initial does not end a sentence", () => {
  const woodswallow = "The black-faced woodswallow (Artamus cinereus) is a woodswallow. It is 18–19 cm (7.1–7.5 in) long.";
  assert.equal(shorten(woodswallow), woodswallow);
  assert.equal(shorten(woodswallow, 70), "The black-faced woodswallow (Artamus cinereus) is a woodswallow.");
  const fantail = "The Arafura fantail (Rhipidura dryas) is a bird. It is the sister taxon of the rufous fantail (R. rufifrons).";
  assert.equal(shorten(fantail, 90), "The Arafura fantail (Rhipidura dryas) is a bird.");
  const egret = "It was a subspecies of the intermediate egret (A. (i.) intermedia) and A. i. plumifera. It is white.";
  assert.equal(shorten(egret), egret);
  assert.equal(shorten(egret, 90), "It was a subspecies of the intermediate egret (A. (i.) intermedia) and A. i. plumifera.");
});

test("what a removed pronunciation leaves in the brackets is tidied away", () => {
  assert.equal(
    shorten("The osprey (Pandion haliaetus; ), historically known as sea hawk, is a bird of prey."),
    "The osprey (Pandion haliaetus), historically known as sea hawk, is a bird of prey.",
  );
  assert.equal(shorten("The kea (Nestor notabilis, ) is a parrot."), "The kea (Nestor notabilis) is a parrot.");
  assert.equal(shorten("The kea ( ; Nestor notabilis) is a parrot."), "The kea (Nestor notabilis) is a parrot.");
  assert.equal(shorten("The kea ( Nestor notabilis ) is a parrot."), "The kea (Nestor notabilis) is a parrot.");
  assert.equal(shorten("The galah (), or ( ; ) pink cockatoo ( ), is a parrot."), "The galah, or pink cockatoo, is a parrot.");
  // Brackets with something in them are left alone.
  assert.equal(shorten("It is 60 cm (24 in) long; its wings (broad, dark) span 180 cm (71 in)."), "It is 60 cm (24 in) long; its wings (broad, dark) span 180 cm (71 in).");
});

test("a bulleted list in the intro is left out of the description", () => {
  const extract = [
    "The slender-billed thornbill (Acanthiza iredalei) is a small bird native to Australia. It includes three sub-species:",
    "",
    "A. i. hedleyi",
    "A. i. iredalei",
    "A. i. rosinae",
    "This thornbill can be found in shrublands and salt marshes.  It eats mostly insects and spiders.",
  ].join("\n");
  assert.equal(
    shorten(extract),
    "The slender-billed thornbill (Acanthiza iredalei) is a small bird native to Australia. This thornbill can be found in shrublands and salt marshes. It eats mostly insects and spiders.",
  );
  // A line break ends a sentence, so the next paragraph is not run into this one.
  assert.equal(shorten("The emu is a bird.\nIt cannot fly.", 20), "The emu is a bird.");
  // With nothing that ends like a sentence, the text is kept as it is.
  assert.equal(shorten("Emu\nA large bird"), "Emu A large bird");
});
