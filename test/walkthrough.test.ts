import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalSim } from './sim/localSim.js';
import { LocalClient } from '../src/local/localClient.js';
import { ThermostatDevice } from '../src/core/device.js';
import { CloudSession } from '../src/cloud/cloudClient.js';
import { cloudToExtras, humidityPatch } from '../src/cloud/cloudMap.js';
import { particlesForAuto } from '../src/core/autoClean.js';
import { raisesAlert } from '../src/core/faultCodes.js';
import { historyFile } from '../src/core/history.js';
import { historyFor, readingsFor } from '../src/core/historyQuery.js';
import { STORE_FILE } from '../src/pairing.js';
import { autoGapOf, cachedCloudDevice, humidityGapOf } from '../src/platform.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

/** A home in Auto with Home temperatures 24.4 / 26.1 and Away temperatures 16 / 28, as on a real thermostat. */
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
};

const heatOf = (d: ThermostatDevice): number | undefined => d.snap.core?.heatSetpoint;

function cloudOf(first: Record<string, unknown>) {
  const data = { ...first };
  const writes: Record<string, unknown>[] = [];
  const box = { reads: 0 };
  const session = {
    loginBlockedUntil: 0,
    data: async () => (box.reads++, { ...data }),
    write: async (_: string, p: Record<string, unknown>) => void (writes.push(p), Object.assign(data, p)),
    devices: async () => [],
  } as unknown as CloudSession;
  return { session, data, writes, box };
}

// ---- Leaving Away (item 4) ----

test('leaving Away clears a hold and never switches on a schedule that was off', async () => {
  const { session, writes } = cloudOf({ ...home, geofencingAway: true });
  const d = new ThermostatDevice({ label: 'x', cloud: { session, deviceId: 'a', name: 'x' }, log: quiet });
  try {
    await d.pollCloud();
    await d.cloudSet('away', false, true); // "resume schedule after Away" is on
    assert.deepEqual(writes, [{ geofencingAway: false, schedOverride: 0 }]);
    assert.equal(d.snap.extras.schedule, 'off');
  } finally {
    d.stop();
  }
});

test('with "resume", a schedule that was on before Away is switched on again', async () => {
  const { session, data, writes } = cloudOf({ ...home, schedEnabled: true });
  const d = new ThermostatDevice({ label: 'x', cloud: { session, deviceId: 'a', name: 'x' }, log: quiet });
  try {
    await d.pollCloud(); // at home, schedule on
    Object.assign(data, { geofencingAway: true, schedEnabled: false }); // the Daikin app started Away
    await d.pollCloud();
    await d.cloudSet('away', false, true);
    assert.deepEqual(writes, [{ geofencingAway: false, schedOverride: 0, schedEnabled: true }]);
    writes.length = 0;
    Object.assign(data, { geofencingAway: true, schedEnabled: false });
    await d.cloudSet('away', false, false); // without "resume" only the hold is cleared
    assert.deepEqual(writes, [{ geofencingAway: false, schedOverride: 0 }]);
  } finally {
    d.stop();
  }
});

// ---- A new temperature during Away (item 8) ----

async function hybrid(cloudData: Record<string, unknown>) {
  const sim = new LocalSim();
  sim.busyWindowMs = 0;
  Object.assign(sim.info, { mode: 3, heatSetpoint: 16, coolSetpoint: 28, setpointDelta: 1.7, spaceTemp: 25.7 });
  const port = await sim.start();
  const c = cloudOf(cloudData);
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port),
    cloud: { session: c.session, deviceId: 'a', name: 'x' },
    log: quiet,
    writeDebounceMs: 5,
  });
  await d.pollLocal();
  await d.pollCloud();
  const posts = () => sim.requests.filter((r) => r.method === 'POST' && r.path === '/control').map((r) => r.body);
  return { sim, d, posts, ...c, end: async () => (d.stop(), sim.stop()) };
}

test('on the home network during Away, a new temperature keeps the saved Home value of the other end', async () => {
  const h = await hybrid({ ...home, geofencingAway: true, hspActive: 16, cspActive: 28 });
  try {
    assert.equal(h.d.snap.core?.coolSetpoint, 28); // the thermostat shows its Away temperatures
    await h.d.control({ heatSetpoint: 22 });
    // Cool is the saved Home value 26.1, never the Away value 28: the thermostat saves what it gets as Home.
    assert.deepEqual(h.posts(), ['mode=3&heatSetpoint=22.0&coolSetpoint=26.1']);
    assert.equal(h.d.snap.extras.away, false); // the thermostat ends Away by itself
    assert.deepEqual(h.writes, []); // nothing needs to go through the cloud
  } finally {
    await h.end();
  }
});

