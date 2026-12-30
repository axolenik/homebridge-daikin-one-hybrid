// The reviewer's point for 0.4.5: right after Homebridge starts, before the plugin has heard from the thermostat,
// no tile may answer with an old value or take a command that is sent nowhere. These tests use Homebridge's own
// accessory and characteristic classes, and ask them the way a HomeKit controller does.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { API, Characteristic, PlatformAccessory, Service, WithUUID } from 'homebridge';
import { CloudError, type CloudSession } from '../src/cloud/cloudClient.js';
import { ThermostatDevice } from '../src/core/device.js';
import { HUMIDITY_ID_VERSION, ThermostatAccessory, type Features } from '../src/accessory/thermostatAccessory.js';
import { DaikinOneHybridPlatform, cloudListRetryMs, holdNoResponse } from '../src/platform.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

async function homebridge(): Promise<API> {
  const file = join(process.cwd(), 'node_modules/homebridge/dist/api.js');
  const m = (await import(pathToFileURL(file).href)) as { HomebridgeAPI: new () => API };
  return new m.HomebridgeAPI();
}

const FEATURES: Features = {
  fan: true,
  emergencyHeatSwitch: true,
  outdoorSensors: true,
  airQuality: true,
  filter: true,
  humidity: true,
  oneClean: true,
  cloudNoResponse: false,
  problemAlert: true,
  stateSensors: true,
  awaySwitch: true,
  scheduleSwitch: true,
  resumeAfterAway: false,
  filterResetSwitch: false,
  separateTiles: false,
};

/** An accessory as Homebridge hands it back after a restart: its tiles and their last values are there. */
function cachedAccessory(api: API): PlatformAccessory {
  const { Service: S, Characteristic: C } = api.hap;
  const acc = new api.platformAccessory('Main Room', api.hap.uuid.generate('test:thermostat'));
  const thermo = acc.addService(S.Thermostat, 'Main Room');
  thermo.updateCharacteristic(C.CurrentTemperature, 21);
  thermo.updateCharacteristic(C.TargetHeatingCoolingState, 1);
  thermo.updateCharacteristic(C.CurrentRelativeHumidity, 44);
  acc
    .addService(S.Fanv2, 'Circulate Air', 'fan')
    .updateCharacteristic(C.Active, 1)
    .updateCharacteristic(C.CurrentFanState, 2);
  acc.addService(S.Switch, 'Emergency Heat', 'emheat').updateCharacteristic(C.On, true);
  acc.addService(S.Switch, 'Away', 'away').updateCharacteristic(C.On, true);
  acc.addService(S.OccupancySensor, 'Heating', 'st-heat').updateCharacteristic(C.OccupancyDetected, 1);
  acc.addService(S.OccupancySensor, 'System Problem', 'problem').updateCharacteristic(C.OccupancyDetected, 1);
  acc.addService(S.AirPurifier, 'One Clean', 'oneclean-ap').updateCharacteristic(C.Active, 1);
  return acc;
}

type Ch = WithUUID<new () => Characteristic>;
const read = (s: Service, ch: Ch) => s.getCharacteristic(ch).handleGetRequest();
const write = (s: Service, ch: Ch, v: number | boolean) => s.getCharacteristic(ch).handleSetRequest(v);
/** Homebridge turns a handler's "No Response" into this HAP status. */
const NO_RESPONSE = -70402;
const noResponse = async (p: Promise<unknown>, what: string) => {
  const r = await p.then(
    (v) => ({ ok: v }),
    (e: unknown) => ({ err: e }),
  );
  assert.deepEqual(r, { err: NO_RESPONSE }, `${what}: expected No Response, got ${JSON.stringify(r)}`);
};

