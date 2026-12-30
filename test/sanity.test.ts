// Limits and odd values in an answer from Daikin or from the thermostat are checked for sense before anything is
// shown or written with them. Reproduced by an independent review first: a heat limit of 0 made the plugin write 0 °C.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudToCore } from '../src/cloud/cloudMap.js';
import { isLocalInfo, localInfoToCore, type LocalInfo } from '../src/local/localClient.js';
import { resolveSetpoints, saneLimits } from '../src/core/temperature.js';
import { Mode } from '../src/core/types.js';

const CLOUD = {
  mode: 3,
  tempIndoor: 21,
  hspActive: 20,
  cspActive: 25,
  hspHome: 20,
  cspHome: 25,
  tempSPMin: 10,
  tempSPMax: 32,
  tempDeltaMin: 1.7,
};
const LOCAL = {
  name: 'Main',
  mode: 3,
  state: 5,
  fan: 0,
  tempUnits: 0,
  spaceTemp: 21,
  heatSetpoint: 20,
  coolSetpoint: 25,
};
const sane = (l: { heatMin: number; heatMax: number; coolMin: number; coolMax: number }) =>
  l.heatMin < l.heatMax && l.coolMin < l.coolMax && l.heatMin >= 4 && l.coolMax <= 40;

test('limits from Daikin that make no sense are replaced by the usual range', () => {
  for (const odd of [
    { EquipProtocolMaxHeatSetpoint: 0 },
    { tempSPMin: 0, tempSPMax: 0 },
    { tempSPMin: 30, tempSPMax: 10 },
    { EquipProtocolMinCoolSetpoint: 50 },
  ]) {
    const core = cloudToCore({ ...CLOUD, ...odd }, 'Main')!;
    assert.ok(sane(core.limits), `${JSON.stringify(odd)} gave ${JSON.stringify(core.limits)}`);
    const sp = resolveSetpoints({ heat: 22, cool: 25 }, core.limits, core.deadband, Mode.Auto, 'heat');
    assert.deepEqual(sp, { heat: 22, cool: 25 }, 'a change to 22 is sent as 22');
  }
});

test('a mode or fan value from Daikin that is not a whole number is not taken', () => {
  assert.equal(cloudToCore({ ...CLOUD, mode: 1.5 }, 'Main'), undefined);
  assert.equal(cloudToCore({ ...CLOUD, fanCirculate: 1.5 }, 'Main')!.fan, 0);
});

test('limits and gap from the thermostat that make no sense are taken from what is known instead', () => {
  const known = { limits: { heatMin: 10, heatMax: 30.3, coolMin: 11.7, coolMax: 32 }, deadband: 1.7 };
  for (const odd of [
    { heatSetpointMin: 0, heatSetpointMax: 0, coolSetpointMin: 0, coolSetpointMax: 0 },
    { heatSetpointMin: 30, heatSetpointMax: 10 },
    { setpointDelta: 50 },
    { setpointDelta: 0 },
  ]) {
    const core = localInfoToCore({ ...LOCAL, ...odd } as unknown as LocalInfo, known);
    assert.ok(sane(core.limits), JSON.stringify(odd));
    assert.equal(core.deadband, 1.7);
  }
  const alone = localInfoToCore({ ...LOCAL, heatSetpointMin: 0, heatSetpointMax: 0 } as unknown as LocalInfo);
  assert.ok(sane(alone.limits));
});

test('an answer from the thermostat with a mode that is no mode, or a mode list that is no list', () => {
  assert.equal(isLocalInfo({ ...LOCAL, mode: 2.5 }), false);
  assert.equal(isLocalInfo({ ...LOCAL, mode: 40 }), false);
  assert.equal(isLocalInfo(LOCAL), true);
  const core = localInfoToCore({ ...LOCAL, availableModes: 15 } as unknown as LocalInfo);
  assert.deepEqual(core.availableModes, [0, 1, 2, 3]);
});

test('with limits that are upside down nothing is written at all', () => {
  assert.throws(() =>
    resolveSetpoints({ heat: 22, cool: 25 }, { heatMin: 10, heatMax: 0, coolMin: 12, coolMax: 32 }, 1.7, Mode.Heat),
  );
  assert.deepEqual(saneLimits({ heatMin: 10, heatMax: 0, coolMin: 12, coolMax: 32 }, 1.7), {
    heatMin: 10,
    heatMax: 30.3,
    coolMin: 12,
    coolMax: 32,
  }); // Narrow limits that an installer has set are real: both ends the same, or a lower end of 39 °F.
  const narrow = { heatMin: 3.9, heatMax: 21, coolMin: 24, coolMax: 24 };
  assert.deepEqual(saneLimits(narrow, 1.7), narrow);
  // An answer with nothing in it (0 and 0) is still not taken as limits.
  assert.equal(saneLimits({ heatMin: 0, heatMax: 0, coolMin: 12, coolMax: 32 }, 1.7).heatMax, 30.3);
});
