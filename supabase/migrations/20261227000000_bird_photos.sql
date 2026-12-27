-- Down Under Bird Collector: a smaller copy of each sighting's photo, kept
-- with the account so photos survive a lost phone or cleared browser data.
--
-- Files live in a private bucket at <user id>/<sighting id>.jpg. A member can
-- read, add, replace and delete only the files in their own folder; nobody
-- else's, and nothing at all without being signed in and in bird_members.
-- The apps delete a photo's copy when its sighting is deleted, and all of a
-- person's copies before "Delete my account data" (SQL can't delete stored
-- files, so bird_delete_my_data leaves them to the apps).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bird-photos', 'bird-photos', false, 1048576, array['image/jpeg'])
on conflict (id) do nothing;

create policy "bird-photos: read own" on storage.objects
  for select to authenticated
  using (bucket_id = 'bird-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.bird_is_member()));

create policy "bird-photos: add own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'bird-photos'
    and name ~ ('^' || (select auth.uid())::text || '/[0-9a-f-]{36}\.jpg$')
    and (select public.bird_is_member()));

create policy "bird-photos: replace own" on storage.objects
  for update to authenticated
  using (bucket_id = 'bird-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.bird_is_member()))
  with check (bucket_id = 'bird-photos'
    and name ~ ('^' || (select auth.uid())::text || '/[0-9a-f-]{36}\.jpg$')
    and (select public.bird_is_member()));

create policy "bird-photos: delete own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'bird-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.bird_is_member()));
