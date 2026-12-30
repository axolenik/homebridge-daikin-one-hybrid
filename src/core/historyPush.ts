import type { HistoryRow } from './history.js';

export interface PushSettings {
  enabled?: boolean;
  url?: string;
  /** Optional access key, sent as "Authorization: Bearer <key>". */
  key?: string;
}

const MAX_WAITING = 500; // about a day of readings
const BATCH = 100;
const TIMEOUT_MS = 10_000;

const MODE: Record<number, string> = { 0: 'off', 1: 'heat', 2: 'cool', 3: 'auto', 4: 'emergency heat' };
const STATE: Record<number, string> = {
  1: 'cooling',
  2: 'dehumidifying',
  3: 'heating',
  4: 'fan',
  5: 'idle',
  6: 'waiting to cool',
  7: 'waiting to heat',
  8: 'backup heat',
  9: 'dehumidifier running',
};
const flag = (v: 0 | 1 | undefined): boolean | undefined => (v === undefined ? undefined : v === 1);

/** A saved reading with readable names, for the user's own server. Temperatures in °C. */
export function readableRow(r: HistoryRow): Record<string, unknown> {
  return {
    time: new Date(r.t).toISOString(),
    indoorTemperature: r.it,
    indoorHumidity: r.ih,
    outdoorTemperature: r.ot,
    outdoorHumidity: r.oh,
    outdoorUnitTemperature: r.ut,
    mode: r.md === undefined ? undefined : (MODE[r.md] ?? String(r.md)),
    heatSetpoint: r.hs,
    coolSetpoint: r.cs,
    humidityTarget: r.ht,
    systemState: r.run === undefined ? undefined : (STATE[r.run] ?? String(r.run)),
    heatDemand: r.hd,
    coolDemand: r.cd,
    quietMode: flag(r.qa),
    indoorAirLevel: r.aq,
    particlesLevel: r.pl,
    particles: r.pv,
    chemicalsLevel: r.vl,
    chemicals: r.vv,
    outdoorAqi: r.oa,
    outdoorPm25: r.op,
    oneClean: flag(r.oc),
    oneCleanBy: r.ocBy,
    away: flag(r.aw),
    schedule: r.sc === undefined ? undefined : ['off', 'following', 'on hold'][r.sc],
    faults: r.fa,
    localConnection: flag(r.lc),
    cloudConnection: flag(r.cc),
    airflow: r.af,
    airflowRequested: r.ar,
    compressorSpeed: r.cr,
    outdoorUnitStatus: r.os,
  };
}

/** The address as given, or undefined when it is not a usable http(s) address. */
export function pushUrl(s: PushSettings | undefined): URL | undefined {
  try {
    const u = new URL((s?.url ?? '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : undefined;
  } catch {
    return undefined;
  }
}

/** One POST. Redirects are refused, so readings and the key only ever go to the address the user entered. */
export async function postReadings(s: PushSettings, body: Record<string, unknown>): Promise<void> {
  const url = pushUrl(s);
  if (!url) throw new Error('the address must start with http:// or https://');
  const key = s.key?.trim();
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ source: 'homebridge-daikin-one-hybrid', ...body }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    throw new Error(err.name === 'TimeoutError' ? 'no answer' : (err.cause?.code ?? 'could not connect'), { cause: e });
  }
  await res.body?.cancel();
  if (!res.ok) throw new Error(`it answered ${res.status}`);
}

/**
 * Optional: a copy of each saved reading to the user's own server. Off unless switched on. Unsent readings wait in
 * memory (the oldest are dropped past MAX_WAITING) and go with the next reading. Never affects the thermostat.
 */
export class HistoryPush {
  private waiting: HistoryRow[] = [];
  private busy = false;
  private failing = false;
  constructor(
    private readonly thermostat: string,
    private settings: PushSettings | undefined,
    private readonly log: { info(m: string): void; warn(m: string): void },
  ) {
    this.checkAddress();
  }

  update(s: PushSettings | undefined): void {
    this.settings = s;
    this.failing = false;
    if (!s?.enabled) this.waiting = [];
    this.checkAddress();
  }

  get waitingCount(): number {
    return this.waiting.length;
  }

  private checkAddress(): void {
    if (this.settings?.enabled && !pushUrl(this.settings))
      this.log.warn('History: "Send to my server" is on, but its address is missing or not valid. Nothing is sent.');
  }

  async add(row: HistoryRow): Promise<void> {
    if (!this.settings?.enabled || !pushUrl(this.settings)) return;
    this.waiting.push(row);
    if (this.waiting.length > MAX_WAITING) this.waiting.splice(0, this.waiting.length - MAX_WAITING);
    await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.waiting.length && this.settings?.enabled) {
        const batch = this.waiting.slice(0, BATCH);
        await postReadings(this.settings, { thermostat: this.thermostat, readings: batch.map(readableRow) });
        const sent = new Set(batch);
        this.waiting = this.waiting.filter((r) => !sent.has(r));
        if (this.failing) this.log.info('History: your server is reachable again; waiting readings were sent.');
        this.failing = false;
      }
    } catch (e) {
      // Once per outage; the host only, never the full address or the key.
      if (!this.failing)
        this.log.warn(
          `History: could not send to ${pushUrl(this.settings)?.host ?? 'your server'} (${(e as Error).message}). Will keep trying.`,
        );
      this.failing = true;
    } finally {
      this.busy = false;
    }
  }
}
