# Getting Down Under Bird Collector onto iPhones

> **Just want it on your own iPhone, no developer account?** Sideload it —
> see [SIDELOADING.md](SIDELOADING.md). The rest of this page is for
> TestFlight and the App Store.

There are two ways to build and ship the app. **Path A** uses Xcode on a Mac
and is the most direct. **Path B** uses the GitHub Actions workflow in this
repo, so you can ship to TestFlight without owning a Mac.

Both need:

- An **Apple Developer Program** membership (US$99 / A$149 a year) —
  <https://developer.apple.com/programs/>
- A **bundle ID** you own, e.g. `com.yourname.downunderbirdcollector`.
  The placeholder `com.downunderbirdcollector.app` in `Config/App.xcconfig`
  is only for local builds.

---

## Path A — Xcode on a Mac

1. Install Xcode 26 or later from the App Store, then `brew install xcodegen`.
2. Configure signing:
   ```sh
   cp Secrets.example.xcconfig Secrets.xcconfig
   ```
   Set `DEVELOPMENT_TEAM` (Xcode → Settings → Accounts, or
   developer.apple.com → Membership) and `APP_BUNDLE_ID`.
3. `xcodegen generate && open DownUnderBirdCollector.xcodeproj`
4. **Run on your iPhone**: plug it in, choose it as the run destination, ⌘R.
   The first time, enable *Settings → Privacy & Security → Developer Mode*
   on the phone and trust the developer certificate when asked.
5. **TestFlight**: in App Store Connect create the app (*Apps → + → New
   App*, pick your bundle ID). In Xcode choose *Any iOS Device*, then
   *Product → Archive → Distribute App → App Store Connect → Upload*.
   The build appears in TestFlight after processing (10–30 minutes).

## Path B — GitHub Actions (no Mac needed)

The **TestFlight** workflow (`.github/workflows/testflight.yml`) archives,
signs and uploads the app using an App Store Connect API key.

### One-time setup

1. **Register the bundle ID**: developer.apple.com → Certificates,
   Identifiers & Profiles → Identifiers → **+** → App IDs → App. Enter your
   bundle ID. No extra capabilities are needed.
2. **Create the app record**: App Store Connect → Apps → **+** → New App.
   Name *Down Under Bird Collector*, choose that bundle ID, SKU anything.
3. **Create an API key**: App Store Connect → Users and Access →
   Integrations → App Store Connect API → Team Keys → **+**. Give it
   **Admin** access (needed for cloud-managed signing certificates).
   Download the `.p8` file (you only get one chance) and note the
   **Key ID** and **Issuer ID**.
4. **Add to GitHub** (repo → Settings → Secrets and variables → Actions):

   | Kind | Name | Value |
   | --- | --- | --- |
   | Secret | `ASC_KEY_ID` | Key ID from step 3 |
   | Secret | `ASC_ISSUER_ID` | Issuer ID from step 3 |
   | Secret | `ASC_KEY_P8` | Entire contents of the `.p8` file, including the BEGIN/END lines |
   | Secret | `APPLE_TEAM_ID` | Your 10-character team ID |
   | Variable | `APP_BUNDLE_ID` | Your bundle ID |

### Each release

Actions tab → **TestFlight** → *Run workflow* (optionally set the version,
e.g. `1.0.1`). The build number is the workflow run number, so it always
increases. Install the **TestFlight** app on your iPhone and accept the
invite for your Apple ID (App Store Connect → TestFlight → Internal Testing).

> The workflow follows Apple's documented `xcodebuild` cloud-signing flow but
> hasn't been run against a real account yet. If the first run fails, the
> log artifact shows the signing error. The usual causes are an API key
> without Admin access, or a bundle ID that doesn't match the app record.

---

## Before submitting to the App Store

Things in the app that App Review looks for are already in place: it works
fully without an account, sign-in is optional with no sign-up, *Settings →
Delete my account data* removes synced data, the privacy policy and credits
are linked in Settings, and `PrivacyInfo.xcprivacy` declares what is collected.

What's left for you, roughly in order:

1. **Settle the licences** (next section). This is the one item that could
   stop a release.
