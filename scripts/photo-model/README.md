# Australian photo identifier

The app's photo identifier is Google's MobileNet V2 iNaturalist bird model
(Apache-2.0) with its last layer retrained for the field guide's species. The
network already knows what birds look like; only the final layer (1280 → one
score per species) is new, so it trains on a laptop CPU in minutes and the model
stays the same size and speed.

Everything runs on any machine with Python 3.10+ and about 5 GB of disk — no GPU.
All data comes from [iNaturalist's open data](https://github.com/inaturalist/inaturalist-open-data)
on Amazon S3 (research-grade observations, Creative Commons photos).

```sh
python -m venv .venv && .venv/bin/pip install -r requirements.txt
PY=.venv/bin/python; GUIDE=../../DownUnderBirdCollector/Resources/Seeds/taxonomy_AU.json
BASE=mobilenet_v2_1.0_224_inat_bird_quant.tflite   # from github.com/google-coral/test_data
S3=https://inaturalist-open-data.s3.amazonaws.com

# 1. Which iNaturalist taxa are which field-guide species (prints any it can't map)
curl -sSO $S3/taxa.csv.gz
$PY taxa.py taxa.csv.gz $GUIDE tid2code.json photo_tid2code.json

# 2. Pick up to 220 observations per species, then their photos (streams ~35 GB, ~1 h)
curl -sS $S3/observations.csv.gz | zcat | $PY sample.py observations photo_tid2code.json obs2code.json
curl -sS $S3/photos.csv.gz | zcat | $PY sample.py photos obs2code.json $GUIDE photos.tsv

# 3. Download them (~120,000 photos, 3 GB, ~20 min) and the field guide's own photos
$PY download.py photos.tsv img/

# 4. Features from the bird model (~30 min on 4 cores)
$PY features.py $BASE img/ features.npz
$PY features.py $BASE guide_img/ guide_features.npz   # guide_img/<code>/<code>.jpg

# 5. Train and test the new layer -> head.npz, head.json (scores)
$PY train.py features.npz guide_features.npz photos.tsv head.npz

# 6. Put it into the model, check it, and copy it into the app
$PY build_tflite.py $BASE head.npz features.npz $GUIDE BirdPhotoClassifier.tflite BirdPhotoClassifier_labels.txt
$PY check_tflite.py BirdPhotoClassifier.tflite head.npz guide_features.npz
cp BirdPhotoClassifier.tflite BirdPhotoClassifier_labels.txt ../../DownUnderBirdCollector/Resources/ML/

# 7. The look-alikes on each bird's page come from the model: work them out again
$PY facts.py - head.npz features.npz $GUIDE ../../DownUnderBirdCollector/Resources/Seeds/facts_AU.json
```

Then give the website's copy a new folder name (`PHOTO_MODEL_DIR` in
`web/src/js/photoid.js`), so installed copies fetch the new model, and update
the label counts in the two apps' photo ID tests.

Both apps read the model from `DownUnderBirdCollector/Resources/ML/` (the web
build copies it), and match labels to species by scientific name.

## Results (1 January 2027 run)

Retrained when 187 rarer native birds joined the field guide (seabirds, island
birds, rare visitors and hard-to-find inland birds): 147,028 photos of 779
species, 10% of each species held back. Only the added birds' photos were
picked and downloaded (steps 2 to 4 with just their taxa, from the 27 December
2026 data); the other 592 birds kept the photos and features of the run below.
The three birds it doesn't know are the same: Buff-breasted Buttonquail, Night
Parrot and White-throated Grasswren.

| Held-back iNaturalist photos | First guess right | Right bird in top 3 |
| --- | --- | --- |
| The 187 added birds (2,845 photos) | 47% | 66% |
| The other 592 birds (11,474 photos) | 57% (58% before) | 72% (74% before) |
| All, best guess ≥ 50% (40% of photos) → right | 90% | |