test('on the home network during Away, a mode change alone goes through the cloud and leaves Away on', async () => {
  const h = await hybrid({ ...home, geofencingAway: true, hspActive: 16, cspActive: 28 });
  try {
    await h.d.control({ mode: 1 });
    assert.deepEqual(h.posts(), []); // a local change would carry both temperatures and end Away
    assert.deepEqual(h.writes, [{ mode: 1 }]);
    assert.equal(h.d.snap.extras.away, true);
  } finally {
    await h.end();
  }
});

test('on the home network without Away, changes go to the thermostat as before', async () => {
  const h = await hybrid({ ...home });
  Object.assign(h.sim.info, { heatSetpoint: 24.4, coolSetpoint: 26.1 });
  try {
    await h.d.pollLocal();
    await h.d.control({ heatSetpoint: 22 });
    await h.d.control({ mode: 1 });
    assert.deepEqual(h.posts(), [
      'mode=3&heatSetpoint=22.0&coolSetpoint=26.1',
      'mode=1&heatSetpoint=22.0&coolSetpoint=26.1',
    ]);
    assert.deepEqual(h.writes, []);
  } finally {
    await h.end();
  }
});

// ---- Service reminder and fault alert like the app (items 2 and 6) ----

test("the service reminder follows Daikin's active flag, as the Daikin app shows it", () => {
  const days = { alertServiceDays: 685, alertServiceDaysLimit: 372 };
  // Seen on a real system: enabled false, active true, reminder set to 12 months, and the app shows the alert.
  assert.equal(cloudToExtras({ ...days, alertServiceActive: true, alertsServiceEnabled: false }).service!.due, true);
  assert.equal(cloudToExtras({ ...days, alertServiceActive: true }).service!.due, true);
  assert.equal(cloudToExtras({ ...days, alertServiceActive: false, alertsServiceEnabled: true }).service!.due, false);
});

test('fault alert as in the Daikin app: critical only, outdoor code 96 and missing units are no faults', () => {
  const sys = (d: Record<string, unknown>) => cloudToExtras({ ctStatUnitType: 1, ...d }).system!.activeFaults;
  const key = (d: Record<string, unknown>) => sys(d).map((f) => `${f.unit} ${f.level} ${f.code}`);
  assert.deepEqual(key({ ctOutdoorUnitType: 4, ctOutdoorCriticalFault: 96 }), []);
  assert.deepEqual(key({ ctOutdoorUnitType: 4, ctOutdoorCriticalFault: 37 }), ['Outdoor unit critical 37']);
  assert.deepEqual(key({ ctOutdoorUnitType: 4, ctOutdoorMinorFault: 96 }), ['Outdoor unit minor 96']);
  for (const none of [0, 254, 255]) assert.deepEqual(key({ ctIFCUnitType: none, ctIFCCriticalFault: 12 }), []);
  assert.deepEqual(key({ ctAHCriticalFault: 180 }), ['Air handler critical 180']); // unit type not reported
  assert.deepEqual(key({ ctCoilUnitType: 255, ctEEVCoilCriticalFault: 5 }), []);
  assert.equal(raisesAlert(sys({ ctAHUnitType: 2, ctAHMinorFault: 20 })), false); // listed, but no alert
  assert.equal(sys({ ctAHUnitType: 2, ctAHMinorFault: 20 }).length, 1);
  assert.equal(raisesAlert(sys({ ctAHUnitType: 2, ctAHCriticalFault: 180 })), true);
});

// ---- Air sensor calibrating, separate dehumidifier (items 11 and 12) ----

test('while the air sensor is calibrating, One Clean Auto gets no reading', () => {
  const air = { aqIndoorAvailable: true, aqIndoorLevel: 2, aqIndoorParticlesLevel: 2, aqIndoorParticlesValue: 300 };
  const calibrating = cloudToExtras({ ...air, aqIndoorValue: 1 }).aqIndoor!;
  assert.equal(calibrating.calibrating, true);
  assert.equal(particlesForAuto(calibrating), undefined);
  const normal = cloudToExtras({ ...air, aqIndoorValue: 103 }).aqIndoor!;
  assert.equal(normal.calibrating, undefined);
  assert.equal(particlesForAuto(normal), 2);
  assert.equal(particlesForAuto(undefined), undefined);
});

