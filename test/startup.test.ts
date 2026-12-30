// Whole starts of the plugin with Homebridge's own classes: what is saved from the start before, what the network
// search finds and what Daikin's list holds. Each case was first reproduced by an independent review of 0.4.5:
// one thermostat must stay one accessory, and an ignored one must stay out.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { API, PlatformAccessory } from 'homebridge';
import { DaikinOneHybridPlatform, timing } from '../src/platform.js';
import { ThermostatDiscovery, type FoundThermostat } from '../src/local/discovery.js';

type Saved = ReturnType<typeof JSON.parse>;
interface Hb {
  HomebridgeAPI: new () => API & { signalFinished(): void };
  User: { setStoragePath(p: string): void };
  PlatformAccessory: { serialize(a: PlatformAccessory): Saved; deserialize(j: Saved): PlatformAccessory };
}
async function hb(): Promise<Hb> {
  const at = (f: string) => import(pathToFileURL(join(process.cwd(), 'node_modules/homebridge/dist', f)).href);
  return {
    HomebridgeAPI: ((await at('api.js')) as Hb).HomebridgeAPI,
    User: ((await at('user.js')) as Hb).User,
    PlatformAccessory: ((await at('platformAccessory.js')) as Hb).PlatformAccessory,
  };
}

const info = (name: string) => ({
  name,
  mode: 1,
  state: 5,
  fan: 0,
  tempUnits: 0,
  spaceTemp: 21,
  heatSetpoint: 21,
  coolSetpoint: 25,
  coolSetpointMax: 32,
  coolSetpointMin: 12,
  heatSetpointMax: 30,
  heatSetpointMin: 10,
  setpointDelta: 1.7,
});
const cdata = () => ({
  ctStatUnitType: 1,
  mode: 1,
  tempIndoor: 21,
  hspActive: 21,
  cspActive: 25,
  hspHome: 21,
  cspHome: 25,
  equipmentStatus: 5,
  fanCirculate: 0,
  oneCleanFanActive: false,
  tempOutdoor: 5,
  humOutdoor: 40,
});

let storage: string | undefined;
let storageSet = false;

