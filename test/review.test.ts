import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalSim } from './sim/localSim.js';
import { LocalApiError, LocalClient, isLocalInfo } from '../src/local/localClient.js';
import { ThermostatDiscovery } from '../src/local/discovery.js';
import { findCachedThermostat, partIds } from '../src/platform.js';
import type { EventEmitter } from 'node:events';
import { ThermostatDevice } from '../src/core/device.js';
import { CloudError, CloudSession } from '../src/cloud/cloudClient.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const good = () => ({ mode: 2, tempIndoor: 26.4, humIndoor: 52, hspHome: 23.9, cspHome: 26.7, schedEnabled: false });

/** A cloud that answers with whatever `next` holds. */
function cloudOf(first: unknown) {
  const box = { next: first, writes: [] as Record<string, unknown>[] };
  const session = {
    loginBlockedUntil: 0,
    data: async () => box.next,
    write: async (_id: string, patch: Record<string, unknown>) => {
      box.writes.push(patch);
    },
    devices: async () => [],
  } as unknown as CloudSession;
  return { session, box };
}

function cloudOnly(first: unknown) {
  const { session, box } = cloudOf(first);
  const warnings: string[] = [];
  const d = new ThermostatDevice({
    label: 'x',
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: { ...quiet, warn: (m: string) => warnings.push(m) },
  });
  let unsupported = 0;
  d.on('unsupported', () => unsupported++);
  return { d, box, warnings, count: () => unsupported };
}

/** Daikin's server, answering every thermostat reading with `body`. */
async function withCloudBody(body: string, fn: (s: CloudSession) => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    if (new URL(url).pathname.startsWith('/users/auth/'))
      return new Response('{"accessToken":"t","refreshToken":"r","accessTokenExpiresIn":3600}', { status: 200 });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const storageDir = mkdtempSync(join(tmpdir(), 'rv-'));
    await fn(new CloudSession({ email: 'a@b.c', password: 'x', storageDir, log: quiet }));
  } finally {
    globalThis.fetch = real;
  }
}

const transient = (e: unknown) => e instanceof CloudError && e.kind === 'transient';

test('cloud: an empty answer to a reading is an error, not an empty thermostat', async () => {
  await withCloudBody('', async (s) => {
    await assert.rejects(s.data('abc'), transient);
  });
});

test('cloud: an answer that breaks off half-way is an error', async () => {
  await withCloudBody('{"mode":2,"tempIndo', async (s) => {
    await assert.rejects(s.data('abc'), transient);
  });
});

test('cloud: an answer that is not a list of values (text, a list, null) is an error', async () => {
  for (const body of ['Service Unavailable', '[]', 'null', '"ok"', '{}']) {
    await withCloudBody(body, async (s) => {
      await assert.rejects(s.data('abc'), transient, `body ${body}`);
    });
  }
});

test('cloud: a broken thermostat list is an error, not "no thermostats"', async () => {
  for (const body of ['', '{"mess', '{}']) {
    await withCloudBody(body, async (s) => {
      await assert.rejects(s.devices(), transient, `body ${body}`);
    });
  }
  await withCloudBody('[]', async (s) => {
    assert.deepEqual(await s.devices(), []);
  });
  await withCloudBody('[{"id":"a1","name":"Hall"},{"name":"no id"},null]', async (s) => {
    assert.deepEqual(
      (await s.devices()).map((d) => d.id),
      ['a1'],
    );
  });
});

test('cloud: a change still accepts the empty answer Daikin gives', async () => {
  await withCloudBody('', async (s) => {
    await s.write('abc', { mode: 1 });
  });
});

test('device: an empty cloud reading never says "not a Daikin ONE"', async () => {
  for (const empty of [{}, null, [], 'x', undefined]) {
    const { d, warnings, count } = cloudOnly(empty);
    await d.pollCloud();
    assert.equal(count(), 0, `reading ${JSON.stringify(empty)}`);
    assert.equal(d.snap.cloudOk, false);
    assert.equal(warnings.length, 1);
    d.stop();
  }
});

