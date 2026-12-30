import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** One saved reading (short keys keep the file small: ~90 days ≈ a few MB). Temperatures °C. */
export interface HistoryRow {
  t: number; // ms
  it?: number;
  ih?: number; // indoor temperature, humidity
  ot?: number;
  oh?: number; // outdoor temperature, humidity
  aq?: number; // Daikin indoor overall level 0..3
  pl?: number;
  pv?: number; // particles level, value
  vl?: number;
  vv?: number; // chemicals (VOC) level, value
  ac?: 1; // the indoor air sensor is calibrating: its numbers are not reliable yet
  oa?: number;
  op?: number; // outdoor AQI, PM2.5
  fan?: number; // 0 auto, 1 always on, 2 circulate
  oc?: 0 | 1;
  ocBy?: 'auto' | 'manual';
  ocAuto?: 0 | 1; // One Clean running, who started it, Auto armed
  run?: number; // Daikin equipment status
  hd?: number;
  cd?: number; // heat pump heating / cooling demand, %
  ut?: number; // outdoor unit's own air sensor, °C
  qa?: 0 | 1; // Quiet Mode active
  md?: number; // thermostat mode (0 off, 1 heat, 2 cool, 3 auto, 4 emergency heat)
  hs?: number;
  cs?: number; // heat / cool set points, °C
  ht?: number; // humidity target, %
  aw?: 0 | 1; // Daikin Away
  sc?: 0 | 1 | 2; // schedule: off, following, on hold
  fa?: string; // faults reported now, e.g. "Outdoor unit critical 180"; several joined with "; "
  af?: number;
  ar?: number; // airflow now / requested by the outdoor unit, CFM
  cr?: number; // compressor speed, turns per second
  os?: string; // what the outdoor unit says it is doing
  pw?: number;
  pi?: number; // power now, W: outdoor unit, indoor unit
  ap?: number; // airflow as % of requested: worked out when read (airflowShares), never saved
  ri?: number;
  rf?: number;
  rt?: number;
  rd?: number;
  rq?: number;
  rh?: number; // kept as Daikin sends them and shown nowhere: inverter current, outdoor fan current, target, demand, frequency; the air handler's own heat demand
  lc?: 0 | 1; // local connection held since the last row (only with a local connection set up)
  cc?: 0 | 1; // Daikin cloud answered since the last row; 0 rows hold only what the thermostat itself says
  // The units' own readings, saved to learn what is usual for this system. Temperatures °C.
  ca?: number; // compressor current, A
  fr?: number; // outdoor fan, rpm
  dt?: number; // discharge
  ct?: number; // outdoor coil
  ol?: number; // outdoor liquid line
  xs?: number; // outdoor suction line
  xp?: number; // outdoor suction pressure, PSI
  nl?: number; // indoor liquid line
  ns?: number; // indoor suction line
  np?: number; // indoor refrigerant pressure, PSI
  sh?: number; // superheat, °F
}

export const HISTORY_DAYS = 90;
export const HISTORY_CHOICES = [90, 180, 365] as const;
/** The history length from the settings: one of the choices, 90 days when unset or not valid. */
export const historyDays = (v: unknown): number => HISTORY_CHOICES.find((d) => d === Number(v)) ?? HISTORY_DAYS;
const MIN_GAP_MS = 2.5 * 60_000; // about one row per cloud reading (3 min)
const DAY = 86_400_000;

export const historyFile = (storageDir: string, uuid: string): string =>
  join(storageDir, `daikin-one-hybrid-history-${uuid}.jsonl`);

const AIR_GAP_MS = 10 * 60_000;
/** Daikin renews the requested airflow only every 6 to 7 minutes, so "low" must last longer than that. */
const LOW_STEADY_MS = 8 * 60_000;
/** Any percentage: a reading shortly after a change can still pair an old number with a new one. */
const STEADY_MS = 2 * 60_000;
const RECENT = 6; // rows kept to judge the airflow now: longer than LOW_STEADY_MS
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 0.05 * Math.max(a, b);