/** A home: what answers on the network, what Daikin's account lists, and the bridge's saved accessories. */
async function home(t: TestContext) {
  const { HomebridgeAPI, User, PlatformAccessory: PA } = await hb();
  // Homebridge takes its storage folder once for the whole run: one folder, emptied for each home.
  const dir = (storage ??= mkdtempSync(join(tmpdir(), 'daikin-start-')));
  if (!storageSet) User.setStoragePath(dir);
  storageSet = true;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const net = {
    list: [] as { id: string; name: string }[],
    listFails: false,
    data: {} as Record<string, unknown>,
    local: {} as Record<string, unknown>,
    search: [] as FoundThermostat[],
  };
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string) => {
    const url = String(u);
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    const api = 'https://api.daikinskyport.com';
    if (url.startsWith(api)) {
      const p = url.slice(api.length);
      if (p.startsWith('/users/auth/')) return j({ accessToken: 'a', refreshToken: 'r', accessTokenExpiresIn: 3600 });
      if (p === '/devices') {
        if (net.listFails) throw new TypeError('fetch failed');
        return j(net.list);
      }
      const d = p.startsWith('/deviceData/') ? net.data[decodeURIComponent(p.slice(12))] : undefined;
      if (d) return j(d);
      throw new TypeError('fetch failed');
    }
    const m = /^http:\/\/([^/:]+):\d+(\/.*)$/.exec(url);
    if (m && net.local[m[1]]) return j(m[2] === '/query/info' ? net.local[m[1]] : {});
    throw new TypeError('fetch failed');
  }) as never;
  const proto = ThermostatDiscovery.prototype;
  const realStart = proto.start;
  const realStop = proto.stop;
  const realRefresh = proto.refresh;
  proto.start = function (this: ThermostatDiscovery) {
    for (const f of net.search) this.found.set(f.mac ?? f.host, f);
  };
  proto.stop = () => {};
  proto.refresh = () => {};
  const realWait = timing.startupWaitMs;
  timing.startupWaitMs = 30;
  let saved = new Map<string, Saved>();
  let running: { stop(): void } | undefined;
  t.after(() => {
    running?.stop();
    globalThis.fetch = real;
    Object.assign(proto, { start: realStart, stop: realStop, refresh: realRefresh });
    timing.startupWaitMs = realWait;
    rmSync(dir, { recursive: true, force: true });
  });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** One start of Homebridge with what the bridge saved at the stop before. */
  async function start(cfg: Record<string, unknown> = {}) {
    running?.stop();
    const config = { platform: 'DaikinOneHybrid', email: 'x@example.com', password: 'p', ...cfg };
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ platforms: [config] }));
    const api = new HomebridgeAPI();
    const bus = api as unknown as { on(e: string, f: (l: PlatformAccessory[]) => void): void };
    const live = new Map<string, PlatformAccessory>();
    const logs: string[] = [];
    bus.on('registerPlatformAccessories', (l: PlatformAccessory[]) => {
      for (const a of l) {
        assert.ok(!live.has(a.UUID), `"${a.displayName}" registered twice`);
        live.set(a.UUID, a);
      }
    });
    bus.on('unregisterPlatformAccessories', (l: PlatformAccessory[]) => l.forEach((a) => live.delete(a.UUID)));
    const say = (k: string) => (m: string) => void logs.push(`[${k}] ${m}`);
    const log = Object.assign(say('info'), {
      info: say('info'),
      warn: say('warn'),
      error: say('error'),
      debug() {},
      success() {},
      log() {},
      prefix: 'test',
    });
    const platform = new DaikinOneHybridPlatform(log as never, config as never, api);
    for (const json of saved.values()) {
      const a = PA.deserialize(json);
      live.set(a.UUID, a);
      platform.configureAccessory(a);
    }
    api.signalFinished();
    await sleep(250);
    const stop = () => {
      (api as unknown as { emit(e: string): void }).emit('shutdown');
      saved = new Map([...live].map(([u, a]) => [u, PA.serialize(a)]));
      running = undefined;
    };
    running = { stop };
    const thermostats = () =>
      [...live.values()].filter((a) => {
        const c = a.context as { kind?: string; partOf?: string };
        return c.kind !== 'outdoor' && !c.partOf;
      });
    /** The search answers after the start. */
    const late = async (f: FoundThermostat) => {
      const d = (platform as unknown as { discovery: ThermostatDiscovery }).discovery;
      d.found.set(f.mac ?? f.host, f);
      d.emit('found', f);
      await sleep(150);
    };
    return { platform, live, logs, stop, thermostats, late };
  }
  return { net, start, sleep, edit: (fn: (j: Saved) => void) => saved.forEach(fn) };
}

const MAIN: FoundThermostat = { mac: 'aa:bb:cc:dd:ee:01', host: '10.0.0.5', port: 80, name: 'Main' };
const ctxOf = (a: PlatformAccessory) => a.context as { mac?: string; host?: string; cloudId?: string };

test('a thermostat saved from the cloud alone, then found on the network, stays one accessory', async (t) => {
  const h = await home(t);
  h.net.list = [{ id: 'A', name: 'Main' }];
  h.net.data.A = cdata();
  let b = await h.start();
  assert.equal(b.thermostats().length, 1, 'start 1: the cloud entry');
  const uuid = b.thermostats()[0].UUID;
  b.stop();
  // The Local API is switched on; the search finds the thermostat within the start.
  h.net.local['10.0.0.5'] = info('Main');
  h.net.search = [MAIN];
  b = await h.start();
  assert.deepEqual(
    b.thermostats().map((a) => a.UUID),
    [uuid],
    'start 2: the same accessory, no second one',
  );
  assert.deepEqual(ctxOf(b.thermostats()[0]), { ...b.thermostats()[0].context, mac: MAIN.mac, host: '10.0.0.5' });
  b.stop();
  b = await h.start();
  assert.equal(b.thermostats().length, 1, 'start 3');
  // The same when Daikin's list cannot be read at that start.
  h.net.listFails = true;
  b.stop();
  h.edit((j) => {
    if (j.context.cloudId) {
      delete j.context.mac;
      delete j.context.host;
    }
  });
  b = await h.start();
  assert.equal(b.thermostats().length, 1, 'list down: still one');
});

