import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { awayPatch, cloudToExtras, schedulePatch, scheduleState } from '../src/cloud/cloudMap.js';
import { ThermostatDevice } from '../src/core/device.js';
import { HistoryLog, HistoryRow, historyDays, story } from '../src/core/history.js';
import { HistoryPush, postReadings, pushUrl, readableRow } from '../src/core/historyPush.js';
import { featuresFrom } from '../src/platform.js';
import type { CloudSession } from '../src/cloud/cloudClient.js';

const DAY = 86_400_000;

test('Away, Schedule and returning to the schedule are off unless switched on', () => {
  for (const cfg of [{}, { features: { away: true, schedule: true } }]) {
    const f = featuresFrom(cfg as never);
    assert.deepEqual([f.awaySwitch, f.scheduleSwitch, f.resumeAfterAway], [false, false, false]);
  }
  assert.equal(featuresFrom({ features: { awaySwitch: true } } as never).awaySwitch, true);
});

test('schedule state: following only without a hold or Away; missing fields give nothing', () => {
  assert.equal(scheduleState({}), undefined);
  assert.equal(scheduleState({ schedEnabled: false }), 'off');
  assert.equal(scheduleState({ schedEnabled: true, schedOverride: 0, geofencingAway: false }), 'following');
  assert.equal(scheduleState({ schedEnabled: true, schedOverride: 1 }), 'hold');
  assert.equal(scheduleState({ schedEnabled: true, schedOverride: 0, geofencingAway: true }), 'hold');
  assert.equal(cloudToExtras({}).away, undefined);
});

test('Away and Schedule send only their own fields', () => {
  assert.deepEqual(awayPatch(true, true), { geofencingAway: true });
  // Leaving Away always clears a hold; the schedule is switched on again only if it was on before Away.
  assert.deepEqual(awayPatch(false, false), { geofencingAway: false, schedOverride: 0 });
  assert.deepEqual(awayPatch(false, true), { geofencingAway: false, schedOverride: 0 });
  assert.deepEqual(awayPatch(false, true, true), { geofencingAway: false, schedOverride: 0, schedEnabled: true });
  assert.deepEqual(awayPatch(false, false, true), { geofencingAway: false, schedOverride: 0 });
  assert.deepEqual(schedulePatch(true), { geofencingAway: false, schedOverride: 0, schedEnabled: true });
  assert.deepEqual(schedulePatch(false), { schedEnabled: false, schedOverride: 0 });
});

test('device: Away on then off shows at once and is written to the cloud', async () => {
  const data: Record<string, unknown> = { mode: 3, tempIndoor: 24, hspHome: 20, cspHome: 25, hspActive: 20 };
  Object.assign(data, { cspActive: 25, schedEnabled: true, schedOverride: 0, geofencingAway: false });
  const writes: unknown[] = [];
  const session = {
    data: async () => ({ ...data }),
    write: async (_: string, p: object) => void (writes.push(p), Object.assign(data, p)),
  } as unknown as CloudSession;
  const quiet = { info() {}, warn() {}, error() {}, debug() {} };
  const d = new ThermostatDevice({ label: 'x', cloud: { session, deviceId: 'a', name: 'x' }, log: quiet });
  try {
    await d.pollCloud();
    assert.equal(d.snap.extras.schedule, 'following');
    await d.cloudSet('away', true, true);
    assert.deepEqual([d.snap.extras.away, d.snap.extras.schedule], [true, 'hold']);
    await d.cloudSet('away', false, true);
    assert.deepEqual([d.snap.extras.away, d.snap.extras.schedule], [false, 'following']);
    assert.equal(writes.length, 2);
  } finally {
    d.stop();
  }
});

test('history length: only the offered choices; pruning keeps exactly the newer rows', () => {
  assert.deepEqual([undefined, 5, 180, '365', 9999].map(historyDays), [90, 90, 180, 365, 90]);
  const file = join(mkdtempSync(join(tmpdir(), 'dh-')), 'h.jsonl');
  const now = Date.now();
  const rows = [200, 100, 80, 1].map((d) => ({ t: now - d * DAY, it: d }));
  const text = rows.map((r) => JSON.stringify(r) + '\n').join('');
  const left = (): number[] =>
    readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => (JSON.parse(l) as HistoryRow).it!);
  writeFileSync(file, text);
  const log = new HistoryLog(file, () => assert.fail(), 365);
  log.prune(now);
  assert.equal(readFileSync(file, 'utf8'), text);
  log.days = 180;
  log.prune(now);
  assert.deepEqual(left(), [100, 80, 1]);
  log.days = 90;
  assert.equal(log.add({ t: now, it: 0 }), true);
  assert.equal(log.add({ t: now + 1000, it: 9 }), false);
  assert.deepEqual(left(), [80, 1, 0]);
});

test('history story: humidity target changes, faults, Away and local drops', () => {
  const M = 180_000;
  const s = story([
    { t: 0, ht: 55, lc: 1 },
    { t: M, ht: 55, lc: 0, fa: 'Outdoor unit critical 180; Air handler minor 12' },
    { t: 2 * M, ht: 50, lc: 1, fa: 'Outdoor unit critical 180', aw: 1 },
    { t: 3 * M, ht: 50, lc: 1 },
  ]);
  assert.deepEqual(s.hum, [
    [0, 55],
    [2 * M, 50],
  ]);
  assert.deepEqual(s.flags, [
    [M, 3 * M, 'fault', 'Outdoor unit critical 180'],
    [M, 2 * M, 'fault', 'Air handler minor 12'],
    [M, 2 * M, 'local', ''],
    [2 * M, 3 * M, 'away', ''],
  ]);
});

test('send to my server: off sends nothing; an outage keeps readings, sends them later, and never logs the key', async () => {
  const got: { auth?: string; body: { readings: { time: string }[] } }[] = [];
  let status = 500;
  const srv = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      if (status === 200) got.push({ auth: req.headers.authorization, body: JSON.parse(b) });
      res.writeHead(status, status === 302 ? { Location: 'http://127.0.0.1:9/' } : {}).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/in?secret=abc`;
  const logs: string[] = [];
  const log = { info: (m: string) => void logs.push(m), warn: (m: string) => void logs.push(m) };
  try {
    const off = new HistoryPush('Main Room', { enabled: false, url }, log);
    await off.add({ t: 1 });
    assert.equal(off.waitingCount, 0);
    const p = new HistoryPush('Main Room', { enabled: true, url, key: 'KEY123' }, log);
    await p.add({ t: 1000 });
    await p.add({ t: 2000 });
    assert.equal(p.waitingCount, 2);
    assert.equal(logs.length, 1); // once per outage
    status = 200;
    await p.add({ t: 3000 });
    assert.equal(p.waitingCount, 0);
    assert.equal(got.length, 1);
    assert.equal(got[0].auth, 'Bearer KEY123');
    assert.equal(got[0].body.readings.length, 3);
    assert.ok(!/KEY123|secret/.test(logs.join('\n')));
    status = 302;
    await assert.rejects(postReadings({ url }, {}));
    status = 500;
    for (let i = 0; i < 520; i++) await p.add({ t: i });
    assert.equal(p.waitingCount, 500);
  } finally {
    srv.close();
  }
  assert.equal(pushUrl({ url: 'file:///etc/passwd' }), undefined);
  assert.equal(pushUrl({ url: 'nonsense' }), undefined);
  const r = readableRow({ t: 0, md: 3, sc: 2, lc: 0, aw: 1 });
  assert.deepEqual([r.mode, r.schedule, r.localConnection, r.away], ['auto', 'on hold', false, true]);
});
