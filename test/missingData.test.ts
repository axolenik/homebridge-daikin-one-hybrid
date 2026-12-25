import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudToExtras } from '../src/cloud/cloudMap.js';

/**
 * What a system does not have, Daikin's server still sends: as a placeholder number. These are the placeholders
 * Daikin's own app (SkyportHome 3.8.1) starts each value with. None of them may reach Apple Home, History or the page
 * as a reading.
 */
const NOT_REPORTED: Record<string, number> = {
  ctAHCurrentIndoorAirflow: 65535,
  ctOutdoorRequestedIndoorAirflow: 65535,
  ctCurrentCompressorRPS: 65535,
  ctCompressorCurrent: 65535,
  ctOutdoorFanRPM: 65535,
  ctOutdoorPower: 65535,
  ctIndoorPower: 65535,
  ctAHFanRuntime: 4294967295,
  ctOutdoorCompressorRunTime: 4294967295,
  ctAHLiquidTemperature: 32767,
  ctAHSuctionTemperature: 32767,
  ctAHSuperHeatValue: 32767,
  ctAHPressureSensor: 32767,
  ctOutdoorAirTemperature: 32767,
  ctOutdoorCoilTemperature: 32767,
  ctOutdoorDischargeTemperature: 32767,
  ctOutdoorLiquidTemperature: 32767,
  ctOutdoorSuctionTemperature: 32767,
  ctOutdoorSuctionPressure: 32767,
  ctAHFanCurrentDemandStatus: 255,
  ctAHHeatRequestedDemand: 255,
  ctOutdoorCoolRequestedDemand: 255,
  ctOutdoorHeatRequestedDemand: 255,
  ctIFCFanRequestedDemandPercent: 255,
  ctIFCHeatRequestedDemandPercent: 255,
  tempOutdoor: 255,
  humOutdoor: 255,
};
const thermostatOnly = {
  mode: 2,
  tempIndoor: 24,
  humIndoor: 45,
  hspActive: 20,
  cspActive: 25,
  equipmentStatus: 5,
  fan: 0,
};

test('a thermostat that reports only the basics gives no extras at all', () => {
  assert.equal(JSON.stringify(cloudToExtras(thermostatOnly)), '{}');
});

test("Daikin's placeholder numbers for missing sensors never become readings", () => {
  const x = cloudToExtras({ ...thermostatOnly, ...NOT_REPORTED });
  assert.equal(x.outdoorTemp, undefined);
  assert.equal(x.outdoorHum, undefined);
  const y: Partial<NonNullable<typeof x.system>> = x.system ?? {};
  for (const k of [
    'airflow',
    'airflowRequested',
    'compressorRps',
    'outdoorWatts',
    'indoorWatts',
    'outdoorUnitTemp',
  ] as const)
    assert.equal(y[k], undefined, k);
  for (const k of ['heatPumpHeatDemand', 'heatPumpCoolDemand', 'indoorHeatDemand', 'indoorFanDemand'] as const)
    assert.equal(y[k], undefined, k);
  assert.equal(y.health, undefined);
});

test('each placeholder alone is dropped too, whatever the other values are', () => {
  const real = {
    ...thermostatOnly,
    ctAHCurrentIndoorAirflow: 474,
    ctOutdoorRequestedIndoorAirflow: 480,
    ctCurrentCompressorRPS: 31,
    ctOutdoorPower: 75,
    ctIndoorPower: 1670,
    ctOutdoorFanRPM: 790,
    ctCompressorCurrent: 29,
    ctAHFanRuntime: 18294,
    ctOutdoorCompressorRunTime: 17202,
    ctOutdoorDischargeTemperature: 1290,
    ctOutdoorSuctionPressure: 122,
    tempOutdoor: 9,
    humOutdoor: 87,
  };
  const flat = (o: unknown, p = ''): [string, unknown][] =>
    Object.entries((o ?? {}) as Record<string, unknown>).flatMap(([k, v]) =>
      v && typeof v === 'object' && !Array.isArray(v) ? flat(v, `${p}${k}.`) : [[p + k, v] as [string, unknown]],
    );
  const base = new Map(flat(cloudToExtras(real)));
  for (const [field, placeholder] of Object.entries(NOT_REPORTED)) {
    for (const [k, v] of flat(cloudToExtras({ ...real, [field]: placeholder }))) {
      if (typeof v !== 'number' || v === base.get(k)) continue;
      assert.fail(`${field} = ${placeholder} shows up as ${k} = ${v}`);
    }
  }
});

test('no air sensor: no indoor or outdoor air quality, with or without leftover numbers', () => {
  const none = cloudToExtras({ ...thermostatOnly, aqIndoorAvailable: false, aqOutdoorAvailable: false });
  assert.equal(none.aqIndoor, undefined);
  assert.equal(none.aqOutdoor, undefined);
  const leftovers = cloudToExtras({
    ...thermostatOnly,
    aqIndoorAvailable: false,
    aqIndoorLevel: 0,
    aqIndoorValue: 0,
    aqIndoorParticlesValue: 0,
    aqIndoorParticlesLevel: 0,
    aqIndoorVOCValue: 0,
    aqIndoorVOCLevel: 0,
  });
  assert.equal(leftovers.aqIndoor, undefined);
});

test('no filter reminder, no humidity target and no equipment names when Daikin sends none', () => {
  const x = cloudToExtras(thermostatOnly);
  assert.equal(x.filter, undefined);
  assert.equal(x.service, undefined);
  assert.equal(x.humidity, undefined);
  assert.equal(x.equipment, undefined);
});