test('a thermostat saved by its address alone is the one the search then finds with its MAC', async (t) => {
  const h = await home(t);
  h.net.local['10.0.0.5'] = info('Main');
  let b = await h.start({ email: undefined, password: undefined, devices: [{ host: '10.0.0.5' }] });
  assert.equal(b.thermostats().length, 1);
  const uuid = b.thermostats()[0].UUID;
  assert.equal(ctxOf(b.thermostats()[0]).mac, undefined);
  b.stop();
  // The manual entry is taken out of the settings; the search works now.
  h.net.search = [MAIN];
  b = await h.start({ email: undefined, password: undefined });
  assert.deepEqual(
    b.thermostats().map((a) => a.UUID),
    [uuid],
  );
  assert.equal(ctxOf(b.thermostats()[0]).mac, MAIN.mac, 'its MAC is saved with it now');
});

test('a manual host name that answers after the search found the thermostat makes no second accessory', async (t) => {
  const h = await home(t);
  h.net.local['10.0.0.5'] = info('Main');
  h.net.search = [MAIN];
  const b = await h.start({ email: undefined, password: undefined, devices: [{ host: 'thermostat.lan' }] });
  assert.equal(b.thermostats().length, 1);
  // The name now resolves: the plugin's retry gets an answer.
  const found = (b.platform as unknown as { onFound(f: FoundThermostat): void }).onFound.bind(b.platform);
  found({ host: 'thermostat.lan', port: 80, name: 'Main' });
  await h.sleep(100);
  assert.equal(b.thermostats().length, 1);
});

test('a thermostat ignored by its address stays out, also when the search answers after the cloud', async (t) => {
  const h = await home(t);
  h.net.list = [{ id: 'A', name: 'Main' }];
  h.net.data.A = cdata();
  h.net.local['10.0.0.5'] = info('Main');
  let b = await h.start({ ignore: ['10.0.0.5'] });
  assert.equal(b.thermostats().length, 1, 'nothing says yet that the cloud entry is the ignored thermostat');
  await b.late(MAIN);
  assert.equal(b.thermostats().length, 0, 'found at the ignored address: taken out');
  b.stop();
  h.net.search = [MAIN];
  b = await h.start({ ignore: ['10.0.0.5'] });
  await h.sleep(200);
  assert.equal(b.thermostats().length, 0, 'next start: not added again');
  // Another thermostat on the account is not touched by it.
  h.net.list.push({ id: 'B', name: 'Upstairs' });
  h.net.data.B = cdata();
  b.stop();
  b = await h.start({ ignore: ['10.0.0.5'] });
  await h.sleep(200);
  assert.deepEqual(
    b.thermostats().map((a) => a.displayName),
    ['Upstairs'],
  );
});

test('after the stop no retry of the plugin is left running', async (t) => {
  const h = await home(t);
  h.net.listFails = true;
  const b = await h.start({ devices: [{ host: '10.0.0.9' }] });
  const p = b.platform as unknown as { timers: Set<unknown> };
  assert.ok(p.timers.size > 0, 'retries for the list and the manual address are waiting');
  b.stop();
  assert.equal(p.timers.size, 0);
});

test('the same warning about the list is written once, and its return is said once', async (t) => {
  const h = await home(t);
  h.net.listFails = true;
  const b = await h.start();
  const p = b.platform as unknown as { retryCloudList(): Promise<void> };
  await p.retryCloudList();
  await p.retryCloudList();
  assert.equal(b.logs.filter((l) => l.startsWith('[warn] Daikin cloud:')).length, 1, b.logs.join('\n'));
  h.net.listFails = false;
  h.net.list = [{ id: 'A', name: 'Main' }];
  h.net.data.A = cdata();
  await p.retryCloudList();
  assert.equal(b.logs.filter((l) => /Daikin cloud: reachable again/.test(l)).length, 1, b.logs.join('\n'));
});

// --- Found by the third review.

