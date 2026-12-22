import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudToExtras } from '../src/cloud/cloudMap.js';
import { featuresFrom } from '../src/platform.js';

// Real values from the thermostat (2026-12-22). Unset text fields come back padded or as 0xFF bytes.
const live = {
  alertServiceActive: true, alertServiceDays: 679, alertServiceDaysLimit: 372,
  schedEnabled: false,
  ctOutdoorModelNoCharacter1_15: 'DZ6VSA2410     ',
  ctOutdoorSerialNoCharacter1_15: '2212247048     ',
  ctAHModelNoCharacter1_15: 'DFVE24BP1400AA ',
  ctIFCModelNoCharacter1_15: '\u00ff'.repeat(15),
  ctCoilSerialNoCharacter1_15: '\u00ff'.repeat(15),
};

test('service reminder matches the Daikin app', () => {
  assert.deepEqual(cloudToExtras(live).service, { due: true, daysUsed: 679, daysLimit: 372 });
});

test('equipment models are read, padding and 0xFF placeholders dropped', () => {
  assert.deepEqual(cloudToExtras(live).equipment, {
    outdoorModel: 'DZ6VSA2410', outdoorSerial: '2212247048', indoorModel: 'DFVE24BP1400AA', indoorSerial: undefined,
  });
  assert.equal(cloudToExtras({ ctIFCModelNoCharacter1_15: '\u00ff'.repeat(15) }).equipment, undefined);
});

test('circulate speed and indoor particle/chemical levels are read', () => {
  const x = cloudToExtras({ fanCirculateSpeed: 2, aqIndoorAvailable: true, aqIndoorLevel: 1, aqIndoorParticlesLevel: 1, aqIndoorParticlesValue: 200, aqIndoorVOCLevel: 2, aqIndoorVOCValue: 300 });
  assert.equal(x.fanSpeed, 2);
  assert.deepEqual([x.aqIndoor?.particlesLevel, x.aqIndoor?.particles, x.aqIndoor?.vocLevel, x.aqIndoor?.voc], [1, 200, 2, 300]);
});

test('feature defaults: everything on except No Response on cloud items, state sensors and separate tiles; user choices kept', () => {
  const { cloudNoResponse, stateSensors, separateTiles, filterResetSwitch, ...rest } = featuresFrom({ platform: 'DaikinOneHybrid' } as never);
  assert.equal(cloudNoResponse, false); // Apple Home would mark the whole grouped thermostat "No Response"
  assert.equal(stateSensors, false); // opt-in: keeps the tile tidy
  assert.equal(separateTiles, false); // opt-in: switching makes new accessories in Apple Home
  assert.equal(filterResetSwitch, false); // opt-in: an extra tile that restarts the filter timer
  assert.equal(featuresFrom({ features: { separateTiles: true } } as never).separateTiles, true);
  assert.ok(Object.values(rest).every((v) => v === true));
  assert.equal(featuresFrom({ features: { oneClean: false } } as never).oneClean, false);
  assert.equal('away' in featuresFrom({} as never), false);
});

import { autoRanges } from '../src/accessory/thermostatAccessory.js';
import { Mode as M2 } from '../src/core/types.js';
const gapBase = { limits: { heatMin: 10, heatMax: 32, coolMin: 15.5, coolMax: 37 }, deadband: 1.7, displayUnits: 'F' };
test('Auto 75–80 °F, 3 °F gap: heat dial stops at 77, cool at 78 (no jump)', () => {
  const r = autoRanges({ ...gapBase, mode: M2.Auto, heatSetpoint: 23.9, coolSetpoint: 26.7 } as never);
  assert.equal(Math.round(r.heatMax * 9 / 5 + 32), 77);
  assert.equal(Math.round(r.coolMin * 9 / 5 + 32), 78);
});
test('outside Auto the dials use the device limits', () => {
  assert.deepEqual(autoRanges({ ...gapBase, mode: M2.Cool, heatSetpoint: 23.9, coolSetpoint: 26.7 } as never), { heatMax: 32, coolMin: 15.5 });
});

import { percentFromSpeed, speedFromPercent } from '../src/accessory/thermostatAccessory.js';
test('circulate speed ↔ slider', () => {
  assert.deepEqual([0, 1, 2].map(percentFromSpeed).map(Math.round), [33, 67, 100]);
  assert.deepEqual([1, 33, 34, 50, 67, 80, 90, 100].map(speedFromPercent), [0, 0, 0, 1, 1, 1, 2, 2]);
});

