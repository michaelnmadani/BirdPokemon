# Down Under Bird Collector

An iPhone app that turns birdwatching into a collection game. Photograph a
bird, identify it, and it joins your collection with the date and place you
saw it. Fill the album one species at a time — 782 Australian birds to find.

- **Collection** — every species as a card; the ones you haven't found yet
  show in greyscale until you photograph them. Choose small, medium or large
  pictures, and group the album by bird group, family, size or colour.
- **Field Guide** — search and filter all 782 species by size, colour and
  family, or browse by group (flightless birds, parrots & cockatoos, birds of
  prey, …) and by genus (rosellas, kookaburras, fairywrens, …). Photos are
  credited to their iNaturalist photographers. **Hear its call** plays a
  recording of each bird (from xeno-canto or iNaturalist, credited).
- **Capture** — camera with telephoto zoom, a photo from your library, or
  no photo at all for birds you only saw or heard. Choose or confirm the
  species and save. Location comes from GPS or from the photo itself.
  Photo suggestions favour the birds found at that place and time of year.
  Choose several photos at once to import them together: each gets its own
  date, place and suggested bird, and the list is checked before it is saved.
- **Identify by sound** — listen through the microphone, or analyse a
  recording, and BirdNET names the birds calling. It runs on the device, so
  audio never leaves it. A bird counts as heard once it has been heard
  twice; until then it is only possibly heard. Tap a bird to log the
  sighting, or log every bird heard at once (the possibly heard ones are
  left out). It
  listens through the phone's own microphone unless you pick a connected
  headset or other microphone, and each bird heard has a button to play its
  call, so you can check the match by ear (listening pauses meanwhile).
- **Nearby** — every bird spotted within 5 km of where you are: your own
  sightings, plus what other people reported in the last 30 days. On the web
  that comes from iNaturalist with no key needed (and from eBird too if you
  add a free eBird API key in Settings); the iPhone app uses eBird with a
  key. Filter to the ones you haven't collected.
- **Sightings & Map** — your log, with every sighting pinned on a map.
- **Accounts and sync (web)** — the web app needs a sign-in; people are added
  by an admin (no sign-up). Sighting details and a smaller copy of each photo sync to a
  Supabase project and follow each person between devices (the photo copies
  can be switched off in Settings). See [`supabase/README.md`](supabase/README.md) for the setup and how
  to add people.

Everything works offline. On iPhone it all stays on the phone, with no account.

There's also a **web version** in [`web/`](web/) for trying the app on any
phone or computer before the iOS build is on your device.

**Install on your iPhone without the App Store:** download the `.ipa` from
this repo's Releases and sideload it with your own Apple ID — see
[SIDELOADING.md](SIDELOADING.md).

## Quick start

### iOS app (needs a Mac with Xcode 16.3 or later)

```sh
brew install xcodegen
scripts/birdnet/fetch-model.sh        # BirdNET sound-ID models (not in git)
scripts/birdnet/fetch-tflite-ios.sh   # TensorFlow Lite runtime it runs on
xcodegen generate
open DownUnderBirdCollector.xcodeproj
```

Pick an iPhone simulator and press ⌘R. To run on your own iPhone, copy
`Secrets.example.xcconfig` to `Secrets.xcconfig`, put in your Apple team ID,
regenerate, and select your phone. Shipping to TestFlight / the App Store is
covered step by step in **[DEPLOYMENT.md](DEPLOYMENT.md)**.

### Web version (any computer with Node 20+)

```sh
cd web
npm install
npm start          # → http://localhost:5173
```

Open it, browse, and "capture" birds with any photo. After the first load it
works with no connection at all. See [`web/README.md`](web/README.md) for
testing on a phone.

## Project layout

| Path | What's there |
| --- | --- |
| `DownUnderBirdCollector/` | SwiftUI app (iOS 17+) |
| `DownUnderBirdCollector/Resources/Seeds/` | Bundled species data — the single source of truth for both apps |
| `DownUnderBirdCollectorTests/` | Unit tests (catalog decoding, storage, image processing, filters) |
| `web/` | Offline web app (no framework, no runtime dependencies) |
| `scripts/seed-ebird/` | Node scripts that maintain the species data |
| `scripts/train-model/` | Create ML script to train the bird-identification model |
| `scripts/birdnet/` | Fetch the BirdNET sound-ID model (`models/birdnet/`) and the iOS TensorFlow Lite runtime (`Vendor/`) — neither is in git |
| `project.yml`, `Config/` | XcodeGen project definition and build settings |
| `.github/workflows/` | CI for iOS and web, sideload `.ipa` builds, TestFlight upload, photo and call fetching |

