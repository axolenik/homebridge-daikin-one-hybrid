// A stand-in thermostat (as its Local API shows it) and a stand-in Daikin cloud for one thermostat, with a mocked
// clock. No network. Used by the tests that play through failures, switches of connection and quick changes.
import type { TestContext } from 'node:test';
import type { CloudSession } from '../../src/cloud/cloudClient.js';
import { ThermostatDevice, type DeviceOptions } from '../../src/core/device.js';
import type { LocalClient } from '../../src/local/localClient.js';

export const quiet = { info() {}, warn() {}, error() {}, debug() {} };

export const settle = async (): Promise<void> => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

/** Mocked clock. `tick` advances in small steps and lets promises settle in between. */
export function clock(t: TestContext, start = 1_800_000_000_000) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: start });
  return async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 50) {
      t.mock.timers.tick(Math.min(50, left));
      for (let i = 0; i < 40; i++) await Promise.resolve();
    }
  };
}

type Post = { at: number; mode: number; heatSetpoint: number; coolSetpoint: number; fan?: number };

export function fakeThermostat(init: Record<string, unknown> = {}) {
  const t = {
    state: {
      name: 'Main',
      mode: 3,
      state: 5,
      fan: 0,
      tempUnits: 0,
      spaceTemp: 21.5,
      heatSetpoint: 20,
      coolSetpoint: 24.4,
      coolSetpointMax: 32,
      coolSetpointMin: 11.7,
      heatSetpointMax: 30.3,
      heatSetpointMin: 10,
      setpointDelta: 1.7,
      ...init,
    } as Record<string, unknown> & { mode: number; heatSetpoint: number; coolSetpoint: number; fan: number },
    posts: [] as Post[],
    reads: 0,
    failRead: undefined as (() => Error | undefined) | undefined,
    failWrite: undefined as ((c: Post) => Error | undefined) | undefined,
    client: undefined as unknown as LocalClient,
  };
  t.client = {
    host: '192.0.2.10',
    port: 80,
    waitMs: 0,
    async getInfo() {
      t.reads++;
      const e = t.failRead?.();
      if (e) throw e;
      return { ...t.state };
    },
    async control(c: Omit<Post, 'at'>) {
      const post = { at: Date.now(), ...c };
      const e = t.failWrite?.(post);
      if (e) throw e;
      t.posts.push(post);
      Object.assign(t.state, { mode: c.mode, heatSetpoint: c.heatSetpoint, coolSetpoint: c.coolSetpoint });
      if (c.fan !== undefined) t.state.fan = c.fan;
    },
    async setSetpointDelta(c: number) {
      t.state.setpointDelta = c;
    },
  } as unknown as LocalClient;
  return t;
}

export function fakeCloud(raw: Record<string, unknown> = {}) {
  const c = {
    raw: {
      mode: 3,
      tempIndoor: 21.5,
      hspActive: 20,
      cspActive: 24.4,
      hspHome: 20,
      cspHome: 24.4,
      hspAway: 16.7,
      cspAway: 29.4,
      geofencingAway: false,
      schedEnabled: false,
      schedOverride: 0,
      tempSPMin: 10,
      tempSPMax: 32,
      tempDeltaMin: 1.7,
      fanCirculate: 0,
      equipmentStatus: 5,
      units: 0,
      ...raw,
    } as Record<string, unknown>,
    writes: [] as Record<string, unknown>[],
    reads: 0,
    failRead: undefined as (() => Error | undefined) | undefined,
    failWrite: undefined as ((p: Record<string, unknown>) => Error | undefined) | undefined,
    /** Called for each reading, before it is answered; may return a promise to hold the answer back. */
    onRead: undefined as (() => void | Promise<void>) | undefined,
    onWrite: undefined as ((p: Record<string, unknown>) => void) | undefined,
    session: undefined as unknown as CloudSession,
  };
  c.session = {
    async data() {
      c.reads++;
      const answer = { ...c.raw };
      await c.onRead?.();
      const e = c.failRead?.();
      if (e) throw e;
      return answer;
    },
    async write(_: string, patch: Record<string, unknown>) {
      const e = c.failWrite?.(patch);
      if (e) throw e;
      c.writes.push({ ...patch });
      Object.assign(c.raw, patch);
      c.onWrite?.(patch);
    },
  } as unknown as CloudSession;
  return c;
}

export function device(
  t: TestContext,
  o: { local?: ReturnType<typeof fakeThermostat>; cloud?: ReturnType<typeof fakeCloud> } & Omit<
    Partial<DeviceOptions>,
    'local' | 'cloud'
  >,
): ThermostatDevice {
  const { local, cloud, ...rest } = o;
  const d = new ThermostatDevice({
    label: 'T',
    log: quiet,
    local: local?.client,
    cloud: cloud ? { session: cloud.session, deviceId: 'd', name: 'T' } : undefined,
    ...rest,
  } as DeviceOptions);
  t.after(() => d.stop());
  return d;
}

/** What is shown: mode, heat, cool. */
export const shown = (d: ThermostatDevice): [number, number, number] | undefined => {
  const c = d.snap.core;
  return c ? [c.mode, c.heatSetpoint, c.coolSetpoint] : undefined;
};
