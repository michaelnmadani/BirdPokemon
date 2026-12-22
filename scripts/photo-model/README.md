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
$PY taxa.py taxa.csv.gz $GUIDE tid2code.json

# 2. Pick up to 220 observations per species, then their photos (streams ~35 GB, ~1 h)
curl -sS $S3/observations.csv.gz | zcat | $PY sample.py observations tid2code.json obs2code.json
curl -sS $S3/photos.csv.gz | zcat | $PY sample.py photos obs2code.json $GUIDE photos.tsv

# 3. Download them (~100,000 photos, 2.6 GB, ~20 min) and the field guide's own photos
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
```

Both apps read the model from `DownUnderBirdCollector/Resources/ML/` (the web
build copies it), and match labels to species by scientific name.

## Results (November 2026 run)

99,957 photos of 493 species (up to 220 per species); 10% of each species held
back for testing. Scores are for a single centre crop, as the app takes it.

| Test photos | First guess right | Right bird in top 3 | Best guess ≥ 50% → right |
| --- | --- | --- | --- |
| 9,508 held-back iNaturalist photos | 61% | 76% | 89% |
| 495 field-guide photos (never trained on) | 67% | 79% | 88% |
| same, original 965-class model | 7% | 7% | — |

Some field-guide misses are unusual photos rather than model mistakes (a
leucistic magpie, a cygnet, a myna beside a camel). A hidden layer and stronger
label smoothing were tried and didn't beat the plain softmax layer.

## Notes

- **Field-guide photos changed after this run**: about 120 odd guide photos
  (a cygnet for Black Swan, a leucistic magpie, birds in the hand) were later
  replaced with the training photo this model scores highest for the species.
  A later review by eye of all 497 replaced 291 more (distant, dark, cropped,
  watermarked or wrong birds), again from the training photos.
  Those are no longer "never seen" photos, so re-running step 5 on today's guide
  will score higher than the table above; the table is the fair figure.

- **Fair test**: the field guide's photos are left out of training, so step 5's
  "field-guide photos" score is on pictures the model has never seen. It also
  holds back 10% of each species' iNaturalist photos.
- **Licences**: training uses CC0, CC BY, CC BY-SA, CC BY-NC and CC BY-NC-SA
  photos ("no derivatives" ones are skipped). The photos themselves aren't
  shipped, only the trained weights.
- **Species without photos**: a few very rare birds (e.g. Night Parrot) have no
  research-grade photos; the identifier can't suggest those, and people choose
  them from the field guide as usual.
