// Tile commands that must do what was asked, or say that they could not: scenes that set several values at once,
// One Clean, Emergency Heat, and tiles switched off and on. Uses Homebridge's own classes and asks them the way a
// HomeKit controller does. Each case was first reproduced by an independent review of 0.4.5.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { API, Characteristic, PlatformAccessory, Service, WithUUID } from 'homebridge';
import { OutdoorAccessory } from '../src/accessory/outdoorAccessory.js';
import { ThermostatAccessory, type Features } from '../src/accessory/thermostatAccessory.js';
import type { AutoCleanState } from '../src/core/autoClean.js';
import { clock, device, fakeCloud, fakeThermostat, quiet } from './sim/fakes.js';

async function homebridge(): Promise<API> {
  const file = join(process.cwd(), 'node_modules/homebridge/dist/api.js');
  return new ((await import(pathToFileURL(file).href)) as { HomebridgeAPI: new () => API }).HomebridgeAPI();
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
type Ch = WithUUID<new () => Characteristic>;
const NO_RESPONSE = -70402;
const READ_ONLY = -70404;
const outcome = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => 'done',
    (e: unknown) => e,
  );

async function setup(
  t: TestContext,
  o: {
    thermostat?: Record<string, unknown>;
    cloud?: Record<string, unknown>;
    local?: boolean;
    features?: Partial<Features>;
    /** The Circulate Air tile is there from an earlier version, as Homebridge hands it back after a restart. */
    savedFan?: boolean;
  },
) {
  const api = await homebridge();
  const tick = clock(t);
  const th = fakeThermostat(o.thermostat);
  const cl = fakeCloud({ modeEmHeatAvailable: true, oneCleanFanActive: false, ...o.cloud });
  const d = device(t, { local: o.local === false ? undefined : th, cloud: cl });
  const acc: PlatformAccessory = new api.platformAccessory('Main', api.hap.uuid.generate('tiles:main'));
  if (o.savedFan) acc.addService(api.hap.Service.Fanv2, 'Circulate Air', 'fan');
  const saved: AutoCleanState[] = [];
  const state: AutoCleanState = { armed: false, starts: 0 };
  // Separate tiles: each part in an accessory of its own, as the platform makes them.
  const parts = new Map<string, PlatformAccessory>();
  const sep = { on: !!o.features?.separateTiles };
  const partHost = (
    part: string,
    name: string,
    mode: 'get' | 'drop' | 'peek' | 'saved',
  ): PlatformAccessory | undefined => {
    if (mode === 'saved') return parts.get(part);
    if (mode === 'drop' || (!sep.on && mode === 'get')) return void parts.delete(part); // as the platform does
    if (!sep.on) return undefined; // the option is off: every part inside the thermostat
    if (mode === 'get' && !parts.has(part))
      parts.set(part, new api.platformAccessory(name || part, api.hap.uuid.generate(`tiles:${part}`)));
    return parts.get(part);
  };
  const ta = new ThermostatAccessory(api, acc, d, { ...FEATURES, ...o.features }, quiet, {
    state,
    save: (s) => void saved.push({ ...s }),
    settings: { startLevel: 1, startMinutes: 10, stopMinutes: 10, minRunMinutes: 30 } as never,
    cloudExpected: () => true,
    partHost: partHost as never,
  });
  d.start();
  await tick(20_000);
  const { Service: S, Characteristic: C } = api.hap;
  const svc = (type: WithUUID<typeof Service>, sub?: string): Service =>
    (sub ? acc.getServiceById(type, sub) : acc.getService(type))!;
  const write = (s: Service, ch: Ch, v: number | boolean) => s.getCharacteristic(ch).handleSetRequest(v);
  const read = (s: Service, ch: Ch) => s.getCharacteristic(ch).handleGetRequest();
  const post = () => {
    const p = th.posts.at(-1);
    return p && [p.mode, p.heatSetpoint, p.coolSetpoint];
  };
  return {
    api,
    C,
    S,
    tick,
    th,
    cl,
    d,
    acc,
    ta,
    svc,
    write,
    read,
    post,
    saved,
    state,
    parts,
    sep,
    thermo: svc(S.Thermostat),
  };
}

