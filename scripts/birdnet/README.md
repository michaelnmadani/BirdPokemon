# Sound identification

`fetch-model.sh` fetches BirdNET V2.4 (CC BY-NC-SA 4.0): the sound model, its
labels, and BirdNET's place model, which gives each bird's chance of being at a
latitude and longitude in a given week. `fetch-tflite-ios.sh` fetches the
runtime the iPhone app uses.

## How the scores are worked out

The same code is in `web/src/js/soundid-core.js` and
`DownUnderBirdCollector/Models/SoundIDCore.swift`; keep them in step.

1. A 3-second window every 1.5 s, so a call cut in half by one window is whole
   in the next.
2. For each bird, the best window counts for 75% and the second best for 25%
   (on BirdNET's logit scale), plus 0.5. A repeated call moves up, a one-off down.
3. A bird with less than a 3% chance of being here this week is marked down by
   `0.5 * ln(chance / 0.03)`, at most 6. Likely birds are not marked up. Without a
   location this step is skipped. The location never leaves the device.

## How well it does

Measured in December 2026 on 886 recordings of 186 Australian field-guide
species from [iNatSounds 2024](https://github.com/visipedia/inat_sounds) (first
18 seconds of each; every species counts equally). Settings were picked on half
the species and checked on the other half.

| | Before | Now | Before, unseen half | Now, unseen half |
|---|---|---|---|---|
| Labelled bird listed as heard | 58.4% | 63.1% | 57.4% | 62.4% |
| Labelled bird ranked first | 62.6% | 62.7% | 61.6% | 63.0% |
| Other birds listed, per recording | 0.33 | 0.41 | 0.32 | 0.41 |
| Birds not found there in that season, per 100 recordings | 5.6 | 1.9 | 6.4 | 2.4 |

Most of the gain in "listed as heard" comes from listing a little more readily:
with the threshold set so both list equally many other birds, the gain is about
1 point. Some of those other birds are really in the recording, but only one is
labelled. "Ranked first" also counts birds under the 25% needed for "heard".

Tried and left out:

- **A rumble/wind filter** (high-pass at 120 Hz and 250 Hz). It never helped, on
  clean recordings or with loud wind mixed in: 41.7% heard in wind without it,
  40.6% with the 120 Hz filter (270 recordings).
- **Hiding birds below a fixed chance** (1% or 3%). It lost birds that were there.
- **Marking likely birds up.** It mostly listed more birds.

366 of the 500 Australian field-guide species are in BirdNET. The rest
(Wedge-tailed Eagle, Emu and Nankeen Kestrel among them) can't be identified by sound.
