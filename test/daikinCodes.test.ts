import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudToCore, cloudToExtras, humidityPatch, schedulePatch } from '../src/cloud/cloudMap.js';
import { CloudSession, probeLogin } from '../src/cloud/cloudClient.js';
import { ThermostatDevice } from '../src/core/device.js';
import { levelToHomeKit } from '../src/accessory/thermostatAccessory.js';

// What Daikin's own app sends and how it reads the answers (SkyportHome 3.8.1, Dec 2026).
const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function cloudDevice(data: Record<string, unknown>) {
  const writes: Record<string, unknown>[] = [];
  const session = {
    data: async () => ({ ...data }),
    write: async (_: string, p: Record<string, unknown>) => void (writes.push(p), Object.assign(data, p)),
  } as unknown as CloudSession;
  const d = new ThermostatDevice({
    label: 'x',
    cloud: { session, deviceId: 'a', name: 'x' },
    log: quiet,
    writeDebounceMs: 5,
  });
  return { d, writes };
}
const base = {
  mode: 2,
  tempIndoor: 24,
  hspHome: 21,
  cspHome: 25,
  hspActive: 21,
  cspActive: 25,
  hspAway: 16,
  cspAway: 29,
  schedEnabled: false,
  schedOverride: 0,
  geofencingAway: false,
  tempDeltaMin: 1.7,
};

test('Quiet Mode: Daikin counts 1 = off and 2 = on', () => {
  const q = (enabled: number, active: number) => {
    const s = cloudToExtras({ ctStatUnitType: 1, ctOutdoorQuietModeEnabled: enabled, quietModeActive: active }).system!;
    return [s.quietEnabled, s.quietActive];
  };
  assert.deepEqual(q(1, 1), [false, false]); // a live system with Quiet Mode switched off, all day
  assert.deepEqual(q(2, 2), [true, true]);
  assert.deepEqual(q(2, 1), [true, false]);
  assert.deepEqual(q(255, 255), [undefined, undefined]);
});

test('filter reset sends exactly what the Daikin app sends', async () => {
  const { d, writes } = cloudDevice({ ...base, alertMediaAirFilterActive: true, alertMediaAirFilterDays: 200 });
  try {
    await d.pollCloud();
    await d.resetFilter();
    assert.deepEqual(writes, [{ alertMediaAirFilterDays: 0, alertMediaAirFilterRuntime: 0 }]);
  } finally {
    d.stop();
  }
});

test('through the cloud, changing only the mode or fan leaves the temperatures and the schedule alone', async () => {
  const { d, writes } = cloudDevice({ ...base, schedEnabled: true });
  try {
    await d.pollCloud();
    await d.control({ mode: 1 });
    await d.control({ fan: 1 });
    assert.deepEqual(writes, [{ mode: 1 }, { fanCirculate: 1 }]);
  } finally {
    d.stop();
  }
});

test('through the cloud while Away, the Away temperatures are never saved as Home temperatures', async () => {
  const { d, writes } = cloudDevice({ ...base, geofencingAway: true });
  try {
    await d.pollCloud();
    await d.control({ mode: 1 });
    assert.equal(d.snap.extras.away, true); // a mode change alone leaves Away on
    await d.control({ coolSetpoint: 26 });
    // The end that was not changed is the saved Home value (21), not the Away one (16); the change ends Away.
    assert.deepEqual(writes, [{ mode: 1 }, { hspHome: 21, cspHome: 26, geofencingAway: false }]);
    assert.equal(d.snap.core?.coolSetpoint, 26);
    assert.equal(d.snap.extras.away, false);
  } finally {
    d.stop();
  }
});

test("humidity ends stay inside Daikin's 25 to 75 % for any gap", () => {
  assert.deepEqual(humidityPatch('dehumSP', 30, { humSP: 40, humDeltaMin: 5 }), { dehumSP: 30, humSP: 25 });
  assert.deepEqual(humidityPatch('dehumSP', 30, { humSP: 40, humDeltaMin: 10 }), { dehumSP: 35, humSP: 25 });
  assert.deepEqual(humidityPatch('humSP', 70, { dehumSP: 60, humDeltaMin: 10 }), { humSP: 65, dehumSP: 75 });
});

