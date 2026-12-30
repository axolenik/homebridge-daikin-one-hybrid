// Changes that must not be undone or shown wrong when the connection switches between the home network and
// Daikin's cloud, when answers arrive late, or when two changes follow each other. Each case was first reproduced
// by an independent review of 0.4.5 before it was fixed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../src/cloud/cloudClient.js';
import { LocalApiError, LocalClient } from '../src/local/localClient.js';
import { clock, device, fakeCloud, fakeThermostat, shown } from './sim/fakes.js';

const lost = () => new LocalApiError('GET /query/info: timeout after 4000 ms', true);

test('a change sent on the home network is not undone by the next one after that connection is lost', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 1 }); // Heat 20
  const cl = fakeCloud({ mode: 1 });
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(185_000); // Daikin's routine reading has just been taken: it has the old values for a while
  const first = d.control({ mode: 3, heatSetpoint: 21.5 });
  await tick(3000);
  await first;
  assert.deepEqual(th.posts.at(-1) && [th.posts.at(-1)!.mode, th.posts.at(-1)!.heatSetpoint], [3, 21.5]);
  await tick(5000);
  th.failRead = lost;
  th.failWrite = lost;
  await tick(14_000); // "local connection lost"
  assert.equal(d.snap.localOk, false);
  assert.deepEqual(shown(d), [3, 21.5, 24.4], 'the tile keeps the change, not the values from before it');
  const second = d.control({ coolSetpoint: 25 });
  await tick(2000);
  await second;
  assert.equal(cl.writes.at(-1)!.hspHome, 21.5, 'the next change is built on the first');
  assert.equal(cl.writes.at(-1)!.cspHome, 25);
});

test('with both connections lost right after a change, the tile keeps showing that change', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 3 });
  const cl = fakeCloud();
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(185_000);
  const p = d.control({ heatSetpoint: 21.1, coolSetpoint: 23.9 });
  await tick(3000);
  await p;
  th.failRead = lost;
  cl.failRead = () => new Error('GET /deviceData: fetch failed');
  await tick(120_000);
  assert.deepEqual(shown(d), [3, 21.1, 23.9]);
});

test('a change that had to go through the cloud is not put back by the thermostat’s own late answer', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 1 });
  const cl = fakeCloud({ mode: 1 });
  // Daikin delivers a cloud change to the thermostat 8 s after it was written.
  cl.onWrite = (p) =>
    void setTimeout(() => {
      if (p.mode !== undefined) th.state.mode = p.mode as number;
      if (p.hspHome !== undefined) th.state.heatSetpoint = p.hspHome as number;
      if (p.cspHome !== undefined) th.state.coolSetpoint = p.cspHome as number;
    }, 8000);
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(30_000);
  let busy = 2;
  th.failWrite = () => (busy-- > 0 ? new LocalApiError('POST /control: thermostat busy', true, true) : undefined);
  const first = d.control({ mode: 2 }); // Heat -> Cool, ends up going through the cloud
  await tick(1000);
  await first;
  assert.equal(cl.writes.at(-1)!.mode, 2);
  await tick(2500); // the plugin's own reading of the thermostat, which does not have it yet
  assert.equal(shown(d)![0], 2, 'the tile stays on Cool');
  const second = d.control({ coolSetpoint: 23 });
  await tick(3000);
  await second;
  const sentMode = th.posts.length ? th.posts.at(-1)!.mode : (cl.writes.at(-1)!.mode ?? 2);
  assert.equal(sentMode, 2, 'the next change does not send the old mode again');
  await tick(20_000);
  assert.equal(th.state.mode, 2);
  assert.equal(shown(d)![0], 2);
});

test('a newer mode is not overwritten by what was kept for an earlier change through the cloud', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 1, heatSetpoint: 16.7, coolSetpoint: 29.4 }); // Heat, Away temperatures
  const cl = fakeCloud({ mode: 1, geofencingAway: true });
  cl.onWrite = (p) =>
    void setTimeout(() => {
      if (p.mode !== undefined) th.state.mode = p.mode as number;
      if (p.geofencingAway === false) Object.assign(th.state, { heatSetpoint: 20, coolSetpoint: 24.4 });
    }, 6000);
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(5000);
  const first = d.control({ mode: 2 }); // during Away: through the cloud
  await tick(1000);
  await first;
  await d.cloudSet('away', false, false);
  await tick(7000);
  const second = d.control({ mode: 3 }); // Auto, on the home network
  await tick(2500);
  await second;
  for (let i = 0; i < 5; i++) {
    await tick(3000);
    assert.equal(shown(d)![0], 3, `the tile shows Auto ${2.5 + (i + 1) * 3} s after it was set`);
  }
  assert.equal(th.state.mode, 3, 'and the thermostat has it');
});

test('an older reading from Daikin that arrives after a newer one does not replace it', async (t) => {
  const tick = clock(t);
  const cl = fakeCloud({ mode: 1, hspActive: 20, hspHome: 20 });
  const d = device(t, { cloud: cl });
  d.start();
  await tick(1000);
  assert.deepEqual(shown(d), [1, 20, 24.4]);
  // Reading 1 is asked and answers slowly, with what Daikin had then; reading 2 is asked later and answers first.
  let release: () => void = () => {};
  cl.onRead = () => new Promise<void>((r) => (release = r));
  const slow = d.pollCloud();
  await tick(100);
  cl.onRead = undefined;
  Object.assign(cl.raw, { hspActive: 22, hspHome: 22 });
  await tick(1000);
  await d.pollCloud();
  assert.deepEqual(shown(d), [1, 22, 24.4]);
  release();
  await slow;
  await tick(100);
  assert.deepEqual(shown(d), [1, 22, 24.4], 'the late answer with 20 is dropped');
});

