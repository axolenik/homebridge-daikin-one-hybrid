import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanNumber, normaliseSetpoint, resolveSetpoints } from '../src/core/temperature.js';
import { cloudToCore, cloudToExtras, controlToCloudPatch } from '../src/cloud/cloudMap.js';
import { parseService } from '../src/local/discovery.js';
import { targetFor, toHkCurrent, toHkMode } from '../src/accessory/thermostatAccessory.js';
import { localInfoToCore } from '../src/local/localClient.js';

const limits = { heatMin: 10, heatMax: 29.2, coolMin: 12.8, coolMax: 32 };

test('°F display snaps to whole °F stored as °C tenths (no 72 → 71.9 drift)', () => {
  assert.equal(normaliseSetpoint(22.2222222, 'F'), 22.2); // 72 °F
  assert.equal(normaliseSetpoint(22.1, 'F'), 22.2); // 71.78 °F → 72 °F
  assert.equal(normaliseSetpoint(26.6666, 'F'), 26.7); // 80 °F
  assert.equal(normaliseSetpoint(21.3, 'C'), 21.5);
});

test('setpoints are clamped to device limits', () => {
  assert.deepEqual(resolveSetpoints({ heat: 35, cool: 40 }, limits, 2.8, 2), { heat: 29.2, cool: 32 });
  assert.deepEqual(resolveSetpoints({ heat: 5, cool: 5 }, limits, 2.8, 1), { heat: 10, cool: 12.8 });
});

test('Auto deadband: the changed setpoint wins and pushes the other', () => {
  assert.deepEqual(resolveSetpoints({ heat: 25, cool: 26.7 }, limits, 2.8, 3, 'heat'), { heat: 25, cool: 27.8 });
  assert.deepEqual(resolveSetpoints({ heat: 23.9, cool: 25 }, limits, 2.8, 3, 'cool'), { heat: 22.2, cool: 25 });
  // not enforced outside Auto (matches the device)
  assert.deepEqual(resolveSetpoints({ heat: 25, cool: 26 }, limits, 2.8, 2, 'heat'), { heat: 25, cool: 26 });
  // pushing past a limit moves the changed one back
  assert.deepEqual(resolveSetpoints({ heat: 30, cool: 31 }, limits, 2.8, 3, 'heat'), { heat: 29.2, cool: 32 });
});

test('cloud "no reading" sentinels never become values', () => {
  for (const v of [255, 32767, 65535, 655350, 127.5, 4294967295]) assert.equal(cleanNumber(v), undefined);
  assert.equal(cleanNumber(23), 23);
  assert.equal(cleanNumber('21.5'), 21.5);
});

test('cloud setpoint selection: away → *Away, schedule off → *Home, else *Active', () => {
  const base = {
    mode: 2,
    tempIndoor: 26.5,
    hspHome: 23.9,
    cspHome: 26.7,
    hspActive: 20,
    cspActive: 22.2,
    hspAway: 16,
    cspAway: 28,
    equipmentStatus: 5,
  };
  assert.equal(cloudToCore({ ...base, schedEnabled: false }, 'x')!.coolSetpoint, 26.7);
  assert.equal(cloudToCore({ ...base, schedEnabled: true }, 'x')!.coolSetpoint, 22.2);
  assert.equal(cloudToCore({ ...base, schedEnabled: false, geofencingAway: true }, 'x')!.coolSetpoint, 28);
  assert.equal(cloudToCore({ ...base, tempIndoor: 255 }, 'x'), undefined);
});

test('cloud extras map the real field names (asymmetric particle keys, sentinels)', () => {
  const x = cloudToExtras({
    tempOutdoor: 23,
    humOutdoor: 74,
    aqIndoorAvailable: true,
    aqIndoorLevel: 1,
    aqIndoorValue: 106,
    aqIndoorParticlesValue: 0,
    aqIndoorVOCValue: 11,
    aqOutdoorAvailable: true,
    aqOutdoorLevel: 1,
    aqOutdoorValue: 22,
    aqOutdoorParticles: 3,
    aqOutdoorOzone: 64,
    oneCleanFanActive: false,
    geofencingAway: false,
    schedEnabled: false,
    ctStatSerialNoCharacter1_15: 'EA2304001031   ',
    statModel: 'ONETOUCH',
  });
  assert.equal(x.outdoorTemp, 23);
  assert.equal(x.aqIndoor?.level, 1); // indoor values are Daikin relative index: recorded for history, not shown in Apple Home
  assert.equal(x.aqOutdoor?.pm25, 3);
  assert.equal(x.aqOutdoor?.ozone, 64);
  assert.equal(x.serial, 'EA2304001031');
  assert.equal(cloudToExtras({ tempOutdoor: 255 }).outdoorTemp, undefined);
});

