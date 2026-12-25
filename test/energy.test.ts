import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cloudToExtras } from '../src/cloud/cloudMap.js';
import { story } from '../src/core/history.js';

const base = { ctOutdoorCoolRequestedDemand: 0, ctOutdoorHeatRequestedDemand: 0 };
const T = Date.UTC(2026, 11, 24, 6);
const MIN = 60_000;

test('power: outdoor in tens of watts, indoor in tenths', () => {
  const s = cloudToExtras({ ...base, ctOutdoorPower: 72, ctIndoorPower: 481, ctAHCurrentIndoorAirflow: 385 }).system!;
  assert.equal(s.outdoorWatts, 720);
  assert.equal(s.indoorWatts, 48.1);
});

test('power: the fixed 100 W Daikin reports with the fan off is not counted', () => {
  const s = cloudToExtras({ ...base, ctOutdoorPower: 0, ctIndoorPower: 1000, ctAHCurrentIndoorAirflow: 0 }).system!;
  assert.equal(s.outdoorWatts, 0);
  assert.equal(s.indoorWatts, 0);
});

test('power and health: "not reported" stays unknown', () => {
  const s = cloudToExtras({
    ...base,
    ctOutdoorPower: 65535,
    ctIndoorPower: 65535,
    ctAHCurrentIndoorAirflow: 385,
    ctOutdoorCompressorRunTime: 4294967295,
    ctOutdoorCoilTemperature: 32767,
    ctOutdoorFanRPM: 65535,
  }).system!;
  assert.equal(s.outdoorWatts, undefined);
  assert.equal(s.indoorWatts, undefined);
  assert.equal(s.health, undefined);
});

test('health: values as in Daikin’s app', () => {
  const h = cloudToExtras({
    ...base,
    ctCompressorCurrent: 18,
    ctOutdoorCompressorRunTime: 17189,
    ctOutdoorCoilTemperature: 979,
    ctAHSuperHeatValue: 154,
    ctOutdoorSuctionPressure: 101,
  }).system!.health!;
  assert.deepEqual(
    [h.compressorAmps, h.compressorHours, h.outdoorCoilTemp, h.superheatF, h.outdoorSuctionPsi],
    [1.8, 17189, 36.6, 15.4, 101],
  );
});

test('energy: watts times the time until the next reading, split by what the system did', () => {
  const rows = [
    { t: T, run: 1, pw: 800, pi: 40 },
    { t: T + 15 * MIN, run: 4, pw: 0, pi: 100 },
    { t: T + 30 * MIN, run: 5, pw: 0, pi: 0 },
  ];
  const [h] = story(rows, undefined, T + 33 * MIN).hours;
  assert.deepEqual(h.en, [200, 35, 33]);
  assert.deepEqual(h.ek, { 1: 210, 4: 25, 5: 0 });
});

test('energy: a gap is not filled in, and readings without power are not counted as zero', () => {
  const rows = [
    { t: T, run: 1, pw: 600, pi: 0 },
    { t: T + 40 * MIN, run: 1 },
  ];
  const [h] = story(rows, undefined, T + 43 * MIN).hours;
  assert.deepEqual(h.en, [30, 0, 3]);
});
