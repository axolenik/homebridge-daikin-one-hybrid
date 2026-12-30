import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalSim } from './sim/localSim.js';
import { LocalClient, isLocalInfo, localInfoToCore } from '../src/local/localClient.js';
import { ThermostatDevice } from '../src/core/device.js';
import type { DeviceOptions } from '../src/core/device.js';
import { CloudSession } from '../src/cloud/cloudClient.js';
import { awayActive, cloudToExtras, humidityPatch } from '../src/cloud/cloudMap.js';
import * as faultCodes from '../src/core/faultCodes.js';
import { historyFile } from '../src/core/history.js';
import { readingsFor } from '../src/core/historyQuery.js';
import { STORE_FILE } from '../src/pairing.js';
import * as platform from '../src/platform.js';
import { autoShift, thresholdRequest, toHkCurrent } from '../src/accessory/thermostatAccessory.js';
import type { CoreState } from '../src/core/types.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Home 24.4 / 26.1, Away 16 / 28, as measured on a real thermostat. */
const home = {
  mode: 3,
  tempIndoor: 25.7,
  hspHome: 24.4,
  cspHome: 26.1,
  hspActive: 24.4,
  cspActive: 26.1,
  hspAway: 16,
  cspAway: 28,
  schedEnabled: false,
  schedOverride: 0,
  geofencingEnabled: true,
  geofencingAway: false,
  tempDeltaMin: 1.7,
  tempSPMin: 10,
  tempSPMax: 32,
};
const away = { ...home, geofencingAway: true, hspActive: 16, cspActive: 28 };

function cloudOf(first: Record<string, unknown>) {
  const data = { ...first };
  const writes: Record<string, unknown>[] = [];
  const box = { failWrites: false };
  const session = {
    loginBlockedUntil: 0,
    data: async () => ({ ...data }),
    write: async (_: string, p: Record<string, unknown>) => {
      if (box.failWrites) throw new Error('PUT /deviceData: HTTP 500');
      writes.push(p);
      Object.assign(data, p);
    },
    devices: async () => [],
  } as unknown as CloudSession;
  return { session, data, writes, box };
}

async function hybrid(
  cloudData: Record<string, unknown>,
  localInfo: Record<string, unknown>,
  more: Partial<DeviceOptions> = {},
) {
  const sim = new LocalSim();
  sim.busyWindowMs = 0;
  Object.assign(sim.info, { mode: 3, setpointDelta: 1.7, spaceTemp: 25.7 }, localInfo);
  const port = await sim.start();
  const c = cloudOf(cloudData);
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port),
    cloud: { session: c.session, deviceId: 'a', name: 'x' },
    log: quiet,
    writeDebounceMs: 5,
    ...more,
  });
  await d.pollCloud();
  await d.pollLocal();
  const posts = () => sim.requests.filter((r) => r.method === 'POST' && r.path === '/control').map((r) => r.body);
  return { sim, d, posts, ...c, end: async () => (d.stop(), sim.stop()) };
}
/** The values a change is built on, as the tile uses them. */
const base = (d: ThermostatDevice): CoreState | undefined => (d as unknown as { controlCore?: CoreState }).controlCore;

// ---- A1: an old "Away" in the cloud reading must not decide a local change ----

test('Away already ended on the thermostat: a local change keeps what the thermostat shows now', async () => {
  // The last cloud reading still says Away, but the thermostat shows 21 / 24: Away is over.
  const h = await hybrid(away, { heatSetpoint: 21, coolSetpoint: 24 });
  try {
    await h.d.control({ heatSetpoint: 22 });
    assert.deepEqual(h.posts(), ['mode=3&heatSetpoint=22.0&coolSetpoint=24.0']);
    await h.d.control({ mode: 1 });
    // Daikin's flag still says Away: a mode alone goes through Daikin, which changes nothing else. No second local
    // change is sent, so no temperature can go out with it.
    assert.deepEqual(h.writes, [{ mode: 1 }]);
    assert.equal(h.posts().length, 1);
  } finally {
    await h.end();
  }
});