/**
 * Airflow as a percentage of what the outdoor unit asked for, per reading. Daikin updates the two numbers at different
 * moments, so while the system starts, stops or changes speed they don't belong together. A percentage is given only
 * when the compressor runs and both numbers match the reading before; for a low one, all readings of LOW_STEADY_MS.
 */
export function airflowShares(rows: HistoryRow[]): (number | undefined)[] {
  let since = 0; // when the two numbers last changed
  let prev: HistoryRow | undefined;
  return rows.map((r) => {
    const on = !!r.af && !!r.ar && r.cr !== 0 && (r.run === undefined || [1, 2, 3, 8].includes(r.run));
    if (!on) {
      prev = undefined;
      return undefined;
    }
    const joined = prev && r.t - prev.t <= AIR_GAP_MS && near(prev.af!, r.af!) && near(prev.ar!, r.ar!);
    if (!joined) since = r.t;
    prev = r;
    const p = Math.round((100 * r.af!) / r.ar!);
    return p > 110 || !joined || r.t - since < (airflowLevel(p) ? LOW_STEADY_MS : STEADY_MS) ? undefined : p;
  });
}

/**
 * 0 normal, 1 low, 2 very low: the airflow grades I, II and III of ANSI/RESNET/ACCA 310-2020, table "Grade Designations
 * for Blower Fan Volumetric Airflow" (less than 15%, 15 to 25%, 25% or more below design). Daikin publishes no
 * percentage of its own, only its low-airflow faults.
 */
export const airflowLevel = (pct: number): 0 | 1 | 2 => (pct > 85 ? 0 : pct > 75 ? 1 : 2);

/** Append-only JSON-lines file per thermostat on the Homebridge server. Nothing leaves the machine. */
export class HistoryLog {
  private last = 0;
  private lastPrune = 0;
  private recent: HistoryRow[] = [];
  constructor(
    private readonly file: string,
    private readonly onError: (m: string) => void = () => {},
    public days = HISTORY_DAYS,
  ) {}

  /** Returns whether the row was saved (false: too soon after the last one, or the disk refused). */
  add(row: HistoryRow): boolean {
    if (row.t - this.last < MIN_GAP_MS) return false;
    this.last = row.t;
    this.recent = [...this.recent.slice(1 - RECENT), row];
    try {
      appendFileSync(this.file, JSON.stringify(stripUndef(row)) + '\n', { mode: 0o600 });
      if (row.t - this.lastPrune > DAY) {
        this.lastPrune = row.t;
        this.prune(row.t);
      }
      return true;
    } catch (e) {
      this.onError(`history: ${(e as Error).message}`);
      return false;
    }
  }

  /** Airflow as % of requested for the values shown now; undefined while off or changing speed. */
  airflowPctAt(now: HistoryRow): number | undefined {
    return airflowShares([...this.recent.filter((r) => r.t < now.t), now]).at(-1);
  }

