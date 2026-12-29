import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudToExtras } from '../src/cloud/cloudMap.js';
import { historyFile } from '../src/core/history.js';
import { csvFor, historyFor, readingsFor, UNSHOWN_KEYS } from '../src/core/historyQuery.js';
import { STORE_FILE } from '../src/pairing.js';

const basics = { mode: 2, tempIndoor: 24, hspActive: 20, cspActive: 25, equipmentStatus: 1 };

test('the outdoor unit values kept for later checks are read as Daikin sends them', () => {
  const x = cloudToExtras({
    ...basics,
    ctInverterCurrent: 9,
    ctODFanMotorCurrent: 14,
    ctTargetODFanRPM: 59,
    ctOutdoorFanRequestedDemandPercentage: 83,
    ctOutdoorFrequencyInPercent: 50,
    ctAHHeatRequestedDemand: 40,
  });
  assert.deepEqual(x.unshown, {
    inverterCurrent: 9,
    outdoorFanCurrent: 14,
    outdoorFanTarget: 59,
    outdoorFanDemand: 83,
    outdoorFrequency: 50,
    indoorHeatDemand: 40,
  });
});

test('"not reported" (255) gives nothing, and a system without these values has no entry at all', () => {
  assert.equal(cloudToExtras(basics).unshown, undefined);
  const x = cloudToExtras({ ...basics, ctInverterCurrent: 255, ctODFanMotorCurrent: 255, ctTargetODFanRPM: 12 });
  assert.equal(JSON.stringify(x.unshown), '{"outdoorFanTarget":12}');
});

test('they stay in the history file and reach neither the page, the JSON readings nor the CSV', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dh-unshown-'));
  writeFileSync(join(dir, STORE_FILE), JSON.stringify({ status: { u1: { name: 'Hall' } } }));
  const now = Date.now();
  const rows = Array.from({ length: 10 }, (_, i) => ({
    t: now - (10 - i) * 180_000,
    it: 24,
    ih: 50,
    run: 1,
    md: 2,
    cs: 25,
    pw: 780,
    ri: 91,
    rf: 92,
    rt: 93,
    rd: 94,
    rq: 95,
    rh: 96,
  }));
  writeFileSync(historyFile(dir, 'u1'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const page = historyFor(dir, { days: 1 });
  assert.equal(page[0].rows.length, 10);
  for (const r of page[0].rows) for (const k of UNSHOWN_KEYS) assert.equal(k in r, false, k);
  const out =
    JSON.stringify(page) +
    JSON.stringify(readingsFor(dir, { days: 1 })) +
    JSON.stringify(csvFor(dir, { uuid: 'u1', days: 1 }));
  assert.doesNotMatch(out, /\b9[1-6]\b/);
  assert.match(readFileSync(historyFile(dir, 'u1'), 'utf8'), /"ri":91.*"rq":95.*"rh":96/);
});