test('after a second change fails, the tile goes back to the first change, not to before it', async (t) => {
  const tick = clock(t);
  const cl = fakeCloud({ mode: 1 });
  const d = device(t, { cloud: cl });
  d.start();
  await tick(1000);
  const first = d.control({ heatSetpoint: 22 });
  await tick(1000);
  await first;
  assert.equal(cl.writes.at(-1)!.hspHome, 22);
  cl.failWrite = () => new Error('PUT /deviceData: HTTP 500');
  const second = d.control({ heatSetpoint: 24 }).catch((e: Error) => e);
  await tick(1000);
  assert.ok((await second) instanceof Error);
  assert.equal(shown(d)![1], 22);
});

test('after stop, a waiting change is answered and nothing more is sent', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat();
  const d = device(t, { local: th });
  d.start();
  await tick(1000);
  const waiting = d.control({ heatSetpoint: 22 }).then(
    () => 'done',
    () => 'refused',
  );
  d.stop();
  await tick(5000);
  assert.equal(await waiting, 'refused');
  assert.equal(th.posts.length, 0);
  assert.equal(
    await d.control({ heatSetpoint: 23 }).then(
      () => 'done',
      () => 'refused',
    ),
    'refused',
  );
  await tick(5000);
  assert.equal(th.posts.length, 0);
});

test('after the system clock is set back an hour, Daikin is still read and its answer is used', async (t) => {
  const tick = clock(t);
  const cl = fakeCloud({ mode: 1, hspActive: 20, hspHome: 20 });
  const d = device(t, { cloud: cl });
  d.start();
  await tick(1000);
  const sent = d.control({ heatSetpoint: 21 });
  await tick(60_000);
  await sent;
  assert.deepEqual(shown(d), [1, 21, 24.4]);
  // A time correction: every moment noted so far now lies in the future.
  t.mock.timers.setTime(Date.now() - 3_600_000);
  Object.assign(cl.raw, { hspActive: 23, hspHome: 23 });
  const before = cl.reads;
  await d.pollCloud();
  assert.equal(cl.reads, before + 1, 'the reading is asked');
  assert.deepEqual(shown(d), [1, 23, 24.4], 'and what it brings is shown');
});

test('"too many requests" on readings slows the readings down, also with the local connection lost', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  const th = fakeThermostat();
  const cl = fakeCloud();
  const d = device(t, { local: th, cloud: cl });
  d.start();
  const run = async (ms: number) => {
    for (let left = ms; left > 0; left -= 5000) {
      t.mock.timers.tick(5000);
      for (let i = 0; i < 30; i++) await Promise.resolve();
    }
  };
  await run(10 * 60_000);
  th.failRead = () => new Error('gone');
  cl.failRead = () => new CloudError('GET /deviceData/d: HTTP 429 Too Many Requests', 'transient', 429);
  const before = cl.reads;
  await run(24 * 3600_000);
  assert.ok(cl.reads - before <= 40, `${cl.reads - before} readings in a day of "too many requests"`);
  cl.failRead = undefined;
  const at = cl.reads;
  await run(61 * 60_000);
  assert.ok(cl.reads > at && d.snap.cloudOk, 'and it is read again within the hour once Daikin answers');
});

test('the thermostat is still asked and commanded after the system clock is set back an hour', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { method?: string }) => {
    calls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
    return new Response(JSON.stringify(fakeThermostat().state), { status: 200 });
  }) as never;
  t.after(() => void (globalThis.fetch = real));
  const client = new LocalClient('192.0.2.10', 80);
  const run = async (ms: number) => {
    for (let left = ms; left > 0; left -= 250) {
      t.mock.timers.tick(250);
      for (let i = 0; i < 30; i++) await Promise.resolve();
    }
  };
  const first = client.getInfo();
  await run(1000);
  await first;
  t.mock.timers.setTime(Date.now() - 3_600_000);
  const before = calls.length;
  const read = client.getInfo();
  const write = client.control({ mode: 1, heatSetpoint: 21, coolSetpoint: 25 });
  await run(15_000);
  assert.equal(calls.length, before + 2, 'both went out within seconds, not after an hour');
  await Promise.all([read, write]);
});

test('one "too many requests" after an hour without internet is a first one: read again within minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  const cl = fakeCloud();
  const d = device(t, { cloud: cl });
  d.start();
  const run = async (ms: number) => {
    for (let left = ms; left > 0; left -= 5000) {
      t.mock.timers.tick(5000);
      for (let i = 0; i < 30; i++) await Promise.resolve();
    }
  };
  await run(10 * 60_000);
  cl.failRead = () => new CloudError('GET /deviceData/d: fetch failed', 'transient');
  await run(60 * 60_000);
  let once = true;
  cl.failRead = () =>
    once ? ((once = false), new CloudError('HTTP 429 Too Many Requests', 'transient', 429)) : undefined;
  await run(8 * 60_000);
  assert.equal(d.snap.cloudOk, true, 'the cloud is read again a few minutes after that one answer');
});
