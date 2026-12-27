# Accounts and sync (Supabase)

The web app, and the iPhone app if someone chooses to, signs people in against a Supabase project and keeps each
person's sightings there, so they follow them between devices. A smaller copy
of each photo (about 200 KB) is kept in the project's file storage, unless the
person switches that off in Settings. The project is set in `web/src/js/config.js`; leave
`url` empty there to run the app with no accounts at all.

`migrations/` holds the database setup:

- `bird_members` — who may use the app, and who is an admin.
- `bird_sightings` — one row per sighting per person, protected by row-level
  security: members read and change only their own rows.
- `bird-photos` — a private storage bucket of photo copies, one file per
  sighting at `<user id>/<sighting id>.jpg` (JPEG, at most 1 MB). Members
  read, add, replace and delete only the files in their own folder.
- `bird_admin_*` functions — add, allow, remove and reset passwords. Each
  checks the caller is an admin.
- `bird_delete_my_data` — the apps' *Delete my account data*: removes the
  caller's own sightings and their access (the last admin keeps access). Their
  account in the project is left alone, as other apps may use it. The apps
  delete the person's photo copies first, as SQL can't delete stored files.

Having an account in the Supabase project is **not** enough to get in: the
project is shared with other apps and allows public sign-ups, so a person must
also be in `bird_members`. There is no sign-up in the app.

## Adding people

**In the app (easiest):** sign in as an admin → Settings → *People who can
sign in*. Enter their email and a temporary password; pass both on to them.
They can change the password in Settings.

**In the Supabase dashboard:** Authentication → Users → *Add user* (tick
*Auto Confirm User*). That creates the account but doesn't let them into the
bird app yet. Then either open the app's People screen, where they appear
under "Other accounts in this Supabase project", and tap **Allow** — or run
this in the SQL editor:

```sql
insert into public.bird_members (user_id)
select id from auth.users where email = 'person@example.com';
```

**All in SQL (one step):**

```sql
select public.bird__create_user('person@example.com', 'a-temporary-password');
insert into public.bird_members (user_id)
select id from auth.users where email = 'person@example.com';
```

**Make someone an admin** (can manage people):

```sql
update public.bird_members set is_admin = true
where user_id = (select id from auth.users where email = 'person@example.com');
```

**Remove someone:** People screen → *Remove*, or
`delete from public.bird_members where user_id = (select id from auth.users where email = '…');`
Their account (which other apps in the project may use), their sightings and
their photo copies are left alone. To remove the copies too, delete the folder
named with their user id from the `bird-photos` bucket (Storage in the
dashboard).

## How sync behaves

- The app works offline. Changes wait on the device and upload when there is a
  connection (Settings → Account shows the state, with *Sync now*).
- The newest edit of a sighting wins. Deletions are passed on to other devices.
- A photo's copy goes up after its sighting, and comes down to any device
  that doesn't have the photo. Until then such a sighting says "Photo on
  another device" and the field-guide picture stands in. Deleting a sighting
  deletes the copy of its photo.
- Switching *Keep a copy of my photos* off (a choice made on each device)
  deletes the copies from the account; photos then stay on the devices that
  have them.
- 1 GB of file storage (the free plan) holds about 5,000 photo copies.
- The collection already in a browser is adopted by the first person who signs
  in there. Anyone else signing in on the same device gets a separate one.
- The backup file (Settings → Backup) keeps the full-size photos; the account
  has only the smaller copies.
