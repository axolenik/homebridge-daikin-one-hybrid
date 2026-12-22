// Setup-screen backend. Runs inside Homebridge UI. Never logs the password.
import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';
import { ThermostatDiscovery } from '../dist/local/discovery.js';
import { LocalClient } from '../dist/local/localClient.js';
import { CloudSession, probeLogin } from '../dist/cloud/cloudClient.js';
import { DeviceStore, STORE_FILE } from '../dist/pairing.js';
import { historyFile, readHistory, summarise } from '../dist/core/history.js';
import { join } from 'node:path';

const quiet = { info() {}, warn() {}, debug() {} };

class UiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.onRequest('/discover', () => this.discover());
    this.onRequest('/test-local', ({ host, port }) => this.testLocal(host, port));
    this.onRequest('/sign-in', ({ email, password }) => this.signIn(email, password));
    this.onRequest('/cloud-status', ({ email, password }) => this.cloudStatus(email, password));
    this.onRequest('/status', () => this.status());
    this.onRequest('/history', ({ days }) => this.history(days));
    this.onRequest('/history-csv', ({ uuid, days }) => this.historyCsv(uuid, days));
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
        ok: true, host: host.trim(), name: info.name, model: root.model, firmware: root.firmware, ms: Date.now() - t0,
        temp: info.spaceTemp, hum: info.spaceHum, mode: info.mode, state: info.state, units: info.tempUnits === 1 ? 'C' : 'F',
        heat: info.heatSetpoint, cool: info.coolSetpoint,
      };
    } catch (e) {
      return { ok: false, host: host.trim(), error: e.message };
    }
  }

  /** Fresh sign-in check for the setup flow (tries both Daikin servers). */
  async signIn(email, password) {
    if (!email || !password) throw new RequestError('Enter your Daikin email and password', {});
    const r = await probeLogin(String(email), String(password));
    return { ok: !!r.host, server: r.host, devices: r.devices, error: r.host ? undefined : r.error };
  }

  /** What the plugin last saw on each thermostat: equipment, filter and service reminders, connection. */
  async status() {
    const { status } = DeviceStore.read(join(this.homebridgeStoragePath, STORE_FILE));
    return Object.values(status);
  }

  /** Recorded history per thermostat, thinned to about 600 points per chart. */
  async history(days = 1) {
    const d = Math.max(1, Math.min(90, Number(days) || 1));
    const { status } = DeviceStore.read(join(this.homebridgeStoragePath, STORE_FILE));
    const to = Date.now(), from = to - d * 86400000;
    return Object.entries(status).map(([uuid, s]) => {
      const rows = readHistory(historyFile(this.homebridgeStoragePath, uuid), from, to);
      const step = Math.max(1, Math.ceil(rows.length / 600));
      return { uuid, name: s.name, days: d, summary: summarise(rows), rows: rows.filter((_, i) => i % step === 0) };
    });
  }

  /** Recorded readings as CSV, all rows, temperatures in °F and °C. Values exactly as recorded. */
  async historyCsv(uuid, days = 1) {
    const d = Math.max(1, Math.min(90, Number(days) || 1));
    const { status } = DeviceStore.read(join(this.homebridgeStoragePath, STORE_FILE));
    if (!status[uuid]) throw new RequestError('Unknown thermostat', {});
    const to = Date.now(), rows = readHistory(historyFile(this.homebridgeStoragePath, uuid), to - d * 86400000, to);
    const f = (c) => (typeof c === 'number' ? Math.round((c * 9 / 5 + 32) * 10) / 10 : '');
    const v = (x) => (x === undefined || x === null ? '' : x);
    const cols = ['time', 'indoor_f', 'indoor_c', 'indoor_humidity', 'outdoor_f', 'outdoor_c', 'outdoor_humidity', 'outdoor_unit_sensor_f',
      'system_state', 'heat_pump_heat_demand_pct', 'heat_pump_cool_demand_pct', 'quiet_mode', 'circulate_air',
      'indoor_air_level', 'particles_level', 'chemicals_level', 'outdoor_aqi', 'outdoor_pm25', 'one_clean', 'one_clean_by', 'one_clean_auto'];
    const STATE = { 1: 'cooling', 2: 'dehumidifying', 3: 'heating', 4: 'fan', 5: 'idle', 6: 'waiting to cool', 7: 'waiting to heat', 8: 'backup heat' };
    const lines = rows.map((r) => [new Date(r.t).toISOString(), f(r.it), v(r.it), v(r.ih), f(r.ot), v(r.ot), v(r.oh), f(r.ut),
      v(STATE[r.run] ?? r.run), v(r.hd), v(r.cd), v(r.qa), v(r.fan), v(r.aq), v(r.pl), v(r.vl), v(r.oa), v(r.op), v(r.oc), v(r.ocBy), v(r.ocAuto)].join(','));
    const name = String(status[uuid].name || 'thermostat').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    return { filename: `daikin-${name}-${d}d-${new Date().toISOString().slice(0, 10)}.csv`, csv: [cols.join(','), ...lines].join('\n') + '\n' };
  }

  /** Status for an already-saved account. Reuses the plugin's saved token, so it doesn't sign in again each time. */
  async cloudStatus(email, password) {
    if (!email || !password) return { ok: false, error: 'No account saved' };
    const s = new CloudSession({ email, password, storageDir: this.homebridgeStoragePath, log: quiet });
    try {
      const devices = await s.devices();
      return { ok: true, server: s.activeHost, devices };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }
}

(() => new UiServer())();
