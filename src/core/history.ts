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
}

export const HISTORY_DAYS = 90;
const MIN_GAP_MS = 2.5 * 60_000; // about one row per cloud reading (3 min)
const DAY = 86_400_000;

export const historyFile = (storageDir: string, uuid: string): string =>
  join(storageDir, `daikin-one-hybrid-history-${uuid}.jsonl`);

/** Append-only JSON-lines file per thermostat on the Homebridge server. Nothing leaves the machine. */
export class HistoryLog {
  private last = 0;
  private lastPrune = 0;
  constructor(
    private readonly file: string,
    private readonly onError: (m: string) => void,
  ) {}

  add(row: HistoryRow): void {
    if (row.t - this.last < MIN_GAP_MS) return;
    this.last = row.t;
    try {
      appendFileSync(this.file, JSON.stringify(stripUndef(row)) + '\n', { mode: 0o600 });
      if (row.t - this.lastPrune > DAY) {
        this.lastPrune = row.t;
        this.prune(row.t);
      }
    } catch (e) {
      this.onError(`history: ${(e as Error).message}`);
    }
  }

  /** Drop rows older than HISTORY_DAYS. */
  prune(now: number): void {
    if (!existsSync(this.file)) return;
    const keep = readHistory(this.file, now - HISTORY_DAYS * DAY, now + DAY);
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, keep.map((r) => JSON.stringify(r)).join('\n') + (keep.length ? '\n' : ''), { mode: 0o600 });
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
}

/** Recorded facts for the History page: hour totals, then stretches of each state at full resolution. */
export interface HistoryStory {
  hours: HourBucket[];
  run: [number, number, number, number | null][]; // start, end, running code (no idle), outdoor °C at start
  air: [number, number, number, string][]; // start, end, worst level (1..3), 'p' particles / 'v' chemicals / 'pv'
  set: [number, number, number | null, number | null][]; // time, mode, heat, cool °C: first reading, then each change
}

const GAP_MS = 20 * 60_000;
const STEP_MS = 3 * 60_000;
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

export function story(rows: HistoryRow[]): HistoryStory {
  const out: HistoryStory = { hours: [], run: [], air: [], set: [] };
  const hours = new Map<number, HourBucket>();
  const minmax = (p: [number, number] | undefined, v: number | undefined): [number, number] | undefined =>
    v === undefined ? p : p ? [Math.min(p[0], v), Math.max(p[1], v)] : [v, v];
  let lastSet = '';
  rows.forEach((r, i) => {
    const next = rows[i + 1];
    const end = next && next.t - r.t <= GAP_MS ? next.t : r.t + STEP_MS;
    const m = (end - r.t) / 60_000;
    const hk = Math.floor(r.t / 36e5) * 36e5;
    let b = hours.get(hk);
    if (!b) hours.set(hk, (b = { h: hk, min: 0, run: {}, inR: 0, rk: 0, clean: 0, aqk: 0 }));
    b.min += m;
    if (r.run !== undefined) b.run[r.run] = (b.run[r.run] ?? 0) + m;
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
    b.it = minmax(b.it, r.it);
    b.ot = minmax(b.ot, r.ot);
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
    if (r.md !== undefined) {
      const key = `${r.md}|${r.hs === undefined ? '' : toF(r.hs)}|${r.cs === undefined ? '' : toF(r.cs)}`;
      if (key !== lastSet) out.set.push([r.t, r.md, r.hs ?? null, r.cs ?? null]);
      lastSet = key;
    }
  });
  const round = (x: number): number => Math.round(x * 10) / 10;
  out.hours = [...hours.values()].map((b) => ({
    ...b,
    min: round(b.min),
    inR: round(b.inR),
    rk: round(b.rk),
    clean: round(b.clean),
    aqk: round(b.aqk),
    run: Object.fromEntries(Object.entries(b.run).map(([k, v]) => [k, round(v)])),
  }));
  return out;
}

const stripUndef = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