test('a found thermostat with its own saved accessory is never joined to another one known through the cloud', async (t) => {
  const h = await home(t);
  h.net.list = [
    { id: 'A', name: 'Upstairs' },
    { id: 'B', name: 'Main' },
  ];
  h.net.data.A = cdata();
  h.net.data.B = cdata();
  h.net.local['10.0.0.5'] = info('Main');
  h.net.search = [MAIN];
  let b = await h.start();
  const hosts = () =>
    Object.fromEntries(b.thermostats().map((a) => [a.displayName, ctxOf(a).host ?? 'none'])) as Record<string, string>;
  assert.deepEqual(hosts(), { Main: '10.0.0.5', Upstairs: 'none' });
  b.stop();
  // After a power cut: the internet is not back, so Daikin's list cannot be read; the search finds Main in time.
  h.net.listFails = true;
  b = await h.start();
  assert.deepEqual(hosts(), { Main: '10.0.0.5', Upstairs: 'none' }, 'Upstairs did not get the address of Main');
  b.stop();
  h.net.listFails = false;
  b = await h.start();
  assert.deepEqual(hosts(), { Main: '10.0.0.5', Upstairs: 'none' });
});

test('the Outdoor accessory keeps a tile whose value is missing in the first reading after a restart', async (t) => {
  const h = await home(t);
  h.net.list = [{ id: 'A', name: 'Main' }];
  h.net.data.A = cdata();
  let b = await h.start();
  const outdoor = () => [...b.live.values()].find((a) => (a.context as { kind?: string }).kind === 'outdoor');
  const tiles = () =>
    outdoor()
      ?.services.map((s) => s.subtype)
      .filter(Boolean);
  assert.deepEqual(tiles(), ['outtemp', 'outhum']);
  b.stop();
  h.net.data.A = { ...cdata(), humOutdoor: undefined };
  b = await h.start();
  assert.deepEqual(tiles(), ['outtemp', 'outhum'], 'the humidity tile, with its automations, is still there');
});

test('a thermostat saved from the Daikin account stays the same accessory when the login is removed', async (t) => {
  const h = await home(t);
  h.net.list = [{ id: 'A', name: 'Main' }];
  h.net.data.A = cdata();
  let b = await h.start();
  const uuid = b.thermostats()[0].UUID;
  b.stop();
  h.net.local['10.0.0.5'] = info('Main');
  h.net.search = [MAIN];
  b = await h.start({ email: undefined, password: undefined });
  assert.deepEqual(
    b.thermostats().map((a) => a.UUID),
    [uuid],
    'found on the network: the saved one, not a second accessory',
  );
});

test('a list that lacks a saved thermostat is asked again, and after shutdown nothing is set up any more', async (t) => {
  const h = await home(t);
  h.net.list = [
    { id: 'A', name: 'Upstairs' },
    { id: 'B', name: 'Main' },
  ];
  h.net.data.A = cdata();
  h.net.data.B = cdata();
  let b = await h.start();
  assert.equal(b.thermostats().length, 2);
  b.stop();
  h.net.list = [{ id: 'B', name: 'Main' }]; // Daikin leaves one out at this start
  b = await h.start();
  const p = b.platform as unknown as {
    timers: Set<unknown>;
    retryCloudList(): Promise<void>;
    devices: Map<string, unknown>;
  };
  assert.equal(p.devices.size, 1);
  assert.ok(p.timers.size > 0, 'the list will be asked again');
  h.net.list = [
    { id: 'A', name: 'Upstairs' },
    { id: 'B', name: 'Main' },
  ];
  await p.retryCloudList();
  assert.equal(p.devices.size, 2, 'Upstairs is back without a restart');
  b.stop();
  const before = b.live.size;
  await p.retryCloudList();
  assert.equal(b.live.size, before);
});

// --- Found by the fourth review: an address is never written into an accessory on the strength of a name.