test('device: a thermostat that answered before is never taken for another product later', async () => {
  const { d, box, count } = cloudOnly(good());
  await d.pollCloud();
  assert.equal(d.snap.cloudOk, true);
  assert.equal(d.snap.core?.mode, 2);
  box.next = { message: 'please try later' };
  await d.pollCloud();
  assert.equal(count(), 0);
  assert.equal(d.snap.cloudOk, false);
  assert.equal(d.snap.core?.mode, 2); // the last good values stay
  box.next = good();
  await d.pollCloud();
  assert.equal(d.snap.cloudOk, true);
  d.stop();
});

test('device: another Daikin product on the account is still recognised and skipped', async () => {
  const { d, count } = cloudOnly({ iduOperatingMode: 1, iduRoomHum: 40, adptDeviceName: 'DaikinAP23002' });
  await d.pollCloud();
  assert.equal(count(), 1);
  d.stop();
});

const sentModes = (sim: LocalSim) =>
  sim.requests.filter((r) => r.path === '/control').map((r) => new URLSearchParams(r.body).get('mode'));

test('device: heating on, then a new temperature a moment later → the mode is not sent back to off', async () => {
  const sim = new LocalSim();
  sim.info.mode = 0;
  const port = await sim.start();
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { postWriteGapMs: 150 }),
    log: quiet,
    writeDebounceMs: 10,
  });
  try {
    await d.pollLocal();
    await d.control({ mode: 1 });
    await d.control({ heatSetpoint: 22 });
    assert.deepEqual(sentModes(sim), ['1', '1']);
    assert.equal(sim.info.mode, 1);
    assert.equal(sim.info.heatSetpoint, 22);
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: a new temperature, then a fan change a moment later → the temperature is not sent back', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { postWriteGapMs: 150 }),
    log: quiet,
    writeDebounceMs: 10,
  });
  try {
    await d.pollLocal();
    await d.control({ coolSetpoint: 25 });
    await d.control({ fan: 1 });
    assert.equal(sim.info.coolSetpoint, 25);
    assert.equal(sim.info.mode, 2);
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('device: a change that went through the cloud is remembered for the next local change', async () => {
  const sim = new LocalSim();
  sim.info.mode = 0;
  const port = await sim.start();
  const { session, box } = cloudOf({ ...good(), mode: 0 });
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { timeoutMs: 300, postWriteGapMs: 0 }),
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    writeDebounceMs: 10,
    localConfirmMs: 60_000,
  });
  try {
    await d.pollLocal();
    await d.pollCloud();
    sim.down = true;
    await d.control({ mode: 1 }); // the thermostat does not answer once: sent through the cloud
    assert.equal(box.writes.length, 1);
    sim.down = false;
    await d.control({ heatSetpoint: 22 });
    // The mode is still on its way through Daikin, so the temperature follows the same way; had it gone to the
    // thermostat directly, it would carry the new mode. Either way the old mode (Off) is never sent again.
    const again = sentModes(sim);
    assert.ok(again.length === 0 || again.every((m) => m === '1'), `modes sent locally: ${again.join(',')}`);
    assert.equal(box.writes.length, 2);
    const second = box.writes[1] as { mode?: number };
    assert.ok(second.mode === undefined || second.mode === 1);
  } finally {
    d.stop();
    await wait(10);
    await sim.stop();
  }
});

test('device: a thermostat known from before a restart is kept when the first cloud answer is odd', async () => {
  const { session } = cloudOf({ message: 'please try later' });
  const d = new ThermostatDevice({
    label: 'x',
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    knownThermostat: true,
  });
  let unsupported = 0;
  d.on('unsupported', () => unsupported++);
  await d.pollCloud();
  assert.equal(unsupported, 0);
  assert.equal(d.snap.cloudOk, false);
  d.stop();
});

