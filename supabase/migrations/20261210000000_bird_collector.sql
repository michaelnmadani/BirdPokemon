-- Down Under Bird Collector: who may use the app, and their synced sightings.
--
-- The project is shared with other apps and allows public sign-ups, so having
-- an account in the project is not enough: a person must also be in
-- bird_members. Members are added by an admin (the app's People screen, or SQL
-- by the project owner); there is no sign-up in the app.
--
-- Sightings sync without photos: photos stay on the device that took them.

-- ── Members ────────────────────────────────────────────────────────────────
create table public.bird_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  is_admin boolean not null default false,
  added_at timestamptz not null default now(),
  added_by uuid references auth.users (id) on delete set null
);
comment on table public.bird_members is 'People allowed to use Down Under Bird Collector. Changed only through the bird_admin_* functions.';
alter table public.bird_members enable row level security;

create function public.bird_is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.bird_members m where m.user_id = (select auth.uid()));
$$;

create function public.bird_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.bird_members m where m.user_id = (select auth.uid()) and m.is_admin);
$$;

-- A member can read their own row (to learn whether they are an admin).
-- No write policies: membership changes go through the admin functions below.
create policy "bird_members: read own" on public.bird_members
  for select to authenticated using (user_id = (select auth.uid()));

-- ── Sightings ──────────────────────────────────────────────────────────────
create table public.bird_sightings (
  id uuid primary key,                                   -- made on the device
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  species_code text not null check (length(species_code) between 1 and 40),
  species_common_name text not null check (length(species_common_name) <= 200),
  species_sci_name text check (length(species_sci_name) <= 200),
  captured_at timestamptz not null,
  created_at timestamptz not null default now(),
  client_updated_at timestamptz not null default now(),  -- when a device last changed it; the newest wins
  updated_at timestamptz not null default now(),         -- set by the server; devices pull "changed since"
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  location_accuracy real,
  location_source text check (length(location_source) <= 20),
  notes text check (length(notes) <= 4000),
  ml_top_prediction text check (length(ml_top_prediction) <= 40),
  ml_top_confidence real,
  identified_by text check (length(identified_by) <= 20),
  user_overrode boolean not null default false,
  has_photo boolean not null default false,              -- a photo exists on the device that took it
  deleted_at timestamptz                                 -- deletions are kept so other devices learn of them
);
comment on table public.bird_sightings is 'Down Under Bird Collector sightings, one row per sighting per person. Photos are not stored.';
create index bird_sightings_user_updated on public.bird_sightings (user_id, updated_at);
alter table public.bird_sightings enable row level security;

create policy "bird_sightings: read own" on public.bird_sightings
  for select to authenticated
  using (user_id = (select auth.uid()) and (select public.bird_is_member()));
create policy "bird_sightings: add own" on public.bird_sightings
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.bird_is_member()));
create policy "bird_sightings: change own" on public.bird_sightings
  for update to authenticated
  using (user_id = (select auth.uid()) and (select public.bird_is_member()))
  with check (user_id = (select auth.uid()) and (select public.bird_is_member()));
-- No delete policy: a deletion is an update that sets deleted_at.

create function public.bird_sightings_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    -- An older copy from a device that was offline never overwrites a newer one.
    if new.client_updated_at < old.client_updated_at then
      return old;
    end if;
    new.user_id := old.user_id;
    new.created_at := old.created_at;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;

create trigger bird_sightings_stamp before insert or update on public.bird_sightings
  for each row execute function public.bird_sightings_stamp();

-- ── Admin: adding and removing people ──────────────────────────────────────

-- Creates a confirmed email + password account, the same shape Supabase Auth
-- makes. Not callable through the API: only the wrappers below, the project
-- owner in SQL, and the service role reach it.
create function public.bird__create_user(p_email text, p_password text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := gen_random_uuid();
  v_email text := lower(trim(p_email));
begin
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'That email address doesn''t look right.' using errcode = '22023';
  end if;
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'The password needs at least 8 characters.' using errcode = '22023';
  end if;
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change, email_change_token_new,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token,
    is_sso_user, is_anonymous)
  values (
    '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email,
    extensions.crypt(p_password, extensions.gen_salt('bf', 10)), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    '', '', '', '', '', '', '', '', false, false);
  insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
  values (gen_random_uuid(), v_id, v_id::text, 'email',
    jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true, 'phone_verified', false),
    now(), now());
  return v_id;