The added birds are harder: many are look-alike petrels, prions and waders, and
54 have under 100 training photos (32 under 50; the fewest are 4 for the
Chestnut-backed Buttonquail, 5 for the Kimberley Honeyeater and 6 for the Black
Grasswren), where half of all birds have the full 220. On the other birds'
held-back photos the first guess was one of the added birds 692 times in 11,474
(6%), going by the photo alone. The field guide's own photos: 83% first guess,
94% in the top three (779 photos; see the note on them below).

Against the model it replaced, on the same 2,013 photos of 326 species as in
the run below (none is of an added bird, and none was trained on):

| | Earlier model (592 birds) | This model (779 birds) |
| --- | --- | --- |
| Photo alone: first guess right / in top 3 | 59.3% / 73.9% | 57.7% / 72.9% |
| With place and week: first guess right / in top 3 | 67.4% / 82.0% | 67.0% / 81.0% |
| With place and week: sure (≥ 50%) but wrong | 7.5% | 6.9% |

With place and week the first guess became right on 26 photos and wrong on 34,
and named an added bird on 16. So 187 more birds to choose between cost the
others about half a point, once the place model knows how unlikely most of them
are. That needed the 36 added birds BirdNET has to be in its list
(`scripts/birdnet/australian-birds.txt`): before they were, a bird without a
place chance counted as an even bet, the first guess was right on 66.4% and
named an added bird on 43 photos. The 27 added birds BirdNET doesn't have still
count as an even bet.

## Earlier results (28 December 2026 run)

Retrained when 41 birds joined the field guide: 117,759 photos of 592 species
(up to 220 per species, 27 December 2026 data), 10% of each species held back.
The three birds it doesn't know have no usable photos: Buff-breasted
Buttonquail, Night Parrot and White-throated Grasswren.

| Held-back iNaturalist photos | First guess right | Right bird in top 3 |
| --- | --- | --- |
| The 41 added birds (729 photos) | 62% | 77% |
| The other 551 birds (10,745 photos) | 58% | 74% |
| All, best guess ≥ 50% (47% of photos) → right | 88% | |

On the other birds' held-back photos the first guess was one of the added birds
281 times in 10,745 (2.6%). The field guide's own photos: 90% first guess, 99.5%
in the top three (592 photos; see the note on them below).

Against the model it replaced, on the 2,013 photos of 326 species in "Place and
time of year" below. They were posted after the earlier model's training photos
were downloaded and were taken out of this one's (63 of them had been picked).
None is of an added bird:

| | Earlier model (551 birds) | This model (592 birds) |
| --- | --- | --- |
| Photo alone: first guess right / in top 3 | 59.0% / 73.6% | 59.3% / 73.9% |
| With place and week: first guess right / in top 3 | 67.2% / 81.1% | 67.4% / 82.0% |
| With place and week: sure (≥ 50%) but wrong | 8.2% | 7.5% |

With place and week the first guess became right on 90 photos and wrong on 85,
and named an added bird on 6. So the 41 extra birds to choose between cost the
others nothing that this test can see. Other photos by the same observers may be
in the training set, which could flatter this model a little.

The added birds have nearly as many usable photos as the rest (half have 205 or
more, where half the others have 215 or more; nine have under 150, the fewest
83 for the Western Bristlebird). Their held-back photos come from the same
people and places as their training photos, so expect less in the field.

## Earlier results (early December 2026 run)

110,067 photos of 551 species (up to 220 per species, 27 November 2026 data);
10% of each species held back for testing. Scores are for a single centre crop,
as the app takes it.

| Test photos | First guess right | Right bird in top 3 | Best guess ≥ 50% → right |
| --- | --- | --- | --- |
| 10,727 held-back iNaturalist photos | 60% | 75% | 89% |
| 551 field-guide photos (not trained on, but see below) | 91% | 99% | 97% |

This replaced the November model, which knew 493 species. Both were run on 2,718
photos of 518 species posted in Australia from 29 November 2026, which neither had
seen (up to 6 per species, each from a different person):

| | November model | This model |
| --- | --- | --- |
| All birds: first guess right / in top 3 | 52% / 67% | 58% / 74% |
| Birds the November model knew (2,404 photos) | 59% / 75% | 58% / 75% |
| Birds it didn't (314 photos) | 0% | 61% / 72% |

