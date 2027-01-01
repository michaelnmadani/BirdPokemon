# Sound identification

`fetch-model.sh` fetches [BirdNET+ V3.0](https://doi.org/10.5281/zenodo.24362980)
(Apache-2.0): the sound model, and its place model
([V4.0](https://github.com/birdnet-team/geomodel)), which gives each bird's
chance of being at a latitude and longitude in a given week.
`fetch-tflite-ios.sh` fetches the runtime the iPhone app uses.

BirdNET knows 11,725 sounds from all over the world. `slim-model.py` keeps the
1,166 birds in `australian-birds.txt`: every field-guide bird BirdNET has, and
any other it expects in Australia, on its islands or just offshore
(`choose-birds.py` makes the list). Their scores are exactly the same as in the
full model, and it matters for phones:

| In the browser | BirdNET 2.4 | 3.0, as released | 3.0, as used here |
|---|---|---|---|
| Download | 67 MB | 90 MB | 61 MB |
| Memory | 272 MB | 862 MB | 262 MB |
| Time per 3-second window, on the test computer | 0.1 s | 0.3 s | 0.4 s |

Weights stored as 8-bit numbers would be smaller still, but found only 31 of 116
birds that the full model did.

> Lasseck, M., Eibl, M., Klinck, H., & Kahl, S. (2026). BirdNET+ V3.0 model
> files (Version 3.0.1). Zenodo. https://doi.org/10.5281/zenodo.24362980

## How the scores are worked out

The same code is in `web/src/js/soundid-core.js` and
`DownUnderBirdCollector/Models/SoundIDCore.swift`; keep them in step.

1. A 3-second window every 1.5 s, so a call cut in half by one window is whole
   in the next. Windows of pure digital silence are skipped: BirdNET guesses at
   a few birds in them.
2. For each bird, the best window counts for 75% and the second best for 25%
   (as logits), plus 0.5. A repeated call moves up, a one-off down.
3. A bird with less than a 10% chance of being here this week is marked down by
   `0.5 * ln(chance / 0.1)`. Likely birds are not marked up. Without a location
   this step is skipped. The location never leaves the device.
4. A bird is listed as *heard* at 25% or more, and only once it has been heard
   twice, in windows that don't overlap. One hearing, however clear, stays
   under *possibly heard* (which starts at 10%): a single window is where one
   bird, or a noise, gets mistaken for another.

## How well it does

Measured in December 2026, when the list had 1,130 birds (36 rare visitors
joined it in January 2027 and the figures weren't measured again), on 886
recordings of 186 Australian field-guide species from [iNatSounds 2024](https://github.com/visipedia/inat_sounds) (first
18 seconds of each; every species counts equally). Settings were picked on half
the species and checked on the other half. Only the birds both versions know
are counted.

| | BirdNET 2.4 | BirdNET 3.0 | 2.4, unseen half | 3.0, unseen half |
|---|---|---|---|---|
| Labelled bird listed as heard | 63.1% | 81.2% | 62.4% | 80.7% |
| Labelled bird ranked first | 62.7% | 68.4% | 63.0% | 67.9% |
| Other birds listed, per recording | 0.41 | 1.29 | 0.41 | 1.20 |
| Birds not found there in that season, per 100 recordings | 2.8 | 1.4 | 3.1 | 2.1 |

Read these with care:

- **The two-hearings rule in step 4 came later** (January 2027) and these
  figures were not measured again. With it, fewer birds are listed as heard,
  right and wrong ones alike: on a recording this short, a bird that calls
  once is only possibly heard.

- **BirdNET 3.0 was partly trained on iNaturalist recordings**, probably
  including some of these. So the comparison was repeated on 568 iNaturalist
  recordings of 198 species, all made and uploaded in Australia after 3.0 came
  out on 12 January 2026. The gain held for hearing the bird, but not much of
  it for ranking it first:

  | | BirdNET 2.4 | BirdNET 3.0 |
  |---|---|---|
  | Labelled bird listed as heard | 62.2% | 81.0% |
  | Labelled bird ranked first | 63.9% | 65.2% |
  | Other birds listed, per recording | 0.44 | 1.49 |
  | Birds not found there in that season, per 100 recordings | 2.5 | 1.6 |

- **The other birds seem to be mostly real ones in the background**, which
  nobody labelled. With place left out of the scores, only 1% to 8% of the ones
  3.0 lists aren't found at that place, against 7% to 23% for 2.4. Random
  guesses would give 50%. The most common are Rainbow Lorikeet, Australian Magpie and
  Grey Fantail. But this can't show how many are mix-ups between local birds.

Tried and left out:

- **A better resampler** (windowed sinc) for going from the microphone's 48 kHz
  to 32 kHz. On 228 recordings it gained two birds and lost two.
- **A rumble/wind filter** (high-pass at 120 Hz and 250 Hz), with 2.4. It never
  helped, on clean recordings or with loud wind mixed in.
- **Marking likely birds up**, with 2.4. It mostly listed more birds.

739 of the 782 Australian field-guide species are in BirdNET 3.0. The other 43
can't be identified by sound: Australian Bustard, Australian Painted-snipe,
Black Falcon, Black-breasted Buzzard, Black-faced Cormorant, Black-necked Stork,
Blue-billed Duck, Buff-breasted Buttonquail, Inland Dotterel, Lesser
Frigatebird, Night Parrot, Partridge Pigeon, Spotted Harrier, White-quilled
Rock-Pigeon, White-throated Grasswren and Yellow-billed Spoonbill; and, of the
rarer birds added in January 2027, Red Goshawk, White-faced Storm-Petrel,
Red-chested Buttonquail, Providence Petrel, Grey Noddy, Yellow-rumped Munia,
Black-banded Fruit-Dove, White-headed Petrel, Great-winged Petrel, Grey-headed
Albatross, Princess Parrot, White-bellied Storm-Petrel, Gould's Petrel, Buller's
Shearwater, Southern Fulmar, Blue Petrel, Soft-plumaged Petrel, White-necked
Petrel, Grey-backed Storm-Petrel, Sooty Albatross, Moseley's Rockhopper Penguin,
Grey Petrel, Salvin's Prion, Collared Imperial-Pigeon, Barau's Petrel,
Pale-headed Munia and New Caledonian Storm-Petrel.
