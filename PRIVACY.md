# Privacy policy — Down Under Bird Collector

_Last updated: 23 December 2026_

Down Under Bird Collector is a free app for iPhone and the web, made by an
independent developer. This policy explains what happens to your information
when you use it.

## In short

- Your photos and any sound the app listens to never leave your device.
- On iPhone you don't need an account. Without one, your sightings stay on your phone.
- If you sign in, the details of your sightings are stored in your account so they follow you between devices. Only you can see them in the app.
- No advertising, no analytics, no tracking, and nothing is sold.

## What the app stores on your device

When you save a sighting, the app stores the photo if there is one, the bird,
the date and time, any notes you write and, if you allow it, where you were.
On iPhone this is part of your normal device backups. You can also save a
backup file yourself; it holds everything, so keep it somewhere you trust.

## If you sign in

Signing in is optional on iPhone and needed on the web. Accounts are given out
by the person who runs the collection; there is no sign-up. Your account holds
your email address, a scrambled form of your password, and for each sighting
the bird, date and time, notes, and location if you added one. **Photos are
never uploaded.** This is stored with Supabase, a database provider, which
handles it on our behalf. Other people using the app can't see it. The person
who runs the database can technically reach it, and uses that only to keep
the service working. They can also see which email addresses have access and how
many sightings each has.

## Permissions

- **Camera**: only to take a photo of a bird when you ask it to.
- **Photos**: the app reads only the picture you choose, including its date and location if it has them.
- **Microphone**: only while you are identifying birds by sound. The sound is analysed on your device by BirdNET and is never recorded or sent anywhere.
- **Location**: to save where you saw a bird, show birds near you, and tell which birds are likely when identifying by sound or from a photo. You can say no and still use the app.

## Other services the app contacts

- **iNaturalist**: the Nearby screen asks it which birds people have reported near you, sending your location rounded to about 1 km. Bird photos also load from its servers.
- **eBird**: only if you add your own eBird key, for the same Nearby question.
- **xeno-canto and iNaturalist**: a bird's call streams from them when you press play.
- **Maps**: Apple Maps on iPhone and OpenStreetMap on the web load the area you are looking at.

None of these are told who you are or what you have collected. As with any
web request, they can see your device's IP address.

## Deleting your data

- Delete one sighting on its own page, or all of them in *Settings*.
- *Settings → Delete my account data* permanently deletes the sightings kept in your account and your access to the app. Your sign-in itself may be shared with other apps run by the same person, so it isn't removed automatically; ask, and it will be.
- Deleting the app removes what is stored on your device.

## Children

The app is suitable for all ages. Accounts are only given out by the person
who runs the collection, and none are knowingly given to children without a
parent's agreement.

## Contact

Questions, or to have your sign-in deleted: please open an issue at
[github.com/michaelnmadani/BirdPokemon](https://github.com/michaelnmadani/BirdPokemon/issues).
Issues are public, so don't include personal details there.