test('a scene in Auto with both temperatures and a target: the two temperatures are sent, whatever the order', async (t) => {
  for (const gapMs of [0, 1, 60]) {
    const x = await setup(t, { thermostat: { mode: 3 } });
    const all = [
      x.write(x.thermo, x.C.HeatingThresholdTemperature, 18.9),
      x.write(x.thermo, x.C.CoolingThresholdTemperature, 22.8),
    ];
    if (gapMs) await x.tick(gapMs);
    all.push(x.write(x.thermo, x.C.TargetTemperature, 18.9));
    await x.tick(3000);
    await Promise.all(all);
    assert.deepEqual(x.post(), [3, 18.9, 22.8], `target handled ${gapMs} ms after the pair`);
    assert.equal(x.th.posts.length, 1);
    x.d.stop();
    t.mock.timers.reset();
  }
});

test('one request "Heat and 22", with the temperature handled before the mode: Heat at 22', async (t) => {
  const x = await setup(t, { thermostat: { mode: 3 } });
  const all = [x.write(x.thermo, x.C.TargetTemperature, 22.2), x.write(x.thermo, x.C.TargetHeatingCoolingState, 1)];
  await x.tick(3000);
  await Promise.all(all);
  assert.deepEqual(x.post(), [1, 22.2, 24.4]);
});

test('one request "Cool and 23" while heating, temperature first: the cool temperature is set, not the heat one', async (t) => {
  const x = await setup(t, { thermostat: { mode: 1 } });
  const all = [x.write(x.thermo, x.C.TargetTemperature, 23.3), x.write(x.thermo, x.C.TargetHeatingCoolingState, 2)];
  await x.tick(3000);
  await Promise.all(all);
  assert.deepEqual(x.post(), [2, 20, 23.3]);
});

test('in Heat, a scene that also carries the two Auto temperatures: the target is what counts', async (t) => {
  const x = await setup(t, { thermostat: { mode: 1 } });
  const all = [
    x.write(x.thermo, x.C.TargetTemperature, 22.2),
    x.write(x.thermo, x.C.HeatingThresholdTemperature, 18.9),
    x.write(x.thermo, x.C.CoolingThresholdTemperature, 23.9),
  ];
  await x.tick(3000);
  await Promise.all(all);
  assert.equal(x.post()![1], 22.2);
});

test('Siri "set to 72" in Auto on a Fahrenheit thermostat sends whole degrees Fahrenheit', async (t) => {
  const f2c = (f: number) => Math.round((((f - 32) * 5) / 9) * 10) / 10;
  const x = await setup(t, { thermostat: { mode: 3, tempUnits: 0, heatSetpoint: f2c(68), coolSetpoint: f2c(75) } });
  const p = x.write(x.thermo, x.C.TargetTemperature, f2c(72));
  await x.tick(3000);
  await p;
  const [, heat, cool] = x.post()!;
  for (const c of [heat, cool]) {
    const f = (c * 9) / 5 + 32;
    assert.ok(Math.abs(f - Math.round(f)) < 0.1, `${c} °C is ${f.toFixed(2)} °F`);
  }
});

test('a One Clean tap that Daikin does not take changes nothing and saves nothing', async (t) => {
  const x = await setup(t, { cloud: { oneCleanFanActive: true } });
  const oc = x.svc(x.S.AirPurifier, 'oneclean-ap');
  const ok = x.write(oc, x.C.TargetAirPurifierState, 1); // Auto, with Daikin reachable
  await x.tick(1000);
  await ok;
  assert.equal(x.state.armed, true);
  const before = x.saved.length;
  x.cl.failWrite = () => new Error('PUT /deviceData: fetch failed');
  const off = outcome(x.write(oc, x.C.Active, 0)); // stop the running cycle: cannot be sent
  await x.tick(1000);
  assert.equal(await off, NO_RESPONSE);
  assert.equal(x.state.armed, true, 'Auto is still on');
  assert.equal(x.saved.length, before, 'nothing was saved');
});

