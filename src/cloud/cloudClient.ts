import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

/** The cloud behind Daikin's own SkyportHome app, and the only address the Daikin login is ever sent to. */
const BASE = 'https://api.daikinskyport.com';
/** Written to the token file. Tokens saved for any other server (before 0.4.1) are not used. */
const HOST_ID = 'legacy';

export interface Tokens {
  access: string;
  refresh?: string;
  expiresAt: number;
}
export interface CloudDevice {
  id: string;
  name: string;
  model?: string;
  firmware?: string;
}

/** A reply field as text: strings and numbers only, never "[object Object]". */
const asText = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

export class CloudError extends Error {
  constructor(
    message: string,
    readonly kind: 'auth' | 'transient' | 'unsupported' | 'offline' | 'other',
    readonly status?: number,
  ) {
    super(message);
    this.name = 'CloudError';
  }
}

type Json = Record<string, unknown>;

/** A filled-in set of values. An empty or cut-off answer is `{}` here, and a list or plain text is not one either. */
export const hasValues = (v: unknown): v is Json =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;

async function call(
  base: string,
  method: string,
  p: string,
  opts: { token?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15000);
  let res: Response;
  let text: string;
  try {
    res = await fetch(base + p, {
      method,
      signal: ctrl.signal,
      headers: {
        Accept: 'application/json',
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    // Read the body inside the timeout too: a stalled response must not block the cloud for minutes.
    text = await res.text().catch(() => '');
  } catch (e) {
    throw new CloudError(
      `${method} ${p}: ${(e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message}`,
      'transient',
    );
  } finally {
    clearTimeout(timer);
  }
  let json: unknown = undefined;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      /* text/plain or HTML */
    }
  }
  if (res.ok) return json ?? {};
  const msg = json && typeof json === 'object' ? asText((json as Json).message ?? (json as Json).error) : '';
  // Never include request bodies (credentials) in errors.
  const where = `${method} ${p}: HTTP ${res.status}${msg ? ` ${msg}` : ''}`;
  if (res.status === 401 || res.status === 403 || /NotAuthorized|authorization_expired|UserNotFound/i.test(msg)) {
    throw new CloudError(where, 'auth', res.status);
  }
  if (/DeviceOffline/i.test(msg)) throw new CloudError(where, 'offline', res.status);
  if (res.status === 404) throw new CloudError(where, 'unsupported', 404);
  if (res.status === 429 || res.status >= 500) throw new CloudError(where, 'transient', res.status);
  throw new CloudError(where, 'other', res.status);
}

const num = (v: unknown, d: number): number => (typeof v === 'number' ? v : typeof v === 'string' && v ? Number(v) : d);

class DaikinCloud {
  async login(email: string, password: string): Promise<Tokens> {
    const r = (await call(BASE, 'POST', '/users/auth/login', { body: { email, password } })) as Json;
    if (typeof r.accessToken !== 'string') throw new CloudError('login: unexpected response', 'other');
    return {
      access: r.accessToken,
      refresh: r.refreshToken as string | undefined,
      expiresAt: Date.now() + num(r.accessTokenExpiresIn, 3600) * 1000,
    };
  }
  async refresh(email: string, t: Tokens): Promise<Tokens> {
    if (!t.refresh) throw new CloudError('no refresh token', 'auth');
    const r = (await call(BASE, 'POST', '/users/auth/token', {
      body: { email, refreshToken: t.refresh },
    })) as Json;
    if (typeof r.accessToken !== 'string') throw new CloudError('refresh: unexpected response', 'auth');
    return {
      access: r.accessToken,
      refresh: (r.refreshToken as string) ?? t.refresh,
      expiresAt: Date.now() + num(r.accessTokenExpiresIn, 3600) * 1000,
    };
  }
  async devices(t: Tokens): Promise<CloudDevice[]> {
    const r = await call(BASE, 'GET', '/devices', { token: t.access });
    // An empty or cut-off answer is a failed reading, not an account without thermostats.
    if (!Array.isArray(r)) throw new CloudError('GET /devices: empty or incomplete answer', 'transient');
    const listed = r.filter((d): d is Json => hasValues(d) && !!asText(d.id));
    return listed.map((d) => ({
      id: String(d.id),
      name: asText(d.name) || 'Thermostat',
      model: d.model as string,
      firmware: d.firmwareVersion as string,
    }));
  }
  async data(t: Tokens, id: string): Promise<Json> {
    const r = await call(BASE, 'GET', `/deviceData/${encodeURIComponent(id)}`, { token: t.access });
    // A reading always has values. Without any, the answer was empty or broke off: a failed reading.
    if (!hasValues(r)) throw new CloudError('GET /deviceData: empty or incomplete answer', 'transient');
    return r;
  }
  async write(t: Tokens, id: string, patch: Json): Promise<void> {
    await call(BASE, 'PUT', `/deviceData/${encodeURIComponent(id)}`, { token: t.access, body: patch });
  }
}

export interface CloudSessionOptions {
  email: string;
  password: string;
  storageDir: string;
  log: { info(m: string): void; warn(m: string): void; debug(m: string): void };
}

/**
 * Login + token management with login back-off.
 * Tokens (never the password) are cached in Homebridge's storage folder with mode 0600.
 */
export class CloudSession {
  private readonly cloud = new DaikinCloud();
  private tokens?: Tokens;
  private loginLock?: Promise<void>;
  private authFailures = 0;
  private blockedUntil = 0;
  private readonly cacheFile: string;

  constructor(private readonly o: CloudSessionOptions) {
    const key = createHash('sha256').update(o.email.trim().toLowerCase()).digest('hex').slice(0, 12);
    this.cacheFile = path.join(o.storageDir, `daikin-one-hybrid-${key}.json`);
  }

  get loginBlockedUntil(): number {
    return this.blockedUntil;
  }

  async devices(): Promise<CloudDevice[]> {
    return this.withAuth((b, t) => b.devices(t));
  }
  async data(id: string): Promise<Json> {
    return this.withAuth((b, t) => b.data(t, id));
  }
  async write(id: string, patch: Json): Promise<void> {
    return this.withAuth((b, t) => b.write(t, id, patch));
  }

  private async withAuth<T>(fn: (b: DaikinCloud, t: Tokens) => Promise<T>): Promise<T> {
    await this.ensureLogin();
    try {
      return await fn(this.cloud, this.tokens!);
    } catch (e) {
      if (!(e instanceof CloudError) || e.kind !== 'auth') throw e;
      this.tokens = undefined; // token rejected: one fresh login, then retry once
      await this.ensureLogin();
      return fn(this.cloud, this.tokens!);
    }
  }

  private ensureLogin(): Promise<void> {
    if (this.tokens && this.tokens.expiresAt - Date.now() > 5 * 60_000) return Promise.resolve();
    this.loginLock ??= this.doLogin().finally(() => {
      this.loginLock = undefined;
    });
    return this.loginLock;
  }

  private async doLogin(): Promise<void> {
    if (Date.now() < this.blockedUntil) {
      throw new CloudError(
        `sign-in paused until ${new Date(this.blockedUntil).toLocaleTimeString()} after failed attempts`,
        'auth',
      );
    }
    if (!this.tokens) await this.loadCache();
    // 1) refresh if we can
    if (this.tokens?.refresh) {
      try {
        this.tokens = await this.cloud.refresh(this.o.email, this.tokens);
        await this.saveCache();
        return;
      } catch (e) {
        this.o.log.debug(`token refresh failed (${(e as Error).message}); signing in again`);
      }
    }
    // 2) full login
    let lastErr: Error | undefined;
    for (const email of uniq([this.o.email.trim(), this.o.email.trim().toLowerCase()])) {
      try {
        this.tokens = await this.cloud.login(email, this.o.password);
        this.authFailures = 0;
        await this.saveCache();
        return;
      } catch (e) {
        lastErr = e as Error;
        if (!(e instanceof CloudError && e.kind === 'auth')) break; // network or server problem, not the login
      }
    }
    this.tokens = undefined;
    if (lastErr instanceof CloudError && lastErr.kind === 'auth') {
      // Back off hard so the account is never locked: 15 min, 30, 60 … max 6 h.
      this.authFailures++;
      const mins = Math.min(360, 15 * 2 ** (this.authFailures - 1));
      this.blockedUntil = Date.now() + mins * 60_000;
      throw new CloudError(
        `Daikin rejected the email/password. Next attempt in ${mins} min. ` +
          'Check the login in the plugin settings (it must work in the Skyport Home / Daikin One Home app).',
        'auth',
      );
    }
    throw lastErr ?? new CloudError('sign-in failed', 'transient');
  }

  private async loadCache(): Promise<void> {
    try {
      const c = JSON.parse(await fs.readFile(this.cacheFile, 'utf8')) as { host?: string; tokens?: Tokens };
      if (c.host === HOST_ID && c.tokens?.access) this.tokens = c.tokens;
    } catch {
      /* no cache yet */
    }
  }

  private async saveCache(): Promise<void> {
    try {
      await fs.writeFile(this.cacheFile, JSON.stringify({ host: HOST_ID, tokens: this.tokens }), { mode: 0o600 });
    } catch (e) {
      this.o.log.debug(`could not save token cache: ${(e as Error).message}`);
    }
  }
}

const uniq = <T>(a: T[]): T[] => [...new Set(a)];

/** Used by the setup screen: does Daikin accept this login, and which devices are on it. */
export async function probeLogin(
  email: string,
  password: string,
): Promise<{ ok: boolean; devices: CloudDevice[]; error?: string }> {
  const cloud = new DaikinCloud();
  let tokens: Tokens;
  try {
    tokens = await cloud.login(email.trim(), password);
  } catch (e) {
    const rejected = e instanceof CloudError && e.kind === 'auth';
    return { ok: false, devices: [], error: rejected ? 'Daikin rejected this email/password.' : (e as Error).message };
  }
  return { ok: true, devices: await cloud.devices(tokens).catch(() => []) };
}
