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
import { resend } from './accessory/resend.js';
import { OutdoorAccessory, hasOutdoorValue } from './accessory/outdoorAccessory.js';
import { CloudDevice, CloudSession, removeOldTokenFiles } from './cloud/cloudClient.js';
import { ThermostatDevice } from './core/device.js';
import { FastReads } from './core/fastReads.js';
import { FoundThermostat, ThermostatDiscovery, isHomeAddress } from './local/discovery.js';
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
  /** Whether the schedule was on before Away (needed to switch it on again after a restart during Away). */
  scheduleBeforeAway?: boolean;
}

type PageDevice = { device: ThermostatDevice; acc: ThermostatAccessory };

/** How long the start waits for the network search (Daikin's list is waited for until it answers or times out). (A test shortens it.) */
export const timing = { startupWaitMs: 6000 };
const CLOUD_LIST_RETRY_MS = 5 * 60_000;
/** After a start without Daikin's list (no internet yet after a power cut), the first new tries come sooner. */
const CLOUD_LIST_FIRST_RETRIES_MS = [30_000, 60_000, 120_000];

/**
 * How long to wait before asking Daikin for the list of thermostats again: 30 s, 1 min and 2 min after a failed
 * start, then every 5 minutes. Never before the end of a pause that a refused sign-in has set.
 */
export function cloudListRetryMs(attempt: number, loginBlockedUntil: number, now = Date.now()): number {
  return Math.max(CLOUD_LIST_FIRST_RETRIES_MS[attempt] ?? CLOUD_LIST_RETRY_MS, loginBlockedUntil - now + 1000);
}

/**
 * Saved accessories whose thermostat cannot be set up yet have no handlers of ours: Homebridge would answer for
 * them with the values it saved, and take a command that is sent nowhere. While `waiting()` says so, every value
 * of theirs answers "No Response" instead, for reading and for writing. Once the thermostat is set up, its own
 * handlers take over; a value it does not handle is read and written as Homebridge does by default.
 */
