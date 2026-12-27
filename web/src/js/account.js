// Signing in and talking to the account's database (Supabase), using plain
// fetch so the app stays dependency-free. People are added by an admin; there
// is no sign-up. The session is kept in this browser so the app opens — and
// works offline — without signing in again.
import { SUPABASE } from './config.js';

export const ACCOUNTS_ON = Boolean(SUPABASE.url);

const SESSION = 'account.session';
const DB_OWNER = 'account.dbOwner';

/** A problem worth showing as it is ("Wrong email or password."). */
export class AccountError extends Error {
  constructor(message, { status = 0, offline = false } = {}) {
    super(message);
    this.status = status;
    this.offline = offline;
  }
}

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private mode etc.: the session lasts until the page closes.
  }
}

function savedSession() {
  try {
    return JSON.parse(read(SESSION) ?? 'null');
  } catch {
    return null;
  }
}

class Account extends EventTarget {
  constructor() {
    super();
    this.session = savedSession();
    this.refreshing = null;
  }

  get signedIn() { return Boolean(this.session?.refresh_token); }
  get user() { return this.session?.user ?? null; }
  get isAdmin() { return Boolean(this.session?.admin); }

  #save(session) {
    this.session = session;
    write(SESSION, session ? JSON.stringify(session) : null);
    this.dispatchEvent(new Event('change'));
  }

  /** `body`: JSON, or a Blob sent as it is. `blob`: the answer is a file. */
  async #request(path, { method = 'GET', body, token, headers = {}, blob = false } = {}) {
    const file = body instanceof Blob;
    let resp;
    try {
      resp = await fetch(`${SUPABASE.url}${path}`, {
        method,
        headers: {
          apikey: SUPABASE.key,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined && !file ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body === undefined || file ? body : JSON.stringify(body),
      });
      if (resp.ok && blob) return await resp.blob();
    } catch {
      throw new AccountError('Can’t reach the server — you may be offline.', { offline: true });
    }
    const text = await resp.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!resp.ok) {
      const message = data?.msg ?? data?.message ?? data?.error_description ?? `The server answered ${resp.status}.`;
      throw new AccountError(message, { status: resp.status });
    }
    return data;
  }

  #store(tokens, extra = {}) {
    this.#save({
      ...this.session,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_at: tokens.expires_at ?? Math.floor(Date.now() / 1000) + (tokens.expires_in ?? 3600),
      user: { id: tokens.user.id, email: tokens.user.email },
      ...extra,
    });
  }

  /** Signs in, and checks the account is allowed into this app. */
  async signIn(email, password) {
    let tokens;
    try {
      tokens = await this.#request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: email.trim(), password } });
    } catch (err) {
      if (err.status === 400) throw new AccountError('Wrong email or password.', { status: 400 });
      throw err;
    }
    const member = await this.#request('/rest/v1/rpc/bird_is_member', { method: 'POST', body: {}, token: tokens.access_token });
    if (member !== true) {
      this.#request('/auth/v1/logout?scope=local', { method: 'POST', token: tokens.access_token }).catch(() => {});
      throw new AccountError('This account hasn’t been added to the bird collector yet. Ask the person who runs it to add you.', { status: 403 });
    }
    const rows = await this.#request('/rest/v1/bird_members?select=is_admin', { token: tokens.access_token });
    this.#store(tokens, { admin: Boolean(rows?.[0]?.is_admin) });
  }

  /**
   * A token that is good for at least a minute, refreshing it if needed.
   * Throws an offline AccountError without a connection (the session is kept);
   * signs out when the server no longer accepts the session.
   */
  async token() {
    if (!this.signedIn) throw new AccountError('Not signed in.', { status: 401 });
    if ((this.session.expires_at ?? 0) - 60 > Date.now() / 1000) return this.session.access_token;
    // Another tab may have refreshed since. The server refuses the token that this one still has, and signs both out.
    const saved = savedSession();
    if (saved?.user?.id === this.user.id && saved.refresh_token !== this.session.refresh_token) {
      this.session = saved;
      return this.token();
    }
    this.refreshing ??= (async () => {
      try {
        const tokens = await this.#request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: this.session.refresh_token } });
        this.#store(tokens);
      } catch (err) {
        // Refused (signed out elsewhere, password changed, account removed): this session is over.
        if (!err.offline && err.status >= 400 && err.status < 500 && err.status !== 429) this.#expire();
        throw err;
      } finally {
        this.refreshing = null;
      }
    })();
    await this.refreshing;
    return this.session.access_token;
  }

  #expire() {
    this.#save(null);
    this.dispatchEvent(new Event('expired'));
  }

  /** A request as the signed-in person; one retry with a fresh token if the first is refused. */
  async api(path, options = {}) {
    try {
      return await this.#request(path, { ...options, token: await this.token() });
    } catch (err) {
      if (err.status !== 401 || !this.signedIn) throw err;
      this.session.expires_at = 0; // force a refresh
      return this.#request(path, { ...options, token: await this.token() });
    }
  }

  rpc(name, args = {}) {
    return this.api(`/rest/v1/rpc/${name}`, { method: 'POST', body: args });
  }

  /** The account's file storage. `body` may be a Blob; with `blob: true` the answer is the file. */
  storage(path, options = {}) {
    return this.api(`/storage/v1/object/${path}`, options);
  }

  /** Re-checks membership and the admin flag (they can change while signed in). -> false when removed. */
  async refreshMembership() {
    const member = await this.rpc('bird_is_member');
    if (member !== true) {
      this.#expire();
      return false;
    }
    const rows = await this.api('/rest/v1/bird_members?select=is_admin');
    const admin = Boolean(rows?.[0]?.is_admin);
    if (admin !== this.isAdmin) this.#save({ ...this.session, admin });
    return true;
  }

  async changePassword(password) {
    await this.api('/auth/v1/user', { method: 'PUT', body: { password } });
  }

  async signOut() {
    const token = this.session?.access_token;
    this.#save(null);
    if (token) await this.#request('/auth/v1/logout?scope=local', { method: 'POST', token }).catch(() => {});
  }

  /**
   * The local database for the signed-in person. The collection already in
   * this browser belongs to the first person to sign in here; anyone else who
   * signs in on the same device gets a separate one.
   */
  databaseName(defaultName) {
    const id = this.user?.id;
    if (!id) return defaultName;
    const owner = read(DB_OWNER);
    if (!owner) write(DB_OWNER, id);
    return !owner || owner === id ? defaultName : `${defaultName}-${id}`;
  }
}

export const account = new Account();
