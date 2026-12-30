import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

/** The cloud behind Daikin's own SkyportHome app, and the only address the Daikin login is ever sent to. */
const BASE = 'https://api.daikinskyport.com';
/** Written to the token file. Tokens saved for any other server (before 0.4.1) are not used. */
const HOST_ID = 'legacy';
/**
 * A renewal that fails for a network or server reason is tried once more at the next call. The second failure in a
 * row goes on to the password sign-in, so a server that answers an old token with an error costs one call, not hours.
 */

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
      // Daikin's API never redirects. Following one would carry the login or the token to another address.
      redirect: 'error',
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
    // The error's own words, unless they could quote what was sent (a header value that could not be used).
    const said = (e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message;
    throw new CloudError(
      `${method} ${p}: ${/bearer|header/i.test(said) ? 'the request could not be made' : said}`,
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
  // The server's own words, as one short line: never a page of text or line breaks in the log.
  const said = json && typeof json === 'object' ? asText((json as Json).message ?? (json as Json).error) : '';
  // An e-mail address in it (should Daikin ever repeat the login there) is left out.
  const msg = said
    .replace(/\S+@\S+/g, '(e-mail)')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  // Never include request bodies (credentials) in errors.
  const where = `${method} ${p}: HTTP ${res.status}${msg ? ` ${msg}` : ''}`;
  const worded = /NotAuthorized|authorization_expired|UserNotFound/i.test(said);
  if (res.status === 401 || res.status === 403 || worded) {
    // A refusal is Daikin's own answer: JSON. A 401 or 403 with a page of HTML, or with nothing, comes from something
    // in front of Daikin (a gateway, a firewall) and says nothing about the token or the password.
    const own = worded || (!!json && typeof json === 'object');
    throw new CloudError(where, own ? 'auth' : 'transient', res.status);
  }
  if (/DeviceOffline/i.test(said)) throw new CloudError(where, 'offline', res.status);
  if (res.status === 404) throw new CloudError(where, 'unsupported', 404);
  if (res.status === 429 || res.status >= 500) throw new CloudError(where, 'transient', res.status);
  throw new CloudError(where, 'other', res.status);
}

const num = (v: unknown, d: number): number => (typeof v === 'number' ? v : typeof v === 'string' && v ? Number(v) : d);
/**
 * How long a token is good for, in seconds. A value that is no number, or shorter than ten minutes, would put a
 * renewal or a sign-in before every single request: such an answer is taken as the usual hour.
 */
const lifetime = (v: unknown): number => {
  const n = num(v, 3600);
  return Number.isFinite(n) && n >= 600 ? n : 3600;
};

/**
 * A token as it can be sent: printable characters without spaces. One with a line break in it (a damaged file)
 * could not be sent at all, and the error for it would carry the token into the log.
 */
const usable = (v: unknown): v is string => typeof v === 'string' && /^[\x21-\x7e]+$/.test(v);

class DaikinCloud {
  async login(email: string, password: string): Promise<Tokens> {
    const r = (await call(BASE, 'POST', '/users/auth/login', { body: { email, password } })) as Json;
    if (!usable(r.accessToken)) throw new CloudError('login: unexpected response', 'other');
    return {
      access: r.accessToken,
      refresh: usable(r.refreshToken) ? r.refreshToken : undefined,
      expiresAt: Date.now() + lifetime(r.accessTokenExpiresIn) * 1000,
    };
  }
  async refresh(email: string, t: Tokens): Promise<Tokens> {
    if (!t.refresh) throw new CloudError('no refresh token', 'auth');
    const r = (await call(BASE, 'POST', '/users/auth/token', {
      body: { email, refreshToken: t.refresh },
    })) as Json;
    if (!usable(r.accessToken)) throw new CloudError('refresh: unexpected response', 'auth');
    return {
      access: r.accessToken,
      refresh: usable(r.refreshToken) ? r.refreshToken : t.refresh,
      expiresAt: Date.now() + lifetime(r.accessTokenExpiresIn) * 1000,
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
      model: asText(d.model) || undefined,
      firmware: asText(d.firmwareVersion) || undefined,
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
/** A wait after failures of one kind of sign-in request. */
interface Wait {
  notBefore: number;
  failures: number;
  /** Which kind of failure the count is for: a new kind starts its own count. */
  ladder?: 'slow' | 'server' | 'network';
}

/**
 * Login + token management.
 *
 * The rules, in the order they are applied:
 * - A saved token that is still good is used as it is.
 * - A token that runs out, or that Daikin refuses, is renewed with the saved renewal token. The password is sent
 *   only when there is no renewal token, when Daikin refuses it, or when the renewal has failed twice in a row.
 * - Each kind of request has its own wait after a failure that is not a refusal: when the request never reached
 *   Daikin, 1 minute doubling to 5; after a server error or an unreadable answer, 1 minute doubling to an hour; when
 *   Daikin says to slow down ("too many requests", "locked"), 15 minutes doubling to 2 hours.
 * - A refused password (Daikin's own answer) waits 15 minutes doubling to 6 hours, so the account is never locked.
 * - A request that is still refused with a renewed token (a thermostat that left the account) is not the token's
 *   fault: that one request is left alone for an hour, without a renewal for each of its readings. Others go on.
 * - Every wait ends at once when a sign-in or a renewal works, or when the password is changed.
 * - The waits are kept in the token file, so that a restart or the settings screen does not send the password again.
 * Tokens (never the password) are cached in Homebridge's storage folder with mode 0600.
 */
export class CloudSession {
  private readonly cloud = new DaikinCloud();
  private tokens?: Tokens;
  /** When the token in use was handed out (0: read from the file). */
  private loginLock?: Promise<void>;
  private cacheRead = false;
  /** The password was refused by Daikin: not sent again before `until`. */
  private refused = { until: 0, failures: 0 };
  private password: Wait = { notBefore: 0, failures: 0 };
  private renewal: Wait = { notBefore: 0, failures: 0 };
  private passwordFailKind: CloudError['kind'] = 'transient';
  /** Daikin took the e-mail address only in lower case. */
  private lowerCaseEmail = false;
  /** A request that was refused with a token just handed out: no new sign-in for it before this time. */
  private readonly refusedRequests = new Map<string, number>();
  private readonly cacheFile: string;

  constructor(private readonly o: CloudSessionOptions) {
    const key = createHash('sha256').update(o.email.trim().toLowerCase()).digest('hex').slice(0, 12);
    this.cacheFile = path.join(o.storageDir, `daikin-one-hybrid-${key}.json`);
  }

  /** No sign-in is tried before this time (0: nothing is waited for). */
  get loginBlockedUntil(): number {
    const now = Date.now();
    if (this.refused.until > now) return this.refused.until;
    if (!this.tokens?.refresh) return this.password.notBefore > now ? this.password.notBefore : 0;
    // With a renewal token, a sign-in sends nothing only while the renewal and the password both wait.
    if (!this.good() && this.renewal.notBefore > now && this.password.notBefore > now)
      return Math.min(this.renewal.notBefore, this.password.notBefore);
    return 0;
  }

  async devices(): Promise<CloudDevice[]> {
    return this.withAuth('list', (b, t) => b.devices(t));
  }
  async data(id: string): Promise<Json> {
    return this.withAuth(id, (b, t) => b.data(t, id));
  }
  async write(id: string, patch: Json): Promise<void> {
    return this.withAuth(id, (b, t) => b.write(t, id, patch));
  }

  private lastClock = 0;
  /** The system clock was set back: every wait noted before would last longer by that step. They start anew. */
  private clockCheck(): void {
    const now = Date.now();
    if (now + 60_000 < this.lastClock) {
      const step = this.lastClock - now;
      for (const w of [this.password, this.renewal]) w.notBefore = Math.max(0, w.notBefore - step);
      this.refused.until = Math.max(0, this.refused.until - step);
      this.refusedRequests.clear();
    }
    this.lastClock = now;
  }

  private async withAuth<T>(key: string, fn: (b: DaikinCloud, t: Tokens) => Promise<T>): Promise<T> {
    this.clockCheck();
    await this.ensureLogin();
    const used = this.tokens!;
    const refusal = (e: unknown): e is CloudError => e instanceof CloudError && e.kind === 'auth';
    /** A refusal that a new token did not cure is not about the token. */
    const notTheToken = (e: CloudError): CloudError => new CloudError(e.message, 'other', e.status);
    try {
      const r = await fn(this.cloud, used);
      this.refusedRequests.delete(key); // it works: an earlier refusal of this request says nothing any more
      return r;
    } catch (e) {
      if (!refusal(e)) throw e;
      const now = Date.now();
      if (this.tokens && this.tokens.access !== used.access) {
        // Another request has renewed the token meanwhile: use that one.
      } else {
        // This request was refused even with a new token within the last hour: it is not the token. (A thermostat
        // that is no longer on the account answers like this.) Renewing for each of its readings would only cost
        // requests. The account's other requests are not held back by it.
        if ((this.refusedRequests.get(key) ?? 0) > now) throw notTheToken(e);
        // The token is refused: it is renewed (with the saved renewal token; the password only if that fails),
        // also when it is only minutes old (Daikin can end a token early). Once per request and hour at most,
        // noted before the renewal is tried, so that a renewal which fails cannot be asked for at every reading.
        this.refusedRequests.set(key, now + 3600_000);
        // The token's real end is kept once, however many refused requests ask for the renewal together.
        if (this.tokens) {
          this.heldExpiry ??= { access: this.tokens.access, expiresAt: this.tokens.expiresAt };
          this.tokens = { ...this.tokens, expiresAt: 0 };
        }
        try {
          await this.ensureLogin();
        } catch (le) {
          // The renewal did not get through (network, server). The token is taken as it was: for the other
          // requests it may be perfectly good. This request asks for a renewal again as soon as the sign-in's own
          // waits allow one (a minute at least, a quarter of an hour at most).
          // (Whatever went wrong: a token that is still the same one gets its real end back.)
          const held = this.heldExpiry;
          if (held && this.tokens?.access === held.access) this.tokens = { ...this.tokens, expiresAt: held.expiresAt };
          this.heldExpiry = undefined;
          // This request asks for a sign-in again when the sign-in's own waits allow one (a minute at least, a
          // quarter of an hour at most), whatever kind of answer the sign-in got: the token may really be ended.
          const after = Date.now();
          const next = Math.max(
            after + 60_000,
            this.refused.until,
            this.renewal.notBefore,
            this.tokens?.refresh ? 0 : this.password.notBefore,
          );
          this.refusedRequests.set(key, Math.min(after + 15 * 60_000, next));
          throw le;
        }
      }
      try {
        const r = await fn(this.cloud, this.tokens!);
        this.refusedRequests.delete(key);
        return r;
      } catch (again) {
        if (!refusal(again)) throw again;
        this.refusedRequests.set(key, now + 3600_000);
        throw notTheToken(again);
      }
    }
  }

  private good(): boolean {
    return !!this.tokens && this.tokens.expiresAt - Date.now() > 5 * 60_000;
  }

  private ensureLogin(): Promise<void> {
    if (this.cacheRead && this.good()) return Promise.resolve();
    this.loginLock ??= this.doLogin().finally(() => {
      this.loginLock = undefined;
    });
    return this.loginLock;
  }

  /** The last sign-in problem written to the log, so that a long outage is one line and not one per try. */
  private warned = { reason: '', mins: 0 };

  /** Start the wait after a failure that is not a refusal. */
  private fail(w: Wait, e: unknown): number {
    const status = e instanceof CloudError ? e.status : undefined;
    const kind = e instanceof CloudError ? e.kind : 'transient';
    const slowDown = status === 429 || (kind === 'other' && status !== undefined && status >= 400 && status < 500);
    const reached = status !== undefined || kind !== 'transient'; // an answer came back, whatever it was
    // Each kind of failure counts for itself: hours without internet must not make the first "too many requests"
    // afterwards wait as if it were the twentieth.
    const ladder = slowDown ? 'slow' : reached ? 'server' : 'network';
    if (w.ladder !== ladder) w.failures = 0;
    w.ladder = ladder;
    w.failures++;
    const mins = slowDown
      ? Math.min(120, 15 * 2 ** (w.failures - 1))
      : Math.min(reached ? 60 : 5, 2 ** (w.failures - 1));
    w.notBefore = Date.now() + mins * 60_000;
    return mins;
  }

  /** A sign-in or a renewal worked: nothing is waited for any more. */
  private renewalFailedOnce = false;
  /** The end of a token that a refused request has set aside to force a renewal. */
  private heldExpiry?: { access: string; expiresAt: number };
  private worked(): void {
    this.renewalFailedOnce = false;
    this.heldExpiry = undefined;
    this.warned = { reason: '', mins: 0 };
    this.refused = { until: 0, failures: 0 };
    this.password = { notBefore: 0, failures: 0 };
    this.renewal = { notBefore: 0, failures: 0 };
  }

  private async doLogin(): Promise<void> {
    if (!this.cacheRead) await this.loadCache();
    if (this.good()) return; // the saved token is still good: no request at all
    const now = Date.now();
    const at = (t: number): string => new Date(t).toLocaleTimeString();

    // 1) Renew with the saved renewal token.
    if (this.tokens?.refresh) {
      if (now < this.renewal.notBefore) {
        if (now < Math.max(this.refused.until, this.password.notBefore))
          throw new CloudError(`renewing the sign-in is tried again at ${at(this.renewal.notBefore)}`, 'transient');
      } else {
        try {
          const typed = this.o.email.trim();
          this.tokens = await this.cloud.refresh(this.lowerCaseEmail ? typed.toLowerCase() : typed, this.tokens);
          this.worked();
          await this.saveCache();
          return;
        } catch (e) {
          if (!(e instanceof CloudError && e.kind === 'transient')) {
            // Daikin refuses this renewal token (or answers it with "bad request"): it is of no more use. On to
            // the password.
            this.tokens = { ...this.tokens, refresh: undefined };
            this.renewal = { notBefore: 0, failures: 0 };
          } else {
            // A network or server problem is no reason to send the password: the first one is only reported. From
            // the second in a row the renewal waits, and the password is tried, so that a server which answers an
            // old token with an error cannot keep the cloud out for good.
            if (!this.renewalFailedOnce) {
              this.renewalFailedOnce = true;
              throw e;
            }
            this.fail(this.renewal, e);
            await this.saveCache();
            this.o.log.debug(`token refresh failed (${(e as Error).message}); signing in again`);
          }
        }
      }
    }

    // 2) The password.
    if (now < this.refused.until) {
      throw new CloudError(`sign-in paused until ${at(this.refused.until)} after failed attempts`, 'auth');
    }
    if (now < this.password.notBefore) {
      // The same kind as the failure itself, so that it is logged once and not at every try.
      throw new CloudError(`sign-in is tried again at ${at(this.password.notBefore)}`, this.passwordFailKind);
    }
    let lastErr: Error | undefined;
    let refusal: Error | undefined;
    const typed = this.o.email.trim();
    const spellings = this.lowerCaseEmail ? [typed.toLowerCase(), typed] : [typed, typed.toLowerCase()];
    for (const email of uniq(spellings)) {
      try {
        this.tokens = await this.cloud.login(email, this.o.password);
        this.lowerCaseEmail = email !== typed;
        this.worked();
        await this.saveCache();
        return;
      } catch (e) {
        lastErr = e as Error;
        if (!(e instanceof CloudError && e.kind === 'auth')) break; // network or server problem, not the login
        refusal = lastErr;
      }
    }
    // Refused in one spelling counts as refused, whatever the other spelling ran into: the refusal's long pause
    // is what keeps the account from being locked.
    if (!refusal) {
      // Not a refusal of the password. The saved token stays (a renewal may work again), and the password waits.
      const mins = this.fail(this.password, lastErr);
      this.passwordFailKind = lastErr instanceof CloudError ? lastErr.kind : 'transient';
      await this.saveCache();
      // Said when the reason is new or the wait has grown; not again at every try of a long outage.
      const reason = (lastErr?.message ?? 'no answer').replace(/\d+/g, '#');
      const line = `Daikin sign-in did not work (${lastErr?.message ?? 'no answer'}). It is tried again at ${at(this.password.notBefore)}.`;
      if (mins >= 5 && (reason !== this.warned.reason || mins > this.warned.mins)) {
        this.warned = { reason, mins };
        this.o.log.warn(`${line}${mins >= 5 && mins < 15 ? ' The plugin keeps trying by itself.' : ''}`);
      } else this.o.log.debug(line);
      throw lastErr ?? new CloudError('sign-in failed', 'transient');
    }
    // Back off hard so the account is never locked: 15 min, 30, 60 … max 6 h.
    // The address as typed was refused, but the lower-case spelling ran into something else (no answer, a server
    // error): the password may well be right. The same long wait, but the saved token stays and the words differ.
    const halfTried = lastErr !== refusal;
    if (!halfTried) this.tokens = undefined;
    this.refused.failures++;
    const mins = Math.min(360, 15 * 2 ** (this.refused.failures - 1));
    this.refused.until = Date.now() + mins * 60_000;
    await this.saveCache();
    if (halfTried)
      throw new CloudError(
        `Daikin refused the e-mail address as typed, and its lower-case spelling could not be tried (${lastErr?.message ?? 'no answer'}). Next attempt in ${mins} min.`,
        'auth',
      );
    throw new CloudError(
      `Daikin rejected the email/password. Next attempt in ${mins} min. ` +
        'Check the login in the plugin settings (it must work in the Skyport Home / Daikin One Home app).',
      'auth',
    );
  }

  /**
   * Tells a changed password apart, so that a corrected one is tried at once. Four characters of a hash: enough for
   * that, and of no use for guessing the password from the file.
   */
  private get passwordMark(): string {
    const text = `${this.o.email.trim().toLowerCase()}\n${this.o.password}`;
    return createHash('sha256').update(text).digest('hex').slice(0, 4);
  }

  private async loadCache(): Promise<void> {
    this.cacheRead = true;
    try {
      const c = JSON.parse(await fs.readFile(this.cacheFile, 'utf8')) as {
        host?: string;
        tokens?: Tokens;
        lowerCaseEmail?: boolean;
        pause?: Record<string, unknown>;
      } | null;
      if (!c || c.host !== HOST_ID) return;
      if (!this.tokens && usable(c.tokens?.access)) {
        const t = c.tokens;
        this.tokens = {
          access: t.access,
          refresh: usable(t.refresh) ? t.refresh : undefined,
          expiresAt: typeof t.expiresAt === 'number' && Number.isFinite(t.expiresAt) ? t.expiresAt : 0,
        };
      }
      this.lowerCaseEmail = c.lowerCaseEmail === true;
      const p = c.pause;
      if (!p || p.mark !== this.passwordMark) return; // another password: its waits do not count
      const count = (v: unknown): number =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(10, v)) : 0;
      // Never longer than the longest wait from now, whatever the file says (a clock that was set back).
      const time = (v: unknown, maxMs: number): number =>
        typeof v === 'number' && Number.isFinite(v) ? Math.min(v, Date.now() + maxMs) : 0;
      const ladder = (v: unknown): Wait['ladder'] =>
        v === 'slow' || v === 'server' || v === 'network' ? v : undefined;
      this.refused = { until: time(p.refusedUntil, 6 * 3600_000), failures: count(p.refusedFailures) };
      this.password = {
        notBefore: time(p.passwordNotBefore, 6 * 3600_000),
        failures: count(p.passwordFailures),
        ladder: ladder(p.passwordLadder),
      };
      this.renewal = {
        notBefore: time(p.renewalNotBefore, 6 * 3600_000),
        failures: count(p.renewalFailures),
        ladder: ladder(p.renewalLadder),
      };
    } catch {
      /* no cache yet */
    }
  }

  private async saveCache(): Promise<void> {
    try {
      const pause = {
        mark: this.passwordMark,
        refusedUntil: this.refused.until,
        refusedFailures: this.refused.failures,
        passwordNotBefore: this.password.notBefore,
        passwordFailures: this.password.failures,
        renewalNotBefore: this.renewal.notBefore,
        renewalFailures: this.renewal.failures,
        passwordLadder: this.password.ladder,
        renewalLadder: this.renewal.ladder,
      };
      const out = { host: HOST_ID, tokens: this.tokens, lowerCaseEmail: this.lowerCaseEmail, pause };
      await fs.writeFile(this.cacheFile, JSON.stringify(out), { mode: 0o600 });
      await fs.chmod(this.cacheFile, 0o600); // the mode above only counts when the file is new
    } catch (e) {
      this.o.log.debug(`could not save token cache: ${(e as Error).message}`);
    }
  }

  /**
   * The user signed in by hand on the settings screen and Daikin took it: keep that token, and end every wait, so
   * that the plugin connects at its next start instead of sitting out an old pause.
   */
  async adopt(tokens: Tokens, emailUsed: string): Promise<void> {
    this.cacheRead = true;
    this.tokens = tokens;
    this.lowerCaseEmail = emailUsed !== this.o.email.trim();
    this.worked();
    await this.saveCache();
  }
}

const uniq = <T>(a: T[]): T[] => [...new Set(a)];

/**
 * Token files of accounts that are not in use any more (after "Sign out", or another e-mail): removed, so that no
 * working renewal token stays in the storage folder and its backups. Only files this plugin wrote for tokens.
 */
export async function removeOldTokenFiles(storageDir: string, email?: string): Promise<void> {
  const keep = email
    ? `daikin-one-hybrid-${createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 12)}.json`
    : undefined;
  const names = await fs.readdir(storageDir).catch(() => [] as string[]);
  for (const f of names) {
    if (f === keep || !/^daikin-one-hybrid-[0-9a-f]{12}\.json$/.test(f)) continue;
    const file = path.join(storageDir, f);
    // Each file for itself: one that cannot be read must not keep the others from being looked at.
    try {
      const text = await fs.readFile(file, 'utf8');
      const parsed = ((): { host?: unknown; tokens?: unknown } | null | 'cut' => {
        try {
          return JSON.parse(text) as { host?: unknown; tokens?: unknown } | null;
        } catch {
          return 'cut'; // a token file that was cut off while being written
        }
      })();
      if (parsed === 'cut' || (parsed && parsed.host === HOST_ID && 'tokens' in parsed)) await fs.unlink(file);
    } catch {
      /* not readable: left alone */
    }
  }
}

/** Used by the setup screen: does Daikin accept this login, and which devices are on it. */
export async function probeLogin(
  email: string,
  password: string,
  storageDir?: string,
): Promise<{ ok: boolean; devices: CloudDevice[]; error?: string }> {
  const cloud = new DaikinCloud();
  let tokens: Tokens;
  let used = email.trim();
  try {
    tokens = await cloud.login(email.trim(), password).catch((e: unknown) => {
      // Daikin takes some addresses only in lower case; the plugin tries that too, so the button does as well.
      const lower = email.trim().toLowerCase();
      if (!(e instanceof CloudError && e.kind === 'auth') || lower === email.trim()) throw e;
      used = lower;
      // What Daikin said about the login counts, not a network problem at the second try.
      return cloud.login(lower, password).catch((second: unknown) => {
        if (second instanceof CloudError && second.kind === 'auth') throw second;
        throw new CloudError(
          'Daikin refused the e-mail address as typed, and its lower-case spelling could not be tried just now. Try again in a moment.',
          'transient',
        );
      });
    });
  } catch (e) {
    const rejected = e instanceof CloudError && e.kind === 'auth';
    return { ok: false, devices: [], error: rejected ? 'Daikin rejected this email/password.' : (e as Error).message };
  }
  if (storageDir) {
    const quiet = { info() {}, warn() {}, debug() {} };
    await new CloudSession({ email, password, storageDir, log: quiet }).adopt(tokens, used).catch(() => {});
  }
  return { ok: true, devices: await cloud.devices(tokens).catch(() => []) };
}