  /** Drop rows older than `days`. Rows are in time order, so only the old ones at the top are looked at. */
  prune(now: number): void {
    if (!existsSync(this.file)) return;
    const text = readFileSync(this.file, 'utf8');
    const cutoff = now - this.days * DAY;
    let at = 0;
    while (at < text.length) {
      const nl = text.indexOf('\n', at);
      const line = text.slice(at, nl < 0 ? undefined : nl);
      const t = Number(/^\{"t":(\d+)/.exec(line)?.[1]);
      if (t >= cutoff) break;
      at = nl < 0 ? text.length : nl + 1;
    }
    if (at === 0) return;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, text.slice(at), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

export function readHistory(file: string, from: number, to: number): HistoryRow[] {
  if (!existsSync(file)) return [];
  const out: HistoryRow[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const r = JSON.parse(line) as HistoryRow;
      if (typeof r.t === 'number' && r.t >= from && r.t <= to) out.push(r);
    } catch {
      /* skip a damaged line */
    }
  }
  return out;
}

export interface HistorySummary {
  rows: number;
  hours: number; // span covered
  particlesBadPct?: number; // share of readings at moderate or worse
  particlesEpisodes: number; // separate bad stretches (gaps over 15 min end a stretch)
  longestBadMin: number;
  chemicalsBadPct?: number;
  oneCleanRuns: { start: number; end: number; by?: 'auto' | 'manual' }[];
  avg: { it?: number; ih?: number; ot?: number; oh?: number; oa?: number };
}

/** Figures for the settings screen: how often and how long the air was bad, and One Clean runs. */
export function summarise(rows: HistoryRow[]): HistorySummary {
  const s: HistorySummary = {
    rows: rows.length,
    hours: 0,
    particlesEpisodes: 0,
    longestBadMin: 0,
    oneCleanRuns: [],
    avg: {},
  };
  if (!rows.length) return s;
  s.hours = Math.round(((rows[rows.length - 1].t - rows[0].t) / 36e5) * 10) / 10;
  const pct = (k: 'pl' | 'vl'): number | undefined => {
    const have = rows.filter((r) => r[k] !== undefined);
    return have.length ? Math.round((100 * have.filter((r) => (r[k] as number) >= 1).length) / have.length) : undefined;
  };
  s.particlesBadPct = pct('pl');
  s.chemicalsBadPct = pct('vl');
  let start: number | undefined;
  let prev: number | undefined;
  const close = (end: number): void => {
    if (start === undefined) return;
    s.particlesEpisodes++;
    s.longestBadMin = Math.max(s.longestBadMin, Math.round((end - start) / 60_000));
    start = undefined;
  };
  let oc: { start: number; end: number; by?: 'auto' | 'manual' } | undefined;
  for (const r of rows) {
    if (prev !== undefined && r.t - prev > 15 * 60_000) {
      close(prev);
      if (oc) {
        s.oneCleanRuns.push(oc);
        oc = undefined;
      }
    }
    if (r.pl !== undefined && r.pl >= 1) start ??= r.t;
    else if (r.pl !== undefined) close(r.t);
    if (r.oc) {
      oc ??= { start: r.t, end: r.t, by: r.ocBy };
      oc.end = r.t;
      oc.by ??= r.ocBy;
    } else if (oc) {
      s.oneCleanRuns.push(oc);
      oc = undefined;
    }
    prev = r.t;
  }
  if (prev !== undefined) close(prev);
  if (oc) s.oneCleanRuns.push(oc);
  for (const k of ['it', 'ih', 'ot', 'oh', 'oa'] as const) {
    const v = rows.map((r) => r[k]).filter((x): x is number => typeof x === 'number');
    if (v.length) s.avg[k] = Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10;
  }
  return s;
}

/** One hour of readings, added up. Times are minutes, counted from readings about every 3 minutes. */
export interface HourBucket {
  h: number; // hour start, ms
  min: number; // minutes recorded
  run: Record<number, number>; // minutes per Daikin running code
  inR: number; // minutes inside the set range (within 1°F), out of rk minutes where mode and set points were recorded
  rk: number;
  clean: number; // minutes with clean air, out of aqk minutes with an air reading
  aqk: number;
  it?: [number, number]; // indoor min, max °C
  ot?: [number, number]; // outdoor min, max °C
  af?: [number, number]; // airflow % x minutes, minutes with steady airflow
  en?: [number, number, number]; // energy, Wh: outdoor unit, indoor unit; and the minutes it was counted over
  ek?: Record<number, number>; // the same energy per Daikin running code, Wh
  st: { cool?: number; heat?: number }; // times cooling / heating started
  av: Partial<Record<'it' | 'ot' | 'ih' | 'oh', [number, number]>>; // value x minutes, minutes: for averages
}

/** Recorded facts for the History page: hour totals, then stretches of each state at full resolution. */
export interface HistoryStory {
  hours: HourBucket[];
  run: [number, number, number, number | null][]; // start, end, running code (no idle), outdoor °C at start
  air: [number, number, number, string][]; // start, end, worst level (1..5), 'p' particles / 'v' chemicals / 'pv'
  set: [number, number, number | null, number | null][]; // time, mode, heat, cool °C: first reading, then each change
  hum: [number, number][]; // time, humidity target %: first reading, then each change
  low: [number, number, number, number][]; // airflow low against requested: start, end, worst level (1..2), lowest %
  flags: [number, number, 'fault' | 'local' | 'cloud' | 'away', string][]; // start, end, kind, fault text ('local', 'cloud' = lost)
}

const GAP_MS = 20 * 60_000;
const STEP_MS = 3 * 60_000;
/** What a running code counts as. Backup heat taking over from the heat pump is the same heating run. */
const kind = (run?: number): 'cool' | 'heat' | undefined =>
  run === 1 ? 'cool' : run === 3 || run === 8 ? 'heat' : undefined;
const toF = (c: number): number => Math.round((c * 9) / 5 + 32);

/** Inside the set range, allowing 1°F like the thermostat does. Undefined when Off or not recorded. */
export function inRange(r: HistoryRow): boolean | undefined {
  if (r.it === undefined || r.md === undefined) return undefined;
  const t = toF(r.it);
  if (r.md === 3 && r.hs !== undefined && r.cs !== undefined) return t >= toF(r.hs) - 1 && t <= toF(r.cs) + 1;
  if ((r.md === 1 || r.md === 4) && r.hs !== undefined) return t >= toF(r.hs) - 1;
  if (r.md === 2 && r.cs !== undefined) return t <= toF(r.cs) + 1;
  return undefined;
}

/**
 * `before` is the reading just before the period: it tells a start from a run that was already going.
 * Nothing is counted past `until`, the end of the period.
 */
export function story(rows: HistoryRow[], before?: HistoryRow, until = Infinity): HistoryStory {
  const out: HistoryStory = { hours: [], run: [], air: [], set: [], hum: [], low: [], flags: [] };
  const hours = new Map<number, HourBucket>();
  const minmax = (p: [number, number] | undefined, v: number | undefined): [number, number] | undefined =>
    v === undefined ? p : p ? [Math.min(p[0], v), Math.max(p[1], v)] : [v, v];
  let lastSet = '';
  let lastHum: number | undefined;
  rows.forEach((r, i) => {
    const next = rows[i + 1];
    const end = Math.min(Math.max(until, r.t), next && next.t - r.t <= GAP_MS ? next.t : r.t + STEP_MS);
    const m = (end - r.t) / 60_000;
    const mark = (kind: HistoryStory['flags'][number][2], text = ''): void => {
      let l: HistoryStory['flags'][number] | undefined;
      for (const x of out.flags) if (x[2] === kind && x[3] === text && x[1] >= r.t) l = x;
      if (l) l[1] = end;
      else out.flags.push([r.t, end, kind, text]);
    };
    const lost = (): void => {
      if (r.lc === 0) mark('local');
      if (r.cc === 0) mark('cloud');
    };
    // Nothing could be read: the row only says that both connections were lost.
    if (r.cc === 0 && r.it === undefined && r.run === undefined) return lost();
    const hk = Math.floor(r.t / 36e5) * 36e5;
    let b = hours.get(hk);
    if (!b) hours.set(hk, (b = { h: hk, min: 0, run: {}, inR: 0, rk: 0, clean: 0, aqk: 0, st: {}, av: {} }));
    b.min += m;
    if (r.run !== undefined) b.run[r.run] = (b.run[r.run] ?? 0) + m;
    // A start needs proof: a reading shortly before that shows it was not running.
    const prev = rows[i - 1] ?? before;
    const k = kind(r.run);
    if (k && prev?.run !== undefined && r.t - prev.t <= GAP_MS && kind(prev.run) !== k) b.st[k] = (b.st[k] ?? 0) + 1;
    const ir = inRange(r);
    if (ir !== undefined) {
      b.rk += m;
      if (ir) b.inR += m;
    }
    const air = Math.max(r.pl ?? -1, r.vl ?? -1);
    if (air >= 0) {
      b.aqk += m;
      if (air === 0) b.clean += m;
    }
    if (r.pw !== undefined) {
      const o = (r.pw * m) / 60;
      const n = ((r.pi ?? 0) * m) / 60;
      const [a, c, mins] = b.en ?? [0, 0, 0];
      b.en = [a + o, c + n, mins + m];
      const code = r.run ?? 5;
      b.ek = { ...b.ek, [code]: (b.ek?.[code] ?? 0) + o + n };
    }
    b.it = minmax(b.it, r.it);
    b.ot = minmax(b.ot, r.ot);
    for (const k of ['it', 'ot', 'ih', 'oh'] as const) {
      const v = r[k];
      if (v === undefined) continue;
      const [sum, mins] = b.av[k] ?? [0, 0];
      b.av[k] = [sum + v * m, mins + m];
    }
    // Stretches: join a reading to the last one when it has the same value and follows without a gap.
    const join = <T extends unknown[]>(list: T[], same: (l: T) => boolean): T | undefined => {
      const l = list[list.length - 1];
      return l && r.t - (l[1] as number) <= 0 && same(l) ? l : undefined;
    };
    if (r.run !== undefined && ![5, 6, 7].includes(r.run)) {
      const l = join(out.run, (x) => x[2] === r.run);
      if (l) l[1] = end;
      else out.run.push([r.t, end, r.run, r.ot ?? null]);
    }
    if (air > 0) {
      const which = `${(r.pl ?? 0) > 0 ? 'p' : ''}${(r.vl ?? 0) > 0 ? 'v' : ''}`;
      const l = join(out.air, (x) => x[2] === air);
      if (l) {
        l[1] = end;
        if (!l[3].includes(which)) l[3] = [...new Set(l[3] + which)].sort().join('');
      } else out.air.push([r.t, end, air, which]);
    }
    if (r.ap !== undefined) {
      const [sum, mins] = b.af ?? [0, 0];
      b.af = [sum + r.ap * m, mins + m];
      const lvl = airflowLevel(r.ap);
      const l = lvl ? join(out.low, () => true) : undefined;
      if (l) {
        l[1] = end;
        l[2] = Math.max(l[2], lvl);
        l[3] = Math.min(l[3], r.ap);
      } else if (lvl) out.low.push([r.t, end, lvl, r.ap]);
    }
    if (r.md !== undefined) {
      const key = `${r.md}|${r.hs === undefined ? '' : toF(r.hs)}|${r.cs === undefined ? '' : toF(r.cs)}`;
      if (key !== lastSet) out.set.push([r.t, r.md, r.hs ?? null, r.cs ?? null]);
      lastSet = key;
    }
    if (r.ht !== undefined) {
      if (r.ht !== lastHum) out.hum.push([r.t, r.ht]);
      lastHum = r.ht;
    }
    for (const f of r.fa ? r.fa.split('; ') : []) mark('fault', f);
    lost();
    if (r.aw === 1) mark('away');
  });
  const round = (x: number): number => Math.round(x * 10) / 10;
  out.hours = [...hours.values()].map((b) => ({
    ...b,
    min: round(b.min),
    inR: round(b.inR),
    rk: round(b.rk),
    clean: round(b.clean),
    aqk: round(b.aqk),
    af: b.af && [round(b.af[0]), round(b.af[1])],
    en: b.en && [round(b.en[0]), round(b.en[1]), round(b.en[2])],
    ek: b.ek && Object.fromEntries(Object.entries(b.ek).map(([k, v]) => [k, round(v)])),
    run: Object.fromEntries(Object.entries(b.run).map(([k, v]) => [k, round(v)])),
    av: Object.fromEntries(Object.entries(b.av).map(([k, [sum, mins]]) => [k, [round(sum), round(mins)]])),
  }));
  return out;
}

const stripUndef = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