2. *Done:* `supabase/migrations/20261223000000_bird_delete_my_data.sql` is
   applied and the web app is deployed; it hosts the privacy policy at
   <https://michaelnmadani.github.io/BirdPokemon/privacy.html>. (A new
   Supabase project would need both again.)
3. **Read [`PRIVACY.md`](PRIVACY.md)** and correct anything that isn't true
   for you. The contact is this repository's Issues page; change it if you
   would rather give an address. App Store Connect needs the page's link too.
4. **Build with Xcode 26 or later** — Apple
   [requires the iOS 26 SDK](https://developer.apple.com/support/upcoming-requirements/).
   The TestFlight workflow picks the newest Xcode on the runner.
5. **Try it on a real iPhone through TestFlight**: camera, microphone,
   location, sync with the web app, and a backup restored in each direction.
   Simulators can't check these.
6. **App Privacy answers** in App Store Connect — all for *App
   Functionality*, none used for tracking:

   | Data | Linked to the person | When |
   | --- | --- | --- |
   | Email address, User ID | Yes | Only if they sign in |
   | Precise location | Yes | Sightings synced after signing in |
   | Other user content (bird, time, notes) | Yes | Sightings synced after signing in |
   | Coarse location | No | Nearby search, rounded to about 1 km |

   Photos and audio never leave the phone, so they aren't declared.
7. **Demo account for review**: sign-in exists, so reviewers need one. Add a
   person for them on the web app's People screen and put the email and
   password in *App Review Information*.
8. **Review notes** — something like: *"The app works without an account.
   Sign-in is optional and only syncs sightings between devices; accounts are
   given out privately, so there is no sign-up. A demo account is supplied.
   Bird sounds are identified on the device; nothing is recorded."*
9. **Screenshots**: [6.9-inch iPhone sizes](https://developer.apple.com/help/app-store-connect/reference/screenshot-specifications/),
   e.g. 1320 × 2868. `scripts/ios-screenshots.sh` takes them in a simulator;
   run it on an iPhone 17 Pro Max. The pictures show other people's photos, so
   keep to CC0, CC BY or CC BY-SA ones in anything you use as advertising.
10. **Category** Education, price **Free**, and fill in the age-rating
    questions. Encryption is already declared as none.

- **App size**: the bundled BirdNET model adds about 52 MB.
- **Home-screen name**: iOS shows about 12 characters under the icon, so
  "Down Under Bird Collector" appears as "Down Under B…". To show something
  shorter, change `CFBundleDisplayName` in `project.yml`.

## Licences and the App Store

The app must stay **free, with no ads or purchases**, and keep its credits:
most species photos and bird calls are licensed for non-commercial use.

| Part | Licence | For the App Store |
| --- | --- | --- |
| BirdNET 2.4 (sound ID) | CC BY-NC-SA 4.0 | Not clearly allowed. Ask, or change model (below) |
| Species photos | Mostly CC BY-NC; some CC BY-NC-SA, CC BY, CC BY-SA, CC0 | Free app, credited |
| Bird calls (streamed, not bundled) | Mostly CC BY-NC; 72 species have none | Free app, credited |
| Watercolours | Same as the photo each was painted from | Free app, credited |
| Descriptions (Wikipedia) | CC BY-SA 4.0 | Credited and linked |
| Photo identifier | Apache-2.0 model, trained on photos including non-commercial ones | Free app |
| eBird names and optional Nearby | eBird's terms | Read them and confirm your use is allowed |
| Lilita One font | SIL Open Font License | Allowed |

Two open questions, neither of which has an official answer that settles it:

- **BirdNET 2.4.** Its [README](https://github.com/birdnet-team/BirdNET-Analyzer)
  counts educational and research use as non-commercial but doesn't mention
  free App Store apps. Either ask the BirdNET team for written permission
  (`ccb-birdnet@cornell.edu`), or move to **BirdNET 3.0**, which its makers
  release under Apache-2.0 with an acceptable-use policy. Moving is the
  cleaner answer, but the app's listening code would need reworking and testing.
- **Creative Commons and App Store copy protection.** Creative Commons
  licences don't allow technical locks on the licensed work, and Apple adds
  one to every app. Whether that matters for photos also free elsewhere is
  [debated](https://wiki.creativecommons.org/4.0/Technical_protection_measures).
  Many apps ship such content; this isn't legal advice.