test('Away really on (the thermostat shows its Away temperatures): the other end comes from Home', async () => {
  const h = await hybrid(away, { heatSetpoint: 16, coolSetpoint: 28 });
  try {
    await h.d.control({ heatSetpoint: 22 });
    assert.deepEqual(h.posts(), ['mode=3&heatSetpoint=22.0&coolSetpoint=26.1']);
  } finally {
    await h.end();
  }
});

// ---- A2: one target in Auto (Siri "set it to 72") and a single slider during Away ----

test('during Away the tile builds a change on the Home temperatures, not the Away ones', async () => {
  const h = await hybrid(away, { heatSetpoint: 16, coolSetpoint: 28 });
  try {
    assert.deepEqual([h.d.snap.core?.heatSetpoint, h.d.snap.core?.coolSetpoint], [16, 28]); // what is shown
    const b = base(h.d);
    assert.deepEqual([b?.heatSetpoint, b?.coolSetpoint], [24.4, 26.1]); // what a change starts from
    const p = autoShift(b!, 22.2);
    assert.ok(Math.abs(p.cool - p.heat - 1.7) < 0.11, `range ${p.heat} to ${p.cool} keeps the Home width`);
    assert.deepEqual(thresholdRequest(b!, { heat: 26 }), { heatSetpoint: 24.4 }); // stops at the Home cool, not at 28
  } finally {
    await h.end();
  }
  const g = await hybrid(home, { heatSetpoint: 24.4, coolSetpoint: 26.1 });
  try {
    assert.equal(base(g.d), g.d.snap.core); // not Away: simply what is shown
  } finally {
    await g.end();
  }
});

// ---- A3, A8: "resume the schedule" ----

test('"resume" still knows the schedule was on after a restart during Away', async () => {
  const saved: (boolean | undefined)[] = [];
  const opts = { remembered: { scheduleBeforeAway: undefined as boolean | undefined } };
  const keep = {
    ...opts,
    remember: (s: { scheduleBeforeAway?: boolean }) =>
      saved.push((opts.remembered.scheduleBeforeAway = s.scheduleBeforeAway)),
  } as unknown as Partial<DeviceOptions>;
  const c = cloudOf({ ...home, schedEnabled: true });
  const d1 = new ThermostatDevice({
    label: 'x',
    cloud: { session: c.session, deviceId: 'a', name: 'x' },
    log: quiet,
    ...keep,
  });
  await d1.pollCloud();
  d1.stop();
  assert.deepEqual(saved, [true]); // saved once, when first seen
  Object.assign(c.data, { geofencingAway: true, schedEnabled: false }); // the Daikin app started Away
  const d2 = new ThermostatDevice({
    label: 'x',
    cloud: { session: c.session, deviceId: 'a', name: 'x' },
    log: quiet,
    ...keep,
  });
  try {
    await d2.pollCloud(); // first reading after the restart is already Away
    await d2.cloudSet('away', false, true);
    assert.deepEqual(c.writes, [{ geofencingAway: false, schedOverride: 0, schedEnabled: true }]);
  } finally {
    d2.stop();
  }
});

test('a schedule switched off through the plugin just before Away is not switched on again', async () => {
  const c = cloudOf({ ...home, schedEnabled: true });
  const d = new ThermostatDevice({ label: 'x', cloud: { session: c.session, deviceId: 'a', name: 'x' }, log: quiet });
  try {
    await d.pollCloud();
    await d.cloudSet('schedule', false);
    await d.cloudSet('away', true, true);
    c.writes.length = 0;
    await d.cloudSet('away', false, true);
    assert.deepEqual(c.writes, [{ geofencingAway: false, schedOverride: 0 }]);
  } finally {
    d.stop();
  }
});

test('a schedule switched off through the plugin during Away stays off when Away ends', async () => {
  const c = cloudOf({ ...home, schedEnabled: true });
  const d = new ThermostatDevice({ label: 'x', cloud: { session: c.session, deviceId: 'a', name: 'x' }, log: quiet });
  try {
    await d.pollCloud();
    await d.cloudSet('away', true, true);
    await d.cloudSet('schedule', false);
    c.writes.length = 0;
    await d.cloudSet('away', false, true);
    assert.deepEqual(c.writes, [{ geofencingAway: false, schedOverride: 0 }]);
  } finally {
    d.stop();
  }
});

