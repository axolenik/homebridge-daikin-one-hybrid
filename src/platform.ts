import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge';
import { readFileSync, statSync, unwatchFile, watchFile } from 'node:fs';
import { join } from 'node:path';
import { DeviceStore, WATCH_FILE } from './pairing.js';
import {
  ThermostatAccessory,
  Features,
  SeparablePart,
  dropStaleHumidity,
  HUMIDITY_ID_VERSION,
} from './accessory/thermostatAccessory.js';
import { OutdoorAccessory } from './accessory/outdoorAccessory.js';
import { CloudDevice, CloudSession } from './cloud/cloudClient.js';
import { ThermostatDevice } from './core/device.js';
import { FastReads } from './core/fastReads.js';
import { FoundThermostat, ThermostatDiscovery } from './local/discovery.js';
import { LocalClient } from './local/localClient.js';
import { HybridConfig, PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import { settingsFrom } from './core/autoClean.js';
import { HistoryLog, HistoryRow, historyDays, historyFile } from './core/history.js';
import { ConnLog } from './core/connLog.js';
import { HistoryPush, readableRow } from './core/historyPush.js';
import { DeviceSnapshot } from './core/types.js';
import { LocalPage } from './web/localPage.js';

interface Ctx {
  mac?: string;
  cloudId?: string;
  host?: string;
  model?: string;
  firmware?: string;
  name?: string;
  /** Daikin's cloud gave thermostat values for it at least once. */
  confirmed?: boolean;
}

type PageDevice = { device: ThermostatDevice; acc: ThermostatAccessory };

const STARTUP_WAIT_MS = 6000;
const CLOUD_LIST_RETRY_MS = 5 * 60_000;
/** Names compared loosely: case, spaces and punctuation don't matter ("Main Room" = "main-room"). */
export const norm = (s: string | undefined): string => (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Does one of the user's "ignore" entries name this thermostat (by name, IP address, MAC address or Daikin id)? */
export function isIgnored(
  ignore: string[] | undefined,
  t: { name?: string; host?: string; mac?: string; cloudId?: string },
): boolean {
  const mac = (s?: string) => (s ?? '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return (ignore ?? []).some((raw) => {
    const e = raw.trim();
    if (!e) return false;
    if (t.host && e.toLowerCase() === t.host.toLowerCase()) return true;
    if (t.cloudId && e === t.cloudId) return true;
    if (t.mac && mac(e).length === 12 && mac(e) === mac(t.mac)) return true;
    return !!t.name && norm(e) === norm(t.name);
  });
}

/** The cached thermostat accessory for these details: same uuid, same MAC, same cloud id, or the same address. */
export function findCachedThermostat(
  cached: PlatformAccessory[],
  ctx: Ctx,
  uuid: string,
): PlatformAccessory | undefined {
  const thermostats = cached.filter((a) => {
    const c = a.context as Ctx & { partOf?: string; kind?: string };
    return !c.partOf && c.kind !== 'outdoor';
  });
  const sure = thermostats.find((a) => {
    const c = a.context as Ctx;
    return a.UUID === uuid || (!!ctx.mac && c.mac === ctx.mac) || (!!ctx.cloudId && c.cloudId === ctx.cloudId);
  });
  if (sure || ctx.mac || !ctx.host) return sure;
  // Added by address, and nothing else is known now (no MAC; the cloud did not answer at start-up): only when
  // nothing matched for sure, the saved thermostat at that address is the same one, not a second thermostat.
  return thermostats.find((a) => (a.context as Ctx).host === ctx.host);
}

/** Every name a thermostat's separate tiles can be filed under, the current one first. */
export function partIds(ctx: Ctx, thermoUuid: string): string[] {
  return [ctx.mac, ctx.cloudId, thermoUuid].filter((v): v is string => !!v);
}

/** Names used in the log, matching the settings screen. */
const FEATURE_LABELS: Record<string, string> = {
  fan: 'Circulate Air',
  emergencyHeatSwitch: 'Emergency Heat',
  outdoorSensors: 'Outdoor temperature and humidity',
  airQuality: 'Air quality',
  filter: 'Air filter reminder',
  humidity: 'Humidity target',
  oneClean: 'One Clean',
  filterResetSwitch: 'Reset Filter switch',
  problemAlert: 'System Problem alert',
  awaySwitch: 'Away switch',
  scheduleSwitch: 'Schedule switch',
  resumeAfterAway: 'Return to the schedule after Away',
  stateSensors: 'Heating / Cooling / Fan Running sensors',
  separateTiles: 'Separate tiles',
  cloudNoResponse: 'Show No Response when the cloud is down',
};

/** The thermostat's values at this moment, in the form history keeps them. */
function readingOf(
  s: DeviceSnapshot,
  handler: ThermostatAccessory,
  lc: 0 | 1 | undefined,
  t = Date.now(),
  cc?: 0 | 1,
): HistoryRow {
  const x = s.extras;
  const eh = x.system?.health;
  const c = s.core;
  const ai = x.aqIndoor;
  const ao = x.aqOutdoor;
  return {
    t,
    it: c?.indoorTemp,
    ih: c?.indoorHum,
    ot: x.outdoorTemp,
    oh: x.outdoorHum,
    aq: ai?.level,
    pl: ai?.particlesLevel,
    pv: ai?.particles,
    vl: ai?.vocLevel,
    vv: ai?.voc,
    oa: ao?.aqi,
    op: ao?.pm25,
    fan: c?.fan,
    run: c?.running,
    md: c?.mode,
    hs: c?.heatSetpoint,
    cs: c?.coolSetpoint,
    oc: !s.extrasUpdatedAt ? undefined : x.oneCleanActive ? 1 : 0, // unknown until the cloud has answered
    ocBy: handler.oneCleanBy,
    ocAuto: !s.extrasUpdatedAt ? undefined : handler.oneCleanAuto ? 1 : 0,
    hd: x.system?.heatPumpHeatDemand,
    cd: x.system?.heatPumpCoolDemand,
    ut: x.system?.outdoorUnitTemp,
    qa: x.system?.quietActive === undefined ? undefined : x.system.quietActive ? 1 : 0,
    ht: x.humidity?.target,
    aw: x.away === undefined ? undefined : x.away ? 1 : 0,
    sc: x.schedule === undefined ? undefined : x.schedule === 'off' ? 0 : x.schedule === 'following' ? 1 : 2,
    fa: x.system?.activeFaults.map((f) => `${f.unit} ${f.level} ${f.code}`).join('; ') || undefined,
    af: x.system?.airflow,
    ar: x.system?.airflowRequested,
    cr: x.system?.compressorRps,
    os: x.system?.outdoorStatus,
    pw: x.system?.outdoorWatts,
    pi: x.system?.indoorWatts,
    lc,
    cc,
    ca: eh?.compressorAmps,
    fr: eh?.outdoorFanRpm,
    dt: eh?.dischargeTemp,
    ct: eh?.outdoorCoilTemp,
    ol: eh?.outdoorLiquidTemp,
    xs: eh?.outdoorSuctionTemp,
    xp: eh?.outdoorSuctionPsi,
    nl: eh?.indoorLiquidTemp,
    ns: eh?.indoorSuctionTemp,
    np: eh?.indoorPsi,
    sh: eh?.superheatF,
    ri: x.unshown?.inverterCurrent,
    rf: x.unshown?.outdoorFanCurrent,
    rt: x.unshown?.outdoorFanTarget,
    rd: x.unshown?.outdoorFanDemand,
    rq: x.unshown?.outdoorFrequency,
    rh: x.unshown?.indoorHeatDemand,
  };
}

export class DaikinOneHybridPlatform implements DynamicPlatformPlugin {
  private readonly cfg: HybridConfig;
  private readonly cached = new Map<string, PlatformAccessory>();
  private readonly devices = new Map<
    string,
    { device: ThermostatDevice; acc: ThermostatAccessory; outdoor?: OutdoorAccessory; parent: PlatformAccessory }
  >(); // key: UUID
  private discovery?: ThermostatDiscovery;
  private cloud?: CloudSession;
  private cloudDevices: CloudDevice[] = [];
  private ready = false;
  private readonly features: Features;
  private store?: DeviceStore;

  constructor(
    readonly log: Logging,
    config: PlatformConfig,
    readonly api: API,
  ) {
    this.cfg = config;
    this.features = featuresFrom(this.cfg);
    api.on('didFinishLaunching', () => {
      this.launch().catch((e) => this.log.error(`Start-up failed: ${(e as Error).message}`));
    });
    api.on('shutdown', () => {
      clearInterval(this.watchTimer);
      if (this.watcher) unwatchFile(this.api.user.configPath(), this.watcher);
      this.discovery?.stop();
      this.page?.stop();
      this.devices.forEach((d) => d.device.stop());
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.cached.set(accessory.UUID, accessory);
    dropStaleHumidity(this.api, accessory);
  }

  private dlog = {
    info: (m: string) => this.log.info(m),
    warn: (m: string) => this.log.warn(m),
    error: (m: string) => this.log.error(m),
    debug: (m: string) => (this.cfg.debug ? this.log.info(`[debug] ${m}`) : this.log.debug(m)),
  };

  private async launch(): Promise<void> {
    this.store = new DeviceStore(this.api.user.storagePath());
    this.store.clearPairing(); // tidy data left by early test builds
    const hasLogin = !!(this.cfg.email && this.cfg.password);
    if (hasLogin) {
      this.cloud = new CloudSession({
        email: this.cfg.email!,
        password: this.cfg.password!,
        storageDir: this.api.user.storagePath(),
        log: this.dlog,
      });
    } else {
      this.log.info('No Daikin login set: running local-only (outdoor, air quality and One Clean need the cloud).');
    }

    if (this.cfg.discovery !== false) {
      this.discovery = new ThermostatDiscovery();
      this.discovery.on('found', (t: FoundThermostat) => {
        if (!this.ready) return;
        try {
          this.onFound(t);
        } catch (e) {
          this.log.error(`Adding a found thermostat failed: ${(e as Error).message}`);
        }
      });
      let told = false;
      this.discovery.on('problem', (e: Error) => {
        if (told) return;
        told = true;
        this.log.warn(
          `Searching the network for thermostats is not working (${e.message}). ` +
            'Thermostats already known keep working; a new one can be added under "Manual thermostat addresses".',
        );
      });
      this.discovery.start();
    }

    const cloudList = this.loadCloudDevices();
    await Promise.all([cloudList, new Promise((r) => setTimeout(r, STARTUP_WAIT_MS))]);

    // Manual hosts: read /query/info to learn their names.
    const manual: FoundThermostat[] = [];
    for (const m of this.cfg.devices ?? []) {
      if (!m.host) continue;
      let name = m.cloudName ?? m.host;
      try {
        name = (await new LocalClient(m.host, m.port ?? 80).getInfo()).name || name;
      } catch (e) {
        this.log.warn(`Manual thermostat ${m.host}: ${(e as Error).message}`);
      }
      manual.push({ host: m.host, port: m.port ?? 80, name: m.cloudName ?? name });
    }

    this.ready = true;
    const found = [...manual, ...(this.discovery ? [...this.discovery.found.values()] : [])];
    for (const t of found) this.onFound(t);
    for (const c of this.cloudDevices) this.ensureCloudDevice(c);
    this.restoreUnmatched();
    this.warnUnpaired();

    if (this.devices.size === 0) {
      this.log.warn(
        'No Daikin ONE thermostat found yet. Make sure the Local API is ON on the thermostat ' +
          '(update its software, then Settings → Wi-Fi → Local API → On) or enter your Daikin login. Discovery keeps listening.',
      );
    }
    if (this.cloud && this.cloudDevices.length === 0) {
      setTimeout(
        () => void this.retryCloudList().catch((e: Error) => this.log.error(`Daikin cloud retry failed: ${e.message}`)),
        CLOUD_LIST_RETRY_MS,
      );
    }
    this.startPage();
    this.watchViewers();
    this.watchSettings();
  }

  /**
   * Feature switches apply right away: when the settings screen saves config.json we add or remove
   * tiles without restarting. (Login, pairing mode and addresses still need a restart.)
   */
  private watchSettings(): void {
    const file = this.api.user.configPath();
    this.watcher = () => {
      try {
        const all = JSON.parse(readFileSync(file, 'utf8')) as { platforms?: HybridConfig[] };
        const mine = (all.platforms ?? []).filter((p) => p.platform === PLATFORM_NAME);
        const cfg = mine.find((p) => p.name === this.cfg.name) ?? (mine.length === 1 ? mine[0] : undefined);
        if (!cfg) return;
        if (cfg.autoGapF !== this.cfg.autoGapF) {
          this.cfg.autoGapF = cfg.autoGapF;
          this.gapApplied.clear();
          this.devices.forEach((d) => this.applyGap(d.device));
        }
        if (JSON.stringify(cfg.oneCleanAuto ?? {}) !== JSON.stringify(this.cfg.oneCleanAuto ?? {})) {
          this.cfg.oneCleanAuto = cfg.oneCleanAuto;
          this.devices.forEach((d) => d.acc.setAutoSettings(settingsFrom(cfg.oneCleanAuto)));
          this.log.info('One Clean Auto settings applied without restart.');
        }
        if (historyDays(cfg.historyDays) !== historyDays(this.cfg.historyDays)) {
          this.cfg.historyDays = cfg.historyDays;
          this.histories.forEach((h) => (h.log.days = historyDays(cfg.historyDays)));
          this.log.info(`History is now kept for ${historyDays(cfg.historyDays)} days.`);
        }
        if (JSON.stringify(cfg.historyPush ?? {}) !== JSON.stringify(this.cfg.historyPush ?? {})) {
          this.cfg.historyPush = cfg.historyPush;
          this.histories.forEach((h) => h.push.update(cfg.historyPush));
          this.log.info(`History: sending to your own server is ${cfg.historyPush?.enabled ? 'on' : 'off'}.`);
        }
        this.cfg.localPage = cfg.localPage;
        this.page?.update(cfg.localPage);
        const next = featuresFrom(cfg);
        const changed = (Object.keys(next) as (keyof Features)[]).filter((k) => next[k] !== this.features[k]);
        if (changed.length === 0) return;
        Object.assign(this.features, next);
        this.devices.forEach((d) => {
          d.acc.refresh();
          d.outdoor?.refresh();
          this.syncOutdoor(d);
        });
        this.log.info(
          `Settings applied without restart: ${changed.map((k) => `${FEATURE_LABELS[k] ?? k} ${next[k] ? 'on' : 'off'}`).join(', ')}`,
        );
      } catch (e) {
        this.log.debug(`settings watch: ${(e as Error).message}`);
      }
    };
    watchFile(file, { interval: 2000 }, this.watcher);
  }
  private watcher?: () => void;

  /** One allowance for the account. */
  private readonly fastReads = new FastReads();
  private watchTimer?: NodeJS.Timeout;
  private readonly watched = (): void => this.devices.forEach((d) => d.device.watch());

  /** The settings screen runs in another process: while somebody looks at it, it touches a small file. */
  private watchViewers(): void {
    if (!this.cloud) return;
    const file = join(this.api.user.storagePath(), WATCH_FILE);
    let last = Date.now();
    this.watchTimer = setInterval(() => {
      const at = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
      if (at <= last) return;
      last = at;
      this.watched();
    }, 5000);
  }
  private readonly histories = new Map<string, { log: HistoryLog; push: HistoryPush }>();

  private page?: LocalPage;

  /** The optional local page. It gets copies of what the plugin knows, never the thermostat itself. */
  private startPage(): void {
    this.page = new LocalPage(
      {
        storageDir: this.api.user.storagePath(),
        config: () => ({
          historyDays: historyDays(this.cfg.historyDays),
          email: this.cloud ? 'signed in' : undefined, // the page only asks whether there is an account
          historyPush: { enabled: !!this.cfg.historyPush?.enabled },
          features: {},
        }),
        watching: this.watched,
        status: () =>
          this.nowEach((uuid, name, d, reading) => {
            const x = d.device.snap.extras;
            return {
              uuid,
              name,
              now: reading,
              model: x.model,
              firmware: x.firmware,
              local: d.device.snap.localOk,
              hasLocal: d.device.hasLocal,
              cloud: d.device.snap.cloudOk,
              localDownSince: this.downSince.get(`${uuid}:local`),
              cloudDownSince: this.downSince.get(`${uuid}:cloud`),
              gapF: d.device.snap.core ? Math.round((d.device.snap.core.deadband * 9) / 5) : undefined,
              filter: x.filter,
              service: x.service,
              equipment: { outdoorModel: x.equipment?.outdoorModel, indoorModel: x.equipment?.indoorModel },
              running: d.device.snap.core?.running,
              system: x.system,
              airflowPct: this.airflowPct(uuid, d),
              problem: d.acc.problemSummary,
              updatedAt: reading.t,
            };
          }),
        now: () =>
          this.nowEach((uuid, name, d, reading) => {
            const s = d.device.snap;
            return {
              id: uuid,
              thermostat: name,
              ...readableRow(reading),
              outdoorAndAirTime: s.extrasUpdatedAt ? new Date(s.extrasUpdatedAt).toISOString() : undefined,
              connection: { local: s.localOk, cloud: s.cloudOk },
              filter: s.extras.filter,
              service: s.extras.service,
            };
          }),
      },
      this.dlog,
    );
    this.page.update(this.cfg.localPage);
  }

  private airflowPct(uuid: string, d: PageDevice): number | undefined {
    const at = d.device.snap.extrasUpdatedAt;
    return at ? this.histories.get(uuid)?.log.airflowPctAt(readingOf(d.device.snap, d.acc, undefined, at)) : undefined;
  }

  /** `time` is when the thermostat last answered, so old values never look current. */
  private nowEach<T>(fn: (uuid: string, name: string, d: PageDevice, r: HistoryRow) => T): T[] {
    return [...this.devices].flatMap(([uuid, d]) => {
      const s = d.device.snap;
      const at = Math.max(s.coreUpdatedAt ?? 0, s.extrasUpdatedAt ?? 0);
      if (!at) return [];
      const lc = d.device.hasLocal ? (s.localOk ? 1 : 0) : undefined;
      return [fn(uuid, d.parent.displayName, d, readingOf(s, d.acc, lc, at))];
    });
  }

  /** Apply the "Minimum Auto gap" setting once the thermostat's current gap is known (Local API, else cloud). */
  private gapApplied = new Set<ThermostatDevice>();
  private applyGap(device: ThermostatDevice): void {
    const f = this.cfg.autoGapF;
    const core = device.snap.core;
    if (!f || !core || !(device.snap.localOk || device.snap.cloudOk) || this.gapApplied.has(device)) return;
    const want = GAP_C[f];
    if (!want) return;
    this.gapApplied.add(device);
    if (Math.abs(core.deadband - want) < 0.05) return;
    device
      .setDeadband(want)
      .catch((e) => this.log.warn(`${device.label}: could not set the Auto gap: ${(e as Error).message}`));
  }

  private downSince = new Map<string, number>();
  private since(uuid: string, side: string, ok: boolean): number | undefined {
    const k = `${uuid}:${side}`;
    if (ok) {
      this.downSince.delete(k);
      return undefined;
    }
    if (!this.downSince.has(k)) this.downSince.set(k, Date.now());
    return this.downSince.get(k);
  }

  /** Keep the settings screen's System panel up to date (only writes when something changed). */
  private statusKeys = new Map<string, string>();
  private saveStatus(uuid: string, label: string, device: ThermostatDevice, ctx: Ctx): void {
    const s = device.snap;
    const x = s.extras;
    const acc = this.devices.get(uuid)?.acc;
    const status = {
      name: label,
      now: acc && { ...readingOf(s, acc, undefined), t: undefined }, // for the top bar; without the time, so only changes are written
      model: x.model ?? ctx.model,
      firmware: x.firmware ?? ctx.firmware,
      serial: x.serial,
      host: ctx.host,
      local: s.localOk,
      cloud: s.cloudOk,
      route: s.coreSource,
      localDownSince: this.since(uuid, 'local', s.localOk || !device.hasLocal),
      cloudDownSince: this.since(uuid, 'cloud', s.cloudOk || !device.hasCloud),
      gapF: s.core ? Math.round((s.core.deadband * 9) / 5) : undefined,
      filter: x.filter,
      service: x.service,
      equipment: x.equipment,
      running: s.core?.running,
      system: x.system,
      airflowPct: acc && this.airflowPct(uuid, { device, acc }),
      problem: acc?.problemSummary,
    };
    const key = JSON.stringify(status);
    if (this.statusKeys.get(uuid) === key) return;
    this.statusKeys.set(uuid, key);
    try {
      this.store?.saveStatus(uuid, { ...status, updatedAt: Date.now() });
    } catch (e) {
      this.dlog.debug(`could not save status: ${(e as Error).message}`);
    }
  }

  private async loadCloudDevices(): Promise<void> {
    if (!this.cloud) return;
    try {
      this.cloudDevices = await this.cloud.devices();
      this.log.info(`Daikin cloud: ${this.cloudDevices.length} thermostat(s) on the account.`);
    } catch (e) {
      this.log.warn(`Daikin cloud: ${(e as Error).message}`);
    }
  }

  private async retryCloudList(): Promise<void> {
    await this.loadCloudDevices();
    if (this.cloudDevices.length === 0) {
      const wait = Math.max(CLOUD_LIST_RETRY_MS, (this.cloud?.loginBlockedUntil ?? 0) - Date.now() + 1000);
      setTimeout(
        () => void this.retryCloudList().catch((e: Error) => this.log.error(`Daikin cloud retry failed: ${e.message}`)),
        wait,
      );
      return;
    }
    for (const c of this.cloudDevices) this.ensureCloudDevice(c);
  }

  /** A thermostat answered on the LAN (startup, re-announcement or IP change). */
  private onFound(t: FoundThermostat): void {
    if (this.ignored(t)) return;
    // Already known by MAC or host → maybe a new IP.
    for (const [uuid, d] of this.devices) {
      const ctx = d.acc.accessory.context as Ctx;
      if ((t.mac && ctx.mac === t.mac) || (!ctx.mac && ctx.host === t.host)) {
        if (ctx.host !== t.host || (t.mac && !ctx.mac)) {
          ctx.host = t.host;
          ctx.mac ??= t.mac;
          this.persist(d.acc.accessory);
        }
        d.device.attachLocal(new LocalClient(t.host, t.port));
        void uuid;
        return;
      }
    }
    // Match a cloud-only device by name (or the only one on each side).
    const cloudOnly = [...this.devices.values()].filter((d) => !d.device.hasLocal && d.device.hasCloud);
    const byName = cloudOnly.find((d) => norm((d.acc.accessory.context as Ctx).name) === norm(t.name));
    const match = byName ?? (cloudOnly.length === 1 && this.discoveredCount() === 1 ? cloudOnly[0] : undefined);
    if (match) {
      const ctx = match.acc.accessory.context as Ctx;
      Object.assign(ctx, {
        mac: t.mac,
        host: t.host,
        model: ctx.model ?? t.model,
        firmware: t.firmware ?? ctx.firmware,
      });
      this.persist(match.acc.accessory);
      match.device.attachLocal(new LocalClient(t.host, t.port));
      return;
    }
    // New thermostat: pair with an unclaimed cloud device of the same name (or the only one) if any.
    const claimed = new Set(
      [...this.devices.values()].map((d) => (d.acc.accessory.context as Ctx).cloudId).filter(Boolean),
    );
    const free = this.cloudDevices.filter((c) => !claimed.has(c.id));
    const cloud =
      free.find((c) => norm(c.name) === norm(t.name)) ??
      (free.length === 1 && this.discoveredCount() === 1 ? free[0] : undefined);
    this.create(
      { mac: t.mac, host: t.host, model: t.model, firmware: t.firmware, name: t.name, cloudId: cloud?.id },
      t,
      cloud,
    );
  }

  private discoveredCount(): number {
    const n = this.discovery ? this.discovery.found.size : 0;
    return n + (this.cfg.devices?.length ?? 0);
  }

  private ensureCloudDevice(c: CloudDevice): void {
    if (this.ignored({ name: c.name, cloudId: c.id })) return;
    for (const d of this.devices.values()) {
      const ctx = d.acc.accessory.context as Ctx;
      if (ctx.cloudId === c.id) {
        this.attachCloud(d.device, c);
        return;
      }
    }
    // Local device with the same name and no cloud yet?
    const local =
      [...this.devices.values()].find(
        (d) => !d.device.hasCloud && norm((d.acc.accessory.context as Ctx).name) === norm(c.name),
      ) ??
      (() => {
        const noCloud = [...this.devices.values()].filter((d) => !d.device.hasCloud);
        return this.cloudDevices.length === 1 && noCloud.length === 1 ? noCloud[0] : undefined;
      })();
    if (local) {
      (local.acc.accessory.context as Ctx).cloudId = c.id;
      this.persist(local.acc.accessory);
      this.attachCloud(local.device, c);
      return;
    }
    this.create({ cloudId: c.id, name: c.name, model: c.model, firmware: c.firmware }, undefined, c);
  }

  private attachCloud(device: ThermostatDevice, c: CloudDevice): void {
    if (this.cloud) device.attachCloud({ session: this.cloud, deviceId: c.id, name: c.name });
  }

  /** Cached accessories that nothing matched yet: keep them (no churn), wire up what we can, and say so. */
  private readonly ignoreLogged = new Set<string>();
  private ignored(t: { name?: string; host?: string; mac?: string; cloudId?: string }): boolean {
    if (!isIgnored(this.cfg.ignore, t)) return false;
    const key = t.mac ?? t.cloudId ?? t.host ?? t.name ?? '';
    if (!this.ignoreLogged.has(key)) {
      this.ignoreLogged.add(key);
      this.log.info(`Ignoring "${t.name ?? t.host}" (listed under "Thermostats to ignore").`);
    }
    return true;
  }

  /** Take a thermostat out of Apple Home, with its separate tiles and its Outdoor accessory. */
  private removeThermostat(acc: PlatformAccessory, ignored = true): void {
    const outdoorUuid = this.api.hap.uuid.generate(`daikin-one-hybrid:outdoor:${acc.UUID}`);
    const gone = [...this.cached.values()].filter(
      (a) => a.UUID === acc.UUID || a.UUID === outdoorUuid || (a.context as { partOf?: string }).partOf === acc.UUID,
    );
    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, gone);
    for (const a of gone) this.cached.delete(a.UUID);
    if (ignored) this.log.info(`"${acc.displayName}" removed from Apple Home (listed under "Thermostats to ignore").`);
  }

  /** Several thermostats on each side that could not be paired by name: say how to pair them. */
  private warnUnpaired(): void {
    const all = [...this.devices.values()];
    const localOnly = all.filter((d) => d.device.hasLocal && !d.device.hasCloud).map((d) => d.parent.displayName);
    const cloudOnly = all.filter((d) => !d.device.hasLocal && d.device.hasCloud).map((d) => d.parent.displayName);
    if (localOnly.length === 0 || cloudOnly.length === 0) return;
    this.log.warn(
      `Could not pair by name: on the network ${localOnly.map((n) => `"${n}"`).join(', ')}; in the Daikin account ` +
        `${cloudOnly.map((n) => `"${n}"`).join(', ')}. If these are the same thermostats, add each one under ` +
        '"Manual thermostat addresses" with its IP address and its name in the Daikin app, or rename it to match.',
    );
  }

  private restoreUnmatched(): void {
    for (const acc of this.cached.values()) {
      if (this.devices.has(acc.UUID)) continue;
      if ((acc.context as { kind?: string }).kind === 'outdoor') continue; // created with its thermostat
      if ((acc.context as { partOf?: string }).partOf) continue; // a separate tile, managed by its thermostat
      const ctx = acc.context as Ctx;
      if (this.ignored(ctx)) {
        this.removeThermostat(acc);
        continue;
      }
      const cloud = this.cloudDevices.find((c) => c.id === ctx.cloudId);
      if (ctx.host || cloud) {
        this.create(ctx, ctx.host ? { host: ctx.host, port: 80, name: ctx.name ?? ctx.host } : undefined, cloud, acc);
      } else {
        this.log.warn(
          `"${acc.displayName}" is not reachable yet (local or cloud). Keeping it; it will reconnect when found.`,
        );
      }
    }
  }

  private create(
    ctx: Ctx,
    local: FoundThermostat | undefined,
    cloud: CloudDevice | undefined,
    existing?: PlatformAccessory,
  ): void {
    // Stable identity: reuse any cached accessory with the same MAC or cloud id.
    // A thermostat added by address has no MAC or cloud id: its cached accessory is the one with the same
    // uuid (made from the address), which must be reused, never registered a second time.
    const newUuid = this.api.hap.uuid.generate(`daikin-one-hybrid:${ctx.mac ?? ctx.cloudId ?? ctx.host}`);
    let acc = existing ?? findCachedThermostat([...this.cached.values()], ctx, newUuid);
    const isNew = !acc;
    if (!acc)
      acc = new this.api.platformAccessory(ctx.name ?? 'Thermostat', newUuid, this.api.hap.Categories.THERMOSTAT);
    if (this.devices.has(acc.UUID)) return;
    acc.context = {
      ...(acc.context as Ctx),
      ...stripUndef(ctx),
      ...(isNew ? { humidityIdVersion: HUMIDITY_ID_VERSION } : {}),
    };
    const label = acc.displayName;
    const device = new ThermostatDevice({
      label,
      local: local ? new LocalClient(local.host, local.port) : undefined,
      cloud: cloud && this.cloud ? { session: this.cloud, deviceId: cloud.id, name: cloud.name } : undefined,
      localPollMs: (this.cfg.localPollSeconds ?? 10) * 1000,
      log: this.dlog,
      fastReads: this.fastReads,
      onLocalLost: () => this.discovery?.refresh(),
      knownThermostat: !!(acc.context as Ctx).confirmed,
    });
    const uuid = acc.UUID;
    const handler = new ThermostatAccessory(this.api, acc, device, this.features, this.log, {
      state: this.store?.autoState(uuid),
      save: (s) => this.store?.saveAutoState(uuid, s),
      settings: settingsFrom(this.cfg.oneCleanAuto),
      faultSeen: () => this.store?.faultSeen(uuid),
      saveFaultSeen: (at) => this.store?.saveFaultSeen(uuid, at),
      partHost: (part, name, mode) => this.partHost(acc, part, name, mode),
      cloudExpected: () => !!this.cloud,
    });
    const history = new HistoryLog(
      historyFile(this.api.user.storagePath(), uuid),
      (m) => this.dlog.debug(m),
      historyDays(this.cfg.historyDays),
    );
    const push = new HistoryPush(label, this.cfg.historyPush, this.dlog);
    this.histories.set(uuid, { log: history, push });
    const conn = new ConnLog();
    const accRef = acc;
    device.once('unsupported', () => {
      if (device.hasLocal) return;
      this.log.warn(
        `"${accRef.displayName}" on the Daikin account is not a Daikin ONE thermostat (for example a mini-split): skipped.`,
      );
      device.stop();
      this.devices.delete(accRef.UUID);
      this.removeThermostat(accRef, false);
    });
    device.on('update', (s: typeof device.snap) => {
      const known = accRef.context as Ctx;
      if (!known.confirmed && s.cloudOk) {
        known.confirmed = true;
        this.persist(accRef);
      }
      // One history row per cloud reading (about every 3 minutes), with the local values of that moment. While the
      // cloud does not answer: a row with the thermostat's own values, or one that only says both connections are lost.
      const now = Date.now();
      const plan = conn.next(s, now);
      if (plan) {
        const row: HistoryRow =
          plan.kind === 'full'
            ? readingOf(s, handler, plan.lc, now, plan.cc)
            : plan.kind === 'local'
              ? readingOf({ ...s, extras: {}, extrasUpdatedAt: undefined }, handler, plan.lc, now, plan.cc)
              : { t: now, lc: plan.lc, cc: plan.cc };
        if (history.add(row)) {
          conn.saved(plan, s, now);
          void push.add(row);
        }
      }
      this.saveStatus(accRef.UUID, accRef.displayName, device, accRef.context);
      this.applyGap(device);
    });
    const entry = { device, acc: handler, parent: acc } as {
      device: ThermostatDevice;
      acc: ThermostatAccessory;
      outdoor?: OutdoorAccessory;
      parent: PlatformAccessory;
    };
    this.devices.set(acc.UUID, entry);
    this.cached.set(acc.UUID, acc);
    if (isNew) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
    } else {
      this.api.updatePlatformAccessories([acc]);
    }
    this.syncOutdoor(entry);
    const routes = [local ? `local ${local.host}` : null, cloud ? 'cloud' : null].filter(Boolean).join(' + ');
    this.log.info(`${label}: ${isNew ? 'added' : 'restored'} (${routes || 'waiting for connection'})`);
    device.start();
  }

  /**
   * Circulate Air, One Clean and Emergency Heat in their own accessory (Features.separateTiles), created when first
   * needed and removed again when the option is off or the part is not wanted.
   */
  private partHost(
    thermo: PlatformAccessory,
    part: SeparablePart,
    name: string,
    mode: 'get' | 'drop' | 'peek',
  ): PlatformAccessory | undefined {
    // The tile made earlier is found under any name the thermostat had then (before its MAC or cloud id was
    // known), so learning more about a thermostat never makes a second copy of its tiles.
    const uuids = partIds(thermo.context, thermo.UUID).map((id) =>
      this.api.hap.uuid.generate(`daikin-one-hybrid:${id}:${part}`),
    );
    const uuid = uuids.find((u) => this.cached.has(u)) ?? uuids[0];
    const cached = this.cached.get(uuid);
    if (mode === 'peek') return this.features.separateTiles ? cached : undefined;
    if (!this.features.separateTiles || mode === 'drop') {
      if (cached) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [cached]);
        this.cached.delete(uuid);
        this.log.info(`${thermo.displayName}: ${cached.displayName} moved back into the thermostat.`);
      }
      return undefined;
    }
    if (cached) return cached;
    const category =
      part === 'fan'
        ? this.api.hap.Categories.FAN
        : part === 'oneclean-ap'
          ? this.api.hap.Categories.AIR_PURIFIER
          : this.api.hap.Categories.SWITCH;
    const acc = new this.api.platformAccessory(name, uuid, category);
    acc.context = { partOf: thermo.UUID };
    acc
      .getService(this.api.hap.Service.AccessoryInformation)!
      .setCharacteristic(this.api.hap.Characteristic.Manufacturer, 'Daikin')
      .setCharacteristic(this.api.hap.Characteristic.Model, `${name} (${thermo.displayName})`);
    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
    this.cached.set(uuid, acc);
    this.log.info(`${thermo.displayName}: ${name} added as its own accessory.`);
    return acc;
  }

  /**
   * Outdoor readings (Daikin cloud) as their own accessory, so they can go in another room. Only with a Daikin
   * login and when outdoor or air-quality readings are switched on.
   */
  /** Add or remove the Outdoor accessory so it matches the login and the feature switches. */
  private syncOutdoor(d: { device: ThermostatDevice; outdoor?: OutdoorAccessory; parent: PlatformAccessory }): void {
    const want = !!this.cloud && (this.features.outdoorSensors || this.features.airQuality);
    const uuid = this.api.hap.uuid.generate(`daikin-one-hybrid:outdoor:${d.parent.UUID}`);
    if (!want) {
      d.outdoor?.dispose();
      d.outdoor = undefined;
      const cached = this.cached.get(uuid);
      if (cached) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [cached]);
        this.cached.delete(uuid);
        this.log.info(`${d.parent.displayName}: Outdoor accessory removed (outdoor and air quality are off).`);
      }
      return;
    }
    if (d.outdoor) return;
    d.outdoor = this.createOutdoor(d.parent, d.device);
    if (!d.outdoor) return;
    if (!this.cached.has(uuid)) this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [d.outdoor.accessory]);
    else this.api.updatePlatformAccessories([d.outdoor.accessory]);
    this.cached.set(uuid, d.outdoor.accessory);
  }

  private createOutdoor(parent: PlatformAccessory, device: ThermostatDevice): OutdoorAccessory | undefined {
    if (!this.cloud || !(this.features.outdoorSensors || this.features.airQuality)) return undefined;
    const uuid = this.api.hap.uuid.generate(`daikin-one-hybrid:outdoor:${parent.UUID}`);
    const acc =
      this.cached.get(uuid) ??
      new this.api.platformAccessory(
        this.devices.size > 1 || this.cloudDevices.length > 1 ? `${parent.displayName} Outdoor` : 'Outdoor',
        uuid,
        this.api.hap.Categories.SENSOR,
      );
    acc.context = { kind: 'outdoor', parent: parent.UUID };
    return new OutdoorAccessory(this.api, acc, device, this.features);
  }

  /** Save what we know about a thermostat (address, cloud id…) so it survives restarts. */
  private persist(acc: PlatformAccessory): void {
    this.api.updatePlatformAccessories([acc]);
  }
}

const stripUndef = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Feature switches from the settings screen, with their defaults. */
export function featuresFrom(cfg: HybridConfig): Features {
  const f = cfg.features ?? {};
  return {
    fan: f.fan ?? true,
    emergencyHeatSwitch: f.emergencyHeatSwitch ?? true,
    outdoorSensors: f.outdoorSensors ?? true,
    airQuality: f.airQuality ?? true,
    filter: f.filter ?? true,
    humidity: f.humidity ?? true,
    oneClean: f.oneClean ?? true,
    cloudNoResponse: f.cloudNoResponse ?? false,
    problemAlert: f.problemAlert ?? true,
    filterResetSwitch: f.filterResetSwitch ?? false,
    awaySwitch: f.awaySwitch ?? false,
    scheduleSwitch: f.scheduleSwitch ?? false,
    resumeAfterAway: f.resumeAfterAway ?? false,
    stateSensors: f.stateSensors ?? false,
    separateTiles: f.separateTiles ?? false,
  };
}

/** Minimum Auto gap choices (°F) and the °C values Daikin uses for them. */
const GAP_C: Record<number, number> = { 3: 1.7, 4: 2.2, 5: 2.8 };