## How it fits together

- **Bird groups**: curated groups live in `Seeds/groups.json` (matched by
  order, family or species code); genus groups are generated from any genus
  with two or more species, named from their members' common names.
- **Species data**: `taxonomy_AU.json` ships inside the app. It's loaded at
  launch and decoded leniently, so one odd record can never empty the catalog.
- **Sightings**: saved on the device (Application Support: a JSON index and
  two JPEGs per sighting, included in iPhone backups). "Collected" is worked
  out from your sightings, so deleting your only sighting of a species
  un-collects it.
- **Photo identification**: after you take or pick a photo, Google's MobileNet
  V2 iNaturalist bird model (Apache-2.0, 3.1 MB, in `Resources/ML/`) with its
  last layer retrained for **779 of the 782 Australian species** suggests up to
  three. On 2,013 recent iNaturalist photos kept out of its training, its first
  guess was right 58% of the time and the right bird was in its top three 73% of
  the time (67% and 81% once the place and week are weighed in). It says "not
  sure" below 50%, and
  you always confirm. [`scripts/photo-model/`](scripts/photo-model/README.md)
  retrains it on a laptop CPU. A region-specific Core ML model trained with
  [`scripts/train-model/`](scripts/train-model/README.md) takes over in the
  iPhone app if one is bundled.
- **Bird calls**: `scripts/seed-ebird/fetch-calls.ts` (or the *Fetch bird
  calls* workflow) picks one recording per species — xeno-canto first (set a
  free `XENO_CANTO_API_KEY` secret), else iNaturalist — and stores the link
  and credit in `taxonomy_AU.json`. Calls stream when played; they're not
  bundled.
- **Sound ID**: BirdNET+ V3.0 (3-second windows at 32 kHz), cut down to the
  1,166 birds found in Australia. `scripts/birdnet/fetch-model.sh` makes it from
  the BirdNET team's own releases, checked by SHA-256; CI does this automatically. BirdNET labels
  are matched to field-guide species by common, then scientific, name — 739
  of the 782 Australian species. How well it does is in
  [`scripts/birdnet/README.md`](scripts/birdnet/README.md). The web app runs it with
  LiteRT.js (WASM) and downloads the 61 MB of models on first use; iOS runs it with TensorFlow
  Lite and bundles it.
- **Accounts and sync**: signing in keeps sightings in step between devices
  through Supabase, without photos. It's optional on iPhone and needed on the
  web. See [`supabase/README.md`](supabase/README.md).
- **App Store**: what's ready, what's left and the licence questions are in
  [`DEPLOYMENT.md`](DEPLOYMENT.md#before-submitting-to-the-app-store).
- **Android app**: a thin shell that opens the website full-screen. How it
  is built, signed and put on Google Play is in [`ANDROID.md`](ANDROID.md).

## Tests

| What | Command | Runs in CI |
| --- | --- | --- |
| iOS unit tests | ⌘U in Xcode | `iOS` workflow (also an unsigned Release device build) |
| Species data | `cd scripts/seed-ebird && npm run validate && npm test` | `iOS` workflow |
| Web unit + end-to-end | `cd web && npm test && npm run e2e` | `Web` workflow |

## Data and licences

Non-commercial use. Species names and taxonomy from eBird (Cornell Lab of
Ornithology). Species photos from iNaturalist contributors under Creative
Commons licences, credited in the app. AVONET morphology (CC BY 4.0) for size
estimates. Map tiles © OpenStreetMap contributors (web version). Bird calls
from xeno-canto and iNaturalist recordists under their Creative Commons
licences, credited with each recording. Sound identification by
[BirdNET](https://birdnet.cornell.edu) V3.0 (the BirdNET Team,
Cornell Lab of Ornithology & Chemnitz University of Technology), Apache-2.0.
Most of the photos and calls are for non-commercial use only, so the app must
stay non-commercial (free, no ads or in-app purchases) while it includes them.
Runtime: LiteRT.js / TensorFlow Lite (Apache 2.0).