test('a mode sent through the cloud during Away is not undone by a local reading taken too early', async () => {
  const h = await hybrid(away, { heatSetpoint: 16, coolSetpoint: 28 });
  try {
    await h.d.control({ mode: 1 });
    assert.deepEqual(h.writes, [{ mode: 1 }]);
    await h.d.pollLocal(); // the thermostat has not received the change yet: it still answers Auto
    assert.equal(h.d.snap.core?.mode, 1);
    await h.d.control({ heatSetpoint: 22 });
    // The mode is still on its way through Daikin: the temperature follows the same way, so that the mode cannot
    // arrive after it. It carries the new temperature and never the old mode.
    assert.deepEqual(h.posts(), []);
    assert.equal(h.writes.length, 2);
    const second = h.writes[1] as { hspHome?: number; mode?: number };
    assert.equal(second.hspHome, 22);
    assert.ok(second.mode === undefined || second.mode === 1);
    h.sim.info.mode = 1; // the thermostat has it now
    await h.d.pollLocal();
    assert.equal(h.d.snap.core?.mode, 1);
  } finally {
    await h.end();
  }
});

test('after a change sent through the cloud, the thermostat itself is read again within seconds', async () => {
  // Not Away. The home-network write fails once, so the change goes through Daikin.
  const h = await hybrid(home, { heatSetpoint: 24.4, coolSetpoint: 26.1 });
  try {
    h.sim.down = true;
    await h.d.control({ heatSetpoint: 22 }).catch(() => undefined);
    assert.deepEqual(h.writes, [{ hspHome: 22, cspHome: 26.1 }]);
    h.sim.down = false;
    Object.assign(h.sim.info, { heatSetpoint: 22 }); // the thermostat got it from Daikin
    const before = h.sim.requests.filter((r) => r.path === '/query/info').length;
    await wait(2600);
    assert.ok(h.sim.requests.filter((r) => r.path === '/query/info').length > before, 'a local reading followed');
  } finally {
    await h.end();
  }
});

// ---- A4, A7 ----

test('a mode change during Away falls back to the home network when the cloud refuses it', async () => {
  const h = await hybrid(away, { heatSetpoint: 16, coolSetpoint: 28 });
  h.box.failWrites = true;
  try {
    await h.d.control({ mode: 1 });
    // Sent locally with the Home temperatures, so a thermostat that ends Away keeps the right ones.
    assert.deepEqual(h.posts(), ['mode=1&heatSetpoint=24.4&coolSetpoint=26.1']);
    assert.equal(h.d.snap.core?.mode, 1);
    assert.deepEqual([h.d.snap.core?.heatSetpoint, h.d.snap.core?.coolSetpoint], [24.4, 26.1]); // what was sent
  } finally {
    await h.end();
  }
});

test('through the cloud during Away, the tile shows both new Home temperatures at once', async () => {
  const c = cloudOf(away);
  const d = new ThermostatDevice({
    label: 'x',
    cloud: { session: c.session, deviceId: 'a', name: 'x' },
    log: quiet,
    writeDebounceMs: 5,
  });
  try {
    await d.pollCloud();
    await d.control({ coolSetpoint: 27 });
    assert.deepEqual(c.writes, [{ hspHome: 24.4, cspHome: 27, geofencingAway: false }]);
    assert.deepEqual([d.snap.core?.heatSetpoint, d.snap.core?.coolSetpoint], [24.4, 27]);
  } finally {
    d.stop();
  }
});

// ---- C1: Away is the away flag alone (measured: manual Away works with geofencing events off) ----

test('Away does not depend on "receive geofencing events"', async () => {
  assert.equal(awayActive({ geofencingEnabled: false, geofencingAway: true }), true);
  assert.equal(cloudToExtras({ ...home, geofencingEnabled: false, geofencingAway: true }).away, true);
  const c = cloudOf({ ...home, geofencingEnabled: false });
  const warnings: string[] = [];
  const d = new ThermostatDevice({
    label: 'x',
    cloud: { session: c.session, deviceId: 'a', name: 'x' },
    log: { ...quiet, warn: (m: string) => warnings.push(m) },
  });
  try {
    await d.pollCloud();
    await d.cloudSet('away', true, false);
    assert.equal(d.snap.extras.away, true);
    assert.deepEqual(warnings, []);
  } finally {
    d.stop();
  }
});