test('two thermostats of the same name set by address keep their own addresses at every start', async (t) => {
  const h = await home(t);
  h.net.local['10.0.0.5'] = info('Main');
  h.net.local['10.0.0.6'] = info('Main');
  const cfg = { email: undefined, password: undefined, devices: [{ host: '10.0.0.5' }, { host: '10.0.0.6' }] };
  for (let n = 1; n <= 3; n++) {
    const b = await h.start(cfg);
    assert.deepEqual(
      b
        .thermostats()
        .map((a) => ctxOf(a).host)
        .sort(),
      ['10.0.0.5', '10.0.0.6'],
      `start ${n}`,
    );
    b.stop();
  }
});

test('the name in the Daikin app, set for a manual address, joins the two accessories of one thermostat', async (t) => {
  const h = await home(t);
  // On the network it is called "Living", in the Daikin app "Main"; the account has another one too.
  h.net.list = [
    { id: 'A', name: 'Main' },
    { id: 'B', name: 'Guest' },
  ];
  h.net.data.A = cdata();
  h.net.data.B = cdata();
  h.net.local['10.0.0.5'] = info('Living');
  h.net.search = [{ ...MAIN, name: 'Living' }];
  let b = await h.start();
  assert.equal(b.thermostats().length, 3, 'not paired by guessing: Living, Main and Guest');
  assert.ok(b.logs.some((l) => l.includes('Could not pair by name')));
  const living = b.thermostats().find((a) => ctxOf(a).host === '10.0.0.5')!.UUID;
  b.stop();
  // The user does what the log says.
  b = await h.start({ devices: [{ host: '10.0.0.5', cloudName: 'Main' }] });
  const now = b.thermostats();
  assert.equal(now.length, 2, 'one accessory for it now, and Guest');
  const joined = now.find((a) => ctxOf(a).host === '10.0.0.5')!;
  assert.equal(joined.UUID, living, 'its own accessory is the one that stays');
  assert.equal(ctxOf(joined).cloudId, 'A');
  b.stop();
  b = await h.start({ devices: [{ host: '10.0.0.5', cloudName: 'Main' }] });
  assert.equal(b.thermostats().length, 2, 'and it stays so');
});

test('tiles of an Outdoor accessory saved by an earlier version are not dropped by one reading without a value', async (t) => {
  const h = await home(t);
  h.net.list = [{ id: 'A', name: 'Main' }];
  h.net.data.A = cdata();
  let b = await h.start();
  b.stop();
  // As version 0.4.4 saved it: tiles, but no note of which values Daikin sends.
  h.edit((j) => {
    if (j.context.kind === 'outdoor') {
      delete j.context.seen;
      delete j.context.read;
    }
  });
  h.net.data.A = { ...cdata(), humOutdoor: undefined };
  b = await h.start();
  const tiles = () =>
    [...b.live.values()]
      .find((a) => (a.context as { kind?: string }).kind === 'outdoor')
      ?.services.map((s) => s.subtype)
      .filter(Boolean);
  assert.deepEqual(tiles(), ['outtemp', 'outhum'], 'the humidity tile is kept while its value may still come');
});

test('the name in the Daikin app joins nothing when two entries of the account carry it', async (t) => {
  const h = await home(t);
  // The cabin's thermostat "Main" is saved, known through the account alone.
  h.net.list = [{ id: 'A', name: 'Main' }];
  h.net.data.A = cdata();
  let b = await h.start();
  const cabin = b.thermostats()[0].UUID;
  b.stop();
  // A thermostat at home is added to the account, also called "Main" there; on the network it is "Living".
  h.net.list = [
    { id: 'A', name: 'Main' },
    { id: 'B', name: 'Main' },
  ];
  h.net.data.B = cdata();
  h.net.local['10.0.0.5'] = info('Living');
  b = await h.start({ devices: [{ host: '10.0.0.5' }] });
  b.stop();
  b = await h.start({ devices: [{ host: '10.0.0.5', cloudName: 'Main' }] });
  const cabinNow = b.thermostats().find((a) => a.UUID === cabin);
  assert.ok(cabinNow, 'the cabin keeps its accessory');
  assert.equal(ctxOf(cabinNow).host, undefined);
  const living = b.thermostats().find((a) => ctxOf(a).host === '10.0.0.5')!;
  assert.notEqual(ctxOf(living).cloudId, 'A', 'and the thermostat at home did not get the cabin as its cloud side');
});