test('the display units follow the thermostat: a write is refused as read-only, not reported as done', async (t) => {
  const x = await setup(t, {});
  assert.equal(await outcome(x.write(x.thermo, x.C.TemperatureDisplayUnits, 0)), READ_ONLY);
  await x.tick(200);
  assert.equal(await x.read(x.thermo, x.C.TemperatureDisplayUnits), 1, 'still Fahrenheit, as the thermostat has it');
});

test('with nothing reachable for a long time, a command that would send nothing is not reported as done', async (t) => {
  const x = await setup(t, { thermostat: { mode: 0 }, cloud: { mode: 0 } }); // Off
  x.th.failRead = () => new Error('gone');
  x.cl.failRead = () => new Error('gone');
  await x.tick(13 * 60_000);
  assert.equal(await outcome(x.read(x.thermo, x.C.CurrentTemperature)), NO_RESPONSE);
  const target = outcome(x.write(x.thermo, x.C.TargetTemperature, 22.2));
  const em = outcome(x.write(x.svc(x.S.Switch, 'emheat'), x.C.On, false));
  await x.tick(1000);
  assert.equal(await target, NO_RESPONSE);
  assert.equal(await em, NO_RESPONSE);
});

test('after a temperature is cut to the allowed range, Apple Home reads what the thermostat has', async (t) => {
  const x = await setup(t, { thermostat: { mode: 1 } });
  const p = x.write(x.thermo, x.C.TargetTemperature, 32); // above the heat limit of 30.3
  await x.tick(700);
  await p;
  assert.equal(x.post()![1], 30.3);
  await x.tick(200);
  assert.equal(x.thermo.getCharacteristic(x.C.TargetTemperature).value, 30.3);
});

test('Emergency Heat switched on from Off goes back to Off when switched off', async (t) => {
  const x = await setup(t, { thermostat: { mode: 0, availableModes: [0, 1, 2, 3, 4] }, cloud: { mode: 0 } });
  const em = x.svc(x.S.Switch, 'emheat');
  const on = x.write(em, x.C.On, true);
  await x.tick(3000);
  await on;
  assert.equal(x.th.state.mode, 4);
  await x.tick(12_000);
  const off = x.write(em, x.C.On, false);
  await x.tick(3000);
  await off;
  assert.equal(x.th.state.mode, 0);
});

test('a Circulate Air tile switched off and on in the settings keeps all its No Response answers', async (t) => {
  const x = await setup(t, {});
  const f = x.ta as unknown as { features: Features };
  f.features = { ...f.features, fan: false };
  x.ta.refresh();
  f.features = { ...f.features, fan: true };
  x.ta.refresh();
  x.th.failRead = () => new Error('gone');
  x.cl.failRead = () => new Error('gone');
  await x.tick(13 * 60_000);
  const fan = x.svc(x.S.Fanv2, 'fan');
  assert.equal(await outcome(x.read(fan, x.C.Active)), NO_RESPONSE);
  assert.equal(await outcome(x.read(fan, x.C.CurrentFanState)), NO_RESPONSE);
});

test('a new thermostat is set up without a warning from Homebridge about its temperature ranges', async (t) => {
  const warnings: string[] = [];
  const warn = console.warn;
  const log = console.log;
  console.warn = console.log = (...a: unknown[]) => void warnings.push(a.join(' '));
  try {
    await setup(t, { thermostat: { mode: 3, heatSetpoint: 27, coolSetpoint: 30 } });
  } finally {
    console.warn = warn;
    console.log = log;
  }
  assert.deepEqual(
    warnings.filter((w) => /illegal value|exceeded/.test(w)),
    [],
  );
});

