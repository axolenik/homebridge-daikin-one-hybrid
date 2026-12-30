import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudToExtras } from '../src/cloud/cloudMap.js';
import { featuresFrom } from '../src/platform.js';

// Real values from the thermostat (2026-12-22). Unset text fields come back padded or as 0xFF bytes.
const live = {
  alertServiceActive: true,
  alertServiceDays: 679,
  alertServiceDaysLimit: 372,
  schedEnabled: false,
  ctOutdoorModelNoCharacter1_15: 'DZ6VSA2410     ',
  ctOutdoorSerialNoCharacter1_15: '1234567890     ',
  ctAHModelNoCharacter1_15: 'DFVE24BP1400AA ',
  ctIFCModelNoCharacter1_15: '\u00ff'.repeat(15),
  ctCoilSerialNoCharacter1_15: '\u00ff'.repeat(15),
};

test('service reminder matches the Daikin app', () => {
  assert.deepEqual(cloudToExtras(live).service, { due: true, daysUsed: 679, daysLimit: 372 });
});

test('equipment models are read, padding and 0xFF placeholders dropped', () => {
  assert.deepEqual(cloudToExtras(live).equipment, {
    outdoorModel: 'DZ6VSA2410',
    outdoorSerial: '1234567890',
    indoorModel: 'DFVE24BP1400AA',
    indoorSerial: undefined,
  });
  assert.equal(cloudToExtras({ ctIFCModelNoCharacter1_15: '\u00ff'.repeat(15) }).equipment, undefined);
});

test('circulate speed and indoor particle/chemical levels are read', () => {
  const x = cloudToExtras({
    fanCirculateSpeed: 2,
    aqIndoorAvailable: true,
    aqIndoorLevel: 1,
    aqIndoorParticlesLevel: 1,
    aqIndoorParticlesValue: 200,
    aqIndoorVOCLevel: 2,
    aqIndoorVOCValue: 300,
  });
  assert.equal(x.fanSpeed, 2);
  assert.deepEqual(
    [x.aqIndoor?.particlesLevel, x.aqIndoor?.particles, x.aqIndoor?.vocLevel, x.aqIndoor?.voc],
    [1, 200, 2, 300],
  );
});

test('feature defaults: everything on except No Response on cloud items, state sensors and separate tiles; user choices kept', () => {
  const {
    cloudNoResponse,
    stateSensors,
    separateTiles,
    fan,
    filterResetSwitch,
    awaySwitch,
    scheduleSwitch,
    resumeAfterAway,
    ...rest
  } = featuresFrom({
    platform: 'DaikinOneHybrid',
  } as never);
  assert.equal(cloudNoResponse, false); // Apple Home would mark the whole grouped thermostat "No Response"
  assert.ok(!awaySwitch && !scheduleSwitch && !resumeAfterAway); // opt-in
  assert.equal(stateSensors, false); // opt-in: keeps the tile tidy
  assert.equal(separateTiles, false); // opt-in: switching makes new accessories in Apple Home
  assert.equal(fan, undefined); // Circulate Air: off unless switched on; a tile from an earlier version is kept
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
  assert.equal(Math.round((r.heatMax * 9) / 5 + 32), 77);
  assert.equal(Math.round((r.coolMin * 9) / 5 + 32), 78);
});
test('outside Auto the dials use the device limits', () => {
  assert.deepEqual(autoRanges({ ...gapBase, mode: M2.Cool, heatSetpoint: 23.9, coolSetpoint: 26.7 } as never), {
    heatMax: 32,
    coolMin: 15.5,
  });
});

import { percentFromSpeed, speedFromPercent } from '../src/accessory/thermostatAccessory.js';
test('circulate speed ↔ slider', () => {
  assert.deepEqual([0, 1, 2].map(percentFromSpeed).map(Math.round), [33, 67, 100]);
  assert.deepEqual([1, 33, 34, 50, 67, 80, 90, 100].map(speedFromPercent), [0, 0, 0, 1, 1, 1, 2, 2]);
});

