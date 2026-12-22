import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalSim } from './sim/localSim.js';
import { LocalApiError, LocalClient } from '../src/local/localClient.js';
import { ThermostatDevice } from '../src/core/device.js';
import type { CloudSession } from '../src/cloud/cloudClient.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Minimal stand-in for CloudSession (legacy host, writable). */
function fakeCloud(data: Record<string, unknown>) {
  const writes: Record<string, unknown>[] = [];
  const session = {
    activeHost: 'legacy',
    canWrite: true,
    loginBlockedUntil: 0,
    data: async () => ({ ...data }),
    write: async (_id: string, patch: Record<string, unknown>) => {
      writes.push(patch);
      Object.assign(data, patch);
    },
    devices: async () => [],
  } as unknown as CloudSession;
  return { session, writes };
}

const cloudData = () => ({
  mode: 2,
  tempIndoor: 26.4,
  humIndoor: 52,
  hspHome: 23.9,
  cspHome: 26.7,
  schedEnabled: false,
  equipmentStatus: 5,
  tempOutdoor: 23,
  humOutdoor: 74,
  modeEmHeatAvailable: true,
  tempDeltaMin: 2.8,
});

test('local client: reads, writes (empty 200), refusals, and spacing after writes', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  try {
    const c = new LocalClient('127.0.0.1', port, { postWriteGapMs: 150 });
    assert.equal((await c.getInfo()).name, 'Main Room');
    await c.control({ mode: 2, heatSetpoint: 23.9, coolSetpoint: 27.2 });
    // immediate read is queued past the busy window instead of hitting "Too many requests"
    assert.equal((await c.getInfo()).coolSetpoint, 27.2);
    await assert.rejects(
      c.control({ mode: 2, heatSetpoint: 23.9, coolSetpoint: 40 }),
      (e: unknown) => e instanceof LocalApiError && !e.transient,
    );
    sim.down = true;
    await assert.rejects(c.getInfo(), (e: unknown) => e instanceof LocalApiError && e.transient);
  } finally {
    await sim.stop();
  }
});

test('local client: "Too many requests" is detected as a transient error', async () => {
  const sim = new LocalSim();
  sim.busyWindowMs = 1000;
  const port = await sim.start();
  try {
    const c = new LocalClient('127.0.0.1', port, { postWriteGapMs: 0, minGapMs: 0 });
    await c.control({ mode: 2, heatSetpoint: 23.9, coolSetpoint: 27 });
    await assert.rejects(c.getInfo(), /busy/);
  } finally {
    await sim.stop();
  }
});