function setup(t: TestContext, api: API, saved?: PlatformAccessory) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: new Date(2026, 11, 29, 8).getTime() });
  const cloud = { fail: new CloudError('GET: no internet', 'transient') as Error | undefined, writes: 0 };
  const data = {
    ctStatUnitType: 1,
    mode: 1,
    tempIndoor: 21,
    hspActive: 21,
    cspActive: 25,
    hspHome: 21,
    cspHome: 25,
    equipmentStatus: 5,
    fanCirculate: 0,
    modeEmHeatAvailable: true,
  };
  const session = {
    data: async () => {
      if (cloud.fail) throw cloud.fail;
      return { ...data };
    },
    write: async (_: string, patch: Record<string, unknown>) => {
      if (cloud.fail) throw cloud.fail;
      cloud.writes++;
      Object.assign(data, patch);
    },
  } as unknown as CloudSession;
  const device = new ThermostatDevice({ label: 'x', cloud: { session, deviceId: 'a', name: 'x' }, log: quiet });
  t.after(() => device.stop());
  const acc = saved ?? cachedAccessory(api);
  const save = () => {};
  new ThermostatAccessory(api, acc, device, FEATURES, quiet, {
    save,
    settings: { startLevel: 1, startMinutes: 10, stopMinutes: 10, minRunMinutes: 30 } as never,
    cloudExpected: () => true,
  });
  const { Service: S } = api.hap;
  return {
    cloud,
    device,
    thermo: acc.getService(S.Thermostat)!,
    fan: acc.getServiceById(S.Fanv2, 'fan')!,
    emheat: acc.getServiceById(S.Switch, 'emheat')!,
    away: acc.getServiceById(S.Switch, 'away')!,
    stHeat: acc.getServiceById(S.OccupancySensor, 'st-heat')!,
    problem: acc.getServiceById(S.OccupancySensor, 'problem')!,
    oneClean: acc.getServiceById(S.AirPurifier, 'oneclean-ap')!,
  };
}

test('before the first reading, Circulate Air and Emergency Heat answer No Response, for reading and for writing', async (t) => {
  const api = await homebridge();
  const C = api.hap.Characteristic;
  for (const started of [false, true]) {
    const { device, fan, emheat } = setup(t, api);
    if (started) {
      device.start(); // Daikin cannot be reached
      await settle();
    }
    const when = started ? 'after a failed first reading' : 'before any reading';
    await noResponse(read(fan, C.Active), `Circulate Air read ${when}`);
    await noResponse(write(fan, C.Active, 0), `Circulate Air off ${when}`);
    await noResponse(write(fan, C.Active, 1), `Circulate Air on ${when}`);
    await noResponse(read(emheat, C.On), `Emergency Heat read ${when}`);
    await noResponse(write(emheat, C.On, false), `Emergency Heat off ${when}`);
    await noResponse(write(emheat, C.On, true), `Emergency Heat on ${when}`);
    device.stop();
    t.mock.timers.reset();
  }
});

test('before the first reading, the thermostat tile takes no command and shows no old value', async (t) => {
  const api = await homebridge();
  const C = api.hap.Characteristic;
  const { device, thermo, stHeat, away } = setup(t, api);
  device.start();
  await settle();
  await noResponse(read(thermo, C.CurrentTemperature), 'temperature read');
  await noResponse(read(thermo, C.TargetHeatingCoolingState), 'mode read');
  await noResponse(read(thermo, C.CurrentHeatingCoolingState), 'running state read');
  await noResponse(read(thermo, C.CurrentRelativeHumidity), 'humidity read');
  await noResponse(read(stHeat, C.OccupancyDetected), 'Heating sensor read');
  await noResponse(write(thermo, C.TargetHeatingCoolingState, 2), 'mode write');
  await noResponse(write(thermo, C.TargetTemperature, 22), 'temperature write');
  await noResponse(write(thermo, C.HeatingThresholdTemperature, 20), 'heat threshold write');
  await noResponse(write(thermo, C.CoolingThresholdTemperature, 26), 'cool threshold write');
  await noResponse(write(away, C.On, false), 'Away write');
  await noResponse(read(thermo, C.TemperatureDisplayUnits), 'display units read');
  // The units follow the thermostat and cannot be set from here: refused as read-only, never "done".
  assert.equal(
    await write(thermo, C.TemperatureDisplayUnits, 0).then(
      () => 'done',
      (e: unknown) => e,
    ),
    -70404,
  );
});

