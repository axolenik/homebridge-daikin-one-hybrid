import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { CloudError, type CloudSession } from '../src/cloud/cloudClient.js';
import { ThermostatDevice } from '../src/core/device.js';
import { FAST_PER_DAY, FastReads } from '../src/core/fastReads.js';
import { HistoryLog, HistoryRow } from '../src/core/history.js';
import type { LocalClient } from '../src/local/localClient.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function setup(t: TestContext, o: { local?: LocalClient; fastReads?: FastReads } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: new Date(2026, 11, 24, 8).getTime() });
  const reads: number[] = [];
  const cloud = {
    data: {} as Record<string, unknown>,
    fail: undefined as Error | undefined,
    hold: undefined as Promise<void> | undefined,
  };
  cloud.data = {
    ctStatUnitType: 1,
    mode: 2,
    tempIndoor: 25,
    hspHome: 21,
    cspHome: 25,
    hspActive: 21,
    cspActive: 25,
    equipmentStatus: 1,
    tempDeltaMin: 2,
  };
  const t0 = Date.now();
  const session = {
    data: async () => {
      reads.push((Date.now() - t0) / 1000);
      const answer = { ...cloud.data };
      if (cloud.hold) await cloud.hold;
      if (cloud.fail) throw cloud.fail;
      return answer;
    },
    write: async (_: string, patch: Record<string, unknown>) => void Object.assign(cloud.data, patch),
  } as unknown as CloudSession;
  const d = new ThermostatDevice({ label: 'x', cloud: { session, deviceId: 'a', name: 'x' }, log: quiet, ...o });
  t.after(() => d.stop());
  /** Let time pass in steps of 10 s; a watched page asks at every step. */
  const pass = async (seconds: number, watched = false) => {
    for (let s = 0; s < seconds; s += 10) {
      t.mock.timers.tick(10_000);
      await settle();
      if (watched) d.watch();
      await settle();
    }
  };
  return { d, reads, cloud, pass };
}

test('nobody watching: the server is read every 3 minutes', async (t) => {
  const { d, reads, pass } = setup(t);
  d.start();
  await settle();
  await pass(720);
  assert.deepEqual(reads, [0, 180, 360, 540, 720]);
});

test('watching: right away when the values are old, then every 10 s, and back to 3 minutes afterwards', async (t) => {
  const { d, reads, pass } = setup(t);
  d.start();
  await settle();
  await pass(100);
  d.watch(); // the page opens
  d.watch(); // and another one: they share the reading
  await settle();
  await pass(40, true);
  // The same rhythm as the readings over the home network, and as Daikin's own app while it is open.
  assert.deepEqual(reads, [0, 100, 110, 120, 130, 140]);
  await pass(400);
  const later = reads.slice(6);
  assert.equal(later.length, 2);
  assert.ok(later[0] - 140 >= 180 && later[0] - 140 <= 195, `${later[0]}`);
});

test('a refused reading stops the fast ones for an hour; the normal ones go on', async (t) => {
  const { d, reads, cloud, pass } = setup(t);
  d.start();
  await settle();
  cloud.fail = new CloudError('GET: HTTP 429', 'transient', 429);
  await pass(10, true);
  cloud.fail = undefined;
  assert.deepEqual(reads, [0, 10]);
  await pass(3000, true);
  const gaps = reads.slice(2).map((r, i) => r - reads[i + 1]);
  assert.ok(
    gaps.every((g) => g >= 179),
    JSON.stringify(gaps),
  );
  await pass(1200, true);
  assert.ok(reads.slice(-3).every((r, i, a) => !i || r - a[i - 1] === 10));
});

test('at most 360 extra readings a day, shared by all thermostats of the account', () => {
  const f = new FastReads();
  const now = new Date(2026, 11, 24, 8).getTime();
  let n = 0;
  while (f.take(now) && n < 1000) n++;
  assert.equal(n, FAST_PER_DAY);
  assert.equal(n, 360);
  assert.equal(f.take(now + 24 * 3600_000), true);
});

test('the page is told when the thermostat was last read on the home network, and how often', async (t) => {
  let n = 0;
  const local = {
    host: 'x',
    port: 80,
    waitMs: 0,
    getInfo: async () => (n++, { mode: 3, spaceTemp: 25, heatSetpoint: 21, coolSetpoint: 25 }),
  } as unknown as LocalClient;
  const { d, pass } = setup(t, { local, localPollMs: 30_000 } as never);
  const timing = d as unknown as { localAt?: number; localEveryMs?: number };
  d.start();
  await settle();
  assert.equal(timing.localEveryMs, 30_000);
  const first = timing.localAt;
  assert.equal(first, Date.now());
  await pass(20);
  assert.equal(timing.localAt, first); // not read again yet
  await pass(10);
  assert.equal(timing.localAt, Date.now());
  assert.ok(n >= 2);
});