The birds it already knew lost about one point on the first guess, as there are
58 more birds to choose between. On 750 more such photos, 30 each of the 25 birds
seen most, the two were level: 65.5% for November's and 65.6% for this one.

Later in December nine birds were retrained on photos of the birds that live in
Australia: iNaturalist has split them from the overseas species whose name the
field guide uses (`AUSTRALIAN` in `taxa.py`), and the photos above were nearly all
overseas ones. Eight now use only photos taken in Australia; the Eclectus Parrot
has few, so it keeps some overseas ones. Tested on photos taken in Australia by
people whose photos weren't used:

| | Before | After |
| --- | --- | --- |
| The nine birds (340 photos): first guess right / in top 3 | 48% / 71% | 70% / 83% |
| The nine birds: sure (≥ 50%) but wrong | 15% | 6% |
| All the others (the 2,718 photos above): first guess right / in top 3 | 58% / 74% | 59% / 74% |

A hidden layer and stronger label smoothing were tried in November and didn't
beat the plain softmax layer.

## Notes

- **Field-guide photos are easy ones**: they were picked by eye as clear
  pictures, and about 120 of them by how well the November model scored them. So
  that row flatters the model; go by the other figures.

- **Fair test**: the field guide's photos are left out of training, as are 10% of
  each species' iNaturalist photos. To compare a new model with the one in the
  app, use photos posted after both were trained: this model has seen some of the
  November one's test photos, and the other way round.
- **Licences**: training uses CC0, CC BY, CC BY-SA, CC BY-NC and CC BY-NC-SA
  photos ("no derivatives" ones are skipped). The photos themselves aren't
  shipped, only the trained weights.
- **Species without photos**: a few very rare birds (e.g. Night Parrot) have no
  research-grade photos; the identifier can't suggest those, and people choose
  them from the field guide as usual.
- **Birds added since**: after birds join the field guide the model can't
  suggest them until the steps above are run again.

## Field guide data from the same download

`rarity.py`, `whenwhere.py` and `facts.py` (see the top of each) make
`rarity_AU.json` and `facts_AU.json` from the open-data files. Two things they
can't do are done by hand or by `sparse.py`:

- **Birds with too few sightings for a "when and where"** (`facts.py` needs 60):
  `sparse.py` asks the iNaturalist API for each one's sightings per zone and
  gives it a place from 15. Run it after `facts.py`.
- **Birds almost never recorded** have no count to rank by. Four checked by hand
  are listed in `rarity.py` as very rare.

The 41 birds added on 28 December 2026, and the 187 added on 1 January 2027,
were fitted in without a new download:
each took its place in `rarity_AU.json` from its research-grade count in
Australia from the iNaturalist API, with the tier of the birds it landed
between, so nobody else's tier moved; `sparse.py` gave them their zones, and
the API's month histogram their calendar where they have 300 sightings.
Their look-alikes came with the retrained model (`facts.py -`). A full run of
`rarity.py` and `facts.py` replaces all of this.

## Place and time of year

Both apps multiply each bird's share by its chance of being where the photo was
taken in that week of the year, from the place model that comes with BirdNET
(`PLACE` in `web/src/js/photoid-core.js`, `PhotoIDCore.swift`). Measured in
December 2026 on 2,013 research-grade iNaturalist photos of 326 species posted
after this model's training photos were downloaded, at most four per observer:

| | First suggestion right | In the top three | Best guess at 50% or more | …and right |
|---|---|---|---|---|
| Photo alone | 59.0% | 73.6% | 51% of photos | 87.5% |
| With place and week | 67.2% | 81.1% | 66% of photos | 87.6% |

The first suggestion became right on 188 photos and wrong on 24. A stronger
weighting (the chance squared) found no more birds and was more often wrongly
sure; the field guide's own zones and months gave a third of the gain. Nearly all
the test photos were taken in November and December, so the part the week plays
is not measured here.