test('a separate dehumidifier is drawn on the Dehumidify row; the file and other programs keep the real code', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dh-dehum-'));
  writeFileSync(join(dir, STORE_FILE), JSON.stringify({ status: { u1: { name: 'Hall' } } }));
  const now = Date.now();
  const rows = Array.from({ length: 6 }, (_, i) => ({ t: now - (6 - i) * 180_000, it: 24, ih: 60, run: 9, md: 2 }));
  writeFileSync(historyFile(dir, 'u1'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const page = historyFor(dir, { days: 1 })[0];
  assert.deepEqual([...new Set(page.rows.map((r) => r.run))], [2]);
  assert.deepEqual([...new Set(page.story.run.map((r) => r[2]))], [2]);
  assert.match(JSON.stringify(readingsFor(dir, { days: 1 })), /9/);
});

// ---- The two gap settings (item 1) ----

test('gap settings start from what the thermostat has until a listed value is chosen', () => {
  // A value typed as text in a hand-edited settings file counts like the number.
  assert.deepEqual([undefined, 3, 4, 5, 7, '4', 'x'].map(autoGapOf), [undefined, 3, 4, 5, undefined, 4, undefined]);
  assert.deepEqual([undefined, 5, 10, 7, '5', ''].map(humidityGapOf), [undefined, 5, 10, undefined, 5, undefined]);
  // Nothing chosen: the thermostat's own minimum decides, 10 when it reports none.
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 48, humDeltaMin: 5 }), { dehumSP: 50, humSP: 45 });
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 48 }), { dehumSP: 50, humSP: 40 });
});

test('the humidity slider keeps the chosen gap, never less than the thermostat allows', () => {
  // Gap 5 with a thermostat that allows 5: the other end is moved only when it is closer than 5.
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 48, humDeltaMin: 5 }, 5), { dehumSP: 50, humSP: 45 });
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 45, humDeltaMin: 5 }, 5), { dehumSP: 50 });
  // Gap 10 chosen: kept at 10 although the thermostat would allow 5.
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 45, humDeltaMin: 5 }, 10), { dehumSP: 50, humSP: 40 });
  // Gap 5 chosen, but the thermostat's own minimum is 10: 10 is kept.
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 45, humDeltaMin: 10 }, 5), { dehumSP: 50, humSP: 40 });
  assert.deepEqual(humidityPatch('humSP', 50, { dehumSP: 52, humDeltaMin: 5 }, 10), { humSP: 50, dehumSP: 60 });
});

test('device: the humidity gap setting is used for the slider', async () => {
  const { session, writes } = cloudOf({
    ...home,
    ctSystemCapDehumidification: true,
    dehumSP: 55,
    humSP: 50,
    humDeltaMin: 5,
  });
  let gap = 5;
  const d = new ThermostatDevice({
    label: 'x',
    cloud: { session, deviceId: 'a', name: 'x' },
    log: quiet,
    humidityGap: () => gap,
  });
  try {
    await d.pollCloud();
    await d.cloudSet('humidity', 50);
    gap = 10; // changed in the settings, no restart
    await d.cloudSet('humidity', 55);
    assert.deepEqual(writes, [{ dehumSP: 50, humSP: 45 }, { dehumSP: 55 }]);
  } finally {
    d.stop();
  }
});

// ---- Cloud-only thermostat at a start without the cloud (item 3) ----

test('a known cloud-only thermostat is set up with its id when Daikin’s list could not be read', () => {
  const listed = [{ id: 'abc', name: 'Hall' }];
  assert.deepEqual(cachedCloudDevice({ cloudId: 'abc', name: 'Hall' }, listed, true, true), listed[0]);
  assert.deepEqual(cachedCloudDevice({ cloudId: 'abc', name: 'Hall' }, [], true, false), { id: 'abc', name: 'Hall' });
  assert.equal(cachedCloudDevice({ cloudId: 'abc', host: '10.0.0.5' }, [], true, false), undefined); // has its local side
  assert.equal(cachedCloudDevice({ cloudId: 'abc' }, [], false, false), undefined); // the login was removed
  assert.equal(cachedCloudDevice({ host: '10.0.0.5' }, [], true, false), undefined);
});

