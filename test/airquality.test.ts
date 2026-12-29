import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudToExtras } from '../src/cloud/cloudMap.js';
import { aqiToHomeKit, levelToHomeKit } from '../src/accessory/thermostatAccessory.js';

// Real values recorded on 2026-12-21, checked against the Daikin app at the same time:
// indoor "action recommended · change filter" (particles green, chemicals orange), outdoor "moderate · AQI 53".
const live = {
  aqIndoorAvailable: true,
  aqIndoorLevel: 2,
  aqIndoorValue: 88,
  aqIndoorParticlesValue: 200,
  aqIndoorParticlesLevel: 1,
  aqIndoorVOCValue: 294,
  aqIndoorVOCLevel: 2,
  aqOutdoorAvailable: true,
  aqOutdoorLevel: 1,
  aqOutdoorValue: 53,
  aqOutdoorParticles: 10,
  aqOutdoorOzone: 17,
  alertMediaAirFilterActive: true,
  alertMediaAirFilterDays: 678,
  alertMediaAirFilterDaysLimit: 186,
};

test("indoor air quality uses Daikin's own rating and never its relative index as PM2.5/VOC", () => {
  const x = cloudToExtras(live);
  assert.equal(x.aqIndoor?.level, 2);
  assert.equal(x.aqIndoor?.particlesLevel, 1); // particles 200 = moderate
  assert.equal(levelToHomeKit(x.aqIndoor!.level), 4); // HomeKit "Inferior" = Daikin "action recommended"
  assert.equal(levelToHomeKit(1), 2); // Daikin green → HomeKit Good
});

test('outdoor air quality follows the US AQI like the Daikin app', () => {
  const x = cloudToExtras(live);
  assert.equal(x.aqOutdoor!.aqi, 53);
  assert.equal(x.aqOutdoor!.pm25, 10);
  assert.equal(aqiToHomeKit(53), 3); // "moderate" → HomeKit Fair
  assert.equal(aqiToHomeKit(20), 1);
  assert.equal(aqiToHomeKit(45), 2);
  assert.equal(aqiToHomeKit(120), 4);
  assert.equal(aqiToHomeKit(180), 5);
});

test('air filter reminder matches the app ("time to change air filter")', () => {
  assert.deepEqual(cloudToExtras(live).filter, { change: true, daysUsed: 678, daysLimit: 186 });
  assert.equal(cloudToExtras({}).filter, undefined);
});

test('a very bad indoor reading (level 4 or 5) is kept, not dropped', () => {
  const x = cloudToExtras({ ...live, aqIndoorLevel: 5, aqIndoorParticlesLevel: 4, aqIndoorVOCLevel: 5 });
  assert.equal(x.aqIndoor?.level, 5);
  assert.equal(x.aqIndoor?.particlesLevel, 4); // One Clean Auto still sees it as bad
  assert.equal(x.aqIndoor?.vocLevel, 5);
  assert.equal(levelToHomeKit(x.aqIndoor!.level), 5); // HomeKit "Poor"
});
