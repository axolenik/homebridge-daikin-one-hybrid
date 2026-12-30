// Setup-screen backend. Runs inside Homebridge UI. Never logs the password.
import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';
import { ThermostatDiscovery } from '../dist/local/discovery.js';
import { LocalClient } from '../dist/local/localClient.js';
import { CloudSession, probeLogin } from '../dist/cloud/cloudClient.js';
import { DeviceStore, STORE_FILE, WATCH_FILE } from '../dist/pairing.js';
import { csvFor, historyFor } from '../dist/core/historyQuery.js';
import { localPagePort } from '../dist/web/localPage.js';
import { postReadings } from '../dist/core/historyPush.js';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const quiet = { info() {}, warn() {}, debug() {} };

class UiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.onRequest('/discover', () => this.discover());
    this.onRequest('/test-local', ({ host, port }) => this.testLocal(host, port));
    this.onRequest('/sign-in', ({ email, password }) => this.signIn(email, password));
    this.onRequest('/cloud-status', ({ email, password }) => this.cloudStatus(email, password));
    this.onRequest('/status', (p) => this.status(p));
    this.onRequest('/history', (p) => this.history(p));
    this.onRequest('/history-csv', (p) => this.historyCsv(p));
    this.onRequest('/page-check', (p) => this.pageCheck(p));
    this.onRequest('/push-test', (p) => this.pushTest(p));
    this.ready();
  }

  async discover() {
    const found = await ThermostatDiscovery.scan(3500);
    return Promise.all(found.map(async (t) => ({ ...t, ...(await this.testLocal(t.host, t.port)) })));
  }

  async testLocal(host, port = 80) {
    if (!host || typeof host !== 'string') throw new RequestError('Enter an address', {});
    const c = new LocalClient(host.trim(), Number(port) || 80, { timeoutMs: 3000 });
    const t0 = Date.now();
    try {
      const root = await c.getRoot();
      const info = await c.getInfo();
      return {
        ok: true,
        host: host.trim(),
        name: info.name,
        model: root.model,
        firmware: root.firmware,
        ms: Date.now() - t0,
        temp: info.spaceTemp,
        hum: info.spaceHum,
        mode: info.mode,
        state: info.state,
        units: info.tempUnits === 1 ? 'C' : 'F',
        heat: info.heatSetpoint,
        cool: info.coolSetpoint,
      };
    } catch (e) {
      return { ok: false, host: host.trim(), error: e.message };
    }
  }

  /** Fresh sign-in check for the setup flow (Daikin's server only). */
  async signIn(email, password) {
    if (!email || !password) throw new RequestError('Enter your Daikin email and password', {});
    const r = await probeLogin(String(email), String(password), this.homebridgeStoragePath);
    return { ok: r.ok, devices: r.devices, error: r.error };
  }

  /** What the plugin last saw on each thermostat: equipment, filter and service reminders, connection. */
  async status(p) {
    // Somebody is looking: the plugin (another process) then refreshes the cloud values sooner, within its limits.
    if (p?.watching) await writeFile(join(this.homebridgeStoragePath, WATCH_FILE), '').catch(() => {});
    const { status } = DeviceStore.read(join(this.homebridgeStoragePath, STORE_FILE));
    return Object.values(status);
  }

  async history(p) {
    return historyFor(this.homebridgeStoragePath, p);
  }

  async historyCsv(p) {
    const out = csvFor(this.homebridgeStoragePath, p);
    if (!out) throw new RequestError('Unknown thermostat', {});
    return out;
  }

  /** Is the local page answering on this port? Asks this computer only. */
  async pageCheck({ port } = {}) {
    try {
      const r = await fetch(`http://127.0.0.1:${localPagePort(port)}/ping`, {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      });
      return { ok: (await r.json()).app === 'homebridge-daikin-one-hybrid' };
    } catch {
      return { ok: false };
    }
  }

  /** "Send a test" for the user's own server: one message without readings, only when the button is pressed. */
  async pushTest({ url, key } = {}) {
    try {
      await postReadings({ url, key }, { test: true, readings: [] });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  /** Status for an already-saved account. Reuses the plugin's saved token, so it doesn't sign in again each time. */
  async cloudStatus(email, password) {
    if (!email || !password) return { ok: false, error: 'No account saved' };
    const s = new CloudSession({ email, password, storageDir: this.homebridgeStoragePath, log: quiet });
    try {
      const devices = await s.devices();
      return { ok: true, devices };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }
}

(() => new UiServer())();
