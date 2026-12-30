import { DAIKIN_FAULTS } from './faultTable.js';

/** Daikin's own description of a fault code, from its published table. */
export interface FaultInfo {
  /** The code as Daikin writes it (hex), e.g. "B4" for 180. */
  hex: string;
  message: string;
  homeowner?: string;
  status?: string;
  causes: string[];
  actions: string[];
  /** Daikin's table lists this code under a different kind of unit than the one that reported it. */
  otherUnit?: string;
}

// Which of Daikin's sheets to read for each unit, in order.
const SHEETS: Record<string, string[]> = {
  Thermostat: ['Thermostat'],
  'Air handler': ['AHU'],
  Furnace: ['furnace'],
  'Indoor coil': ['EEV'],
  'Outdoor unit': ['AC & HP', '2-Stage AC'],
};
const SHEET_NAME: Record<string, string> = {
  'AC & HP': 'heat pump / AC',
  '2-Stage AC': '2-stage AC',
  AHU: 'air handler',
  furnace: 'furnace',
  EEV: 'indoor coil',
  Thermostat: 'thermostat',
};

/**
 * Look up a code in Daikin's table. The cloud stores codes as decimal numbers; Daikin's table is in hex
 * (180 → B4). Only an entry listed for the reporting unit's kind is used, never a guess across units.
 */
/** As in the Daikin app, only a critical fault raises an alert. A minor one is shown, but nobody is alerted. */
export const raisesAlert = (faults: { level: 'critical' | 'minor' }[]): boolean =>
  faults.some((f) => f.level === 'critical');

/**
 * Entries in Daikin's stored fault list that are newer than the last one already reported. A critical one raises
 * the alert (the newest of them); minor ones are only reported. Daikin's level is 1 for minor and 2 for critical;
 * without a level the fault table decides, and an unknown fault counts as a real one. The outdoor unit's code 96
 * is no fault, as for active faults.
 */
export function newStoredFaults<
  T extends { at: number; code: number; level?: number; unit?: string; info?: { status?: string } },
>(faults: T[], seen: number): { alert?: T; minor: T[] } {
  const fresh = faults
    .filter((f) => f.at > seen && !(f.code === 96 && f.unit === 'Outdoor unit'))
    .sort((a, b) => b.at - a.at);
  const isMinor = (f: T): boolean => (f.level === undefined ? f.info?.status === 'minor' : f.level === 1);
  return { alert: fresh.find((f) => !isMinor(f)), minor: fresh.filter(isMinor) };
}

export function describeFault(code: number, unit?: string): FaultInfo | undefined {
  if (!Number.isInteger(code) || code < 1 || code > 254 || !unit) return undefined;
  const hex = code.toString(16).toUpperCase().padStart(2, '0');
  const sheets = SHEETS[unit] ?? [];
  for (const [i, sheet] of sheets.entries()) {
    const rows = DAIKIN_FAULTS[sheet]?.[hex];
    if (!rows?.length) continue;
    const [message, homeowner, status] = rows[0];
    const alt = rows
      .slice(1)
      .map((r) => r[0])
      .filter((m) => m !== message);
    return {
      hex,
      message: alt.length ? `${message} (or: ${alt.join('; ')})` : message,
      homeowner: homeowner || undefined,
      status: status || undefined,
      causes: [...new Set(rows.flatMap((r) => r[3]))],
      actions: [...new Set(rows.flatMap((r) => r[4]))],
      otherUnit: i > 0 ? SHEET_NAME[sheet] : undefined,
    };
  }
  return undefined;
}