test('cloud writes use *Home and request a hold only when a schedule runs', () => {
  assert.deepEqual(controlToCloudPatch({ coolSetpoint: 27.23 }, { schedEnabled: false }), { cspHome: 27.2 });
  assert.deepEqual(controlToCloudPatch({ heatSetpoint: 21 }, { schedEnabled: true }), {
    hspHome: 21,
    schedOverride: 1,
  });
  assert.deepEqual(controlToCloudPatch({ mode: 3, fan: 1 }, {}), { mode: 3, fanCirculate: 1 });
});

test('mDNS: real announcement from our unit is recognised, other http services are not', () => {
  const t = parseService({
    name: 'Main Room',
    host: 'daikinone-thermostat-aabbcc.local',
    port: 80,
    addresses: ['fe80::1', '192.168.1.50'],
    txt: {
      model: 'ONETOUCH',
      brand: 'DK',
      type: 'residential',
      mac: '00:11:22:AA:BB:CC',
      api_ver: '1',
      firmware: '4.1.6',
    },
  });
  assert.equal(t?.host, '192.168.1.50');
  assert.equal(t?.mac, '00:11:22:aa:bb:cc');
  assert.equal(
    parseService({ name: 'Printer', host: 'printer.local', port: 80, addresses: [], txt: { path: '/' } }),
    undefined,
  );
});

test('HomeKit mapping: running codes, emergency heat, target in Auto', () => {
  assert.equal(toHkCurrent(1), 2); // cooling → blue
  assert.equal(toHkCurrent(3), 1); // heating → orange
  assert.equal(toHkCurrent(8), 1); // aux heat
  assert.equal(toHkCurrent(5), 0); // idle
  assert.equal(toHkCurrent(7), 0); // waiting to heat: not running yet
  assert.equal(toHkMode(4), 1); // emergency heat shows as Heat (not Off)
  const core = localInfoToCore({
    name: 'x',
    mode: 3,
    state: 5,
    fan: 0,
    tempUnits: 0,
    spaceTemp: 26.5,
    heatSetpoint: 23.9,
    coolSetpoint: 26.7,
    coolSetpointMax: 32,
    coolSetpointMin: 12.8,
    heatSetpointMax: 29.2,
    heatSetpointMin: 10,
    setpointDelta: 2.8,
    spaceHum: 50,
  });
  assert.equal(targetFor(core), 26.7);
  assert.equal(core.displayUnits, 'F');
});

test('cloud capability flags: 0 or false means not capable, missing means capable', () => {
  const b = {
    mode: 2,
    tempIndoor: 26.5,
    hspHome: 23.9,
    cspHome: 26.7,
    hspActive: 20,
    cspActive: 22.2,
    equipmentStatus: 5,
  };
  const modes = (x: object) => cloudToCore({ ...b, ...x }, 'x')?.availableModes ?? [];
  assert.ok(!modes({ ctSystemCapHeat: 0 }).includes(1));
  assert.ok(!modes({ ctSystemCapHeat: false }).includes(1));
  assert.ok(modes({}).includes(1));
  assert.ok(!modes({ ctSystemCapCool: 0 }).includes(2));
});

import { isThermostatData } from '../src/cloud/cloudMap.js';
test('a mini-split on the same Daikin account is not taken for a thermostat', () => {
  assert.equal(isThermostatData({ iduOperatingMode: 1, iduRoomHum: 40, adptDeviceName: 'DaikinAP23002' }), false);
  assert.equal(isThermostatData({ mode: 2, tempIndoor: 22 }), true);
});

test('heat limit follows the equipment (90°F on a ONE touch), 86°F if not reported', () => {
  const b = { mode: 1, tempIndoor: 21, hspActive: 20, cspActive: 24, tempSPMax: 32.2 };
  assert.equal(cloudToCore({ ...b, EquipProtocolMaxHeatSetpoint: 32.2 }, 'x')!.limits.heatMax, 32.2);
  assert.equal(cloudToCore(b, 'x')!.limits.heatMax, 30);
});

import { rawTemp } from '../src/cloud/cloudClient.js';
test("new Daikin server: cold readings below -15 °C decode, fault values don't", () => {
  assert.equal(rawTemp(40), -20); // was shown as 40 °C before 0.2.0
  assert.equal(rawTemp(0), -40);
  assert.equal(rawTemp(124), 22);
  assert.equal(rawTemp(255), undefined);
  assert.equal(rawTemp(254), undefined);
});
