import { join } from 'node:path';
import { DeviceStore, STORE_FILE } from '../pairing.js';
import { HistoryStory, HistorySummary, HistoryRow, historyFile, readHistory, story, summarise } from './history.js';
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
}

const thermostats = (dir: string): Record<string, { name: string }> => DeviceStore.read(join(dir, STORE_FILE)).status;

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
export function historyFor(dir: string, p: Period = {}): HistoryAnswer[] {
  const [from, to] = periodOf(p);
  return Object.entries(thermostats(dir)).map(([uuid, s]) => {
    const all = readHistory(historyFile(dir, uuid), from - 20 * 60_000, to);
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
        set: sto.set.slice(0, 1),
      } satisfies Partial<HistoryStory>);
    return {
      uuid,
      name: s.name,
      from,
      to,
      summary: summarise(rows),
      story: sto,
      rows: to - from <= 2 * DAY ? rows.filter((_, i) => i % step === 0) : [],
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
