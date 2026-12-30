import { CoreState, FanMode, Mode } from '../core/types.js';
import { USUAL, saneLimits } from '../core/temperature.js';

/** Raw /query/info payload of Local API v1. */
export interface LocalInfo {
  name: string;
  mode: number;
  availableModes?: number[];
  state: number;
  fan: number;
  fanState?: number;
  tempUnits: number;
  spaceTemp: number;
  heatSetpoint: number;
  coolSetpoint: number;
  coolSetpointMax: number;
  coolSetpointMin: number;
  heatSetpointMax: number;
  heatSetpointMin: number;
  setpointDelta: number;
  spaceHum?: number;
}

export interface LocalRoot {
  api_ver: number;
  type?: string;
  model?: string;
  brand?: string;
  firmware?: string;
}

/** After "Too many requests", wait this long before the next request (then it is accepted). */
export const LOCAL_BUSY_WAIT_MS = 2000;
/** No request waits longer than this for its turn. */
const MAX_WAIT_MS = 5000;

export class LocalApiError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
    /** The thermostat answered "Too many requests": it works, it just needs a moment. */
    readonly busy = false,
  ) {
    super(message);
    this.name = 'LocalApiError';
  }
}

export interface LocalClientOptions {
  timeoutMs?: number;
  /** Minimum gap after a write before the next request (device answers "Too many requests" otherwise). */
  postWriteGapMs?: number;
  /** Minimum gap between any two requests. */
  minGapMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Local API v1 client. One request at a time per thermostat, with spacing after writes,
 * timeouts and error parsing (errors arrive as HTTP 200 + {"error":true}).
 */
export class LocalClient {
  private chain: Promise<unknown> = Promise.resolve();
  private nextAllowedAt = 0;
  private readonly timeoutMs: number;
  private readonly postWriteGapMs: number;
  private readonly minGapMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(
    public host: string,
    public port = 80,
    opts: LocalClientOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 4000;
    this.postWriteGapMs = opts.postWriteGapMs ?? 1500;
    this.minGapMs = opts.minGapMs ?? 250;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get baseUrl(): string {
    const h = this.host.includes(':') && !this.host.startsWith('[') ? `[${this.host}]` : this.host;
    return `http://${h}:${this.port}`;
  }

  getRoot(): Promise<LocalRoot> {
    return this.enqueue(() => this.request('GET', '/') as Promise<LocalRoot>, false);
  }
  getInfo(): Promise<LocalInfo> {
    return this.enqueue(async () => {
      const info = await this.request('GET', '/query/info');
      // An empty answer (or one without the thermostat's own values) is a failed reading, never a state to show or send.
      if (!isLocalInfo(info)) throw new LocalApiError('GET /query/info: empty or incomplete answer', true);
      return info;
    }, false);
  }

  /** Always send mode + both setpoints together: the device checks the Auto deadband against the full set. */
  control(c: { mode: Mode; heatSetpoint: number; coolSetpoint: number; fan?: FanMode }): Promise<void> {
    const body = new URLSearchParams({
      mode: String(c.mode),
      heatSetpoint: c.heatSetpoint.toFixed(1),
      coolSetpoint: c.coolSetpoint.toFixed(1),
    });
    if (c.fan !== undefined) body.set('fan', String(c.fan));
    return this.enqueue(async () => {
      await this.request('POST', '/control', body);
    }, true);
  }

  /** Installer settings the Local API allows: the minimum heat/cool gap in Auto (°C). */
  setSetpointDelta(c: number): Promise<void> {
    const body = new URLSearchParams({ setpointDelta: String(c) });
    return this.enqueue(async () => {
      await this.request('POST', '/settings', body);
    }, true);
  }

  /** How long until the thermostat accepts the next request. */
  get waitMs(): number {
    return Math.min(MAX_WAIT_MS, Math.max(0, this.nextAllowedAt - Date.now()));
  }

  private enqueue<T>(fn: () => Promise<T>, isWrite: boolean): Promise<T> {
    const run = async (): Promise<T> => {
      // Never longer than the longest wait the thermostat asks for: a system clock that was set back would
      // otherwise keep every request waiting for the length of that step.
      const wait = Math.min(MAX_WAIT_MS, this.nextAllowedAt - Date.now());
      if (wait > 0) await sleep(wait);
      try {
        return await fn();
      } finally {
        // Keep a longer wait set by a "busy" answer.
        const now = Date.now();
        if (this.nextAllowedAt - now > MAX_WAIT_MS) this.nextAllowedAt = 0; // noted before the clock was set back
        this.nextAllowedAt = Math.max(this.nextAllowedAt, now + (isWrite ? this.postWriteGapMs : this.minGapMs));
      }
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private async request(method: 'GET' | 'POST', path: string, body?: URLSearchParams): Promise<unknown> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let text: string;
    let status: number;
    try {
      const res = await this.fetchImpl(this.baseUrl + path, {
        method,
        body,
        signal: ctrl.signal,
        headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : undefined,
      });
      status = res.status;
      text = await res.text();
    } catch (e) {
      const msg = (e as Error).name === 'AbortError' ? `timeout after ${this.timeoutMs} ms` : (e as Error).message;
      throw new LocalApiError(`${method} ${path}: ${msg}`, true);
    } finally {
      clearTimeout(timer);
    }
    if (/too many requests/i.test(text) || status === 429) {
      this.nextAllowedAt = Date.now() + LOCAL_BUSY_WAIT_MS;
      throw new LocalApiError(`${method} ${path}: thermostat busy (too many requests)`, true, true);
    }
    if (status === 404)
      throw new LocalApiError(`${method} ${path}: not found (Local API off or unsupported firmware?)`, false);
    if (status < 200 || status >= 300) throw new LocalApiError(`${method} ${path}: HTTP ${status}`, status >= 500);
    if (text.trim() === '') return {}; // successful writes return an empty body
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new LocalApiError(`${method} ${path}: invalid JSON`, true);
    }
    if (json && typeof json === 'object' && (json as { error?: unknown }).error === true) {
      const reason = (json as { reason?: unknown }).reason;
      throw new LocalApiError(
        `${method} ${path}: refused by thermostat${typeof reason === 'string' || typeof reason === 'number' ? ` (${reason})` : ''}`,
        false,
      );
    }
    return json;
  }
}

/** A reading with the values every change is built on: the mode, the room temperature and both set points. */
export function isLocalInfo(v: unknown): v is LocalInfo {
  if (!v || typeof v !== 'object') return false;
  const i = v as Record<string, unknown>;
  // Without these nothing can be shown or sent. The limits and the Auto gap are filled in when they are missing
  // (see localInfoToCore): a thermostat that never sends one of them must not lose its connection over it.
  if (!['mode', 'spaceTemp', 'heatSetpoint', 'coolSetpoint'].every((k) => Number.isFinite(i[k]))) return false;
  // A mode is one of the thermostat's whole numbers: 2.5 or 40 is not a reading.
  return Number.isInteger(i.mode) && (i.mode as number) >= 0 && (i.mode as number) <= 6;
}

/**
 * `fill` gives the limits and the Auto gap for values this answer does not carry: the cloud's values for the same
 * thermostat, or the last ones seen. Without it, Daikin's usual values are used.
 */
export function localInfoToCore(i: LocalInfo, fill?: Pick<CoreState, 'limits' | 'deadband'>): CoreState {
  const num = (v: unknown, other: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : other);
  const fillGap = fill?.deadband ?? USUAL.gap;
  const read = num(i.setpointDelta, fillGap);
  const gap = read > 0 && read <= 10 ? read : fillGap; // 0 or 50 is no gap: the known one stays
  return {
    name: i.name,
    mode: i.mode,
    availableModes: Array.isArray(i.availableModes) ? i.availableModes : [0, 1, 2, 3],
    running: i.state,
    fan: i.fan === 1 || i.fan === 2 ? i.fan : 0,
    indoorTemp: i.spaceTemp,
    indoorHum: typeof i.spaceHum === 'number' && i.spaceHum > 0 && i.spaceHum <= 100 ? i.spaceHum : undefined,
    heatSetpoint: i.heatSetpoint,
    coolSetpoint: i.coolSetpoint,
    limits: localLimits(i, fill?.limits, gap),
    deadband: gap,
    displayUnits: i.tempUnits === 1 ? 'C' : 'F',
  };
}

/**
 * The limits of one answer. A side that is missing or makes no sense (0 on both ends, lower above upper) is taken
 * from `fill` (the cloud's values, or the last ones seen), and only without that from the usual range.
 */
function localLimits(i: LocalInfo, fill: CoreState['limits'] | undefined, gap: number): CoreState['limits'] {
  const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const own = {
    heatMin: n(i.heatSetpointMin),
    heatMax: n(i.heatSetpointMax),
    coolMin: n(i.coolSetpointMin),
    coolMax: n(i.coolSetpointMax),
  };
  const checked = saneLimits(own, gap);
  const base = fill ? saneLimits(fill, gap) : checked;
  const heatOk = checked.heatMin === own.heatMin && checked.heatMax === own.heatMax;
  const coolOk = checked.coolMin === own.coolMin && checked.coolMax === own.coolMax;
  return {
    heatMin: heatOk ? own.heatMin : base.heatMin,
    heatMax: heatOk ? own.heatMax : base.heatMax,
    coolMin: coolOk ? own.coolMin : base.coolMin,
    coolMax: coolOk ? own.coolMax : base.coolMax,
  };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
