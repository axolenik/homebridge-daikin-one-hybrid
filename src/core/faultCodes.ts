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