test('a Circulate Air tile that the user named "Fan" keeps that name', async (t) => {
  const x = await setup(t, {});
  const fan = x.svc(x.S.Fanv2, 'fan');
  await x.write(fan, x.C.ConfiguredName as Ch, 'Fan' as never);
  await x.tick(30_000);
  assert.equal(fan.getCharacteristic(x.C.ConfiguredName).value, 'Fan');
});

// --- Found by the second review, in the first repairs.

test('Emergency Heat that ended elsewhere leaves no note behind: a later "off" does not switch the system off', async (t) => {
  const x = await setup(t, { thermostat: { mode: 0, availableModes: [0, 1, 2, 3, 4] }, cloud: { mode: 0 } });
  const em = x.svc(x.S.Switch, 'emheat');
  const on = x.write(em, x.C.On, true); // from Off, on the tile
  await x.tick(3000);
  await on;
  // Ended at the wall, by choosing Heat; days later switched on at the wall while heating.
  x.th.state.mode = 1;
  x.cl.raw.mode = 1;
  await x.tick(5 * 60_000);
  x.th.state.mode = 4;
  x.cl.raw.mode = 4;
  await x.tick(5 * 60_000);
  assert.equal(await x.read(em, x.C.On), true);
  const off = x.write(em, x.C.On, false);
  await x.tick(3000);
  await off;
  assert.notEqual(x.th.state.mode, 0, 'the heating is not switched off');
  assert.notEqual(x.th.state.mode, 4);
});

test('two One Clean values in one request end like the same two taps one after the other', async (t) => {
  const x = await setup(t, { cloud: { oneCleanFanActive: true } });
  const oc = x.svc(x.S.AirPurifier, 'oneclean-ap');
  const tap = async (ch: Ch, v: number) => {
    const p = x.write(oc, ch, v);
    await x.tick(2000);
    await p;
  };
  const end = () => [x.cl.raw.oneCleanFanActive, x.state.armed, x.state.mode];
  const begin = async () => {
    await tap(x.C.TargetAirPurifierState, 1); // Auto
    x.cl.raw.oneCleanFanActive = true; // and a cycle is running
    await x.tick(4 * 60_000);
  };
  for (const [first, second] of [
    [x.C.Active, x.C.TargetAirPurifierState],
    [x.C.TargetAirPurifierState, x.C.Active],
  ] as [Ch, Ch][]) {
    await begin();
    await tap(first, 0);
    await tap(second, 0);
    const oneByOne = end();
    await begin();
    const both = Promise.all([x.write(oc, first, 0), x.write(oc, second, 0)]);
    await x.tick(4000);
    await both;
    assert.deepEqual(end(), oneByOne);
  }
});

test('Circulate Air in its own tile keeps answering while Daikin is down: the fan is the thermostat’s own', async (t) => {
  const x = await setup(t, { features: { separateTiles: true }, cloud: { fanCirculateSpeed: 1 } });
  const fan = x.parts.get('fan')?.getServiceById(x.S.Fanv2, 'fan');
  assert.ok(fan, 'Circulate Air has its own accessory');
  x.cl.failRead = () => new Error('GET /deviceData: fetch failed');
  await x.tick(7 * 60_000);
  assert.equal(x.d.snap.cloudOk, false);
  assert.equal(await outcome(x.read(fan, x.C.Active)), 'done');
  if (fan.testCharacteristic(x.C.RotationSpeed))
    assert.equal(await outcome(x.read(fan, x.C.RotationSpeed)), 'done', 'its speed keeps the last value');
  const on = x.write(fan, x.C.Active, 1);
  await x.tick(3000);
  await on;
  assert.equal(x.th.state.fan !== 0, true, 'and it can be switched on the home network');
});