test('before the first reading, One Clean takes no command, and nothing is shown as "off" that was not read', async (t) => {
  const api = await homebridge();
  const C = api.hap.Characteristic;
  const { device, fan, oneClean, problem } = setup(t, api);
  // Setting the accessory up must not replace what Homebridge saved with a made-up "off".
  assert.equal(oneClean.getCharacteristic(C.Active).value, 1);
  assert.equal(problem.getCharacteristic(C.OccupancyDetected).value, 1);
  device.start();
  await settle();
  assert.equal(oneClean.getCharacteristic(C.Active).value, 1);
  assert.equal(problem.getCharacteristic(C.OccupancyDetected).value, 1);
  // "Off" for a cycle that may be running at Daikin is not "done" when nothing can be sent.
  await noResponse(write(oneClean, C.Active, 0), 'One Clean off');
  await noResponse(write(oneClean, C.Active, 1), 'One Clean on');
  await noResponse(write(oneClean, C.TargetAirPurifierState, 1), 'One Clean Auto');
  await noResponse(read(fan, C.CurrentFanState), 'Circulate Air state read');
});

test('from the moment Homebridge hands a saved accessory back, it answers No Response until its thermostat is set up', async () => {
  const api = await homebridge();
  const { Service: S, Characteristic: C } = api.hap;
  const log = Object.assign(() => {}, quiet, { success() {}, log() {}, prefix: 'test' });
  const platform = new DaikinOneHybridPlatform(log as never, { platform: 'DaikinOneHybrid' } as never, api);
  const acc = cachedAccessory(api);
  const part = new api.platformAccessory('Circulate Air', api.hap.uuid.generate('test:part'));
  part.context = { partOf: acc.UUID };
  part.addService(S.Fanv2, 'Circulate Air', 'fan').updateCharacteristic(C.Active, 1);
  platform.configureAccessory(acc);
  platform.configureAccessory(part);
  // Homebridge publishes the bridge now; the plugin's start-up (search, sign-in) takes seconds more.
  const thermo = acc.getService(S.Thermostat)!;
  await noResponse(read(thermo, C.CurrentTemperature), 'temperature read');
  await noResponse(write(thermo, C.TargetTemperature, 22), 'temperature write');
  await noResponse(read(acc.getServiceById(S.Switch, 'away')!, C.On), 'Away read');
  await noResponse(read(part.getServiceById(S.Fanv2, 'fan')!, C.Active), 'separate Circulate Air tile read');
  await noResponse(write(part.getServiceById(S.Fanv2, 'fan')!, C.Active, 0), 'separate Circulate Air tile write');
});

test('once the thermostat has answered, the tiles read and write as usual', async (t) => {
  const api = await homebridge();
  const C = api.hap.Characteristic;
  const { cloud, device, thermo, fan, emheat } = setup(t, api);
  cloud.fail = undefined;
  device.start();
  await settle();
  assert.ok(device.snap.core, `no reading: cloudOk ${device.snap.cloudOk}`);
  assert.equal(device.stale, false);
  assert.equal(await read(thermo, C.CurrentTemperature), 21);
  assert.equal(await read(thermo, C.TargetHeatingCoolingState), 1);
  assert.equal(await read(fan, C.Active), 0);
  assert.equal(await read(emheat, C.On), false);
  let done = false;
  const sent = write(fan, C.Active, 1).then(() => (done = true));
  for (let i = 0; i < 50 && !done; i++) {
    t.mock.timers.tick(1000); // the plugin waits a moment between its steps
    await settle();
  }
  await sent;
  assert.equal(cloud.writes, 1);
});

