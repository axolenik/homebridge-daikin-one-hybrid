import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudToExtras } from '../src/cloud/cloudMap.js';

// Real values from the thermostat (2026-12-22): AC can dehumidify, no humidifier, circulate off at low speed.
const live = {
  fanCirculate: 0,
  fanCirculateSpeed: 0,
  dehumSP: 60,
  humSP: 50,
  ctSystemCapDehumidification: true,
  ctHumidifierConnection: 0,
};

test('humidity slider controls dehumidify when the AC can do it', () => {
  assert.deepEqual(cloudToExtras(live).humidity, { field: 'dehumSP', target: 60 });
});

test('humidity slider controls the humidifier only when one is connected', () => {
  assert.deepEqual(cloudToExtras({ humSP: 40, ctHumidifierConnection: 1 }).humidity, { field: 'humSP', target: 40 });
  assert.equal(cloudToExtras({ humSP: 40, ctHumidifierConnection: 0 }).humidity, undefined);
});
