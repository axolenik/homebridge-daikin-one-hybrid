import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DeviceStore, STORE_FILE } from '../pairing.js';
import {
  airflowShares,
  HistoryStory,
  HistorySummary,
  HistoryRow,
  historyFile,
  readHistory,
  story,
  summarise,
} from './history.js';
import { readableRow } from './historyPush.js';

const DAY = 86_400_000;

/** A period: the last `days`, or `from`..`to` in ms. */
export interface Period {
  days?: unknown;
  from?: unknown;
  to?: unknown;
}

export interface HistoryAnswer {
  uuid: string;
  name: string;
  from: number;
  to: number;
  summary: HistorySummary;
  story: HistoryStory;
  rows: HistoryRow[];
  /** Daikin's own energy report, kWh per day ("2026-11-30"), when it was saved next to the history. */
  report?: Record<string, number>;
}

const thermostats = (dir: string): Record<string, { name: string }> => DeviceStore.read(join(dir, STORE_FILE)).status;

const localDay = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Days of Daikin's report from `from` to `to`; undefined without a readable file. */
function reportFor(dir: string, uuid: string, from: number, to: number): Record<string, number> | undefined {
  try {
    const all = JSON.parse(readFileSync(join(dir, `daikin-one-hybrid-energy-${uuid}.json`), 'utf8')) as object;
    const [a, b] = [localDay(from), localDay(to)];
    return Object.fromEntries(
      Object.entries(all).filter((e): e is [string, number] => typeof e[1] === 'number' && e[0] >= a && e[0] <= b),
    );
  } catch {
    return undefined;
  }
}

/** Start and end in ms, within the longest time history is kept. */
export function periodOf(p: Period = {}, now = Date.now()): [number, number] {
  const oldest = now - 366 * DAY;
  if (Number(p.from) && Number(p.to)) return [Math.max(oldest, Number(p.from)), Math.min(now, Number(p.to))];
  const d = Math.max(1, Math.min(366, Number(p.days) || 1));
  return [now - d * DAY, now];
}

/**
 * Recorded history per thermostat, for the History page. Readings (thinned to about 600) only for periods up to two
 * days; longer periods use the hour totals and stretches in `story`, which are built from every reading.
 */
/** The page gets what it shows: the values kept only for later checks stay on the server. */
export const UNSHOWN_KEYS = ['ri', 'rf', 'rt', 'rd', 'rq', 'rh'] as const;
function shown(r: HistoryRow): HistoryRow {
  const o = { ...r };
  for (const k of UNSHOWN_KEYS) delete o[k];
  return o;
}

/**
 * A separate dehumidifier at work (code 9) is drawn on the History page's Dehumidify row, like the air conditioner
 * drying the air (code 2). The file itself, and the readings given to other programs, keep the real code.
 */
const forPage = (r: HistoryRow): HistoryRow => (r.run === 9 ? { ...r, run: 2 } : r);

export function historyFor(dir: string, p: Period = {}): HistoryAnswer[] {
  const [from, to] = periodOf(p);
  return Object.entries(thermostats(dir)).map(([uuid, s]) => {
    const all = readHistory(historyFile(dir, uuid), from - 20 * 60_000, to).map(forPage);
    const shares = airflowShares(all);
    all.forEach((r, i) => (r.ap = shares[i]));
    const rows = all.filter((r) => r.t >= from);
    const sto = story(rows, all[all.length - rows.length - 1], to);
    const step = Math.max(1, Math.ceil(rows.length / 600));
    // Past about three months the page draws whole months from the hour totals: leave the single stretches out.
    if (to - from > 100 * DAY)
      Object.assign(sto, {
        run: [],
        air: [],
        flags: [],
        hum: [],
        low: [],
        set: sto.set.slice(0, 1),
      } satisfies Partial<HistoryStory>);
    return {
      uuid,
      name: s.name,
      from,
      to,
      summary: summarise(rows),
      story: sto,
      report: reportFor(dir, uuid, from, to),
      rows: to - from <= 2 * DAY ? rows.filter((_, i) => i % step === 0).map(shown) : [],
    };
  });
}

/** Every reading of a period with readable names (°C), for other programs in the home. At most 31 days at a time. */
export function readingsFor(dir: string, p: Period & { thermostat?: unknown } = {}): Record<string, unknown>[] {
  const [a, to] = periodOf(p);
  const from = Math.max(a, to - 31 * DAY);
  const want = typeof p.thermostat === 'string' ? p.thermostat.trim().toLowerCase() : '';
  return Object.entries(thermostats(dir))
    .filter(([uuid, s]) => !want || uuid.toLowerCase() === want || s.name.toLowerCase() === want)
    .map(([uuid, s]) => ({
      id: uuid,
      thermostat: s.name,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      readings: readHistory(historyFile(dir, uuid), from, to).map(readableRow),
    }));
}

const COLUMNS = [
  ...['time', 'indoor_f', 'indoor_c', 'indoor_humidity', 'outdoor_f', 'outdoor_c', 'outdoor_humidity'],
  ...['outdoor_unit_sensor_f', 'system_state', 'heat_pump_heat_demand_pct', 'heat_pump_cool_demand_pct', 'quiet_mode'],
  ...['circulate_air', 'indoor_air_level', 'particles_level', 'chemicals_level', 'outdoor_aqi', 'outdoor_pm25'],
  ...['one_clean', 'one_clean_by', 'one_clean_auto', 'mode', 'heat_setpoint_f', 'cool_setpoint_f', 'humidity_target'],
  ...['away', 'schedule', 'faults', 'local_connection'],
  ...['airflow_cfm', 'airflow_requested_cfm', 'compressor_rps', 'outdoor_unit_status'],
  ...['cloud_connection', 'particles_value', 'chemicals_value'],
];

/** Recorded readings as CSV: every row, values exactly as recorded, temperatures in °F and °C. */
export function csvFor(
  dir: string,
  p: Period & { uuid?: unknown } = {},
): { filename: string; csv: string } | undefined {
  const uuid = typeof p.uuid === 'string' ? p.uuid : '';
  const all = thermostats(dir);
  if (!Object.hasOwn(all, uuid)) return undefined;
  const [from, to] = periodOf(p);
  const f = (c?: number) => (typeof c === 'number' ? Math.round(((c * 9) / 5 + 32) * 10) / 10 : '');
  const lines = readHistory(historyFile(dir, uuid), from, to).map((r) => {
    const n = readableRow(r);
    return [
      ...[n.time, f(r.it), r.it, r.ih, f(r.ot), r.ot, r.oh, f(r.ut), n.systemState, r.hd, r.cd, r.qa, r.fan],
      ...[r.aq, r.pl, r.vl, r.oa, r.op, r.oc, r.ocBy, r.ocAuto, n.mode, f(r.hs), f(r.cs), r.ht, r.aw, n.schedule],
      ...[r.fa ? `"${r.fa.replace(/"/g, '""')}"` : '', r.lc === undefined ? '' : r.lc ? 'ok' : 'dropped'],
      ...[r.af, r.ar, r.cr, r.os ? `"${r.os.replace(/"/g, '""')}"` : ''],
      ...[r.cc === undefined ? '' : r.cc ? 'ok' : 'dropped', r.pv, r.vv],
    ]
      .map((v) => (v ?? '') as string | number)
      .join(',');
  });
  const name = (all[uuid].name || 'thermostat').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  return {
    filename: `daikin-${name}-${day(from)}-to-${day(to)}.csv`,
    csv: [COLUMNS.join(','), ...lines].join('\n') + '\n',
  };
}