export function holdNoResponse(api: API, accessories: PlatformAccessory[], waiting: () => boolean): void {
  const { Characteristic: C, Service: S, Perms } = api.hap;
  const fail = (): never => {
    throw new api.hap.HapStatusError(api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  };
  for (const acc of accessories) {
    for (const s of acc.services) {
      if (s.UUID === S.AccessoryInformation.UUID) continue;
      for (const ch of s.characteristics) {
        if (ch.UUID === C.Name.UUID || ch.UUID === C.ConfiguredName.UUID) continue;
        // A read refused here is noted: its value is announced once it can be read (see Resend).
        if (ch.props.perms.includes(Perms.PAIRED_READ))
          ch.onGet(resend.guard(ch, () => (waiting() ? fail() : ch.value)));
        if (ch.props.perms.includes(Perms.PAIRED_WRITE))
          ch.onSet(() => {
            if (waiting()) fail();
          });
      }
    }
  }
}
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
  if (sure || !ctx.host) return sure;
  // Added by address, and nothing else is known now (no MAC; the cloud did not answer at start-up): only when
  // nothing matched for sure, the saved thermostat at that address is the same one, not a second thermostat.
  // The other way round too: one saved by its address alone (no MAC) is the one the search now finds there.
  return thermostats.find((a) => {
    const c = a.context as Ctx;
    return c.host === ctx.host && (!ctx.mac || !c.mac);
  });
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
    ac: ai?.calibrating ? 1 : undefined,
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

/** A thermostat as found, with the name in the Daikin app when the settings give one for its address. */
type Manual = FoundThermostat & { cloudName?: string };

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
    const bad: string[] = [];
    this.cfg = cleanConfig(config, (k) => bad.push(k));
    if (bad.length)
      log.warn(`Settings: ${bad.join(', ')} ${bad.length > 1 ? 'have' : 'has'} a value that cannot be used; left out.`);
    this.features = featuresFrom(this.cfg);
    api.on('didFinishLaunching', () => {
      this.launch().catch((e) => this.log.error(`Start-up failed: ${(e as Error).message}`));
    });
    api.on('shutdown', () => {
      this.stopped = true;
      this.timers.forEach((t) => clearTimeout(t));
      this.timers.clear();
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
    // Homebridge publishes the saved accessories at once, while the start-up here (search, sign-in, first
    // readings) takes seconds, or much longer without a network. Until this accessory's thermostat is set up,
    // it answers "No Response" instead of a saved value, and takes no command that would be sent nowhere.
    // Its thermostat is read each time it is asked: a tile can be handed to a re-created thermostat later.
    holdNoResponse(this.api, [accessory], () => {
      const c = accessory.context as { partOf?: string; parent?: string };
      return !this.devices.has(c.partOf ?? c.parent ?? accessory.UUID);
    });
  }

  private stopped = false;
  /** Retries that are waiting; none of them may run after Homebridge has stopped. */
  private readonly timers = new Set<NodeJS.Timeout>();
  private later(fn: () => void, ms: number): void {
    if (this.stopped) return;
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.stopped) fn();
    }, ms);
    t.unref?.();
    this.timers.add(t);
  }

  private dlog = {
    info: (m: string) => this.log.info(m),
    warn: (m: string) => this.log.warn(m),
    error: (m: string) => this.log.error(m),
    debug: (m: string) => (this.cfg.debug ? this.log.info(`[debug] ${m}`) : this.log.debug(m)),
  };

  private async launch(): Promise<void> {
    this.store = new DeviceStore(this.api.user.storagePath());
    try {
      this.store.clearPairing(); // tidy data left by early test builds
    } catch (e) {
      this.log.debug(`could not tidy old pairing data: ${(e as Error).message}`);
    }
    void removeOldTokenFiles(
      this.api.user.storagePath(),
      this.cfg.email && this.cfg.password ? this.cfg.email : undefined,
    );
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
        if (!this.ready || this.stopped) return;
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
      this.discovery.on('unusable', (name: string) =>
        this.log.warn(
          `The thermostat "${name}" announced itself on the network without an address of the home network, so it ` +
            'cannot be added by the search. It can be added under "Manual thermostat addresses" with its IP address.',
        ),
      );
      this.discovery.start();
    }

    // The list is waited for in full (its own time-out ends it): which thermostat on the network belongs to which
    // entry of the account is only decided with the list in hand, or without it when it could not be read at all.
    const cloudList = this.loadCloudDevices();
    await Promise.all([cloudList, new Promise((r) => setTimeout(r, timing.startupWaitMs))]);

    // Manual hosts: read /query/info to learn their names.
    // All asked at the same time: each dead address would otherwise hold the start back by its time-out.
    const manual: Manual[] = [];
    const answers = await Promise.all(
      (this.cfg.devices ?? [])
        .filter((m) => !!m.host)
        .map(async (m) => {
          try {
            return { m, name: (await new LocalClient(m.host, m.port ?? 80).getInfo()).name, e: undefined };
          } catch (e) {
            return { m, name: undefined, e: e as Error };
          }
        }),
    );
    if (this.stopped) return;
    for (const { m, name: answered, e } of answers) {
      const name = answered || (m.cloudName ?? m.host);
      if (e) {
        // An address that did not answer and that no saved thermostat has is not made into an accessory (a typing
        // mistake would stay in Apple Home for good). It is asked again every minute and added when it answers.
        const known = [...this.cached.values()].some((a) => thermostatsOnly(a) && (a.context as Ctx).host === m.host);
        this.log.warn(
          `Manual thermostat ${m.host}: ${e.message}${known ? '' : '. Not added yet; it is tried again every minute.'}`,
        );
        if (!known) {
          this.retryManual(m);
          continue;
        }
      }
      manual.push({ host: m.host, port: m.port ?? 80, name: m.cloudName ?? name, cloudName: m.cloudName });
    }

    if (this.stopped) return;
    this.ready = true;
    // Saved thermostats that are known through the cloud alone come first: the one the search has found on the
    // network then meets its own accessory running, and joins it instead of becoming a second one.
    this.restoreUnmatched(true);
    const found = [...manual, ...(this.discovery ? [...this.discovery.found.values()] : [])];
    // One thermostat that cannot be set up must not keep the others from starting.
    for (const t of found) {
      try {
        this.onFound(t);
      } catch (e) {
        this.log.error(`Setting up "${t.name}" failed: ${(e as Error).message}`);
      }
    }
    // Saved thermostats first: an entry of Daikin's list then finds the one it belongs to already running, and
    // never makes a second copy of it (a login added later, with the network search still silent).
    this.restoreUnmatched();
    for (const c of this.cloudDevices) {
      try {
        this.ensureCloudDevice(c);
      } catch (e) {
        this.log.error(`Setting up "${c.name}" failed: ${(e as Error).message}`);
      }
    }
    this.warnUnpaired();
    this.removeOrphans();

    if (this.devices.size === 0 && this.ignoreLogged.size === 0) {
      this.log.warn(
        'No Daikin ONE thermostat found yet. Make sure the Local API is ON on the thermostat ' +
          '(update its software, then Settings → Wi-Fi → Local API → On) or enter your Daikin login. Discovery keeps listening.',
      );
    }
    if (this.cloud && (this.cloudDevices.length === 0 || this.missingFromList())) {
      this.later(
        () => void this.retryCloudList().catch((e: Error) => this.log.error(`Daikin cloud retry failed: ${e.message}`)),
        this.cloudListWait(),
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
        const picked = mine.find((p) => p.name === this.cfg.name) ?? (mine.length === 1 ? mine[0] : undefined);
        if (!picked) return;
        const bad: string[] = [];
        const cfg = cleanConfig(picked, (k) => bad.push(k));
        // A part of the wrong kind (text where a group of switches belongs) is not taken as "all defaults", which
        // would take tiles out of Apple Home: what is running stays, and the log says so once.
        for (const k of ['features', 'oneCleanAuto', 'historyPush', 'localPage'] as const)
          if (bad.includes(k))
            (cfg as unknown as Record<string, unknown>)[k] = k === 'features' ? { ...this.features } : this.cfg[k];
        // The same for a single switch of the wrong kind inside a good group: it keeps what it is now.
        const live = this.features as unknown as Record<string, boolean>;
        for (const b of bad)
          if (b.startsWith('features.') && cfg.features)
            (cfg.features as Record<string, boolean>)[b.slice(9)] = live[b.slice(9)];
        const said = bad.join(', ');
        if (said && said !== this.watchWarned)
          this.log.warn(`Settings: ${said} cannot be used as saved; left as before.`);
        this.watchWarned = said;
        this.cfg.humidityGap = cfg.humidityGap;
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
          `Settings applied without restart: ${changed.map((k) => `${FEATURE_LABELS[k] ?? k} ${next[k] === undefined ? 'not set' : next[k] ? 'on' : 'off'}`).join(', ')}`,
        );
      } catch (e) {
        this.log.debug(`settings watch: ${(e as Error).message}`);
      }
    };
    watchFile(file, { interval: 2000 }, this.watcher);
  }
  private watcher?: () => void;
  private watchWarned = '';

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
      // A failure here (the disk refusing for a moment) must never stop Homebridge: look again next time.
      try {
        const at = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
        if (at <= last) return;
        last = at;
        this.watched();
      } catch (e) {
        this.log.debug(`Checking for an open settings page failed: ${(e as Error).message}`);
      }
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
              cloudAt: d.device.snap.extrasUpdatedAt,
              cloudEvery: d.device.hasCloud ? d.device.cloudEveryMs : undefined,
              localAt: d.device.hasLocal ? d.device.localAt || undefined : undefined,
              localEvery: d.device.hasLocal ? d.device.localEveryMs : undefined,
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
    const f = autoGapOf(this.cfg.autoGapF);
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
      fanTile: acc?.fanShown,
      cloudAt: s.extrasUpdatedAt,
      cloudEvery: device.hasCloud ? device.cloudEveryMs : undefined,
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

  /** Daikin's list of thermostats was read at least once since the start. */
  private cloudListRead = false;
  /** Thermostats set up from memory because that list could not be read: their first reading is still owed. */
  private readonly fromMemory = new Set<ThermostatDevice>();
  /** The last warning about the list, without its numbers: the same one is not written again at every try. */
  private listWarned = '';
  private async loadCloudDevices(): Promise<void> {
    if (!this.cloud) return;
    try {
      this.cloudDevices = await this.cloud.devices();
      if (this.listWarned) this.log.info('Daikin cloud: reachable again.');
      this.listWarned = '';
      // An empty list while a thermostat from this account is saved here: not believed (quick new tries, and the
      // saved one is set up from memory), since a list without it would leave its tile on "No Response".
      const saved = [...this.cached.values()].some((a) => thermostatsOnly(a) && !!(a.context as Ctx).cloudId);
      this.cloudListRead = this.cloudDevices.length > 0 || !saved;
      this.emptyReads = this.cloudDevices.length === 0 && saved ? this.emptyReads + 1 : 0;
      if (this.cloudDevices.length !== this.cloudCountLogged) {
        this.cloudCountLogged = this.cloudDevices.length;
        this.log.info(`Daikin cloud: ${this.cloudDevices.length} thermostat(s) on the account.`);
      }
    } catch (e) {
      const msg = (e as Error).message;
      const key = msg.replace(/\d+/g, '#');
      if (key !== this.listWarned)
        this.log.warn(`Daikin cloud: ${msg.replace(/\.$/, '')}.${this.listWarned ? '' : ' Trying again by itself.'}`);
      else this.dlog.debug(`Daikin cloud: ${msg}`);
      this.listWarned = key;
    }
  }

  /** The port of a remembered address: the one set for it in the settings, else the thermostat's own (80). */
  private portOf(host: string): number {
    return (this.cfg.devices ?? []).find((m) => m.host === host)?.port ?? 80;
  }

  private cloudListTries = 0;
  private cloudCountLogged = -1;
  /** Cloud ids that turned out to be another Daikin product in this run: not set up again. */
  private readonly notThermostats = new Set<string>();
  /** Names of thermostats found on the network that are on the ignore list (their cloud entry is skipped too). */
  private readonly ignoredNames = new Set<string>();

  /** A manual address that has not answered yet: asked once a minute, added when it answers. */
  private retryManual(m: { host: string; port?: number; cloudName?: string }): void {
    this.later(() => {
      void new LocalClient(m.host, m.port ?? 80).getInfo().then(
        (info) => {
          if (this.stopped) return;
          try {
            this.onFound({
              host: m.host,
              port: m.port ?? 80,
              name: m.cloudName ?? (info.name || m.host),
              cloudName: m.cloudName,
            });
          } catch (e) {
            this.log.error(`Setting up "${m.host}" failed: ${(e as Error).message}`);
          }
        },
        () => this.retryManual(m),
      );
    }, 60_000);
  }

  /** Names of every thermostat known on the home network: found by the search, and set by address. */
  private localNames(extra?: string, except?: FoundThermostat): string[] {
    const running = [...this.devices.values()].filter((d) => d.device.hasLocal);
    const names = running.map((d) => d.parent.displayName);
    const sameOne = (a: { mac?: string; host?: string }, b: { mac?: string; host?: string }): boolean =>
      a.mac && b.mac ? a.mac === b.mac : !!a.host && a.host === b.host;
    // Counted by thermostat, not by name: two found ones of the same name are two.
    for (const f of this.discovery?.found.values() ?? []) {
      if (except && sameOne(f, except)) continue;
      if (!running.some((d) => sameOne(d.acc.accessory.context, f))) names.push(f.name);
    }
    if (extra && !names.some((n) => norm(n) === norm(extra))) names.push(extra);
    return names;
  }

  /** Separate tiles and Outdoor accessories whose thermostat is not saved here any more: taken out of Apple Home. */
  private removeOrphans(): void {
    const gone = [...this.cached.values()].filter((a) => {
      const c = a.context as { partOf?: string; parent?: string };
      const owner = c.partOf ?? c.parent;
      return !!owner && !this.cached.has(owner);
    });
    if (!gone.length) return;
    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, gone);
    for (const a of gone) {
      this.cached.delete(a.UUID);
      this.log.info(`"${a.displayName}" removed: the thermostat it belonged to is no longer here.`);
    }
  }
  /** The early tries are for a list that could not be read. One that was read and is empty is asked every 5 minutes. */
  /** How often in a row Daikin answered with an empty list although a thermostat of the account is saved here. */
  private emptyReads = 0;
  private cloudListWait(): number {
    // Answered, and empty every time: the thermostat is off the account. Asked once an hour from then on.
    if (this.emptyReads >= 6) return 12 * CLOUD_LIST_RETRY_MS;
    const attempt = this.cloudListRead ? CLOUD_LIST_FIRST_RETRIES_MS.length : this.cloudListTries++;
    return cloudListRetryMs(attempt, this.cloud?.loginBlockedUntil ?? 0);
  }
  private async retryCloudList(): Promise<void> {
    await this.loadCloudDevices();
    if (this.stopped) return;
    this.applyList();
    if (this.cloudDevices.length === 0 || this.missingFromList()) {
      const wait = this.cloudDevices.length === 0 ? this.cloudListWait() : this.incompleteWait();
      this.later(
        () => void this.retryCloudList().catch((e: Error) => this.log.error(`Daikin cloud retry failed: ${e.message}`)),
        wait,
      );
    }
  }

  /** Set up, or give its cloud side to, every thermostat of the list. */
  private applyList(): void {
    for (const c of this.cloudDevices) {
      try {
        this.ensureCloudDevice(c);
      } catch (e) {
        this.log.error(`Setting up "${c.name}" failed: ${(e as Error).message}`);
      }
    }
  }

  /**
   * A saved thermostat of this account that the list, although read, does not have (Daikin left it out this time,
   * or it was taken off the account). The list is then asked again, so that it does not stay on "No Response"
   * until the next restart: every 5 minutes for half an hour, then once an hour.
   */
  private missingFromList(): boolean {
    if (!this.cloud || !this.cloudListRead) return false;
    return [...this.cached.values()].some((a) => {
      const c = a.context as Ctx;
      return (
        thermostatsOnly(a) && !!c.cloudId && !this.ignored(c) && !this.cloudDevices.some((l) => l.id === c.cloudId)
      );
    });
  }
  private incompleteTries = 0;
  private incompleteWait(): number {
    return this.incompleteTries++ < 6 ? CLOUD_LIST_RETRY_MS : 12 * CLOUD_LIST_RETRY_MS;
  }

  /** A thermostat answered on the LAN (startup, re-announcement or IP change). */
  private onFound(t: Manual): void {
    if (this.ignored(t)) {
      if (t.name) this.ignoredNames.add(norm(t.name));
      this.dropIgnoredCloudTwin(t);
      return;
    }
    // A host name from the settings that answers only now, while the search has set this thermostat up already
    // (by its IP address, with its MAC): the same thermostat, not a second one. Nothing is changed for it.
    if (!t.mac && !/^\d{1,3}(\.\d{1,3}){3}$/.test(t.host)) {
      const same = [...this.devices.values()].filter(
        (d) => d.device.hasLocal && norm((d.acc.accessory.context as Ctx).name) === norm(t.name),
      );
      const here = same.some((d) => (d.acc.accessory.context as Ctx).host === t.host);
      // (Only when that one was set up by the search, with its MAC: two thermostats set by host name are two.)
      const bySearch = same.length === 1 && !!(same[0].acc.accessory.context as Ctx).mac;
      if (bySearch && !here && this.localNames().filter((n) => norm(n) === norm(t.name)).length <= 1) return;
    }
    // Already known by MAC or host → maybe a new IP.
    for (const d of this.devices.values()) {
      const ctx = d.acc.accessory.context as Ctx;
      // Also the one that was set by a host name in the settings and has no MAC yet: the search now finds the same
      // thermostat by its IP address, and it must not become a second accessory.
      const byHostName =
        !ctx.mac &&
        !!t.mac &&
        !!ctx.host &&
        !isHomeAddress(ctx.host) &&
        norm(ctx.name) === norm(t.name) &&
        this.localNames(undefined, t).filter((n) => norm(n) === norm(t.name)).length <= 1;
      if ((t.mac && ctx.mac === t.mac) || (!ctx.mac && ctx.host === t.host) || byHostName) {
        if (ctx.host !== t.host || (t.mac && !ctx.mac)) {
          ctx.host = t.host;
          ctx.mac ??= t.mac;
          this.persist(d.acc.accessory);
        }
        d.device.attachLocal(new LocalClient(t.host, t.port));
        return;
      }
    }
    // Match a cloud-only device by name (or the only one on each side).
    // A cloud-only one that is saved with another MAC is another thermostat, whatever its name. And a thermostat
    // that has its own saved accessory (by MAC or address) belongs to that one, never to another one that happens
    // to be running through the cloud alone.
    const ownUuid = this.api.hap.uuid.generate(`daikin-one-hybrid:${t.mac ?? t.host}`);
    const ownSaved = findCachedThermostat([...this.cached.values()], { mac: t.mac, host: t.host }, ownUuid);
    this.joinAsSet(t, ownSaved);
    const cloudOnly = [...this.devices.values()].filter((d) => {
      const c = d.acc.accessory.context as Ctx;
      if (ownSaved && ownSaved !== d.parent) return false;
      return !d.device.hasLocal && d.device.hasCloud && !(t.mac && c.mac && c.mac !== t.mac);
    });
    const named = cloudOnly.filter((d) => norm((d.acc.accessory.context as Ctx).name) === norm(t.name));
    const localSame = this.localNames(t.name).filter((n) => norm(n) === norm(t.name)).length;
    const listedSame = this.cloudDevices.filter((c) => norm(c.name) === norm(t.name)).length;
    const byName = named.length === 1 && localSame <= 1 && listedSame <= 1 ? named[0] : undefined;
    const several = named.length > 1 || localSame > 1 || listedSame > 1; // several of that name: not guessed
    // "The only one on each side" needs Daikin's list: without it nobody knows how many the account has.
    const match =
      byName ??
      (!several &&
      cloudOnly.length === 1 &&
      this.discoveredCount() === 1 &&
      this.cloudListRead &&
      this.cloudDevices.length === 1
        ? cloudOnly[0]
        : undefined);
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
    // Its own saved accessory; else the one saved thermostat of that name that has no address and is not running
    // (it was known through the Daikin account, and the login is gone or does not list it any more): the same
    // thermostat, which keeps its rooms and automations instead of getting a second accessory next to it.
    const idle = [...this.cached.values()].filter((a) => {
      const c = a.context as Ctx;
      return thermostatsOnly(a) && !this.devices.has(a.UUID) && !c.host && !c.mac && norm(c.name) === norm(t.name);
    });
    const own = ownSaved ?? (idle.length === 1 && localSame <= 1 && listedSame <= 1 ? idle[0] : undefined);
    const taken = new Set<string>();
    for (const d of this.devices.values()) {
      const id = (d.acc.accessory.context as Ctx).cloudId;
      if (id) taken.add(id);
    }
    for (const a of this.cached.values()) {
      const id = (a.context as Ctx).cloudId;
      if (id && a !== own && thermostatsOnly(a)) taken.add(id);
    }
    // An adopted accessory whose cloud id the account no longer has (the list was read): that id is of no use any
    // more, and would keep the thermostat from being paired with its entry of today.
    const dead = (own?.context as Ctx | undefined)?.cloudId;
    if (own && own !== ownSaved && dead && this.cloudListRead && !this.cloudDevices.some((c) => c.id === dead))
      delete (own.context as Ctx).cloudId;
    const savedId = (own?.context as Ctx | undefined)?.cloudId;
    // The name from the settings names an entry of the account. With two entries of that name it does not say
    // which: then none is taken ("the one that is still free" would be a guess), and the log says what to do.
    const twoOfThatName = !!t.cloudName && !savedId && listedSame > 1;
    if (twoOfThatName && !this.ignoreLogged.has(`two:${norm(t.cloudName)}`)) {
      this.ignoreLogged.add(`two:${norm(t.cloudName)}`);
      this.log.warn(
        `Two thermostats on the Daikin account are called "${t.cloudName}": the one at ${t.host} is not paired with ` +
          'either. Give one of them another name in the Daikin app, then restart Homebridge.',
      );
    }
    const cloud = twoOfThatName
      ? undefined
      : pairWithCloud(t, { savedId, listed: this.cloudDevices, taken, localNames: this.localNames(t.name) });
    this.create(
      { mac: t.mac, host: t.host, model: t.model, firmware: t.firmware, name: t.name, cloudId: cloud?.id ?? savedId },
      t,
      cloud,
      own,
    );
  }

  /**
   * "Manual thermostat addresses" with the name in the Daikin app filled in is the user's own word for which entry
   * of the account the thermostat at that address is. When that thermostat has a saved accessory without a cloud
   * side, and the entry of that name runs as a separate accessory known through the cloud alone, the two are one
   * thermostat: the entry goes to the thermostat's own accessory, and the separate one is taken out (the log's
   * advice for "could not pair by name" leads here).
   */
  private joinAsSet(t: Manual, ownSaved: PlatformAccessory | undefined): void {
    if (!t.cloudName || !ownSaved) return;
    // Only with Daikin's list in hand, and only when exactly one entry of the account has that name: the user's
    // word names an entry, and with two of that name it does not say which.
    const entries = this.cloudDevices.filter((c) => norm(c.name) === norm(t.cloudName));
    if (!this.cloudListRead || entries.length !== 1) return;
    const entry = entries[0];
    const own = ownSaved.context as Ctx;
    // Paired already. (An id that the account no longer has does not count: the thermostat was registered anew.)
    if (own.cloudId && this.cloudDevices.some((c) => c.id === own.cloudId)) return;
    const twin = [...this.devices.values()].find((d) => {
      const c = d.acc.accessory.context as Ctx;
      return !d.device.hasLocal && !c.host && !c.mac && c.cloudId === entry.id;
    });
    if (!twin) {
      // No separate accessory for that entry yet. If this thermostat's saved id is one the account no longer has,
      // and no other saved thermostat has the entry, it is this thermostat's entry of today.
      const free = ![...this.cached.values()].some(
        (a) => a !== ownSaved && thermostatsOnly(a) && (a.context as Ctx).cloudId === entry.id,
      );
      if (own.cloudId && free) own.cloudId = entry.id;
      return;
    }
    const wasInHome = !this.notRegistered.has(twin.parent.UUID);
    twin.device.stop();
    twin.outdoor?.dispose();
    this.devices.delete(twin.parent.UUID);
    this.histories.delete(twin.parent.UUID);
    this.removeThermostat(twin.parent, false);
    own.cloudId = entry.id;
    this.log.warn(
      `"${entry.name}" of the Daikin account is the thermostat at ${t.host} (set under "Manual thermostat addresses"): ` +
        'joined to its accessory.' +
        (wasInHome
          ? ' The separate accessory for the account entry was removed, with its Outdoor accessory and separate ' +
            'tiles; rooms and automations that used those must be set again.'
          : ''),
    );
    // Running already (the address answered after the search had set it up): it gets its cloud side now.
    const running = this.devices.get(ownSaved.UUID);
    if (running) {
      this.attachCloud(running.device, entry);
      this.persist(ownSaved);
      this.syncOutdoor(running);
    }
  }

  /**
   * A thermostat found on the network is on the ignore list by its address or MAC. Its entry of Daikin's list
   * may be set up already, as a thermostat known through the cloud alone (the search answered later, or it was
   * saved like that). That is the same thermostat: it is taken out. Only when its name leaves no doubt.
   */
  private dropIgnoredCloudTwin(t: FoundThermostat): void {
    const twins = [...this.devices.values()].filter((d) => {
      const c = d.acc.accessory.context as Ctx;
      return !d.device.hasLocal && !c.host && !c.mac && norm(c.name) === norm(t.name);
    });
    // Without Daikin's list nobody knows whether another thermostat has that name: nothing is taken out then.
    const listedSame = this.cloudDevices.filter((c) => norm(c.name) === norm(t.name)).length;
    if (!this.cloudListRead || twins.length !== 1 || listedSame > 1) return;
    const d = twins[0];
    d.device.stop();
    d.outdoor?.dispose();
    this.devices.delete(d.parent.UUID);
    this.histories.delete(d.parent.UUID);
    this.removeThermostat(d.parent);
  }

  private discoveredCount(): number {
    const n = this.discovery ? this.discovery.found.size : 0;
    return n + (this.cfg.devices?.length ?? 0);
  }

  private ensureCloudDevice(c: CloudDevice): void {
    if (this.ignored({ name: c.name, cloudId: c.id })) return;
    if (this.notThermostats.has(c.id)) return;
    // Ignored by its address or MAC on the network: its entry here is the same thermostat, so it is left out too.
    const savedOne = [...this.cached.values()].find((a) => thermostatsOnly(a) && (a.context as Ctx).cloudId === c.id);
    if (savedOne && this.ignored(savedOne.context)) return;
    const sameName = this.cloudDevices.filter((x) => norm(x.name) === norm(c.name)).length;
    if (!savedOne && sameName === 1 && this.ignoredNames.has(norm(c.name))) return;
    for (const d of this.devices.values()) {
      const ctx = d.acc.accessory.context as Ctx;
      if (ctx.cloudId === c.id) {
        this.attachCloud(d.device, c);
        // Set up from memory while the cloud was down: read it now that Daikin's list is back. (Any other
        // thermostat already has its first reading on the way.)
        if (this.fromMemory.delete(d.device) && !d.device.snap.cloudOk) void d.device.pollCloud();
        return;
      }
    }
    // Local device with the same name and no cloud yet?
    // Only one that is not paired with another entry already, and by name only when the name is not shared.
    const noCloud = [...this.devices.values()].filter(
      (d) => !d.device.hasCloud && !(d.acc.accessory.context as Ctx).cloudId,
    );
    const named = noCloud.filter((d) => norm((d.acc.accessory.context as Ctx).name) === norm(c.name));
    const listedSame = this.cloudDevices.filter((x) => norm(x.name) === norm(c.name)).length;
    const local =
      named.length === 1 && listedSame === 1
        ? named[0]
        : named.length > 1 || listedSame > 1
          ? undefined
          : this.cloudDevices.length === 1 && noCloud.length === 1 && this.devices.size === 1
            ? noCloud[0]
            : undefined;
    if (local) {
      (local.acc.accessory.context as Ctx).cloudId = c.id;
      this.persist(local.acc.accessory);
      this.attachCloud(local.device, c);
      return;
    }
    // Known from before, with the address it had: use that address at once. The search may not have answered yet,
    // and waiting for it would leave the thermostat on the cloud alone for a while. If the address has changed, the
    // local readings fail, the cloud carries on, and the search brings the new address.
    const known = rememberedThermostat([...this.cached.values()], c.id);
    if (known && !this.ignored(known.context)) {
      const k = known.context as Ctx;
      this.create(k, { host: k.host!, port: this.portOf(k.host!), name: k.name ?? c.name }, c, known);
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

  /** New entries of Daikin's list that wait for their first reading before they are put into Apple Home. */
  private readonly notRegistered = new Set<string>();

  /** Take a thermostat out of Apple Home, with its separate tiles and its Outdoor accessory. */
  private removeThermostat(acc: PlatformAccessory, ignored = true): void {
    const outdoorUuid = this.api.hap.uuid.generate(`daikin-one-hybrid:outdoor:${acc.UUID}`);
    const gone = [...this.cached.values()].filter(
      (a) => a.UUID === acc.UUID || a.UUID === outdoorUuid || (a.context as { partOf?: string }).partOf === acc.UUID,
    );
    // One that still waited for its first reading was never put into Apple Home: there is nothing to take out.
    const registered = gone.filter((a) => !this.notRegistered.delete(a.UUID));
    if (registered.length) this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, registered);
    for (const a of gone) this.cached.delete(a.UUID);
    if (ignored && registered.length)
      this.log.info(`"${acc.displayName}" removed from Apple Home (listed under "Thermostats to ignore").`);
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

  private restoreUnmatched(cloudOnlyFirst = false): void {
    for (const acc of this.cached.values()) {
      if (this.devices.has(acc.UUID)) continue;
      if (cloudOnlyFirst && ((acc.context as Ctx).host || !(acc.context as Ctx).cloudId)) continue;
      if ((acc.context as { kind?: string }).kind === 'outdoor') continue; // created with its thermostat
      if ((acc.context as { partOf?: string }).partOf) continue; // a separate tile, managed by its thermostat
      const ctx = acc.context as Ctx;
      if (this.ignored(ctx)) {
        this.removeThermostat(acc);
        continue;
      }
      const cloud = cachedCloudDevice(ctx, this.cloudDevices, !!this.cloud, this.cloudListRead);
      if (ctx.host || cloud) {
        // One thermostat that cannot be set up must not keep the others, or the rest of the start, from running.
        try {
          this.create(
            ctx,
            ctx.host ? { host: ctx.host, port: this.portOf(ctx.host), name: ctx.name ?? ctx.host } : undefined,
            cloud,
            acc,
          );
          const made = this.devices.get(acc.UUID);
          if (made && cloud && !this.cloudDevices.includes(cloud)) this.fromMemory.add(made.device);
        } catch (e) {
          this.log.error(`Setting up "${acc.displayName}" failed: ${(e as Error).message}`);
        }
      } else if (!cloudOnlyFirst) {
        const why = !ctx.cloudId
          ? 'no address is saved for it and the network search has not found it'
          : this.cloud
            ? 'it is not on the Daikin account that is signed in, and the network search has not found it'
            : 'it was known through the Daikin account, and no Daikin login is set now';
        this.log.warn(
          `"${acc.displayName}" cannot be reached yet: ${why}. It is kept, and reconnects when it is found;` +
            ' Apple Home shows No Response for it until then. If it is gone for good, remove it under' +
            ' Homebridge Settings → Remove Single Cached Accessory.',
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
    if (this.stopped) return; // an answer that came after Homebridge stopped sets nothing up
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
      humidityGap: () => humidityGapOf(this.cfg.humidityGap),
      remembered: { scheduleBeforeAway: (acc.context as Ctx).scheduleBeforeAway },
      remember: (s) => {
        (acc.context as Ctx).scheduleBeforeAway = s.scheduleBeforeAway;
        this.persist(acc);
      },
      // An accessory that Homebridge saved was a thermostat before: an odd answer is a failed reading for it, never
      // a reason to take it out of Apple Home.
      knownThermostat: !!(acc.context as Ctx).confirmed || !isNew,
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
    // A new entry of Daikin's list is only put into Apple Home once it has answered as a thermostat. Another
    // Daikin product on the account (a mini-split) is then never shown and taken away again at each start.
    let waitsForFirstReading = isNew && !local && !!cloud;
    device.once('unsupported', () => {
      if (device.hasLocal || !waitsForFirstReading) return;
      this.log.info(
        `"${accRef.displayName}" on the Daikin account is not a Daikin ONE thermostat (for example a mini-split): skipped.`,
      );
      device.stop();
      this.devices.delete(accRef.UUID);
      this.cached.delete(accRef.UUID);
      this.notRegistered.delete(accRef.UUID);
      this.histories.delete(accRef.UUID);
      if (cloud) this.notThermostats.add(cloud.id);
    });
    if (waitsForFirstReading) this.notRegistered.add(acc.UUID);
    device.on('update', (s: typeof device.snap) => {
      if (this.stopped || !this.devices.has(accRef.UUID)) return; // taken out or stopped meanwhile
      if (waitsForFirstReading && s.core) {
        waitsForFirstReading = false;
        this.notRegistered.delete(accRef.UUID);
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accRef]);
        this.syncOutdoor(entry);
        this.log.info(`${label}: added (${device.hasLocal ? 'local + cloud' : 'cloud'})`);
      }
      if (!waitsForFirstReading && !entry.outdoor && s.cloudOk) this.syncOutdoor(entry); // its first outdoor value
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
    if (waitsForFirstReading) {
      // registered with its first reading (see above)
    } else if (isNew) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
    } else {
      this.api.updatePlatformAccessories([acc]);
    }
    if (!waitsForFirstReading) {
      this.syncOutdoor(entry);
      const routes = [local ? `local ${local.host}` : null, cloud ? 'cloud' : null].filter(Boolean).join(' + ');
      this.log.info(`${label}: ${isNew ? 'added' : 'restored'} (${routes || 'waiting for connection'})`);
    }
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
    mode: 'get' | 'drop' | 'peek' | 'saved',
  ): PlatformAccessory | undefined {
    // The tile made earlier is found under any name the thermostat had then (before its MAC or cloud id was
    // known), so learning more about a thermostat never makes a second copy of its tiles.
    const uuids = partIds(thermo.context, thermo.UUID).map((id) =>
      this.api.hap.uuid.generate(`daikin-one-hybrid:${id}:${part}`),
    );
    const uuid = uuids.find((u) => this.cached.has(u)) ?? uuids[0];
    const cached = this.cached.get(uuid);
    if (mode === 'saved') return cached;
    if (mode === 'peek') return this.features.separateTiles ? cached : undefined;
    if (!this.features.separateTiles || mode === 'drop') {
      if (cached) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [cached]);
        this.cached.delete(uuid);
        this.log.info(`${thermo.displayName}: ${cached.displayName} moved back into the thermostat.`);
      }
      return undefined;
    }
    if (cached) {
      const c = cached.context as { partOf?: string };
      if (c.partOf !== thermo.UUID) {
        c.partOf = thermo.UUID;
        this.api.updatePlatformAccessories([cached]);
      }
      return cached;
    }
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
    const uuid = this.api.hap.uuid.generate(`daikin-one-hybrid:outdoor:${d.parent.UUID}`);
    const wanted = !!this.cloud && (this.features.outdoorSensors || this.features.airQuality);
    // A new Outdoor accessory only for a thermostat that Daikin has answered for with an outdoor value. One that is
    // saved already is kept. A thermostat without a cloud side would get an accessory that can only say "No Response".
    const snap = d.device.snap;
    const hasValues = d.device.hasCloud && !!snap.cloudOk && hasOutdoorValue(snap.extras);
    if (wanted && !d.outdoor && !this.cached.has(uuid) && !hasValues) return;
    const want = wanted;
    if (!want) {
      d.outdoor?.dispose();
      d.outdoor = undefined;
      const cached = this.cached.get(uuid);
      if (cached) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [cached]);
        this.cached.delete(uuid);
        this.log.info(
          `${d.parent.displayName}: Outdoor accessory removed (${this.cloud ? 'outdoor and air quality are off' : 'its values come from the Daikin account, and no login is set'}).`,
        );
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
    // What is noted with it (which values Daikin sends for this home) is kept from one start to the next.
    acc.context = { ...(acc.context as object), kind: 'outdoor', parent: parent.UUID };
    return new OutdoorAccessory(this.api, acc, device, this.features, this.log);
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
    fan: f.fan, // not set: kept where the tile already is, not made anew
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

/** The "Minimum Auto gap" setting: 3, 4 or 5 °F. Not set (or anything else): the thermostat's own setting is kept. */
export const autoGapOf = (v: unknown): number | undefined => listed(v, [3, 4, 5]);

/**
 * The "Humidity gap" setting in percent: 5 or 10. Not set (or anything else): the minimum the thermostat itself
 * reports is used (10 when it reports none), so nothing changes until somebody picks a value.
 */
export const humidityGapOf = (v: unknown): number | undefined => listed(v, [5, 10]);

/** A setting that must be one of a few numbers. A number typed as text in a hand-edited file counts too. */
function listed(v: unknown, allowed: number[]): number | undefined {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && allowed.includes(n) ? n : undefined;
}

/**
 * The settings as the code can use them. A hand-edited config.json can hold anything: a number for the e-mail, text
 * for a number, an object for a list. Each value of the wrong kind is dropped (the default then applies), so that
 * one of them cannot stop the whole start or, as a "not a number" in a timer, make the plugin ask without pause.
 */
export function cleanConfig(raw: unknown, dropped?: (what: string) => void): HybridConfig {
  const c = { ...(raw && typeof raw === 'object' ? raw : {}) } as Record<string, unknown>;
  const said = new Set<string>();
  const drop = (key: string): undefined => {
    if (!said.has(key)) dropped?.(key);
    said.add(key);
    return undefined;
  };
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
  /** A whole number within its range. Anything else is dropped, not bent into the range: the default then applies. */
  const whole = (v: unknown, min: number, max: number, key: string): number | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : drop(key);
  };
  /** Yes or no, also when typed as text ("false" would otherwise count as yes). */
  const yesNo = (v: unknown, key: string): boolean | undefined => {
    if (v === undefined || v === null || typeof v === 'boolean') return v ?? undefined;
    const s = typeof v === 'string' ? v.trim().toLowerCase() : v;
    return s === 'true' || s === 1 ? true : s === 'false' || s === 0 ? false : drop(key);
  };
  if (c.email !== undefined && !text(c.email)) drop('email');
  c.email = text(c.email);
  if (c.password !== undefined && !(typeof c.password === 'string' && c.password)) drop('password');
  c.password = typeof c.password === 'string' && c.password ? c.password : undefined;
  if (c.devices !== undefined && !Array.isArray(c.devices)) drop('devices');
  c.devices = (Array.isArray(c.devices) ? c.devices : [])
    .filter((d): d is Record<string, unknown> => {
      const ok = !!d && typeof d === 'object' && !!text((d as { host?: unknown }).host);
      if (!ok) drop('an entry of devices');
      return ok;
    })
    .map((d) => ({
      host: text(d.host)!.trim(),
      port: whole(d.port, 1, 65535, `port of ${text(d.host)!.trim()}`),
      cloudName: text(d.cloudName)?.trim(),
    }));
  if (c.ignore !== undefined && !Array.isArray(c.ignore) && typeof c.ignore !== 'string') drop('ignore');
  c.ignore = (Array.isArray(c.ignore) ? c.ignore : typeof c.ignore === 'string' ? [c.ignore] : [])
    .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
    .map(String);
  // The reading rhythm is brought into its range (2 becomes 5), not dropped: the wish for "fast" is clear.
  const every = typeof c.localPollSeconds === 'string' ? Number(c.localPollSeconds || NaN) : c.localPollSeconds;
  if (every !== undefined && !(typeof every === 'number' && Number.isFinite(every))) drop('localPollSeconds');
  c.localPollSeconds =
    typeof every === 'number' && Number.isFinite(every) ? Math.min(300, Math.max(5, Math.round(every))) : undefined;
  for (const k of ['discovery', 'debug', 'localOnly']) {
    c[k] = yesNo(c[k], k);
    if (c[k] === undefined) delete c[k];
  }
  for (const k of ['features', 'oneCleanAuto', 'historyPush', 'localPage'])
    if (c[k] !== undefined && (typeof c[k] !== 'object' || c[k] === null || Array.isArray(c[k]))) {
      drop(k);
      delete c[k];
    }
  for (const k of ['historyPush', 'localPage']) {
    const part = c[k] as Record<string, unknown> | undefined;
    if (!part || part.enabled === undefined) continue;
    const enabled = yesNo(part.enabled, `${k}.enabled`);
    c[k] = { ...part, enabled };
    if (enabled === undefined) delete (c[k] as Record<string, unknown>).enabled;
  }
  if (c.features) {
    const f = { ...(c.features as Record<string, unknown>) };
    for (const k of Object.keys(f)) {
      f[k] = yesNo(f[k], `features.${k}`);
      if (f[k] === undefined) delete f[k];
    }
    c.features = f;
  }
  return c as unknown as HybridConfig;
}

/**
 * Which entry of Daikin's list belongs to a thermostat found on the home network. Sure signs first; a guess by
 * name only where it cannot be wrong:
 * - the entry this thermostat was paired with before (saved with it): that one, or none while it is not listed;
 * - never an entry that another running or saved thermostat is paired with;
 * - by name only when exactly one thermostat on the network and exactly one free entry carry that name;
 * - "the only one on each side" only when the account has exactly one thermostat and the network one.
 */
export function pairWithCloud(
  t: { name?: string },
  o: {
    /** The cloud id saved with this thermostat's own accessory, if any. */
    savedId?: string;
    listed: CloudDevice[];
    /** Cloud ids that belong to other thermostats (running or saved). */
    taken: Set<string>;
    /** Names of all thermostats known on the home network (found and set by address), this one included. */
    localNames: string[];
  },
): CloudDevice | undefined {
  if (o.savedId) return o.listed.find((c) => c.id === o.savedId);
  const free = o.listed.filter((c) => !o.taken.has(c.id));
  const name = norm(t.name);
  const sameName = free.filter((c) => norm(c.name) === name);
  const localSame = o.localNames.filter((n) => norm(n) === name).length;
  if (name && sameName.length === 1 && localSame <= 1) return sameName[0];
  if (sameName.length > 1 || localSame > 1) return undefined; // several of that name: not guessed
  return o.listed.length === 1 && free.length === 1 && o.localNames.length <= 1 ? free[0] : undefined;
}

/** A saved accessory that is a thermostat itself: not a separate tile of one, and not its Outdoor accessory. */
function thermostatsOnly(a: { context: unknown }): boolean {
  const c = a.context as { kind?: string; partOf?: string };
  return !c.partOf && c.kind !== 'outdoor';
}

/** The saved thermostat with this cloud id, if its address on the home network is remembered. */
export function rememberedThermostat<T extends { context: unknown }>(cached: T[], cloudId: string): T | undefined {
  return cached.find((a) => {
    const c = a.context as { cloudId?: string; host?: string; kind?: string; partOf?: string };
    return c.cloudId === cloudId && !!c.host && c.kind !== 'outdoor' && !c.partOf;
  });
}

/**
 * The cloud side of a thermostat known from before. When Daikin's list could NOT be read at start, a thermostat that
 * has no local connection is still set up with the id it had: it then says "No Response" until the cloud answers,
 * and not the values from before the restart. When the list was read and does not have it (removed from the
 * account, or another account now), it is not made up: it would be asked for ever.
 */
export function cachedCloudDevice(
  ctx: { cloudId?: string; host?: string; name?: string },
  listed: CloudDevice[],
  hasLogin: boolean,
  listRead: boolean,
): CloudDevice | undefined {
  const found = listed.find((c) => c.id === ctx.cloudId);
  if (found || !ctx.cloudId || ctx.host || !hasLogin || listRead) return found;
  return { id: ctx.cloudId, name: ctx.name ?? 'Thermostat' };
}
