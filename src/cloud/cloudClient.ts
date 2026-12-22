import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * Daikin Skyport app cloud. Daikin is moving accounts one by one from api.daikinskyport.com ("legacy")
 * to api.skyportcloud.com ("skyport"). A moved account gets 400 NotAuthorizedException from the legacy host,
 * which looks exactly like a wrong password, so we try both before believing the password is wrong.
 */
export type HostId = 'legacy' | 'skyport';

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
/**
 * Daikin's new server sends temperatures as whole numbers: °C = 0.5 × raw − 40 (0 = −40 °C, 160 = 40 °C);
 * 254 and 255 mean "no sensor / fault". Below 50 (−15 °C) is a real cold reading too, not a °C value.
 */
export function rawTemp(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 253) return undefined;
  return Math.round((0.5 * v - 40) * 10) / 10;
}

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

interface Backend {
  readonly id: HostId;
  readonly base: string;
  login(email: string, password: string): Promise<Tokens>;
  refresh(email: string, t: Tokens): Promise<Tokens>;
  devices(t: Tokens): Promise<CloudDevice[]>;
  data(t: Tokens, id: string): Promise<Json>;
  write(t: Tokens, id: string, patch: Json): Promise<void>;
}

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

class LegacyBackend implements Backend {
  readonly id = 'legacy' as const;
  readonly base = 'https://api.daikinskyport.com';
  async login(email: string, password: string): Promise<Tokens> {
    const r = (await call(this.base, 'POST', '/users/auth/login', { body: { email, password } })) as Json;
    if (typeof r.accessToken !== 'string') throw new CloudError('login: unexpected response', 'other');
    return {
      access: r.accessToken,
      refresh: r.refreshToken as string | undefined,
      expiresAt: Date.now() + num(r.accessTokenExpiresIn, 3600) * 1000,
    };
  }
  async refresh(email: string, t: Tokens): Promise<Tokens> {
    if (!t.refresh) throw new CloudError('no refresh token', 'auth');
    const r = (await call(this.base, 'POST', '/users/auth/token', {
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
    const r = await call(this.base, 'GET', '/devices', { token: t.access });
    return (Array.isArray(r) ? r : []).map((d: Json) => ({
      id: String(d.id),
      name: asText(d.name) || 'Thermostat',
      model: d.model as string,
      firmware: d.firmwareVersion as string,
    }));
  }
  async data(t: Tokens, id: string): Promise<Json> {
    return (await call(this.base, 'GET', `/deviceData/${encodeURIComponent(id)}`, { token: t.access })) as Json;
  }
  async write(t: Tokens, id: string, patch: Json): Promise<void> {
    await call(this.base, 'PUT', `/deviceData/${encodeURIComponent(id)}`, { token: t.access, body: patch });
  }
}

/** Temperature keys that the new host sends in raw units (°C = 0.5 × raw − 40). */
const RAW_TEMP_KEY = /^(temp(Indoor|Outdoor)|[hc]sp(Home|Active|Sched|Away)|tempSPM(in|ax))$/;

/**
 * api.skyportcloud.com. Endpoint shapes are community reverse-engineered (daikinskyport issue #156) and
 * NOT yet verified by us: reads are supported, cloud writes are disabled until verified (local handles control).
 */
class SkyportBackend implements Backend {
  readonly id = 'skyport' as const;
  readonly base = 'https://api.skyportcloud.com';
  private static tokens(r: Json, old?: Tokens): Tokens {
    const access = (r.AccessToken ?? r.accessToken) as string | undefined;
    if (typeof access !== 'string') throw new CloudError('unexpected token response', 'other');
    return {
      access,
      refresh: ((r.RefreshToken ?? r.refreshToken) as string | undefined) ?? old?.refresh,
      expiresAt: Date.now() + num(r.ExpiresIn ?? r.accessTokenExpiresIn, 3600) * 1000,
    };
  }
  async login(email: string, password: string): Promise<Tokens> {
    return SkyportBackend.tokens(
      (await call(this.base, 'POST', '/users/auth/login', { body: { email, password } })) as Json,
    );
  }
  async refresh(email: string, t: Tokens): Promise<Tokens> {
    if (!t.refresh) throw new CloudError('no refresh token', 'auth');
    const r = (await call(this.base, 'POST', '/users/auth/token', {
      token: t.access,
      body: { email, refreshToken: t.refresh },
    })) as Json;
    return SkyportBackend.tokens(r, t);
  }
  async devices(t: Tokens): Promise<CloudDevice[]> {
    const r = await call(this.base, 'GET', '/devices', { token: t.access });
    const list = Array.isArray(r) ? r : Array.isArray((r as Json)?.devices) ? ((r as Json).devices as Json[]) : [];
    return list.map((d: Json) => ({
      id: String(d._id ?? d.id),
      name: asText(d.name) || 'Thermostat',
      model: d.model as string,
      firmware: (d.firmwareVersion ?? d.firmware) as string,
    }));
  }
  async data(t: Tokens, id: string): Promise<Json> {
    const raw = (await call(this.base, 'GET', `/devices/${encodeURIComponent(id)}/live`, { token: t.access })) as Json;
    const flat: Json = raw && typeof raw.data === 'object' && raw.data ? { ...(raw.data as Json) } : { ...raw };
    for (const [k, v] of Object.entries(flat)) {
      if (!RAW_TEMP_KEY.test(k)) continue;
      const c = rawTemp(v);
      if (c === undefined) delete flat[k];
      else flat[k] = c;
    }
    return flat;
  }
  write(): Promise<void> {
    return Promise.reject(new CloudError('cloud control is not yet supported on api.skyportcloud.com', 'unsupported'));
  }
}

export interface CloudSessionOptions {
  email: string;
  password: string;
  storageDir: string;
  log: { info(m: string): void; warn(m: string): void; debug(m: string): void };
}

/**
 * Login + token management with host detection and login back-off.
 * Tokens (never the password) are cached in Homebridge's storage folder with mode 0600.
 */
export class CloudSession {
  private backends: Record<HostId, Backend> = { legacy: new LegacyBackend(), skyport: new SkyportBackend() };
  private host?: HostId;
  private tokens?: Tokens;
  private loginLock?: Promise<void>;
  private authFailures = 0;
  private blockedUntil = 0;
  private readonly cacheFile: string;

  constructor(private readonly o: CloudSessionOptions) {
    const key = createHash('sha256').update(o.email.trim().toLowerCase()).digest('hex').slice(0, 12);
    this.cacheFile = path.join(o.storageDir, `daikin-one-hybrid-${key}.json`);
  }

  get activeHost(): HostId | undefined {
    return this.host;
  }
  get canWrite(): boolean {
    return this.host === 'legacy';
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

  private async withAuth<T>(fn: (b: Backend, t: Tokens) => Promise<T>): Promise<T> {
    await this.ensureLogin();
    try {
      return await fn(this.backends[this.host!], this.tokens!);
    } catch (e) {
      if (!(e instanceof CloudError) || e.kind !== 'auth') throw e;
      this.tokens = undefined; // token rejected: one fresh login, then retry once
      await this.ensureLogin();
      return fn(this.backends[this.host!], this.tokens!);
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
    if (this.tokens?.refresh && this.host) {
      try {
        this.tokens = await this.backends[this.host].refresh(this.o.email, this.tokens);
        await this.saveCache();
        return;
      } catch (e) {
        this.o.log.debug(`token refresh failed (${(e as Error).message}); signing in again`);
      }
    }
    // 2) full login: preferred host first, then the other one
    const order: HostId[] = this.host === 'skyport' ? ['skyport', 'legacy'] : ['legacy', 'skyport'];
    let authRejected = 0;
    let lastErr: Error | undefined;
    for (const h of order) {
      for (const email of uniq([this.o.email.trim(), this.o.email.trim().toLowerCase()])) {
        try {
          this.tokens = await this.backends[h].login(email, this.o.password);
          if (h !== this.host)
            this.o.log.info(`Daikin cloud: signed in on ${this.backends[h].base.replace('https://', '')}`);
          this.host = h;
          this.authFailures = 0;
          await this.saveCache();
          return;
        } catch (e) {
          lastErr = e as Error;
          if (e instanceof CloudError && e.kind === 'auth') {
            authRejected++;
            continue;
          }
          break; // network/server problem on this host: try the other host
        }
      }
    }
    this.tokens = undefined;
    if (authRejected > 0 && lastErr instanceof CloudError && lastErr.kind === 'auth') {
      // Back off hard so the account is never locked: 15 min, 30, 60 … max 6 h.
      this.authFailures++;
      const mins = Math.min(360, 15 * 2 ** (this.authFailures - 1));
      this.blockedUntil = Date.now() + mins * 60_000;
      throw new CloudError(
        `Daikin rejected the email/password on both cloud servers. Next attempt in ${mins} min. ` +
          'Check the login in the plugin settings (it must work in the Skyport Home / Daikin One Home app).',
        'auth',
      );
    }
    throw lastErr ?? new CloudError('sign-in failed', 'transient');
  }

  private async loadCache(): Promise<void> {
    try {
      const c = JSON.parse(await fs.readFile(this.cacheFile, 'utf8')) as { host?: HostId; tokens?: Tokens };
      if (c.host === 'legacy' || c.host === 'skyport') this.host = c.host;
      if (c.tokens?.access) this.tokens = c.tokens;
    } catch {
      /* no cache yet */
    }
  }

  private async saveCache(): Promise<void> {
    try {
      await fs.writeFile(this.cacheFile, JSON.stringify({ host: this.host, tokens: this.tokens }), { mode: 0o600 });
    } catch (e) {
      this.o.log.debug(`could not save token cache: ${(e as Error).message}`);
    }
  }
}

const uniq = <T>(a: T[]): T[] => [...new Set(a)];

/** Used by the setup screen: which host accepts this login, and which devices are on it. */
export async function probeLogin(
  email: string,
  password: string,
): Promise<{ host?: HostId; devices: CloudDevice[]; error?: string }> {
  const backends: Backend[] = [new LegacyBackend(), new SkyportBackend()];
  let error = 'Daikin rejected this email/password on both cloud servers.';
  for (const b of backends) {
    try {
      const t = await b.login(email.trim(), password);
      let devices: CloudDevice[] = [];
      try {
        devices = await b.devices(t);
      } catch (e) {
        error = (e as Error).message;
      }
      return { host: b.id, devices };
    } catch (e) {
      if (!(e instanceof CloudError && e.kind === 'auth')) error = (e as Error).message;
    }
  }
  return { devices: [], error };
}
