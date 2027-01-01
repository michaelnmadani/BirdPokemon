# The Android app

The Android app is a thin shell around the website. It opens
<https://michaelnmadani.github.io/BirdPokemon/> full-screen through the
phone's browser (a *Trusted Web Activity*), so it is the same app with the
same data, and a change to the website reaches it without a new version.
Only the shell itself lives in [`android/`](android): the icon, the colours,
the opening picture and, later, a home-screen widget.

What this means in use:

- **Same data as the installed website**, as long as the phone's default
  browser is the one the website was installed from (normally Chrome).
  Sightings and photos are kept by the browser, not by the shell, so
  removing or reinstalling the shell loses nothing.
- **Chrome (or another browser that supports Trusted Web Activities) must be
  on the phone.** Without one, the site opens as an ordinary browser tab.

## Building it

GitHub builds it whenever `android/` changes (*Actions → Android*), or on
request with *Run workflow*. The build's page has the install file
(`BirdCollector.apk`) and the Google Play upload (`BirdCollector.aab`) under
*Artifacts*, and shows which key signed them.

On a computer with a JDK (17 or later) and the Android SDK:
`cd android && ./gradlew assembleRelease`.

## The three things to set up once

### 1. A signing key

Android only lets a new version replace an installed one if the same key
signed both, so one key signs every version. It is never stored in the
repository. The build reads it from two repository secrets (*Settings →
Secrets and variables → Actions → New repository secret*):

| Secret | What it holds |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The key file (PKCS #12, key named `upload`), base64-encoded |
| `ANDROID_KEYSTORE_PASSWORD` | Its password |

Keep a copy of the key file and its password somewhere safe. Without the
secrets the build still works, but signs with a throwaway key: fine for a
first try, but such a build can't update an installed app, and the address
bar (below) stays.

To make a key yourself:

```sh
keytool -genkeypair -keystore signing-key.p12 -storetype PKCS12 -alias upload \
  -keyalg RSA -keysize 2048 -validity 10950 -dname "CN=Bird Collector"
base64 -w0 signing-key.p12          # the text for ANDROID_KEYSTORE_BASE64
keytool -list -v -keystore signing-key.p12 | grep SHA256   # the fingerprint for step 2
```

### 2. The website's side of the handshake

The browser hides its address bar only when the website names the app back.
It looks for the answer at the *root* of the site:
`https://michaelnmadani.github.io/.well-known/assetlinks.json`. This
repository is served under `/BirdPokemon/`, so that file has to come from a
second, public repository named `michaelnmadani.github.io`.

The two files to put there are in
[`android/site-root/`](android/site-root): `.well-known/assetlinks.json`
and an empty `.nojekyll` (without it GitHub Pages skips folders whose names
start with a dot). The fingerprint in `assetlinks.json` must be the signing
key's. Once the page is live, start the app again; the address bar is gone
after the browser has checked, which can take a restart or two.

### 3. Google Play (optional)

The install file works without Google Play; Play adds automatic updates.

1. **A developer account** at <https://play.google.com/console> — US$25
   once, with identity checks.
2. **Create the app** and upload `BirdCollector.aab` to **Internal testing**.
   Up to 100 people you invite by email can install it from Play, with no
   public review. For an app whose accounts are handed out privately, this
   may be all that is needed.
3. **Play re-signs the app with its own key**, so add that key's fingerprint
   (*Test and release → App integrity → App signing → SHA-256 certificate
   fingerprint*) to `assetlinks.json` as a second entry in
   `sha256_cert_fingerprints`. Keep the first: it covers the install file.

For a **public** listing, also:

4. **Closed test first.** A personal account created after 13 November 2023
   must run a closed test with at least 12 testers opted in for 14 days in a
   row before it can apply for production access
   ([Google's rule](https://support.google.com/googleplay/android-developer/answer/14151465)).
5. **Store listing**: description, screenshots, the 512 px icon
   (`web/src/icons/icon-512.png`) and a feature graphic.
6. **Privacy policy link**:
   <https://michaelnmadani.github.io/BirdPokemon/privacy.html>.
7. **Data safety form**: the same answers as the App Store's *App Privacy*
   table in [`DEPLOYMENT.md`](DEPLOYMENT.md), except that the website needs
   a sign-in, so the email address is always collected.
8. **App access**: give the reviewers a test sign-in, as the site can't be
   used without one.
9. **Content rating** and **target audience** questionnaires.
10. **Sign-in.** The website has no sign-up, so someone who finds the app in
    the store can't get in. Before going public, either let the website work
    without an account (as the iPhone app does) or say plainly in the
    listing that accounts are by invitation.
11. **Keep it free.** Most photos and calls are licensed for non-commercial
    use: no price, ads or in-app purchases (see *Licences* in
    `DEPLOYMENT.md`).

Google Play requires new apps to target Android 16 (API level 36), which
this one does. That number goes up about once a year
([requirements](https://support.google.com/googleplay/android-developer/answer/11926878));
raise `targetSdk` and `compileSdk` in `android/app/build.gradle` when it
does.