test('the Outdoor accessory keeps the tiles it was saved with, and a value Daikin does not send never marks it No Response', async (t) => {
  const api = await homebridge();
  const tick = clock(t);
  const cl = fakeCloud({ tempOutdoor: 5, humOutdoor: 40 }); // no outdoor air quality for this home
  const d = device(t, { cloud: cl });
  const { Service: S, Characteristic: C } = api.hap;
  // Saved by an earlier version, with an air quality tile that never had a value.
  const acc: PlatformAccessory = new api.platformAccessory('Outdoor', api.hap.uuid.generate('tiles:outdoor'));
  acc.addService(S.TemperatureSensor, 'Outdoor Temperature', 'outtemp');
  acc.addService(S.AirQualitySensor, 'Outdoor Air Quality', 'aqout');
  new OutdoorAccessory(api, acc, d, FEATURES);
  const temp = acc.getServiceById(S.TemperatureSensor, 'outtemp')!;
  assert.equal(await outcome(temp.getCharacteristic(C.CurrentTemperature).handleGetRequest()), NO_RESPONSE);
  d.start();
  await tick(20_000);
  assert.equal(await temp.getCharacteristic(C.CurrentTemperature).handleGetRequest(), 5);
  assert.ok(acc.getServiceById(S.HumiditySensor, 'outhum'), 'humidity is sent: it has a tile');
  // A tile saved by an earlier version is never taken away (its room and automations would go with it). Without
  // a value it shows HomeKit's own "Unknown", which does not mark the whole accessory "No Response".
  const aq = acc.getServiceById(S.AirQualitySensor, 'aqout');
  assert.ok(aq, 'kept');
  assert.equal(await aq.getCharacteristic(C.AirQuality).handleGetRequest(), C.AirQuality.UNKNOWN);
  await tick(40 * 60_000);
  assert.ok(acc.getServiceById(S.AirQualitySensor, 'aqout'), 'still there after 40 minutes');
  assert.equal(await temp.getCharacteristic(C.CurrentTemperature).handleGetRequest(), 5, 'the others are not affected');
  // Daikin down: this accessory says so.
  cl.failRead = () => new Error('GET /deviceData: fetch failed');
  await tick(7 * 60_000);
  assert.equal(await outcome(temp.getCharacteristic(C.CurrentTemperature).handleGetRequest()), NO_RESPONSE);
});

test('a "Leaving" scene with a temperature and Away on, through the cloud alone, ends with Away on', async (t) => {
  for (const awayFirst of [false, true]) {
    const x = await setup(t, { local: false, thermostat: { mode: 1 }, cloud: { mode: 1 } });
    const away = x.svc(x.S.Switch, 'away');
    const temp = () => x.write(x.thermo, x.C.TargetTemperature, 18);
    const on = () => x.write(away, x.C.On, true);
    const both = awayFirst ? [on(), temp()] : [temp(), on()];
    await x.tick(4000);
    await Promise.all(both);
    assert.equal(
      x.cl.raw.geofencingAway,
      true,
      `Away is on at Daikin (${awayFirst ? 'Away' : 'temperature'} handled first)`,
    );
    assert.equal(x.cl.raw.hspHome, 17.8, 'and the temperature was saved');
    assert.equal(await x.read(away, x.C.On), true);
    x.d.stop();
    t.mock.timers.reset();
  }
});

test('"One Clean off" and "Manual" in one request, while Auto is watching, never starts a run on the way', async (t) => {
  for (const manualFirst of [true, false]) {
    const x = await setup(t, { cloud: { oneCleanFanActive: false } });
    const oc = x.svc(x.S.AirPurifier, 'oneclean-ap');
    const auto = x.write(oc, x.C.TargetAirPurifierState, 1);
    await x.tick(2000);
    await auto;
    assert.equal(x.state.armed, true);
    const off = () => x.write(oc, x.C.Active, 0);
    const manual = () => x.write(oc, x.C.TargetAirPurifierState, 0);
    const both = manualFirst ? [manual(), off()] : [off(), manual()];
    await x.tick(3000);
    await Promise.all(both);
    assert.deepEqual(x.cl.writes, [], 'nothing was sent to the equipment');
    assert.deepEqual([x.state.armed, x.state.mode], [false, 'manual']);
    x.d.stop();
    t.mock.timers.reset();
  }
});