// ---- C2: a new entry in Daikin's stored fault list ----

test('a new stored fault alerts only when it is critical; a minor one is only reported', () => {
  const pick = (
    faultCodes as unknown as {
      newStoredFaults?: (f: unknown[], seen: number) => { alert?: { code: number }; minor: unknown[] };
    }
  ).newStoredFaults;
  assert.equal(typeof pick, 'function');
  const f = (at: number, code: number, level?: number, unit = 'Air handler') => ({ at, code, level, unit });
  assert.equal(pick!([f(200, 68, 1)], 100).alert, undefined); // minor
  assert.equal(pick!([f(200, 68, 1)], 100).minor.length, 1);
  assert.equal(pick!([f(200, 180, 2)], 100).alert?.code, 180); // critical
  assert.equal(pick!([f(300, 68, 1), f(200, 180, 2)], 100).alert?.code, 180); // the critical one, not the newest
  assert.equal(pick!([f(200, 180, 2)], 200).alert, undefined); // already seen
  assert.equal(pick!([f(200, 96, 2, 'Outdoor unit')], 100).alert, undefined); // the app reads this as no fault
  assert.equal(pick!([f(200, 180)], 100).alert?.code, 180); // no level given: treated as a real fault
});

// ---- C3: missing limits or gap are filled in, the reading is not thrown away ----

test('a local answer without limits or gap is still a reading; the values are filled in', async () => {
  const full = new LocalSim().info;
  const cut: Record<string, unknown> = { ...full };
  delete cut.coolSetpointMax;
  delete cut.setpointDelta;
  assert.equal(isLocalInfo(cut), true);
  assert.equal(isLocalInfo({ ...full, spaceTemp: null }), false); // the essentials stay required
  const fill = { limits: { heatMin: 11, heatMax: 28, coolMin: 13, coolMax: 30 }, deadband: 2.2 };
  const core = (localInfoToCore as unknown as (i: unknown, f?: unknown) => CoreState)(cut, fill);
  assert.equal(core.limits.coolMax, 30);
  assert.equal(core.deadband, 2.2);
  assert.equal(core.limits.heatMin, full.heatSetpointMin); // sent values are used as they are
  const bare = (localInfoToCore as unknown as (i: unknown, f?: unknown) => CoreState)(cut);
  assert.ok(Number.isFinite(bare.limits.coolMax) && Number.isFinite(bare.deadband)); // Daikin's usual values
});

test('device: a limit the thermostat does not send comes from the cloud', async () => {
  const h = await hybrid({ ...home, tempSPMax: 30 }, { heatSetpoint: 24.4, coolSetpoint: 26.1 });
  delete (h.sim.info as Record<string, unknown>).coolSetpointMax;
  try {
    await h.d.pollLocal();
    assert.equal(h.d.snap.coreSource, 'local');
    assert.equal(h.d.snap.localOk, true);
    assert.equal(h.d.snap.core?.limits.coolMax, 30);
  } finally {
    await h.end();
  }
});

// ---- C6, B1, B3, B5-style small ones ----

test('humidity gap: without a minimum from the thermostat, 10 stays the floor', () => {
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 48 }, 5), { dehumSP: 50, humSP: 40 });
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 48, humDeltaMin: 5 }, 5), { dehumSP: 50, humSP: 45 });
});

test('a known cloud-only thermostat is not brought back when Daikin’s list was read and no longer has it', () => {
  const f = platform.cachedCloudDevice as unknown as (
    c: unknown,
    l: unknown[],
    login: boolean,
    read: boolean,
  ) => unknown;
  assert.equal(f({ cloudId: 'gone', name: 'Old' }, [{ id: 'other', name: 'Hall' }], true, true), undefined);
  assert.equal(f({ cloudId: 'gone', name: 'Old' }, [], true, true), undefined); // list read, account empty
  assert.deepEqual(f({ cloudId: 'abc', name: 'Hall' }, [], true, false), { id: 'abc', name: 'Hall' }); // list not read
});