test('a saved thermostat that cannot be set up yet answers No Response until it is', async () => {
  const api = await homebridge();
  const { Service: S, Characteristic: C } = api.hap;
  const acc = cachedAccessory(api);
  let waiting = true;
  holdNoResponse(api, [acc], () => waiting);
  const thermo = acc.getService(S.Thermostat)!;
  const fan = acc.getServiceById(S.Fanv2, 'fan')!;
  await noResponse(read(thermo, C.CurrentTemperature), 'temperature read');
  await noResponse(write(thermo, C.TargetTemperature, 22), 'temperature write');
  await noResponse(read(fan, C.Active), 'Circulate Air read');
  await noResponse(write(fan, C.Active, 0), 'Circulate Air write');
  // The accessory's name is not a reading of the thermostat: it stays readable.
  assert.equal(await read(acc.getService(S.AccessoryInformation)!, C.Name), 'Main Room');
  waiting = false;
  assert.equal(await read(thermo, C.CurrentTemperature), 21);
  assert.equal(await read(fan, C.Active), 1);
});

test('after a failed start the Daikin list is asked again after 30 s, 1 min and 2 min, then every 5 min', () => {
  const now = 1_000_000;
  assert.deepEqual(
    [0, 1, 2, 3, 4, 9].map((n) => cloudListRetryMs(n, 0, now)),
    [30_000, 60_000, 120_000, 300_000, 300_000, 300_000],
  );
  // A sign-in that Daikin refused is not tried again before its pause is over.
  assert.equal(cloudListRetryMs(0, now + 900_000, now), 901_000);
  assert.equal(cloudListRetryMs(5, now + 60_000, now), 300_000);
});

test('a value that was refused before the first reading is announced once it is known, even when it did not change', async (t) => {
  // Apple Home is handed HomeKit's default (Off, 0 degrees) for a read that is refused while it fetches the accessory
  // list. The reading that follows is often the value Homebridge had saved: without an announcement Apple Home
  // would show "Off" or "Turning on..." until that value next changes.
  const api = await homebridge();
  const C = api.hap.Characteristic;
  const { cloud, device, thermo, fan } = setup(t, api);
  cloud.fail = undefined; // Daikin answers; the plugin just has not asked yet
  const sent: string[] = [];
  const watch = (s: Service, ch: Ch, name: string) =>
    s.getCharacteristic(ch).on('change', (c) => {
      if (c.reason === 'event') sent.push(`${name}=${String(c.newValue)}`);
    });
  watch(thermo, C.CurrentTemperature, 'temperature');
  watch(thermo, C.TargetHeatingCoolingState, 'mode');
  watch(thermo, C.CurrentRelativeHumidity, 'humidity');
  watch(fan, C.Active, 'fan');
  // The accessory list is fetched before the first reading: these two reads are refused.
  await noResponse(read(thermo, C.CurrentTemperature), 'temperature read');
  await noResponse(read(thermo, C.TargetHeatingCoolingState), 'mode read');
  assert.deepEqual(sent, []);
  device.start();
  await settle();
  t.mock.timers.tick(200);
  await settle();
  // The reading is what was saved (21 degrees, Heat): announced all the same. What was never refused is not.
  assert.deepEqual(sent.sort(), ['mode=1', 'temperature=21']);
  assert.equal(await read(thermo, C.CurrentTemperature), 21);
  // Announced once, not at every reading.
  t.mock.timers.tick(4 * 60_000);
  await settle();
  assert.deepEqual(sent.sort(), ['mode=1', 'temperature=21']);
});