test('a new Outdoor accessory gets no tile for a value Daikin does not send for this home', async (t) => {
  const api = await homebridge();
  const tick = clock(t);
  const cl = fakeCloud({ tempOutdoor: 5, humOutdoor: 40 });
  const d = device(t, { cloud: cl });
  const { Service: S } = api.hap;
  const acc: PlatformAccessory = new api.platformAccessory('Outdoor', api.hap.uuid.generate('tiles:outdoor-new'));
  d.start();
  await tick(20_000);
  new OutdoorAccessory(api, acc, d, FEATURES);
  await tick(200_000);
  assert.ok(acc.getServiceById(S.TemperatureSensor, 'outtemp'));
  assert.ok(acc.getServiceById(S.HumiditySensor, 'outhum'));
  assert.equal(acc.getServiceById(S.AirQualitySensor, 'aqout'), undefined);
});

test('Circulate Air is off unless it is switched on: a new thermostat gets no fan tile', async (t) => {
  const x = await setup(t, { features: { fan: undefined } });
  assert.equal(x.acc.getServiceById(x.S.Fanv2, 'fan'), undefined);
  assert.equal(x.ta.fanShown, false);
  await x.tick(10 * 60_000); // nor later
  assert.equal(x.acc.getServiceById(x.S.Fanv2, 'fan'), undefined);
});

test('a Circulate Air tile made by an earlier version stays after the update, and works', async (t) => {
  const x = await setup(t, { features: { fan: undefined }, savedFan: true });
  const fan = x.svc(x.S.Fanv2, 'fan');
  assert.ok(fan, 'the tile is kept');
  assert.equal(x.ta.fanShown, true);
  const on = x.write(fan, x.C.Active, 1);
  await x.tick(3000);
  await on;
  assert.equal(x.th.state.fan !== 0, true, 'it switches the fan');
  await x.tick(10 * 60_000);
  assert.ok(x.acc.getServiceById(x.S.Fanv2, 'fan'), 'and it is still there later');
});

test('Circulate Air set to off removes a kept tile for good; set to on makes one', async (t) => {
  const x = await setup(t, { features: { fan: undefined }, savedFan: true });
  const f = x.ta as unknown as { features: Features };
  f.features = { ...f.features, fan: false };
  x.ta.refresh();
  assert.equal(x.acc.getServiceById(x.S.Fanv2, 'fan'), undefined, 'off takes it away');
  f.features = { ...f.features, fan: undefined };
  x.ta.refresh();
  assert.equal(x.acc.getServiceById(x.S.Fanv2, 'fan'), undefined, 'and the setting left empty does not bring it back');
  f.features = { ...f.features, fan: true };
  x.ta.refresh();
  assert.ok(x.acc.getServiceById(x.S.Fanv2, 'fan'), 'on makes it');
});

test('"Separate tiles" switched off moves a kept Circulate Air tile back into the thermostat; it is not lost', async (t) => {
  // An update leaves the setting empty for everyone who had the tile. With the tile in its own accessory, switching
  // "Separate tiles" off must put it back into the thermostat, exactly as with the setting on.
  const x = await setup(t, { features: { fan: true, separateTiles: true } });
  assert.ok(x.parts.get('fan'), 'the tile is in its own accessory');
  const f = x.ta as unknown as { features: Features };
  f.features = { ...f.features, fan: undefined, separateTiles: false };
  x.sep.on = false;
  x.ta.refresh();
  assert.ok(x.acc.getServiceById(x.S.Fanv2, 'fan'), 'the tile is in the thermostat now');
  assert.equal(x.ta.fanShown, true);
  x.ta.refresh();
  assert.ok(x.acc.getServiceById(x.S.Fanv2, 'fan'), 'and stays');
});
