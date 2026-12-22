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

const stripUndef = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