test('device: local first, automatic failover to the cloud and back', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  const { session, writes } = fakeCloud(cloudData());
  let lost = 0;
  const d = new ThermostatDevice({
    label: 'Main Room',
    local: new LocalClient('127.0.0.1', port, { timeoutMs: 300, postWriteGapMs: 150 }),
    cloud: { session, deviceId: 'abc', name: 'Main Room' },
    log: quiet,
    writeDebounceMs: 50,
    onLocalLost: () => lost++,
  });
  try {
    await d.pollLocal();
    await d.pollCloud();
    assert.equal(d.snap.coreSource, 'local');
    assert.equal(d.snap.core?.indoorTemp, 26.5); // local value wins
    assert.equal(d.snap.extras.outdoorTemp, 23); // extras from the cloud

    // rapid taps merge into one local write
    const p1 = d.control({ coolSetpoint: 27 });
    const p2 = d.control({ coolSetpoint: 27.2 });
    assert.equal(d.snap.core?.coolSetpoint, 27.2); // optimistic
    await Promise.all([p1, p2]);
    assert.equal(sim.requests.filter((r) => r.path === '/control').length, 1);
    assert.equal(sim.info.coolSetpoint, 27.2);

    // thermostat disappears → after 3 failures the cloud takes over
    sim.down = true;
    for (let i = 0; i < 3; i++) await d.pollLocal();
    assert.equal(lost, 1);
    assert.equal(d.snap.localOk, false);
    assert.equal(d.snap.coreSource, 'cloud');
    await d.control({ coolSetpoint: 26.7 });
    assert.deepEqual(writes.at(-1), { hspHome: 23.9, cspHome: 26.7 });

    // back online → local again
    sim.down = false;
    await wait(200);
    await d.pollLocal();
    assert.equal(d.snap.coreSource, 'local');
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: a refused value is not retried through the cloud', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  sim.info.availableModes = [0, 1, 2, 3];
  const { session, writes } = fakeCloud(cloudData());
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { postWriteGapMs: 0 }),
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    writeDebounceMs: 10,
  });
  try {
    await d.pollLocal();
    await assert.rejects(d.control({ mode: 4 }), /not available/);
    assert.equal(writes.length, 0);
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: Auto change is sent as a full, valid set (deadband applied before sending)', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { postWriteGapMs: 0 }),
    log: quiet,
    writeDebounceMs: 10,
  });
  try {
    await d.pollLocal();
    await d.control({ mode: 3, heatSetpoint: 25 });
    assert.equal(sim.info.mode, 3);
    assert.equal(sim.info.heatSetpoint, 25);
    assert.equal(sim.info.coolSetpoint, 27.8);
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: rapid taps while a change is being sent → only the first and the last are sent', async () => {
  const sim = new LocalSim();
  sim.busyWindowMs = 0;
  const port = await sim.start();
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { postWriteGapMs: 1000 }),
    log: quiet,
    writeDebounceMs: 50,
  });
  try {
    await d.pollLocal();
    const taps: Promise<void>[] = [];
    for (const mode of [0, 3, 0, 3, 0, 3]) {
      taps.push(d.control({ mode }));
      await wait(110); // one tap every ~0.1 s, slower than the merge window
    }
    await Promise.all(taps);
    const sent = sim.requests.filter((r) => r.path === '/control');
    assert.equal(sent.length, 2); // was 6 before 0.2.0
    assert.equal(sim.info.mode, 3); // the last choice wins
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: thermostat "busy" → retried locally, not sent through the cloud', async () => {
  const sim = new LocalSim();
  sim.busyWindowMs = 1000;
  const port = await sim.start();
  const { session, writes } = fakeCloud(cloudData());
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { postWriteGapMs: 0, minGapMs: 0 }),
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    writeDebounceMs: 10,
  });
  try {
    await d.pollLocal();
    await d.control({ coolSetpoint: 27 });
    await d.control({ coolSetpoint: 27.2 }); // arrives inside the thermostat's busy window
    assert.equal(writes.length, 0);
    assert.equal(sim.info.coolSetpoint, 27.2);
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: after one missed local answer it re-checks quickly, so the cloud takes over in seconds', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  const { session } = fakeCloud(cloudData());
  let lost = 0;
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { timeoutMs: 100, minGapMs: 0 }),
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    localConfirmMs: 50,
    onLocalLost: () => lost++,
  });
  try {
    await d.pollLocal();
    await d.pollCloud();
    sim.down = true;
    await d.pollLocal(); // one routine check misses; no further routine checks happen in this test
    await wait(800);
    assert.equal(lost, 1); // confirmed by the quick re-checks alone
    assert.equal(d.snap.coreSource, 'cloud');
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: Daikin says the thermostat is offline and the Local API is down → No Response at once', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  const data = cloudData();
  const { session } = fakeCloud(data);
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { timeoutMs: 100, minGapMs: 0 }),
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    localConfirmMs: 20,
  });
  try {
    await d.pollLocal();
    await d.pollCloud();
    assert.equal(d.stale, false);
    sim.down = true;
    for (let i = 0; i < 3; i++) await d.pollLocal();
    (session as unknown as { data: () => Promise<never> }).data = async () => {
      const { CloudError } = await import('../src/cloud/cloudClient.js');
      throw new CloudError('GET /deviceData: DeviceOfflineException', 'offline', 400);
    };
    await d.pollCloud();
    assert.equal(d.stale, true); // was: kept showing old values for 10 minutes
    sim.down = false;
    await wait(50);
    await d.pollLocal();
    assert.equal(d.stale, false); // back as soon as it answers again
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: when the thermostat answers again after an outage, the cloud is asked at once (Outdoor tiles recover)', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  const { session } = fakeCloud(cloudData());
  const s = session as unknown as { data: () => Promise<Record<string, unknown>> };
  const ok = s.data;
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { timeoutMs: 100, minGapMs: 0 }),
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    localConfirmMs: 20,
  });
  try {
    await d.pollLocal();
    sim.down = true;
    for (let i = 0; i < 3; i++) await d.pollLocal();
    s.data = async () => {
      const { CloudError } = await import('../src/cloud/cloudClient.js');
      throw new CloudError('GET /deviceData: DeviceOfflineException', 'offline', 400);
    };
    await d.pollCloud();
    assert.equal(d.snap.cloudOk, false);
    s.data = ok; // Daikin sees it again
    sim.down = false;
    await wait(50);
    await d.pollLocal();
    await wait(50);
    assert.equal(d.snap.cloudOk, true); // was: still down until the next 3-minute cloud check
  } finally {
    d.stop();
    await sim.stop();
  }
});