test('the Daikin login is only ever sent to Daikin, also after an older version signed in elsewhere', async () => {
  const real = globalThis.fetch;
  const hosts = new Set<string>();
  globalThis.fetch = (async (url: string) => {
    hosts.add(new URL(url).host);
    return new Response('{"message":"NotAuthorizedException"}', { status: 400 });
  }) as unknown as typeof fetch;
  try {
    const storageDir = mkdtempSync(join(tmpdir(), 'dl-'));
    const key = createHash('sha256').update('a@b.c').digest('hex').slice(0, 12);
    const old = { host: 'skyport', tokens: { access: 'old', refresh: 'old', expiresAt: Date.now() + 36e5 } };
    writeFileSync(join(storageDir, `daikin-one-hybrid-${key}.json`), JSON.stringify(old));
    const s = new CloudSession({ email: 'a@b.c', password: 'x', storageDir, log: quiet });
    await assert.rejects(s.devices(), /rejected/);
    assert.equal((await probeLogin('a@b.c', 'x')).ok, false);
    assert.deepEqual([...hosts], ['api.daikinskyport.com']);
  } finally {
    globalThis.fetch = real;
  }
});

test('running codes from the cloud: 8 is a humidifier (never heating), 9 a dehumidifier', () => {
  const run = (equipmentStatus: number) => cloudToCore({ ...base, equipmentStatus }, 'x')!.running;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(run), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(run(8), 5); // the Local API uses 8 for backup heat, the cloud does not
  assert.equal(run(9), 9); // a separate dehumidifier: its own code, the compressor is not running
  assert.equal(run(255), 5);
});

test('cloud set point limits keep room for the Auto gap, the same limits the Local API reports', () => {
  const d = {
    ...base,
    tempSPMin: 10,
    tempSPMax: 32,
    EquipProtocolMaxHeatSetpoint: 32.2,
    EquipProtocolMinCoolSetpoint: 10,
  };
  // The Local API of the same thermostat answers 10 / 30.3 / 11.7 / 32.
  assert.deepEqual(cloudToCore(d, 'x')!.limits, { heatMin: 10, heatMax: 30.3, coolMin: 11.7, coolMax: 32 });
});

test("the installer's mode limit decides which modes the cloud offers", () => {
  const modes = (modeLimit?: number) => cloudToCore({ ...base, modeLimit }, 'x')!.availableModes;
  assert.deepEqual(modes(1), [0, 1, 2, 3]);
  assert.deepEqual(modes(2), [0, 1]);
  assert.deepEqual(modes(3), [0, 2]);
  assert.deepEqual(modes(4), [0, 3]);
  assert.deepEqual(modes(undefined), [0, 1, 2, 3]);
});

test('255 is a real number for air quality, days and airflow', () => {
  const x = cloudToExtras({
    ctStatUnitType: 1,
    aqOutdoorAvailable: true,
    aqOutdoorValue: 255,
    aqOutdoorLevel: 4,
    alertMediaAirFilterActive: true,
    alertMediaAirFilterDays: 255,
    alertServiceActive: false,
    alertServiceDays: 255,
    ctAHCurrentIndoorAirflow: 255,
    ctOutdoorRequestedIndoorAirflow: 65535,
  });
  assert.equal(x.aqOutdoor?.aqi, 255);
  assert.equal(x.filter?.daysUsed, 255);
  assert.equal(x.service?.daysUsed, 255);
  assert.equal(x.system?.airflow, 255);
  assert.equal(x.system?.airflowRequested, undefined);
  assert.equal(levelToHomeKit(x.aqOutdoor?.level), 5); // "very unhealthy"
});

test('switching the schedule off also clears a hold, as the Daikin app does', () => {
  assert.deepEqual(schedulePatch(false), { schedEnabled: false, schedOverride: 0 });
});

test('a Quiet Mode slot that means "off" is not listed as a quiet schedule', () => {
  const s = cloudToExtras({
    ctStatUnitType: 1,
    quietModeSched1Name: 'night time',
    quietModeSched1Enabled: true,
    quietSched1SupressOnOff: true,
    quietModeSched2Name: 'day time',
    quietModeSched2Enabled: true,
    quietSched2SupressOnOff: false,
  }).system!;
  assert.deepEqual(s.quietSchedules, [{ name: 'night time', enabled: true }]);
});
