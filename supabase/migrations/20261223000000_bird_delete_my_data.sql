-- "Delete my account data" in both apps. A person can remove their own synced
-- sightings and their access to the bird collector. Their project account
-- (auth.users) is left alone, because other apps in this project may use it.
create function public.bird_delete_my_data() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_only_admin boolean;
  v_sightings bigint;
begin
  if v_user is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  -- One at a time, so two admins leaving together can't leave nobody in charge.
  lock table public.bird_members in share row exclusive mode;
  delete from public.bird_sightings where user_id = v_user;
  get diagnostics v_sightings = row_count;
  -- The last admin keeps their access; without them nobody could be added.
  v_only_admin := public.bird_is_admin()
    and not exists (select 1 from public.bird_members m where m.is_admin and m.user_id <> v_user);
  if not v_only_admin then
    delete from public.bird_members where user_id = v_user;
  end if;
  return jsonb_build_object('sightings', v_sightings, 'access_removed', not v_only_admin);
end $$;

revoke all on function public.bird_delete_my_data() from public, anon;
grant execute on function public.bird_delete_my_data() to authenticated;
