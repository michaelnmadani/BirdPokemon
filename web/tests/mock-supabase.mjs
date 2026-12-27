// A stand-in for the app's Supabase project, for the browser tests: sign-in,
// membership, the sightings table (with the server's "newest edit wins" rule),
// the private store of photo copies and the admin functions. Attach it to each browser context; they all share
// one state, so two contexts behave like two devices on one account.
//
// The real project was checked by hand against the same calls; this mirrors
// its behaviour, including refusing people who aren't members.

export function mockSupabase(url) {
  const users = new Map();        // email -> { id, email, password, member, admin, lastSignIn }
  const sessions = new Map();     // access or refresh token -> email
  const sightings = new Map();    // id -> row
  const photos = new Map();       // '<user id>/<sighting id>.jpg' -> Buffer: the bird-photos bucket
  const calls = [];               // "METHOD /path" of every request, for assertions
  let clock = Date.parse('2026-10-20T00:00:00Z');
  let counter = 0;
  const tick = () => new Date((clock += 1000)).toISOString();

  const addUser = (email, password, { member = true, admin = false } = {}) => {
    const user = { id: `00000000-0000-4000-8000-${String(users.size + 1).padStart(12, '0')}`, email, password, member, admin, lastSignIn: null };
    users.set(email, user);
    return user;
  };

  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS' };
  const json = (route, status, body) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
  const issue = (user) => {
    const access = `access-${++counter}`;
    const refresh = `refresh-${counter}`;
    sessions.set(access, user.email);
    sessions.set(refresh, user.email);
    return { access_token: access, refresh_token: refresh, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: user.id, email: user.email } };
  };

  async function handle(route) {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const method = request.method();
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    calls.push(`${method} ${pathname}`);
    let body = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = null;
    }
    const bearer = (request.headers().authorization ?? '').replace(/^Bearer /, '');
    const me = users.get(sessions.get(bearer)) ?? null;

    // ── Auth ──
    if (pathname === '/auth/v1/token' && searchParams.get('grant_type') === 'password') {
      const user = users.get(String(body?.email ?? '').toLowerCase());
      if (!user || user.password !== body?.password) return json(route, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      user.lastSignIn = tick();
      return json(route, 200, issue(user));
    }
    if (pathname === '/auth/v1/token' && searchParams.get('grant_type') === 'refresh_token') {
      const user = users.get(sessions.get(body?.refresh_token));
      if (!user) return json(route, 400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' });
      sessions.delete(body.refresh_token);
      return json(route, 200, issue(user));
    }
    if (!me) return json(route, 401, { code: 401, msg: 'Invalid JWT' });
    if (pathname === '/auth/v1/logout') {
      sessions.delete(bearer);
      return route.fulfill({ status: 204, headers: cors });
    }
    if (pathname === '/auth/v1/user' && method === 'PUT') {
      me.password = body.password;
      return json(route, 200, { id: me.id, email: me.email });
    }

    // ── Membership ──
    if (pathname === '/rest/v1/rpc/bird_is_member') return json(route, 200, me.member);
    if (pathname === '/rest/v1/bird_members') return json(route, 200, me.member ? [{ is_admin: me.admin }] : []);

    if (pathname === '/rest/v1/rpc/bird_delete_my_data') {
      for (const [id, row] of sightings) if (row.user_id === me.id) sightings.delete(id);
      const onlyAdmin = me.admin && ![...users.values()].some((u) => u !== me && u.admin && u.member);
      if (!onlyAdmin) me.member = false;
      return json(route, 200, { access_removed: !onlyAdmin });
    }

    // ── Photo copies: a private bucket where members reach only their own folder ──
    const STORE = '/storage/v1/object/';
    if (pathname.startsWith(STORE)) {
      const refused = () => json(route, 400, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
      const rest = decodeURIComponent(pathname.slice(STORE.length));
      if (rest === 'list/bird-photos' && method === 'POST') {
        const folder = `${String(body?.prefix ?? '').replace(/\/$/, '')}/`;
        const names = me.member && folder === `${me.id}/` ? [...photos.keys()].filter((k) => k.startsWith(folder)).map((k) => k.slice(folder.length)).sort() : [];
        const from = Number(body?.offset ?? 0);
        return json(route, 200, names.slice(from, from + Number(body?.limit ?? 100)).map((name) => ({ name, id: `object-${name}`, metadata: { size: photos.get(folder + name).length } })));
      }
      if (rest === 'bird-photos' && method === 'DELETE') {
        const gone = (body?.prefixes ?? []).filter((k) => me.member && k.startsWith(`${me.id}/`) && photos.delete(k));
        return json(route, 200, gone.map((name) => ({ name, bucket_id: 'bird-photos' })));
      }
      const read = rest.match(/^authenticated\/bird-photos\/(.+)$/);
      if (read && method === 'GET') {
        const file = me.member && read[1].startsWith(`${me.id}/`) ? photos.get(read[1]) : null;
        if (!file) return json(route, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
        return route.fulfill({ status: 200, headers: cors, contentType: 'image/jpeg', body: file });
      }
      const write = rest.match(/^bird-photos\/(.+)$/);
      if (write && method === 'POST') {
        const file = request.postDataBuffer() ?? Buffer.alloc(0);
        if (!me.member || !new RegExp(`^${me.id}/[0-9a-f-]{36}\\.jpg$`).test(write[1])) return refused();
        if (request.headers()['content-type'] !== 'image/jpeg') return json(route, 400, { statusCode: '415', error: 'invalid_mime_type', message: 'mime type not supported' });
        if (file.length > 1048576) return json(route, 400, { statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' });
        if (photos.has(write[1]) && request.headers()['x-upsert'] !== 'true') return json(route, 400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
        photos.set(write[1], file);
        return json(route, 200, { Key: `bird-photos/${write[1]}` });
      }
    }

    // ── Sightings (own rows, members only) ──
    if (pathname === '/rest/v1/bird_sightings' && method === 'GET') {
      if (!me.member) return json(route, 200, []);
      const since = (searchParams.get('updated_at') ?? '').replace(/^gt\./, '');
      const rows = [...sightings.values()].filter((r) => r.user_id === me.id && (!since || r.updated_at > since))
        .sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1));
      return json(route, 200, rows.slice(0, Number(searchParams.get('limit') ?? 1000)));
    }
    if (pathname === '/rest/v1/bird_sightings' && method === 'POST') {
      if (!me.member) return json(route, 403, { code: '42501', message: 'new row violates row-level security policy for table "bird_sightings"' });
      for (const row of [].concat(body)) {
        const old = sightings.get(row.id);
        if (old && old.user_id !== me.id) return json(route, 403, { code: '42501', message: 'new row violates row-level security policy' });
        if (old && new Date(row.client_updated_at) < new Date(old.client_updated_at)) continue; // an older copy never wins
        sightings.set(row.id, { ...row, user_id: me.id, created_at: old?.created_at ?? row.created_at, updated_at: tick() });
      }
      return route.fulfill({ status: 201, headers: cors });
    }

    // ── Admin functions ──
    if (pathname.startsWith('/rest/v1/rpc/bird_admin_')) {
      if (!me.admin) return json(route, 403, { code: '42501', message: 'Only an admin can do that.' });
      const fn = pathname.split('/').pop();
      if (fn === 'bird_admin_list_users') {
        return json(route, 200, [...users.values()].sort((a, b) => Number(b.member) - Number(a.member)).map((u) => ({
          user_id: u.id, email: u.email, is_member: u.member, is_admin: u.admin, added_at: u.member ? '2026-10-01T00:00:00Z' : null, last_sign_in_at: u.lastSignIn,
          sightings: [...sightings.values()].filter((r) => r.user_id === u.id && !r.deleted_at).length,
        })));
      }
      if (fn === 'bird_admin_add_user') {
        const email = String(body.p_email).trim().toLowerCase();
        let user = users.get(email);
        const created = !user;
        if (created) {
          if (String(body.p_password ?? '').length < 8) return json(route, 400, { code: '22023', message: 'The password needs at least 8 characters.' });
          user = addUser(email, body.p_password, { member: false });
        }
        user.member = true;
        return json(route, 200, { user_id: user.id, created });
      }
      const target = [...users.values()].find((u) => u.id === body.p_user_id);
      if (fn === 'bird_admin_remove_user') {
        if (target === me) return json(route, 400, { code: '22023', message: 'You can’t remove yourself.' });
        if (target) target.member = false;
        return route.fulfill({ status: 204, headers: cors });
      }
      if (fn === 'bird_admin_set_password') {
        if (target) target.password = body.p_password;
        return route.fulfill({ status: 204, headers: cors });
      }
    }
    return json(route, 404, { message: `mock-supabase: no handler for ${method} ${pathname}` });
  }

  return {
    users, sightings, photos, calls, addUser,
    attach: (context) => context.route(`${url}/**`, handle),
    rowsOf: (email) => [...sightings.values()].filter((r) => r.user_id === users.get(email)?.id),
    /** The sighting ids whose photo has a copy in this person's account. */
    photosOf: (email) => [...photos.keys()].filter((k) => k.startsWith(`${users.get(email)?.id}/`)).map((k) => k.split('/')[1].replace(/\.jpg$/, '')),
  };
}