test('local: an empty answer from the thermostat is a failed reading, and the last values stay', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { minGapMs: 0 }),
    log: quiet,
    localConfirmMs: 60_000,
  });
  try {
    await d.pollLocal();
    assert.equal(d.snap.core?.mode, 2);
    const real = sim.info;
    sim.info = {} as typeof sim.info;
    await assert.rejects(
      new LocalClient('127.0.0.1', port).getInfo(),
      (e: unknown) => e instanceof LocalApiError && e.transient,
    );
    await d.pollLocal();
    assert.equal(d.snap.core?.mode, 2);
    assert.equal(d.snap.core?.heatSetpoint, 23.9);
    sim.info = real;
    await d.pollLocal();
    assert.equal(d.snap.localOk, true);
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('local: a reading needs the mode, the room temperature and both set points', () => {
  const full = new LocalSim().info;
  assert.equal(isLocalInfo(full), true);
  assert.equal(isLocalInfo({ ...full, spaceHum: undefined, availableModes: undefined }), true);
  for (const k of ['mode', 'spaceTemp', 'heatSetpoint', 'coolSetpoint'])
    assert.equal(isLocalInfo({ ...full, [k]: undefined }), false, k);
  for (const v of [{}, null, [], 'x', { ...full, mode: '2' }, { ...full, spaceTemp: NaN }])
    assert.equal(isLocalInfo(v), false);
});

test('discovery: a network error is reported, it does not stop Homebridge', () => {
  const d = new ThermostatDiscovery();
  const problems: Error[] = [];
  d.on('problem', (e: Error) => problems.push(e));
  d.start();
  try {
    const mdns = (d as unknown as { bonjour?: { server?: { mdns?: EventEmitter } } }).bonjour?.server?.mdns;
    // Without a listener, this line would throw (and in Homebridge, stop the bridge).
    mdns?.emit('error', Object.assign(new Error('bind EADDRINUSE 0.0.0.0:5353'), { code: 'EADDRINUSE' }));
    assert.equal(problems.length, 1);
  } finally {
    d.stop();
  }
});

test('separate tiles: found again after the thermostat gains its MAC or cloud id', () => {
  // made while only the cloud id was known
  const before = partIds({ cloudId: 'c1' }, 'u1');
  assert.deepEqual(before, ['c1', 'u1']);
  // later the Local API is found: the new first name is the MAC, the old name is still in the list
  const after = partIds({ mac: 'aa:bb', cloudId: 'c1' }, 'u1');
  assert.equal(after[0], 'aa:bb');
  assert.ok(after.includes(before[0]));
  // a thermostat added by address has neither: its tiles are filed under its own id, which stays in the list
  assert.deepEqual(partIds({}, 'u1'), ['u1']);
  assert.ok(partIds({ cloudId: 'c1' }, 'u1').includes('u1'));
});

test('a thermostat added by address is found again when the cloud is down at start-up (no second copy)', () => {
  // saved while the cloud answered: filed under its cloud id, no MAC known
  const saved = { UUID: 'from-cloud-id', context: { host: '10.0.0.5', cloudId: 'c1', name: 'Hall' } };
  const tile = { UUID: 'tile', context: { partOf: 'from-cloud-id', host: '10.0.0.5' } };
  const cached = [tile, saved] as unknown as Parameters<typeof findCachedThermostat>[0];
  // restart without the cloud: only the address is known
  assert.equal(findCachedThermostat(cached, { host: '10.0.0.5', name: 'Hall' }, 'from-host'), saved);
  // another address is another thermostat
  assert.equal(findCachedThermostat(cached, { host: '10.0.0.6' }, 'other'), undefined);
  // a known MAC decides: the same address with another MAC is not the saved one
  const withMac = [{ UUID: 'm', context: { host: '10.0.0.5', mac: 'aa:aa' } }] as unknown as typeof cached;
  assert.equal(findCachedThermostat(withMac, { host: '10.0.0.5', mac: 'bb:bb' }, 'x'), undefined);
  assert.equal(findCachedThermostat(withMac, { host: '10.0.0.9', mac: 'aa:aa' }, 'x'), withMac[0]);
});

test('saved thermostats: a sure match (id, MAC, cloud id) always wins over the same address', () => {
  // X was found on the network long ago and still has an old address saved; Y is added by that address now
  const x = { UUID: 'x', context: { mac: 'aa:aa', host: '10.0.0.5' } };
  const y = { UUID: 'from-host', context: { host: '10.0.0.5' } };
  const cached = [x, y] as unknown as Parameters<typeof findCachedThermostat>[0];
  assert.equal(findCachedThermostat(cached, { host: '10.0.0.5' }, 'from-host'), y);
  // matched by cloud id although another saved thermostat has the same address and comes first
  const z = { UUID: 'z', context: { cloudId: 'c9', host: '10.0.0.7' } };
  const list = [x, z] as unknown as typeof cached;
  assert.equal(findCachedThermostat(list, { host: '10.0.0.5', cloudId: 'c9' }, 'n'), z);
  // nothing sure: the address decides
  assert.equal(findCachedThermostat([x] as unknown as typeof cached, { host: '10.0.0.5' }, 'n'), x);
});

test('discovery: a failure half-way through starting is reported and leaves nothing behind', () => {
  const d = new ThermostatDiscovery();
  const inner = d as unknown as { browse: () => void; bonjour?: unknown; browser?: unknown };
  inner.browse = () => {
    throw new Error('cannot browse');
  };
  const problems: Error[] = [];
  d.on('problem', (e: Error) => problems.push(e));
  d.start();
  assert.equal(problems.length, 1);
  assert.equal(inner.bonjour, undefined);
  assert.equal(inner.browser, undefined);
  d.stop(); // safe to call
});

/** Daikin's cloud as it behaves after a change: for a while it still answers with the values from before it. */
function slowCloud(staleMs: number) {
  let now: Record<string, unknown> = { ...good(), geofencingAway: false };
  let before = now;
  let wroteAt = 0;
  const box = { reads: 0 };
  const session = {
    loginBlockedUntil: 0,
    data: async () => {
      box.reads++;
      return { ...(Date.now() - wroteAt < staleMs ? before : now) };
    },
    write: async (_id: string, patch: Record<string, unknown>) => {
      before = now;
      now = { ...now, ...patch };
      wroteAt = Date.now();
    },
    devices: async () => [],
  } as unknown as CloudSession;
  return { session, box };
}

test('cloud: a routine reading just after a change does not bring the old values back', async () => {
  const { session, box } = slowCloud(150);
  const d = new ThermostatDevice({
    label: 'x',
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    cloudWriteStaleMs: 150,
  });
  try {
    await d.pollCloud();
    assert.equal(d.snap.extras.away, false);
    await d.cloudSet('away', true, false);
    assert.equal(d.snap.extras.away, true);
    const reads = box.reads;
    await d.pollCloud(); // a routine reading lands right after the change: Daikin still answers "not away"
    assert.equal(d.snap.extras.away, true);
    assert.equal(box.reads, reads); // and Daikin is not even asked
    await wait(170);
    await d.pollCloud(); // after the wait, readings count again
    assert.equal(box.reads, reads + 1);
    assert.equal(d.snap.extras.away, true);
  } finally {
    d.stop();
    await wait(200); // let the change's own follow-up reading finish
  }
});

test('cloud: a reading that was asked before a change and answers after it is not used', async () => {
  const state = { away: false, release: () => {} };
  const session = {
    loginBlockedUntil: 0,
    data: async () => {
      const snapshot = { ...good(), geofencingAway: state.away };
      await new Promise<void>((r) => (state.release = r)); // the answer is on its way
      return snapshot;
    },
    write: async () => {
      state.away = true;
    },
    devices: async () => [],
  } as unknown as CloudSession;
  const d = new ThermostatDevice({
    label: 'x',
    cloud: { session, deviceId: 'abc', name: 'x' },
    log: quiet,
    cloudWriteStaleMs: 150,
  });
  try {
    const first = d.pollCloud();
    state.release();
    await first;
    assert.equal(d.snap.extras.away, false);
    const slow = d.pollCloud(); // asked now, answered only after the change below
    await wait(5);
    await d.cloudSet('away', true, false);
    state.release();
    await slow;
    assert.equal(d.snap.extras.away, true);
  } finally {
    d.stop();
    await wait(200);
    state.release();
  }
});
