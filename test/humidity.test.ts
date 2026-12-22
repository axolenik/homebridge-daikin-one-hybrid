import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humidityPatch } from '../src/cloud/cloudMap.js';

const live = { dehumSP: 55, humSP: 50, humDeltaMin: 10 };

test('dehumidify target keeps Daikin\'s 10 % gap by moving the lower end down', () => {
  assert.deepEqual(humidityPatch('dehumSP', 55, live), { dehumSP: 55, humSP: 45 });
  assert.deepEqual(humidityPatch('dehumSP', 40, live), { dehumSP: 40, humSP: 30 });
});

test('no change to the lower end when the gap is already wide enough', () => {
  assert.deepEqual(humidityPatch('dehumSP', 60, live), { dehumSP: 60 });
  assert.deepEqual(humidityPatch('dehumSP', 65, { humSP: 50, humDeltaMin: 10 }), { dehumSP: 65 });
});

test('values snap to 5 % steps inside the Daikin app\'s limits (dehumidify 30–75 %, humidify 25–70 %)', () => {
  assert.equal(humidityPatch('dehumSP', 62, live).dehumSP, 60);
  assert.equal(humidityPatch('dehumSP', 63, live).dehumSP, 65);
  assert.equal(humidityPatch('dehumSP', 75, live).dehumSP, 75);
  assert.equal(humidityPatch('dehumSP', 92, live).dehumSP, 75);
  assert.equal(humidityPatch('dehumSP', 5, live).dehumSP, 30);
  assert.equal(humidityPatch('humSP', 5, { dehumSP: 60 }).humSP, 25);
  assert.equal(humidityPatch('humSP', 90, { dehumSP: 80 }).humSP, 70);
});

test('a 5 % gap (as now set on the thermostat) is respected', () => {
  assert.deepEqual(humidityPatch('dehumSP', 50, { humSP: 50, humDeltaMin: 5 }), { dehumSP: 50, humSP: 45 });
  assert.deepEqual(humidityPatch('dehumSP', 55, { humSP: 50, humDeltaMin: 5 }), { dehumSP: 55 });
});

test('humidifier target pushes the upper end up instead', () => {
  assert.deepEqual(humidityPatch('humSP', 55, { dehumSP: 60, humDeltaMin: 10 }), { humSP: 55, dehumSP: 65 });
});

test('missing gap falls back to 10', () => {
  assert.deepEqual(humidityPatch('dehumSP', 55, { humSP: 50 }), { dehumSP: 55, humSP: 45 });
});
