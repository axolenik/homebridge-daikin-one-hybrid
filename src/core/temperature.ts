import { Limits, Mode } from './types.js';

export const round1 = (v: number): number => Math.round(v * 10) / 10;
export const cToF = (c: number): number => (c * 9) / 5 + 32;
export const fToC = (f: number): number => ((f - 32) * 5) / 9;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Daikin's usual set point range and Auto gap (°C), used when an answer's own values make no sense. */
export const USUAL = { min: 10, max: 32, gap: 1.7 };

/** A gap the thermostat can have: above 0, at most 10 °C. Anything else is the usual one. */
export const saneGap = (gap: unknown): number =>
  typeof gap === 'number' && Number.isFinite(gap) && gap > 0 && gap <= 10 ? gap : USUAL.gap;

/**
 * Limits that a temperature can be set within. A side whose lower limit is above its upper one, or that lies
 * outside what a thermostat can have at all (an answer with 0 in it), is replaced by the usual range: limits are
 * what every change is cut to, so a wrong one would be written to the thermostat. Narrow limits that an installer
 * has set (both ends the same, or a lower end of 39 °F) are real and kept.
 */
export function saneLimits(l: Limits, gap: number): Limits {
  const ok = (lo: number, hi: number): boolean =>
    Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi && lo >= 1 && hi <= 45;
  const heat = ok(l.heatMin, l.heatMax);
  const cool = ok(l.coolMin, l.coolMax);
  return {
    heatMin: heat ? l.heatMin : USUAL.min,
    heatMax: heat ? l.heatMax : round1(USUAL.max - gap),
    coolMin: cool ? l.coolMin : round1(USUAL.min + gap),
    coolMax: cool ? l.coolMax : USUAL.max,
  };
}

/**
 * Normalise a setpoint coming from HomeKit (always °C, often with long decimals).
 * With a °F display the thermostat works in whole °F stored as °C tenths (72 °F → 22.2),
 * so snap to the nearest whole °F first. This avoids 72 → 71.9 drift.
 */
export function normaliseSetpoint(celsius: number, displayUnits: 'F' | 'C'): number {
  if (displayUnits === 'F') return round1(fToC(Math.round(cToF(celsius))));
  return Math.round(celsius * 2) / 2; // °C displays use 0.5° steps
}

export interface Setpoints {
  heat: number;
  cool: number;
}

/**
 * Clamp to device limits and enforce the Auto deadband the way the thermostat does:
 * the setpoint that was just changed wins, the other one is pushed away.
 * The device refuses out-of-range values instead of clamping, so this must run before every write.
 */
export function resolveSetpoints(
  wanted: Setpoints,
  limits: Limits,
  deadband: number,
  mode: Mode,
  changed: 'heat' | 'cool' | 'both' = 'both',
): Setpoints {
  if (!(limits.heatMin <= limits.heatMax) || !(limits.coolMin <= limits.coolMax))
    throw new Error('the temperature limits read from the thermostat make no sense: nothing was changed');
  let heat = round1(clamp(wanted.heat, limits.heatMin, limits.heatMax));
  let cool = round1(clamp(wanted.cool, limits.coolMin, limits.coolMax));
  if (mode === Mode.Auto && cool - heat < deadband - 1e-6) {
    if (changed === 'cool') {
      heat = round1(cool - deadband);
      if (heat < limits.heatMin) {
        heat = limits.heatMin;
        cool = round1(heat + deadband);
      }
    } else {
      cool = round1(heat + deadband);
      if (cool > limits.coolMax) {
        cool = limits.coolMax;
        heat = round1(cool - deadband);
      }
    }
  }
  return { heat, cool };
}

/** Cloud "no reading" sentinels (255, 32767, 65535, …) become undefined instead of 1802 °C spikes. */
const SENTINELS = new Set([255, 32767, 65535, 655350, 127.5, 4294967295, -32768]);
export function cleanNumber(v: unknown, min = -100, max = 1000): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || SENTINELS.has(n)) return undefined;
  return n < min || n > max ? undefined : n;
}

/** Ozone ppb → µg/m³ (HomeKit's unit) at 25 °C. */
export const ozonePpbToUgm3 = (ppb: number): number => Math.round(ppb * 1.96);
