// Daikin's Away: the thermostat shows its Away temperatures, but a change is saved as the Home temperatures. So a
// change made while the thermostat shows the Away pair must take the end that was not changed from the saved Home
// pair, whatever Daikin's own (possibly minutes old) Away flag says. Reproduced by an independent review first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, device, fakeCloud, fakeThermostat, shown } from './sim/fakes.js';

const HOME = { hspHome: 20, cspHome: 24.4, hspAway: 16.7, cspAway: 29.4 };
const lastPost = (th: ReturnType<typeof fakeThermostat>) => {
  const p = th.posts.at(-1);
  return p && [p.mode, p.heatSetpoint, p.coolSetpoint];
};

test('Away switched on outside the plugin: a change does not save an Away temperature as a Home one', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 3 });
  const cl = fakeCloud({ ...HOME });
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(20_000);
  // Geofencing switches Away on. The thermostat shows the Away pair at once, and Daikin knows; the plugin's last
  // reading of Daikin is older and still says "not Away".
  Object.assign(th.state, { heatSetpoint: 16.7, coolSetpoint: 29.4 });
  Object.assign(cl.raw, { geofencingAway: true, hspActive: 16.7, cspActive: 29.4 });
  await tick(12_000);
  const p = d.control({ heatSetpoint: 19 });
  await tick(3000);
  await p;
  assert.deepEqual(lastPost(th), [3, 19, 24.4], 'the cool end is the Home one, not 29.4');
});

test('Away off, then a temperature before the thermostat shows the Home pair again', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 3, heatSetpoint: 16.7, coolSetpoint: 29.4 });
  const cl = fakeCloud({ ...HOME, geofencingAway: true, hspActive: 16.7, cspActive: 29.4 });
  // The thermostat follows Daikin 8 s later.
  cl.onWrite = (w) =>
    void setTimeout(() => {
      if (w.geofencingAway === false && w.hspHome === undefined)
        Object.assign(th.state, { heatSetpoint: 20, coolSetpoint: 24.4 });
    }, 8000);
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(20_000);
  await d.cloudSet('away', false, false);
  const p = d.control({ heatSetpoint: 21 }); // the same scene, or a tap a moment later
  await tick(3000);
  await p;
  const sent = th.posts.length ? lastPost(th) : [3, cl.writes.at(-1)!.hspHome, cl.writes.at(-1)!.cspHome];
  assert.deepEqual(sent, [3, 21, 24.4]);
});

test('Away off, then a mode alone: no temperatures are sent, so none can be the Away ones', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 3, heatSetpoint: 16.7, coolSetpoint: 29.4 });
  const cl = fakeCloud({ ...HOME, geofencingAway: true, hspActive: 16.7, cspActive: 29.4 });
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(20_000);
  await d.cloudSet('away', false, false);
  const p = d.control({ mode: 1 });
  await tick(3000);
  await p;
  assert.equal(th.posts.length, 0, 'nothing went to the thermostat with the Away pair');
  assert.deepEqual(cl.writes.at(-1), { mode: 1 });
});

test('not Away and the thermostat shows the Home pair: a change is built on what is shown', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 3 });
  const cl = fakeCloud({ ...HOME });
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(20_000);
  const p = d.control({ heatSetpoint: 21 });
  await tick(3000);
  await p;
  assert.deepEqual(lastPost(th), [3, 21, 24.4]);
});

test('Away and Home temperatures are the same: nothing to tell apart, a change goes out as usual', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 3 });
  const cl = fakeCloud({ hspHome: 20, cspHome: 24.4, hspAway: 20, cspAway: 24.4 });
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(20_000);
  const p = d.control({ coolSetpoint: 25 });
  await tick(3000);
  await p;
  assert.deepEqual(lastPost(th), [3, 20, 25]);
});

test('a temperature set by hand to the Away value is not taken for Away: the next change keeps it', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 1 }); // Heat
  const cl = fakeCloud({ ...HOME, mode: 1 });
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(20_000);
  const first = d.control({ heatSetpoint: 16.7 }); // 62 °F, the same number as the Away heat
  await tick(3000);
  await first;
  Object.assign(cl.raw, { hspHome: 16.7, hspActive: 16.7 }); // Daikin has it; the plugin's reading may be older
  await tick(12_000);
  const second = d.control({ fan: 1 });
  await tick(3000);
  await second;
  assert.equal(th.state.heatSetpoint, 16.7, 'the fan change did not bring the old 20 back');
});