test('at start a thermostat known from before is found with the address it had', () => {
  const f = (platform as unknown as { rememberedThermostat?: (c: unknown[], id: string) => unknown })
    .rememberedThermostat;
  assert.equal(typeof f, 'function');
  const main = { context: { cloudId: 'abc', host: '10.0.0.5', name: 'Hall' } };
  const outdoor = { context: { kind: 'outdoor', cloudId: 'abc', host: '10.0.0.5' } };
  const tile = { context: { partOf: 'x', cloudId: 'abc', host: '10.0.0.5' } };
  const cloudOnly = { context: { cloudId: 'def' } };
  assert.equal(f!([outdoor, tile, cloudOnly, main], 'abc'), main);
  assert.equal(f!([outdoor, tile, cloudOnly, main], 'def'), undefined); // no address remembered
  assert.equal(f!([main], 'zzz'), undefined);
});

test('a separate dehumidifier has a name in the readings for other programs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dh-9-'));
  writeFileSync(join(dir, STORE_FILE), JSON.stringify({ status: { u1: { name: 'Hall' } } }));
  writeFileSync(historyFile(dir, 'u1'), JSON.stringify({ t: Date.now() - 60_000, it: 24, run: 9, md: 2 }) + '\n');
  const out = JSON.stringify(readingsFor(dir, { days: 1 }));
  assert.match(out, /dehumidifier/);
  assert.equal(toHkCurrent(9), 0); // Apple Home: idle, not cooling
});

test('while the thermostat stays unreachable the network search is asked again, but not more often than set', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  let asked = 0;
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { timeoutMs: 300 }),
    log: quiet,
    localConfirmMs: 60_000,
    onLocalLost: () => void asked++,
    ...({ lookAgainMs: 4000 } as unknown as Partial<DeviceOptions>),
  });
  try {
    await d.pollLocal();
    sim.down = true;
    const lost = Date.now();
    for (let i = 0; i < 6; i++) await d.pollLocal();
    assert.ok(Date.now() - lost < 3500, 'the six failed readings fit inside the waiting time');
    assert.equal(asked, 1);
    await wait(4200); // measured from the end of the burst: the first ask was somewhere inside it
    await d.pollLocal();
    assert.equal(asked, 2);
  } finally {
    d.stop();
    await sim.stop();
  }
});

// ---- B2: renewing the sign-in ----

test('a server error on every renewal does not lock the cloud out: the password is tried after a few', async () => {
  const real = globalThis.fetch;
  const paths: string[] = [];
  globalThis.fetch = (async (url: string) => {
    const p = new URL(url).pathname;
    paths.push(p);
    if (p === '/users/auth/token') return new Response('{"message":"Internal Server Error"}', { status: 500 });
    if (p === '/users/auth/login')
      return new Response('{"accessToken":"t2","refreshToken":"r2","accessTokenExpiresIn":3600}', { status: 200 });
    return new Response('{"mode":3,"tempIndoor":24}', { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const storageDir = mkdtempSync(join(tmpdir(), 'r2-'));
    const key = createHash('sha256').update('a@b.c').digest('hex').slice(0, 12);
    writeFileSync(
      join(storageDir, `daikin-one-hybrid-${key}.json`),
      JSON.stringify({ host: 'legacy', tokens: { access: 'old', refresh: 'r1', expiresAt: 0 } }),
    );
    const s = new CloudSession({ email: 'a@b.c', password: 'x', storageDir, log: quiet });
    let ok = 0;
    for (let i = 0; i < 8; i++)
      await s.data('abc').then(
        () => ok++,
        () => undefined,
      );
    // One renewal fails and is reported; the second failure in a row goes on to the password. Then it works.
    assert.equal(paths.filter((p) => p === '/users/auth/token').length, 2);
    assert.equal(paths.filter((p) => p === '/users/auth/login').length, 1);
    assert.equal(paths.indexOf('/users/auth/login'), 2);
    assert.equal(ok, 7, 'only the first call fails');
  } finally {
    globalThis.fetch = real;
  }
});