/** How often the device says it is reading Daikin right now (what the page's countdown counts to). */
const every = (d: ThermostatDevice): number | undefined => (d as unknown as { cloudEveryMs?: number }).cloudEveryMs;

test('the page is told the real rhythm: 10 s while watched, 3 min otherwise, also when the fast readings are used up', async (t) => {
  const fastReads = new FastReads();
  const { d, pass } = setup(t, { fastReads });
  d.start();
  await settle();
  assert.equal(every(d), 180_000); // nobody watching
  await pass(20, true);
  assert.equal(every(d), 10_000); // watched
  await pass(60); // the page went quiet
  assert.equal(every(d), 180_000);
  await pass(10, true);
  assert.equal(every(d), 10_000);
  while (fastReads.take()) /* use up today's allowance */ ;
  await pass(10, true);
  assert.equal(every(d), 180_000); // still watched, but the day's fast readings are gone
});

test('the page is told the real rhythm: no fast readings for an hour after Daikin refused one', async (t) => {
  const { d, cloud, pass } = setup(t);
  d.start();
  await settle();
  await pass(10, true);
  assert.equal(every(d), 10_000);
  cloud.fail = new CloudError('GET: HTTP 429', 'transient', 429);
  await pass(10, true);
  cloud.fail = undefined;
  await pass(10, true);
  assert.equal(every(d), 180_000);
});

test('no fast readings while the local connection is lost: the cloud is read every minute then', async (t) => {
  const local = {
    host: 'x',
    port: 80,
    waitMs: 0,
    getInfo: () => Promise.reject(new Error('gone')),
  } as unknown as LocalClient;
  const { d, reads, pass } = setup(t, { local });
  d.start();
  await settle();
  await pass(60, true);
  reads.length = 0;
  await pass(600, true);
  assert.ok(reads.length >= 9 && reads.length <= 11, `${reads.length} readings in 10 minutes`);
  assert.equal(every(d), 60_000); // and the page's countdown is told so
});

test('a reading that started before a change, or comes right after it, does not undo the change on the tile', async (t) => {
  const { d, reads, cloud, pass } = setup(t);
  cloud.data.oneCleanFanActive = false;
  d.start();
  await settle();
  await pass(40);
  let release = () => {};
  cloud.hold = new Promise((r) => (release = r));
  d.watch(); // on its way, with the old value
  await settle();
  await d.cloudSet('oneClean', true);
  cloud.hold = undefined;
  release();
  await settle();
  assert.equal(d.snap.extras.oneCleanActive, true);
  const n = reads.length;
  await pass(10, true);
  assert.equal(reads.length, n, 'no fast reading within 15 s of a change');
  await pass(10, true);
  assert.equal(reads.length, n + 1);
  assert.equal(d.snap.extras.oneCleanActive, true);
});

test('the airflow percentage belongs to the airflow shown with it, also between saved readings', () => {
  const log = new HistoryLog(join(mkdtempSync(join(tmpdir(), 'dh-fast-')), 'h.jsonl'));
  const M = 60_000;
  const row = (min: number, af: number, ar: number): HistoryRow => ({ t: min * M, run: 1, af, ar, cr: 30 });
  const T = Date.now() / M;
  [0, 3, 6].forEach((m) => log.add(row(T + m, 474, 480)));
  assert.equal(log.airflowPctAt(row(T + 6.5, 474, 480)), 99);
  assert.equal(log.airflowPctAt(row(T + 6.5, 385, 480)), undefined); // just slowed down: 99 % would be the old one
  assert.equal(log.airflowPctAt({ ...row(T + 6.5, 474, 480), run: 5 }), undefined);
  // A real low airflow shows once it has lasted 8 minutes.
  [9, 12, 15, 18].forEach((m) => log.add(row(T + m, 385, 480)));
  assert.equal(log.airflowPctAt(row(T + 18.5, 385, 480)), 80);
  // 30 s apart is not yet "steady".
  log.add(row(T + 21, 474, 480));
  assert.equal(log.airflowPctAt(row(T + 21.5, 474, 480)), undefined);
  assert.equal(log.airflowPctAt(row(T + 23.5, 474, 480)), 99);
});