import {
  AUTO_CLEAN_DEFAULTS as AD,
  AutoCleanState,
  autoCleanStep,
  markAutoStarted,
  oneCleanTap,
  settingsFrom,
} from '../src/core/autoClean.js';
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
test('Auto: stops after the maximum run even if particles stay bad', () => {
  const st: AutoCleanState = { armed: true, starts: 0 };
  markAutoStarted(st, T0);
  assert.deepEqual(feed(st, [0, 30, 59], 1, true), ['none', 'none', 'none']);
  assert.deepEqual(feed(st, [60], 1, true), ['stop']);
  // rest counts from the stop
  feed(st, [63], 1, false);
  assert.deepEqual(feed(st, [90, 240], 1, false), ['none', 'none']);
  assert.deepEqual(feed(st, [244], 1, false), ['start']);
  // a run started by hand is left alone
  const manual: AutoCleanState = { armed: true, starts: 0 };
  assert.deepEqual(feed(manual, [0, 61, 170], 1, true), ['none', 'none', 'none']);
  // 180 means Daikin's own limit: no stop of ours
  const off: AutoCleanState = { armed: true, starts: 0 };
  markAutoStarted(off, T0);
  const cfg = settingsFrom({ maxRunMinutes: 180 });
  assert.equal(autoCleanStep(off, { now: T0 + 170 * MIN, particlesLevel: 1, running: true }, cfg).do, 'none');
  // never shorter than the minimum run
  const both: AutoCleanState = { armed: true, starts: 0 };
  markAutoStarted(both, T0);
  const c2 = settingsFrom({ minRunMinutes: 60, maxRunMinutes: 30 });
  assert.equal(autoCleanStep(both, { now: T0 + 40 * MIN, particlesLevel: 1, running: true }, c2).do, 'none');
  assert.equal(autoCleanStep(both, { now: T0 + 60 * MIN, particlesLevel: 1, running: true }, c2).do, 'stop');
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

import { summarise, story, inRange } from '../src/core/history.js';
test('history summary: bad stretches and One Clean runs', () => {
  const r = (m: number, pl: number, oc = 0) => ({ t: T0 + m * MIN, pl, oc: oc as 0 | 1, it: 25 });
  const s = summarise([r(0, 0), r(3, 1), r(6, 1), r(9, 1, 1), r(12, 0, 1), r(15, 0), r(40, 1), r(43, 0)]);
  assert.equal(s.particlesEpisodes, 2);
  assert.equal(s.longestBadMin, 9);
  assert.equal(s.oneCleanRuns.length, 1);
  assert.equal(s.avg.it, 25);
});

test('history story: hour totals, stretches, set changes, range', () => {
  // 25 °C = 77 °F, 26.7 °C = 80 °F
  const r = (m: number, run: number, extra = {}) => ({
    t: T0 + m * MIN,
    run,
    it: 25.5,
    ot: 17,
    md: 3,
    hs: 25,
    cs: 26.7,
    pl: 0,
    vl: 0,
    ...extra,
  });
  const s = story([r(0, 3), r(3, 3), r(6, 4), r(9, 3, { pl: 1 }), r(12, 5, { hs: 24 }), r(60, 3)]);
  assert.deepEqual(
    s.run.map((x) => [x[2], (x[1] - x[0]) / MIN]),
    [
      [3, 6],
      [4, 3],
      [3, 3],
      [3, 3],
    ],
  );
  assert.equal(s.run[0][3], 17);
  assert.deepEqual(
    s.air.map((x) => [x[2], x[3], (x[1] - x[0]) / MIN]),
    [[1, 'p', 3]],
  );
  assert.equal(s.set.length, 3); // first, change to 24 °C, back to 25 °C
  const total = s.hours.reduce((a, b) => a + b.min, 0);
  // Averages are by time: value x minutes over minutes, for every hour that has a reading.
  const [sum, mins] = s.hours.reduce(([a, b], x) => [a + (x.av.it?.[0] ?? 0), b + (x.av.it?.[1] ?? 0)], [0, 0]);
  assert.ok(mins > 0 && mins <= total && sum / mins >= 15 && sum / mins <= 35);
  const two = story([
    { t: 0, it: 20, oh: 40 },
    { t: 9 * MIN, it: 30 },
  ]); // 9 minutes at 20, then 3 at 30
  assert.deepEqual(two.hours[0].av, { it: [270, 12], oh: [360, 9] });
  // Starts: only when a reading shortly before shows it was not running; backup heat is not a new start.
  const at = (m: number, run: number) => ({ t: m * MIN, run });
  const starts = (rows: { t: number; run: number }[], before?: { t: number; run: number }) =>
    story(rows, before).hours.reduce((a, x) => [a[0] + (x.st.cool ?? 0), a[1] + (x.st.heat ?? 0)], [0, 0]);
  assert.deepEqual(starts([at(0, 1), at(3, 5), at(6, 1), at(9, 1), at(12, 3), at(15, 8), at(18, 3)]), [1, 1]);
  assert.deepEqual(starts([at(3, 1)], at(0, 5)), [1, 0]); // started right after midnight
  assert.deepEqual(starts([at(3, 1)], at(0, 1)), [0, 0]); // was already cooling
  assert.deepEqual(starts([at(0, 5), at(40, 1)]), [0, 0]); // a gap: nobody knows when it started
  assert.equal(total, 18); // a 48-minute gap counts as one 3-minute reading, not 48 minutes
  assert.equal(inRange({ t: 0, it: 30, md: 3, hs: 25, cs: 26.7 }), false);
  assert.equal(inRange({ t: 0, it: 27, md: 3, hs: 25, cs: 26.7 }), true); // 81 °F: within 1 °F
  assert.equal(inRange({ t: 0, it: 27, md: 0 }), undefined);
});

// Values below are copied from a live ONE touch system (heat pump + air handler), Dec 2026.
test('system info: units, demand, outdoor unit sensor, quiet mode, faults', () => {
  const x = cloudToExtras({
    ctStatUnitType: 1,
    ctAHUnitType: 4,
    ctIFCUnitType: 255,
    ctOutdoorUnitType: 6,
    ctCoilUnitType: 255,
    ctOutdoorHeatRequestedDemand: 50,
    ctOutdoorCoolRequestedDemand: 0,
    ctAHHeatRequestedDemand: 0,
    ctIFCFanRequestedDemandPercent: 255,
    ctOutdoorAirTemperature: 621,
    quietModeActive: 1,
    ctOutdoorQuietModeEnabled: 1,
    quietModeSched1Name: 'night time',
    quietModeSched1Enabled: true,
    quietModeSched2Name: 'day time',
    quietModeSched2Enabled: true,
    quietModeSched3Name: '',
    quietModeSched3Enabled: false,
    ctStatCriticalFault: 0,
    ctStatMinorFault: 0,
    ctAHCriticalFault: 0,
    ctAHMinorFault: 0,
    ctIFCCriticalFault: 255,
    ctIFCMinorFault: 255,
    ctOutdoorCriticalFault: 0,
    ctOutdoorMinorFault: 0,
    ctEEVCoilCriticalFault: 255,
    ctEEVCoilMinorFault: 255,
    fault1Code: 68,
    fault1Date: 1737910648,
    fault1Equipment: 6,
    fault1Level: 1,
    fault2Code: 180,
    fault2Date: 1797207232,
    fault2Equipment: 4,
    fault2Level: 2,
    fault3Code: 255,
    fault3Date: 32,
    fault3Equipment: 255,
    fault3Level: 255,
  });
  const y = x.system!;
  assert.deepEqual(y.units, [
    { id: 1, name: 'Thermostat' },
    { id: 4, name: 'Air handler' },
    { id: 6, name: 'Outdoor unit' },
  ]);
  assert.equal(y.heatPumpHeatDemand, 25); // stored in half-percent steps
  assert.equal(y.heatPumpCoolDemand, 0);
  assert.equal(y.indoorFanDemand, undefined); // 255 = not reported
  assert.equal(y.outdoorUnitTemp, 16.7); // 62.1 °F
  assert.deepEqual([y.quietEnabled, y.quietActive], [false, false]);
  assert.deepEqual(y.quietSchedules, [
    { name: 'night time', enabled: true },
    { name: 'day time', enabled: true },
  ]);
  assert.deepEqual(y.activeFaults, []); // 0 = OK, 255 = unit not installed
  assert.equal(y.faults.length, 2); // empty slots dropped
  assert.equal(y.faults[0].code, 180); // newest first
  assert.equal(y.faults[0].unit, 'Air handler');
  assert.equal(y.faults[1].unit, 'Outdoor unit');
});

test('system info: an active fault is reported with its unit and level', () => {
  const y = cloudToExtras({
    ctStatUnitType: 1,
    ctOutdoorUnitType: 6,
    ctOutdoorMinorFault: 37,
    ctOutdoorCriticalFault: 0,
  }).system!;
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
  assert.deepEqual(oneCleanTap({ ...autoOn, running: true }, { active: false }), {
    mode: 'auto',
    armed: false,
    start: false,
    stop: true,
  });
});

test('One Clean: Manual mode on starts a run; switching to Manual while Auto is on cleans now', () => {
  assert.deepEqual(oneCleanTap({ mode: 'manual', armed: false, running: false }, { active: true }), {
    mode: 'manual',
    armed: false,
    start: true,
    stop: false,
  });
  assert.deepEqual(oneCleanTap({ mode: 'auto', armed: true, running: false }, { auto: false }), {
    mode: 'manual',
    armed: false,
    start: true,
    stop: false,
  });
  assert.deepEqual(oneCleanTap({ mode: 'manual', armed: false, running: false }, { auto: false }), {
    mode: 'manual',
    armed: false,
    start: false,
    stop: false,
  });
  assert.deepEqual(oneCleanTap({ mode: 'manual', armed: false, running: false }, { auto: true }), {
    mode: 'auto',
    armed: true,
    start: false,
    stop: false,
  });
});

import { emergencyHeatTarget, thresholdRequest } from '../src/accessory/thermostatAccessory.js';
test('Emergency Heat off only leaves emergency heat; it never turns Cool, Auto or Off into Heat', () => {
  assert.equal(emergencyHeatTarget(M2.EmergencyHeat, false), M2.Heat); // previous mode unknown
  assert.equal(
    emergencyHeatTarget(M2.EmergencyHeat, false, M2.Auto, [M2.Off, M2.Heat, M2.Cool, M2.Auto, M2.EmergencyHeat]),
    M2.Auto,
  );
  assert.equal(emergencyHeatTarget(M2.EmergencyHeat, false, M2.Cool), M2.Cool);
  assert.equal(emergencyHeatTarget(M2.EmergencyHeat, false, M2.Auto, [M2.Off, M2.Heat, M2.EmergencyHeat]), M2.Heat); // Auto no longer offered
  for (const m of [M2.Cool, M2.Auto, M2.Off, M2.Heat]) assert.equal(emergencyHeatTarget(m, false), undefined);
  assert.equal(emergencyHeatTarget(M2.Heat, true), M2.EmergencyHeat);
  assert.equal(emergencyHeatTarget(M2.EmergencyHeat, true), undefined);
});

test('Auto scene moving both set points (68–72 → 74–78 °F) is sent whole, not cut at the old gap', () => {
  const f = (F: number) => Math.round((((F - 32) * 5) / 9) * 10) / 10;
  const core = { ...gapBase, mode: M2.Auto, heatSetpoint: f(68), coolSetpoint: f(72) } as never;
  assert.deepEqual(thresholdRequest(core, { heat: f(74), cool: f(78) }), { heatSetpoint: f(74), coolSetpoint: f(78) });
  // One slider alone still stops at the gap (3 °F below cool 72 = 69).
  const one = thresholdRequest(core, { heat: f(74) });
  assert.equal(Math.round((one.heatSetpoint! * 9) / 5 + 32), 69);
});

import { findCachedThermostat } from '../src/platform.js';
test('a thermostat added by IP finds its cached accessory again after a restart (no duplicate)', () => {
  const cached = [
    { UUID: 'u-host', context: { host: '192.168.1.50', name: 'Main Room' } },
    { UUID: 'u-part', context: { partOf: 'u-host' } },
  ] as never[];
  // Restart: same address, no MAC and no cloud match.
  assert.equal(findCachedThermostat(cached, { host: '192.168.1.50' }, 'u-host'), cached[0]);
  // Separate-tile parts are never mistaken for the thermostat.
  assert.equal(findCachedThermostat(cached, { host: '192.168.1.51' }, 'u-part'), undefined);
});

import { outdoorUnavailable } from '../src/accessory/outdoorAccessory.js';
test('Outdoor answers No Response (not 0°) until the cloud has given a reading', () => {
  assert.equal(outdoorUnavailable(true, { cloudOk: false }), true); // wrong login, cloud never answered
  assert.equal(outdoorUnavailable(true, { cloudOk: true }), true); // connected, first reading not in yet
  assert.equal(outdoorUnavailable(true, { cloudOk: false, extrasUpdatedAt: 1 }), true); // cloud down
  assert.equal(outdoorUnavailable(true, { cloudOk: true, extrasUpdatedAt: 1 }), false);
});

import { isIgnored, norm } from '../src/platform.js';
test('several thermostats: loose name match and the ignore list', () => {
  assert.equal(norm('Main Room'), norm('main-room'));
  assert.notEqual(norm('Main Room'), norm('Main Room 2'));
  const t = { name: 'Cabin', host: '192.168.1.60', mac: '00:11:22:AA:BB:CC', cloudId: 'abc-1' };
  assert.ok(isIgnored(['cabin'], t));
  assert.ok(isIgnored(['192.168.1.60'], t));
  assert.ok(isIgnored(['00-11-22-aa-bb-cc'], t));
  assert.ok(isIgnored(['abc-1'], t));
  assert.ok(!isIgnored(['Main Room', '192.168.1.6', ''], t));
  assert.ok(!isIgnored(undefined, t));
});

test('°C Auto ranges stay inside the gap (heat rounds down, cool rounds up)', () => {
  const core = {
    mode: M2.Auto,
    displayUnits: 'C',
    heatSetpoint: 20.3,
    coolSetpoint: 23.2,
    deadband: 1.7,
    limits: { heatMin: 10, heatMax: 32, coolMin: 12, coolMax: 32 },
  } as unknown as Parameters<typeof autoRanges>[0];
  const r = autoRanges(core);
  assert.equal(r.heatMax, 21.5); // 23.2 - 1.7 = 21.5
  assert.equal(r.coolMin, 22.0); // 20.3 + 1.7 = 22.0
  const r2 = autoRanges({ ...core, coolSetpoint: 23.4 } as typeof core);
  assert.equal(r2.heatMax, 21.5); // 21.7 → down to 21.5, not up to 21.5/22
});

import { autoShift } from '../src/accessory/thermostatAccessory.js';
test('Siri "set it to 72" in Auto moves the range around 72, keeping its width', () => {
  const F = (f: number) => Math.round((((f - 32) * 5) / 9) * 10) / 10;
  const core = {
    mode: M2.Auto,
    heatSetpoint: F(77),
    coolSetpoint: F(80),
    deadband: 1.7,
    displayUnits: 'F',
    limits: { heatMin: 10, heatMax: 32.2, coolMin: 12, coolMax: 32 },
  } as unknown as Parameters<typeof autoShift>[0];
  const p = autoShift(core, F(72));
  // Whole degrees Fahrenheit, as the thermostat shows them: a 3-degree range around 72 is 70-73 or 71-74.
  assert.ok(Math.abs((p.heat + p.cool) / 2 - F(72)) <= 0.3);
  for (const c of [p.heat, p.cool]) assert.ok(Math.abs((c * 9) / 5 + 32 - Math.round((c * 9) / 5 + 32)) < 0.1);
  assert.ok(Math.abs(p.cool - p.heat - (F(80) - F(77))) <= 0.1);
  const hi = autoShift(core, 40); // above the limits: stays inside them
  assert.equal(hi.cool, 32);
});

import { localRetryDue } from '../src/core/device.js';
test('while on the cloud, the Local API is rechecked every 10 s', () => {
  assert.equal(localRetryDue(true, 0, 9_500), true); // a 10 s timer tick may come a little early
  assert.equal(localRetryDue(true, 0, 5_000), false);
  assert.equal(localRetryDue(false, 0, 1), true); // normal: every check
});

import { readFileSync } from 'node:fs';
test('settings schema: "required" is always a list of existing fields', () => {
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (o.type === 'object' && 'required' in o) {
      assert.ok(Array.isArray(o.required));
      for (const k of o.required) assert.ok(k in (o.properties as object), `unknown required field ${k}`);
    } else if (typeof o.type === 'string') {
      assert.ok(!('required' in o), `"required" on a single field: ${String(o.title)}`);
    }
    Object.values(o).forEach(walk);
  };
  const { schema } = JSON.parse(readFileSync('config.schema.json', 'utf8'));
  assert.deepEqual(schema.required, ['name']);
  assert.deepEqual(schema.properties.devices.items.required, ['host']);
  walk(schema);
});

test('history: nothing is counted past the end of the period', () => {
  const t0 = Date.UTC(2026, 0, 5, 10, 0);
  const rows = [0, 3, 6, 9].map((m) => ({ t: t0 + m * 60_000, run: 1, it: 25, pl: 0, vl: 0 }));
  const cut = story(rows, undefined, t0 + 10 * 60_000);
  assert.equal(cut.hours[0].min, 10);
  assert.equal(cut.hours[0].run[1], 10);
  assert.equal(cut.run[0][1], t0 + 10 * 60_000);
  assert.equal(story(rows).hours[0].min, 12); // without an end, the last reading stands for its 3 minutes
});
