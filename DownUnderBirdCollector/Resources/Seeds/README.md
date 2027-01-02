# Bundled species data

`taxonomy_<REGION>.json` is the single source of truth for species. The iOS
app bundles it, the web app copies it at build time, and
`scripts/seed-ebird/seed.ts` can mirror it into Firestore.

`taxonomy_AU.json` holds 782 Australian species with hand-tagged colours,
size categories and, for most, an iNaturalist photo.

Each record:

| Field | Notes |
| --- | --- |
| `ebirdCode` | the bird's permanent id, e.g. `laukoo1`: sightings are saved under it, so never change or reuse one. New birds get their eBird species code (one exception: the Slaty-backed Thornbill is `slabth1`, as its eBird code `slbtho1` was already the Slender-billed Thornbill's id here). Most older codes aren't eBird's, and some are eBird's code for another bird, so go through `ebird_<REGION>.json` |
| `commonName`, `scientificName` | eBird English and scientific names |
| `order`, `family`, `familyCommonName` | eBird taxonomy |
| `sizeCategory` | `tiny` `small` `medium` `large` `huge` |
| `primaryColors` | from `red orange yellow green blue brown black white gray pink purple` |
| `regionCodes` | e.g. `["AU"]` |
| `thumbnailURL`, `thumbnailAttribution`, `thumbnailLicense` | iNaturalist photo, credit and CC licence |
| `wikipediaURL`, `ebirdURL` | links; `ebirdURL` has the bird's real eBird code |

`ebird_<REGION>.json` maps eBird's own species codes to `ebirdCode`, and
`inat_<REGION>.json` does the same for iNaturalist taxon ids. Nearby uses them to
match what other people reported to the field guide. A bird that has been split
can have several: the Barn Owl has eBird's Eastern Barn Owl (`eabowl1`, the one
that lives here) and Western Barn Owl (`webowl1`).

## Removing a bird

If two entries turn out to be the same bird, remove one from
`taxonomy_<REGION>.json` and add it to `merged_<REGION>.json`:

```json
{ "<removed code>": { "code": "<kept code>", "commonName": "…", "scientificName": "…" } }
```

Both apps then move sightings saved under the removed code to the kept bird:
when they open, when they sync and when a backup is restored. Keep entries
there for good, as an old backup or a phone that has been off for months may
still use the old code. Move the sightings already in Supabase with a migration
too, like `supabase/migrations/20261224000000_bird_merge_duplicate_species.sql`.

## Editing

Edit by hand or with the scripts in `scripts/seed-ebird` (see its README),
then validate:

```sh
cd scripts/seed-ebird
npm run validate -- --region AU          # CI runs this too
npm run validate -- --region AU --fix    # folds e.g. "rufous" → orange
```
