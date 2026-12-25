import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudToExtras } from '../src/cloud/cloudMap.js';
import { airflowLevel, airflowShares, HistoryRow, story } from '../src/core/history.js';
import { readableRow } from '../src/core/historyPush.js';

const M = 180_000;
/** [running code, airflow, requested, compressor speed], one reading every 3 minutes. */
const rowsOf = (list: number[][]): HistoryRow[] => list.map(([run, af, ar, cr], i) => ({ t: i * M, run, af, ar, cr }));

test('airflow, compressor speed and outdoor status are read; "not present" values are dropped', () => {
  const s = cloudToExtras({
    ctOutdoorUnitType: 4,
    ctAHCurrentIndoorAirflow: 385,
    ctOutdoorRequestedIndoorAirflow: 390,
    ctCurrentCompressorRPS: 39,
    ctOutdoorMode: 'Cooling startup ',
  }).system;
  assert.deepEqual(
    [s?.airflow, s?.airflowRequested, s?.compressorRps, s?.outdoorStatus],
    [385, 390, 39, 'Cooling startup'],
  );
  const none = cloudToExtras({
    ctOutdoorUnitType: 4,
    ctAHCurrentIndoorAirflow: 65535,
    ctOutdoorRequestedIndoorAirflow: 65535,
    ctCurrentCompressorRPS: 255,
    ctOutdoorMode: '\u00ff\u00ff',
  }).system;
  assert.deepEqual(
    [none?.airflow, none?.airflowRequested, none?.compressorRps, none?.outdoorStatus],
    [undefined, undefined, undefined, undefined],
  );
});

test('a recorded night: 99% when steady, nothing while starting, stopping or changing speed', () => {
  const night = rowsOf([
    [5, 297, 340, 0],
    [5, 0, 0, 0],
    [2, 0, 0, 25],
    [5, 297, 300, 54],
    [1, 385, 300, 30],
    [1, 474, 300, 26],
    [1, 474, 480, 25],
    [5, 113, 300, 0],
    [5, 0, 300, 0],
    [1, 232, 0, 0],
    [1, 385, 0, 49],
    [1, 385, 390, 32],
    [1, 385, 390, 30],
    [1, 474, 480, 30],
    [1, 474, 480, 25],
    [1, 474, 480, 25],
    [5, 474, 480, 0],
  ]);
  const p = airflowShares(night);
  assert.deepEqual(
    p.flatMap((v, i) => (v === undefined ? [] : [[i, v]])),
    [
      [12, 99],
      [14, 99],
      [15, 99],
    ],
  );
});

test('the outdoor status follows the quick code, not the text that lags by minutes', () => {
  const status = (code: unknown, text = 'Stop           ') =>
    cloudToExtras({ ctOutdoorUnitType: 4, ctOutdoorOperationMode: code, ctOutdoorMode: text }).system?.outdoorStatus;
  // Recorded 2026-12-24 02:56:53: the text said "Stop" for four minutes while the compressor ran.
  assert.equal(status(4), 'Cooling startup');
  assert.deepEqual(
    [0, 2, 5, 7, 9, 11].map((c) => status(c)),
    ['Stopped', 'Pre cooling', 'Cooling', 'Cooling pump down', 'Heating', 'Defrost'],
  );
  assert.equal(status(1), 'Preparing');
  assert.equal(status(255), 'Stop'); // no code on this system: Daikin's text
  assert.equal(status(13, 'Test run'), 'Test run'); // a code Daikin's app has no name for
});

test('low airflow needs both numbers steady for longer than the requested one takes to update', () => {
  const rows = rowsOf([
    [1, 400, 480, 30],
    [1, 400, 480, 30],
    [1, 400, 480, 30],
    [1, 400, 480, 30],
    [1, 380, 480, 30],
    [1, 361, 480, 30],
  ]);
  const p = airflowShares(rows);
  assert.deepEqual(p, [undefined, undefined, undefined, 83, 79, 75]);
  rows.forEach((r, i) => (r.ap = p[i]));
  const s = story(rows);
  assert.deepEqual(s.low, [[3 * M, 6 * M, 2, 75]]);
  assert.deepEqual(s.hours[0].af, [711, 9]);
  assert.deepEqual([100, 86, 85, 76, 75, 40].map(airflowLevel), [0, 0, 1, 1, 2, 2]);
  // The blower slowed down and the request still shows the old 480 for up to 6.5 minutes: not low airflow.
  const slowing = rowsOf([
    [1, 474, 480, 30],
    [1, 474, 480, 30],
    [1, 385, 480, 30],
    [1, 385, 480, 30],
    [1, 385, 480, 30],
    [1, 385, 390, 30],
    [1, 385, 390, 30],
  ]);
  assert.deepEqual(airflowShares(slowing), [undefined, 99, undefined, undefined, undefined, undefined, 99]);
  const gap = rowsOf([
    [1, 474, 480, 30],
    [1, 474, 480, 30],
  ]);
  gap[1].t = 30 * 60_000;
  assert.deepEqual(airflowShares(gap), [undefined, undefined]);
});

test('readings for other programs carry airflow with readable names', () => {
  const r = readableRow({ t: 0, af: 385, ar: 390, cr: 39, os: 'Cooling' });
  assert.deepEqual([r.airflow, r.airflowRequested, r.compressorSpeed, r.outdoorUnitStatus], [385, 390, 39, 'Cooling']);
});