import { AUTO_CLEAN_DEFAULTS as AD, AutoCleanState, autoCleanStep, markAutoStarted, oneCleanTap, settingsFrom } from '../src/core/autoClean.js';
const MIN = 60_000;
const T0 = new Date(2026, 11, 22, 18, 0).getTime();
function feed(st: AutoCleanState, minutes: number[], lvl: number, running: boolean) {
  return minutes.map((m) => autoCleanStep(st, { now: T0 + m * MIN, particlesLevel: lvl, running }, AD).do);
}
test('Auto: starts only after particles stay moderate for 20 minutes', () => {
  const st: AutoCleanState = { armed: true, starts: 0 };
  assert.deepEqual(feed(st, [0, 9, 18], 1, false), ['none', 'none', 'none']);
  assert.deepEqual(feed(st, [21], 1, false), ['start']);
});
test('Auto: a short spike resets the timer', () => {
  const st: AutoCleanState = { armed: true, starts: 0 };
  feed(st, [0, 9], 1, false);
  feed(st, [12], 0, false);
  assert.deepEqual(feed(st, [15, 30], 1, false), ['none', 'none']);
  assert.deepEqual(feed(st, [36], 1, false), ['start']);
});
test('Auto: chemicals or the overall rating do not count, only particles', () => {
  const st: AutoCleanState = { armed: true, starts: 0 };
  assert.deepEqual(feed(st, [0, 30, 60], 0, false), ['none', 'none', 'none']);
});
test('Auto: minimum run time holds even if clean', () => {
  const st: AutoCleanState = { armed: true, starts: 0 };
  markAutoStarted(st, T0);
  assert.deepEqual(feed(st, [0, 21, 27], 0, true), ['none', 'none', 'none']);
  assert.deepEqual(feed(st, [31], 0, true), ['stop']);
  const manual: AutoCleanState = { armed: true, starts: 0 };
  assert.deepEqual(feed(manual, [0, 30, 60], 0, true), ['none', 'none', 'none']);
});
test('Auto: rests 3 hours after a cycle and caps at 3 a day; off does nothing', () => {
  const st: AutoCleanState = { armed: true, starts: 0 };
  markAutoStarted(st, T0);
  feed(st, [10], 1, true);
  feed(st, [180], 1, false); // Daikin ended the cycle at 3 h
  assert.deepEqual(feed(st, [200, 300], 1, false), ['none', 'none']); // resting until 360
  assert.deepEqual(feed(st, [361], 1, false), ['start']);
  const capped: AutoCleanState = { armed: true, starts: 3, day: `${new Date(T0).getFullYear()}-12-22` };
  assert.deepEqual(feed(capped, [0, 25], 2, false), ['none', 'none']);
  const off: AutoCleanState = { armed: false, starts: 0 };
  assert.deepEqual(feed(off, [0, 30], 2, false), ['none', 'none']);
});
test('Auto settings are clamped to sane values', () => {
  assert.deepEqual(settingsFrom(undefined), AD);
  assert.equal(settingsFrom({ startMinutes: 1 }).startMinutes, 5);
  assert.equal(settingsFrom({ maxPerDay: 50 }).maxPerDay, 8);
});

import { summarise } from '../src/core/history.js';
test('history summary: bad stretches and One Clean runs', () => {
  const r = (m: number, pl: number, oc = 0) => ({ t: T0 + m * MIN, pl, oc: oc as 0 | 1, it: 25 });
  const s = summarise([r(0, 0), r(3, 1), r(6, 1), r(9, 1, 1), r(12, 0, 1), r(15, 0), r(40, 1), r(43, 0)]);
  assert.equal(s.particlesEpisodes, 2);
  assert.equal(s.longestBadMin, 9);
  assert.equal(s.oneCleanRuns.length, 1);
  assert.equal(s.avg.it, 25);
});