test('Away off and a temperature while only the cloud is reachable: the Home temperatures are kept', async (t) => {
  const tick = clock(t);
  const cl = fakeCloud({ ...HOME, mode: 1, geofencingAway: true, hspActive: 16.7, cspActive: 29.4 });
  const d = device(t, { cloud: cl });
  d.start();
  await tick(5000);
  await d.cloudSet('away', false, false);
  const p = d.control({ heatSetpoint: 21 });
  await tick(3000);
  await p;
  assert.equal(cl.writes.at(-1)!.hspHome, 21);
  assert.equal(cl.writes.at(-1)!.cspHome, 24.4, 'the Home cool temperature, not the Away 29.4');
});

test('a scene with a temperature and "Away on" through the cloud ends with Away on', async (t) => {
  const tick = clock(t);
  const cl = fakeCloud({ ...HOME, mode: 1 });
  const d = device(t, { cloud: cl });
  d.start();
  await tick(5000);
  for (const awayFirst of [true, false]) {
    Object.assign(cl.raw, { geofencingAway: false });
    await tick(20_000);
    const both = awayFirst
      ? [d.cloudSet('away', true, false), d.control({ heatSetpoint: 18 })]
      : [d.control({ heatSetpoint: 18 }), d.cloudSet('away', true, false)];
    await tick(8000);
    await Promise.all(both);
    assert.equal(cl.raw.geofencingAway, true, `Away handled ${awayFirst ? 'first' : 'second'}`);
  }
});

test('a change made on the home network and then taken back elsewhere is not shown for ten minutes', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 1 });
  const cl = fakeCloud({ mode: 1 });
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(185_000);
  const p = d.control({ heatSetpoint: 21 });
  await tick(3000);
  await p;
  await tick(20_000);
  th.state.heatSetpoint = 20; // set back at the wall
  await tick(12_000); // a local reading shows it
  th.failRead = () => new Error('gone');
  await tick(60_000);
  assert.equal(d.snap.core?.heatSetpoint, 20, 'Daikin has 20 and so does the tile');
});

// --- Found by the third review.

test('cloud only: Daikin answering late with "Away" after a temperature ended it does not bring Away back', async (t) => {
  const tick = clock(t);
  const cl = fakeCloud({ mode: 3, geofencingAway: true, hspActive: 16.7, cspActive: 29.4 });
  // Daikin's readings stay as they were for 20 s after each change.
  const truth = { ...cl.raw };
  let laggingUntil = 0;
  const write = cl.session.write.bind(cl.session);
  cl.session.write = (async (id: string, patch: Record<string, unknown>) => {
    const shown = { ...cl.raw };
    await write(id, patch);
    Object.assign(truth, patch);
    cl.raw = shown;
    laggingUntil = Date.now() + 20_000;
  }) as never;
  cl.onRead = () => {
    if (Date.now() >= laggingUntil) cl.raw = { ...truth };
  };
  const d = device(t, { cloud: cl });
  d.start();
  await tick(1000);
  assert.equal(d.snap.extras.away, true);
  const first = d.control({ heatSetpoint: 21 });
  await tick(1000);
  await first;
  await tick(16_500); // the plugin's own reading after the change: Daikin still says Away, 16.7 / 29.4
  assert.equal(d.snap.extras.away, false, 'the Away tile stays off');
  const second = d.control({ coolSetpoint: 25 });
  await tick(1000);
  await second;
  assert.deepEqual([truth.hspHome, truth.cspHome], [21, 25], 'the second change kept the first');
  await tick(120_000);
  assert.deepEqual(shown(d), [3, 21, 25]);
  assert.equal(d.snap.extras.away, false);
});

test('Away on, then a temperature a second later: the temperature does not overtake Away on the home network', async (t) => {
  const tick = clock(t);
  const th = fakeThermostat({ mode: 3 });
  const cl = fakeCloud({ mode: 3 });
  const d = device(t, { local: th, cloud: cl });
  d.start();
  await tick(12_000);
  const away = d.cloudSet('away', true, false);
  await tick(1000);
  await away;
  const temp = d.control({ heatSetpoint: 21 });
  await tick(3000);
  await temp;
  assert.equal(th.posts.length, 0, 'it followed through Daikin, after Away');
  assert.equal(cl.raw.hspHome, 21);
  assert.equal(cl.raw.geofencingAway, false, 'and, coming last, it ended Away as a temperature does');
});