end $$;

-- Add a person by email. If they already have an account in this project they
-- are simply allowed in (and keep their password); otherwise an account is
-- created with the given password.
create function public.bird_admin_add_user(p_email text, p_password text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_created boolean := false;
  v_email text := lower(trim(p_email));
begin
  if not public.bird_is_admin() then
    raise exception 'Only an admin can add people.' using errcode = '42501';
  end if;
  select u.id into v_id from auth.users u where lower(u.email) = v_email;
  if v_id is null then
    v_id := public.bird__create_user(v_email, p_password);
    v_created := true;
  end if;
  insert into public.bird_members (user_id, added_by) values (v_id, (select auth.uid()))
    on conflict (user_id) do nothing;
  return jsonb_build_object('user_id', v_id, 'created', v_created);
end $$;

-- Remove a person from the app. Their account in the project (which other
-- apps may use) and their sightings are left alone.
create function public.bird_admin_remove_user(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.bird_is_admin() then
    raise exception 'Only an admin can remove people.' using errcode = '42501';
  end if;
  if p_user_id = (select auth.uid()) then
    raise exception 'You can''t remove yourself.' using errcode = '22023';
  end if;
  delete from public.bird_members where user_id = p_user_id;
end $$;

-- Set a new password for a member (there are no password-reset emails).
create function public.bird_admin_set_password(p_user_id uuid, p_password text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.bird_is_admin() then
    raise exception 'Only an admin can reset passwords.' using errcode = '42501';
  end if;
  if length(coalesce(p_password, '')) < 8 then
    raise exception 'The password needs at least 8 characters.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.bird_members m where m.user_id = p_user_id) then
    raise exception 'That person isn''t a member of the bird app.' using errcode = '22023';
  end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)), updated_at = now()
    where id = p_user_id;
end $$;

-- Members first, then the project's other accounts (so someone added in the
-- Supabase dashboard can be allowed in).
create function public.bird_admin_list_users()
returns table (user_id uuid, email text, is_member boolean, is_admin boolean, added_at timestamptz, last_sign_in_at timestamptz, sightings bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.bird_is_admin() then
    raise exception 'Only an admin can list people.' using errcode = '42501';
  end if;
  return query
    select u.id, u.email::text, m.user_id is not null, coalesce(m.is_admin, false), m.added_at, u.last_sign_in_at,
      (select count(*) from public.bird_sightings s where s.user_id = u.id and s.deleted_at is null)
    from auth.users u
    left join public.bird_members m on m.user_id = u.id
    order by (m.user_id is null), m.added_at, u.email;
end $$;

-- ── Who may call what ──────────────────────────────────────────────────────
revoke all on function public.bird_is_member() from public, anon;
revoke all on function public.bird_is_admin() from public, anon;
revoke all on function public.bird__create_user(text, text) from public, anon, authenticated;
revoke all on function public.bird_admin_add_user(text, text) from public, anon;
revoke all on function public.bird_admin_remove_user(uuid) from public, anon;
revoke all on function public.bird_admin_set_password(uuid, text) from public, anon;
revoke all on function public.bird_admin_list_users() from public, anon;
revoke all on function public.bird_sightings_stamp() from public, anon, authenticated;
grant execute on function public.bird_is_member() to authenticated;
grant execute on function public.bird_is_admin() to authenticated;
grant execute on function public.bird_admin_add_user(text, text) to authenticated;
grant execute on function public.bird_admin_remove_user(uuid) to authenticated;
grant execute on function public.bird_admin_set_password(uuid, text) to authenticated;
grant execute on function public.bird_admin_list_users() to authenticated;

revoke all on public.bird_members from anon;
revoke all on public.bird_sightings from anon;
revoke insert, update, delete, truncate on public.bird_members from authenticated;
revoke delete, truncate on public.bird_sightings from authenticated;