test('the same for a read refused while Homebridge had just handed the accessory back (the first seconds of a start)', async (t) => {
  const api = await homebridge();
  const { Service: S, Characteristic: C } = api.hap;
  const acc = cachedAccessory(api);
  let waiting = true;
  holdNoResponse(api, [acc], () => waiting);
  const sent: string[] = [];
  const watch = (s: Service, ch: Ch, name: string) =>
    s.getCharacteristic(ch).on('change', (c) => {
      if (c.reason === 'event') sent.push(`${name}=${String(c.newValue)}`);
    });
  const saved = acc.getService(S.Thermostat)!;
  watch(saved, C.CurrentTemperature, 'temperature');
  watch(saved, C.TargetHeatingCoolingState, 'mode');
  // Apple Home fetches the accessory list at once: refused, so it is handed "Off" and 0 degrees.
  await noResponse(read(saved, C.CurrentTemperature), 'temperature read');
  await noResponse(read(saved, C.TargetHeatingCoolingState), 'mode read');
  // The thermostat is set up; there is no reading of it yet: the saved values are not announced as if read.
  const { cloud, device } = setup(t, api, acc);
  waiting = false;
  cloud.fail = undefined;
  t.mock.timers.tick(100);
  await settle();
  assert.deepEqual(sent, []);
  device.start();
  await settle();
  t.mock.timers.tick(200);
  await settle();
  assert.deepEqual(sent.sort(), ['mode=1', 'temperature=21']);
});

test('with no reading at all, the Daikin-only items show no old value either', async (t) => {
  const api = await homebridge();
  const { Service: S, Characteristic: C } = api.hap;
  for (const started of [false, true]) {
    const acc = cachedAccessory(api);
    (acc.context as { humidityIdVersion?: number }).humidityIdVersion = HUMIDITY_ID_VERSION;
    acc.getService(S.Thermostat)!.updateCharacteristic(C.TargetRelativeHumidity, 55);
    acc.getServiceById(S.Fanv2, 'fan')!.updateCharacteristic(C.RotationSpeed, 66);
    acc.addService(S.Switch, 'Schedule', 'schedule').updateCharacteristic(C.On, true);
    acc.addService(S.AirQualitySensor, 'Indoor Air Quality', 'aqin').updateCharacteristic(C.AirQuality, 2);
    acc
      .addService(S.FilterMaintenance, 'Air Filter', 'filter')
      .updateCharacteristic(C.FilterChangeIndication, 1)
      .updateCharacteristic(C.FilterLifeLevel, 40);
    const { device, thermo, fan, away, problem, oneClean } = setup(t, api, acc);
    if (started) {
      device.start(); // Daikin cannot be reached
      await settle();
    }
    const when = started ? 'after a failed first reading' : 'before any reading';
    const filter = acc.getServiceById(S.FilterMaintenance, 'filter')!;
    await noResponse(read(away, C.On), `Away ${when}`);
    await noResponse(read(acc.getServiceById(S.Switch, 'schedule')!, C.On), `Schedule ${when}`);
    await noResponse(read(problem, C.OccupancyDetected), `System Problem ${when}`);
    await noResponse(read(oneClean, C.Active), `One Clean ${when}`);
    await noResponse(read(oneClean, C.CurrentAirPurifierState), `One Clean state ${when}`);
    await noResponse(read(oneClean, C.TargetAirPurifierState), `One Clean Auto ${when}`);
    await noResponse(read(acc.getServiceById(S.AirQualitySensor, 'aqin')!, C.AirQuality), `air quality ${when}`);
    await noResponse(read(filter, C.FilterChangeIndication), `filter ${when}`);
    await noResponse(read(filter, C.FilterLifeLevel), `filter life ${when}`);
    await noResponse(read(fan, C.RotationSpeed), `Circulate Air speed ${when}`);
    assert.ok(thermo.testCharacteristic(C.TargetRelativeHumidity), 'the humidity slider is kept');
    await noResponse(read(thermo, C.TargetRelativeHumidity), `humidity target ${when}`);
    device.stop();
    t.mock.timers.reset();
  }
});