// Values below are copied from a live ONE touch system (heat pump + air handler), Dec 2026.
test('system info: units, demand, outdoor unit sensor, quiet mode, faults', () => {
  const x = cloudToExtras({
    ctStatUnitType: 1, ctAHUnitType: 4, ctIFCUnitType: 255, ctOutdoorUnitType: 6, ctCoilUnitType: 255,
    ctOutdoorHeatRequestedDemand: 50, ctOutdoorCoolRequestedDemand: 0, ctAHHeatRequestedDemand: 0, ctIFCFanRequestedDemandPercent: 255,
    ctOutdoorAirTemperature: 621, quietModeActive: 1, ctOutdoorQuietModeEnabled: 1,
    quietModeSched1Name: 'night time', quietModeSched1Enabled: true, quietModeSched2Name: 'day time', quietModeSched2Enabled: true,
    quietModeSched3Name: '', quietModeSched3Enabled: false,
    ctStatCriticalFault: 0, ctStatMinorFault: 0, ctAHCriticalFault: 0, ctAHMinorFault: 0, ctIFCCriticalFault: 255, ctIFCMinorFault: 255,
    ctOutdoorCriticalFault: 0, ctOutdoorMinorFault: 0, ctEEVCoilCriticalFault: 255, ctEEVCoilMinorFault: 255,
    fault1Code: 68, fault1Date: 1737910648, fault1Equipment: 6, fault1Level: 1,
    fault2Code: 180, fault2Date: 1797207232, fault2Equipment: 4, fault2Level: 2,
    fault3Code: 255, fault3Date: 32, fault3Equipment: 255, fault3Level: 255,
  });
  const y = x.system!;
  assert.deepEqual(y.units, [{ id: 1, name: 'Thermostat' }, { id: 4, name: 'Air handler' }, { id: 6, name: 'Outdoor unit' }]);
  assert.equal(y.heatPumpHeatDemand, 25); // stored in half-percent steps
  assert.equal(y.heatPumpCoolDemand, 0);
  assert.equal(y.indoorFanDemand, undefined); // 255 = not reported
  assert.equal(y.outdoorUnitTemp, 16.7); // 62.1 °F
  assert.equal(y.quietActive, true);
  assert.deepEqual(y.quietSchedules, [{ name: 'night time', enabled: true }, { name: 'day time', enabled: true }]);
  assert.deepEqual(y.activeFaults, []); // 0 = OK, 255 = unit not installed
  assert.equal(y.faults.length, 2); // empty slots dropped
  assert.equal(y.faults[0].code, 180); // newest first
  assert.equal(y.faults[0].unit, 'Air handler');
  assert.equal(y.faults[1].unit, 'Outdoor unit');
});

test('system info: an active fault is reported with its unit and level', () => {
  const y = cloudToExtras({ ctStatUnitType: 1, ctOutdoorUnitType: 6, ctOutdoorMinorFault: 37, ctOutdoorCriticalFault: 0 }).system!;
  const [f] = y.activeFaults;
  assert.deepEqual({ unit: f.unit, level: f.level, code: f.code }, { unit: 'Outdoor unit', level: 'minor', code: 37 });
  assert.equal(f.info?.hex, '25'); // 37 = 0x25 in Daikin's table
});

import { describeFault } from '../src/core/faultCodes.js';
test("fault codes: decimal from the cloud is read as Daikin's hex code, per unit", () => {
  assert.equal(describeFault(180, 'Air handler')?.hex, 'B4');
  assert.match(describeFault(180, 'Air handler')!.message, /Blower motor current trip/);
  assert.ok(describeFault(180, 'Air handler')!.causes.some((c) => /filter/i.test(c)));
  assert.match(describeFault(177, 'Air handler')!.message, /communication/i);
  assert.match(describeFault(68, 'Outdoor unit')!.message, /outdoor operational temperature/);
  assert.equal(describeFault(68, 'Outdoor unit')!.status, 'minor');
  assert.equal(describeFault(176, 'Outdoor unit')!.otherUnit, '2-stage AC'); // only on Daikin's 2-stage AC sheet
  assert.equal(describeFault(180, 'Thermostat'), undefined); // never borrowed from another unit's sheet
  assert.equal(describeFault(180, undefined), undefined);
  assert.equal(describeFault(255, 'Air handler'), undefined);
});

test('One Clean: off then on in Auto mode waits again, never starts a run', () => {
  const autoOn = { mode: 'auto' as const, armed: true, running: false };
  const off = oneCleanTap(autoOn, { active: false });
  assert.deepEqual(off, { mode: 'auto', armed: false, start: false, stop: false });
  const on = oneCleanTap({ ...off, running: false }, { active: true });
  assert.deepEqual(on, { mode: 'auto', armed: true, start: false, stop: false });
  // Off while running stops the run, and keeps Auto for the next on.
  assert.deepEqual(oneCleanTap({ ...autoOn, running: true }, { active: false }), { mode: 'auto', armed: false, start: false, stop: true });
});

test('One Clean: Manual mode on starts a run; switching to Manual while Auto is on cleans now', () => {
  assert.deepEqual(oneCleanTap({ mode: 'manual', armed: false, running: false }, { active: true }), { mode: 'manual', armed: false, start: true, stop: false });
  assert.deepEqual(oneCleanTap({ mode: 'auto', armed: true, running: false }, { auto: false }), { mode: 'manual', armed: false, start: true, stop: false });
  assert.deepEqual(oneCleanTap({ mode: 'manual', armed: false, running: false }, { auto: false }), { mode: 'manual', armed: false, start: false, stop: false });
  assert.deepEqual(oneCleanTap({ mode: 'manual', armed: false, running: false }, { auto: true }), { mode: 'auto', armed: true, start: false, stop: false });
});