test('a cloud-only thermostat says "No Response" until the cloud answers, then works', async () => {
  const c = cloudOf({ ...home });
  let down = true;
  const session = {
    ...c.session,
    data: async () => {
      if (down) throw new Error('fetch failed');
      return { ...c.data };
    },
  } as unknown as CloudSession;
  const d = new ThermostatDevice({ label: 'x', cloud: { session, deviceId: 'a', name: 'x' }, log: quiet });
  try {
    await d.pollCloud();
    assert.equal(d.stale, true);
    assert.equal(heatOf(d), undefined);
    await assert.rejects(d.control({ mode: 1 }), /not available/);
    down = false;
    await d.pollCloud();
    assert.equal(d.stale, false);
    assert.equal(heatOf(d), 24.4);
  } finally {
    d.stop();
  }
});

// ---- Protection items (9, 10 and the group) ----

test('while the thermostat stays unreachable, the network search is asked again at most once a minute', async () => {
  const sim = new LocalSim();
  const port = await sim.start();
  let asked = 0;
  const d = new ThermostatDevice({
    label: 'x',
    local: new LocalClient('127.0.0.1', port, { timeoutMs: 300 }),
    log: quiet,
    localConfirmMs: 60_000,
    onLocalLost: () => {
      asked++;
      throw new Error('search broke'); // must not stop the readings either
    },
  });
  try {
    await d.pollLocal();
    sim.down = true;
    for (let i = 0; i < 7; i++) await d.pollLocal();
    assert.equal(d.snap.localOk, false);
    assert.equal(asked, 1);
  } finally {
    d.stop();
    await sim.stop();
  }
});

test('an Auto gap change through the cloud counts as a change: no reading with old values right after it', async () => {
  const { session, writes, box } = cloudOf({ ...home });
  const d = new ThermostatDevice({ label: 'x', cloud: { session, deviceId: 'a', name: 'x' }, log: quiet });
  try {
    await d.pollCloud();
    await d.setDeadband(2.2);
    assert.deepEqual(writes, [{ tempDeltaMin: 2.2 }]);
    const before = box.reads;
    await d.pollCloud();
    assert.equal(box.reads, before);
  } finally {
    d.stop();
  }
});

/** Daikin's server with a stored sign-in that has run out, so the next call renews it first. */
async function withExpiredSignIn(
  renew: () => Response,
  fn: (s: CloudSession, seen: { paths: string[]; redirects: (string | undefined)[] }) => Promise<void>,
): Promise<void> {
  const real = globalThis.fetch;
  const seen = { paths: [] as string[], redirects: [] as (string | undefined)[] };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const p = new URL(url).pathname;
    seen.paths.push(p);
    seen.redirects.push(init?.redirect);
    if (p === '/users/auth/token') return renew();
    if (p === '/users/auth/login')
      return new Response('{"accessToken":"t2","refreshToken":"r2","accessTokenExpiresIn":3600}', { status: 200 });
    return new Response('{"mode":3,"tempIndoor":24}', { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const storageDir = mkdtempSync(join(tmpdir(), 'wt-'));
    const key = createHash('sha256').update('a@b.c').digest('hex').slice(0, 12);
    writeFileSync(
      join(storageDir, `daikin-one-hybrid-${key}.json`),
      JSON.stringify({ host: 'legacy', tokens: { access: 'old', refresh: 'r1', expiresAt: 0 } }),
    );
    await fn(new CloudSession({ email: 'a@b.c', password: 'x', storageDir, log: quiet }), seen);
  } finally {
    globalThis.fetch = real;
  }
}

test('a network or server problem while renewing the sign-in does not send the password', async () => {
  await withExpiredSignIn(
    () => new Response('{"message":"Service Unavailable"}', { status: 503 }),
    async (s, seen) => {
      await assert.rejects(s.data('abc'), /503/);
      assert.deepEqual(seen.paths, ['/users/auth/token']);
    },
  );
});

test('a refused renewal still signs in again with the password, and requests never follow a redirect', async () => {
  await withExpiredSignIn(
    () => new Response('{"message":"NotAuthorizedException"}', { status: 400 }),
    async (s, seen) => {
      assert.equal((await s.data('abc')).mode, 3);
      assert.deepEqual(seen.paths, ['/users/auth/token', '/users/auth/login', '/deviceData/abc']);
      assert.deepEqual([...new Set(seen.redirects)], ['error']);
    },
  );
  // Any other refusal of the token goes on to the password as well: it must never lock the cloud out for good.
  await withExpiredSignIn(
    () => new Response('{"message":"Bad Request"}', { status: 400 }),
    async (s, seen) => {
      assert.equal((await s.data('abc')).mode, 3);
      assert.ok(seen.paths.includes('/users/auth/login'));
    },
  );
});
