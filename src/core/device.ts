import { FAST_MS, FastReads } from './fastReads.js';
import { EventEmitter } from 'node:events';
import { CloudError, CloudSession, hasValues } from '../cloud/cloudClient.js';
import {
  cloudToCore,
  cloudToExtras,
  controlToCloudPatch,
  homeSetpoints,
  humidityPatch,
  isThermostatData,
  awayActive,
  awayPatch,
  schedulePatch,
  scheduleState,
} from '../cloud/cloudMap.js';
import { LocalApiError, LocalClient, localInfoToCore } from '../local/localClient.js';
import { resolveSetpoints } from './temperature.js';
import { CloudExtras, ControlRequest, CoreState, DeviceSnapshot, Source } from './types.js';

export interface DeviceLog {
  info(m: string): void;
  warn(m: string): void;
  error(m: string): void;
  debug(m: string): void;
}

export interface DeviceOptions {
  /** The account's allowance for extra readings, shared by its thermostats. */
  fastReads?: FastReads;
  label: string;
  local?: LocalClient;
  cloud?: { session: CloudSession; deviceId: string; name: string };
  localPollMs?: number; // default 10 s
  cloudPollMs?: number; // default 180 s, never less
  writeDebounceMs?: number; // merge rapid taps, default 400 ms
  /** After a missed local answer, check again this soon (default 1 s) instead of waiting for the next routine check. */
  localConfirmMs?: number;
  log: DeviceLog;
  /** Called when the local connection is lost, so discovery can look for a new IP. */
  onLocalLost?: () => void;
  /** It answered as a Daikin ONE thermostat before (also before a restart): never take it for another product. */
  knownThermostat?: boolean;
}

const LOCAL_FAILS_BEFORE_DOWN = 3;
const LOCAL_RETRY_MS = 10_000; // while the Local API is down, check it again this often (local only, free)
const CLOUD_WRITE_STALE_MS = 15_000;
const OUTAGE_CLOUD_POLL_MS = 60_000;
const CLOUD_TICK_MS = 15_000; // how often to look whether a routine cloud reading is due
/** After this long without any answer, Apple Home shows "No Response". */
const STALE_MS = 10 * 60_000;

/**
 * One thermostat. Keeps a unified state from the local and cloud sources, chooses the route per request,
 * and fails over automatically: local first for the thermostat itself, cloud for extras and as backup.
 * Events: 'update' (DeviceSnapshot).
 */
export class ThermostatDevice extends EventEmitter {
  readonly snap: DeviceSnapshot = { extras: {}, localOk: false, cloudOk: false };
  private cloudRaw: Record<string, unknown> = {};
  private cloudCore?: CoreState;
  private localCore?: CoreState;
  private localCoreAt = 0;
  private localFails = 0;
  private lastLocalAttempt = 0;
  private localDown = false;
  private cloudWarned?: string;
  private beforeChange?: CoreState;
  /** While a change is on its way, a routine read (older than the change) must not snap the tile back. */
  private holdCoreUntil = 0;
  private ignoreCloudCoreUntil = 0;
  private timers: NodeJS.Timeout[] = [];
  private pending: ControlRequest = {};
  private pendingTimer?: NodeJS.Timeout;
  private pendingWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  private lastRoute?: Source;
  private stopped = false;
  private readonly localPollMs: number;
  private readonly cloudPollMs: number;
  private readonly debounceMs: number;
  private readonly fastReads: FastReads;
  private readonly localConfirmMs: number;
  /** A quick re-check after a missed local answer is scheduled or running. */
  private confirmTimer?: ReturnType<typeof setTimeout>;
  private localPolling = false;
  /** Daikin's cloud says the thermostat itself is offline (no power or no Wi-Fi). */
  private cloudSaysOffline = false;
  /** The cloud gave thermostat values at least once. */
  private cloudSeen: boolean;

  constructor(private o: DeviceOptions) {
    super();
    this.cloudSeen = !!o.knownThermostat;
    this.localPollMs = Math.max(5000, o.localPollMs ?? 10_000);
    this.cloudPollMs = Math.max(180_000, o.cloudPollMs ?? 180_000);
    this.fastReads = o.fastReads ?? new FastReads();
    this.debounceMs = o.writeDebounceMs ?? 400;
    this.localConfirmMs = o.localConfirmMs ?? 1000;
  }

  get label(): string {
    return this.o.label;
  }
  get hasLocal(): boolean {
    return !!this.o.local;
  }
  get hasCloud(): boolean {
    return !!this.o.cloud;
  }
  get localHost(): string | undefined {
    return this.o.local?.host;
  }

  /** Discovery found the thermostat (possibly at a new address). */
  setLocalHost(host: string, port = 80): void {
    if (!this.o.local) return;
    if (this.o.local.host === host && this.o.local.port === port) return;
    this.o.log.info(`${this.label}: thermostat found at ${host}:${port}`);
    this.o.local.host = host;
    this.o.local.port = port;
    this.localFails = 0;
    void this.pollLocal();
  }

  /** Add a local connection later (e.g. discovered after start-up). */
  attachLocal(client: LocalClient): void {
    if (this.o.local) {
      this.setLocalHost(client.host, client.port);
      return;
    }
    this.o.local = client;
    this.o.log.info(`${this.label}: local connection added (${client.host})`);
    if (this.started) {
      void this.pollLocal();
      this.timers.push(
        setInterval(() => {
          if (!this.confirmTimer && localRetryDue(this.localDown, this.lastLocalAttempt, Date.now()))
            void this.pollLocal();
        }, this.localPollMs),
      );
    }
  }

  /** Add the Daikin cloud later (e.g. the account became reachable after start-up). */
  attachCloud(cloud: NonNullable<DeviceOptions['cloud']>): void {
    if (this.o.cloud) return;
    this.o.cloud = cloud;
    if (this.started) {
      this.startCloudTimer();
    }
  }

  /**
   * Cloud reads every 3 min normally. While a local thermostat is unreachable the cloud
   * is the only source, so read it every 60 s until local is back.
   */
  private lastCloudPoll = 0;
  private cloudPolling = 0;
  /** When a change last went to the cloud. Answers from before it are old, and so are those just after it. */
  private lastCloudWrite = 0;
  private startCloudTimer(): void {
    void this.pollCloud();
    this.timers.push(
      setInterval(() => {
        const fast = !!this.o.local && this.localDown;
        if (Date.now() - this.lastCloudPoll >= (fast ? OUTAGE_CLOUD_POLL_MS : this.cloudPollMs) - 1000)
          void this.pollCloud();
      }, CLOUD_TICK_MS),
    );
  }

  /**
   * Somebody is looking at a page now (the pages say so about every 10 s). Reads the cloud when its values are older
   * than 30 s, within the daily allowance. Not while the local connection is lost: the cloud is read every minute then.
   */
  watch(now = Date.now()): void {
    if (!this.o.cloud || this.stopped || !this.snap.cloudOk || this.cloudPolling || this.localDown) return;
    if (now - this.lastCloudPoll < FAST_MS - 1000 || now - this.lastCloudWrite < CLOUD_WRITE_STALE_MS) return;
    if (this.fastReads.take(now)) void this.pollCloud();
  }

  private async cloudWrite(patch: Record<string, unknown>): Promise<void> {
    const c = this.o.cloud!;
    this.lastCloudWrite = Date.now();
    await c.session.write(c.deviceId, patch);
    this.lastCloudWrite = Date.now();
  }

  private started = false;

  start(): void {
    this.started = true;
    if (this.o.local) {
      void this.pollLocal();
      this.timers.push(
        setInterval(() => {
          if (!this.confirmTimer && localRetryDue(this.localDown, this.lastLocalAttempt, Date.now()))
            void this.pollLocal();
        }, this.localPollMs),
      );
    }
    if (this.o.cloud) this.startCloudTimer();
  }

  stop(): void {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    if (this.confirmTimer) clearTimeout(this.confirmTimer);
  }

  async pollLocal(): Promise<void> {
    const local = this.o.local;
    if (!local || this.stopped || this.localPolling) return;
    this.localPolling = true;
    this.lastLocalAttempt = Date.now();
    try {
      await this.readLocal(local);
    } finally {
      this.localPolling = false;
    }
  }

  private async readLocal(local: LocalClient): Promise<void> {
    try {
      this.localCore = localInfoToCore(await local.getInfo());
      this.localCoreAt = Date.now();
      if (this.localDown) {
        this.o.log.info(`${this.label}: local connection is back (${local.host})`);
        // The cloud was failing too (e.g. the thermostat had no Wi-Fi): ask it now instead of at the next
        // routine check, so cloud-only tiles (Outdoor, air quality) recover with the thermostat.
        if (this.o.cloud && !this.snap.cloudOk) void this.pollCloud();
      }
      this.localFails = 0;
      this.localDown = false;
      this.cloudSaysOffline = false;
    } catch (e) {
      if (e instanceof LocalApiError && e.busy) return; // answered, just busy: not a lost connection
      this.localFails++;
      this.o.log.debug(`${this.label}: local read failed: ${(e as Error).message}`);
      if (!this.localDown && this.localFails >= LOCAL_FAILS_BEFORE_DOWN) {
        this.localDown = true;
        this.o.log.warn(
          `${this.label}: local connection lost (${(e as Error).message}).` +
            (this.o.cloud ? ' Using the Daikin cloud until it is back.' : ''),
        );
        this.o.onLocalLost?.();
      } else if (this.localDown) {
        this.o.onLocalLost?.(); // keep looking for it (the thermostat may have a new address)
      } else if (!this.stopped) {
        // One miss is not an outage yet: confirm within seconds instead of waiting for the next routine check.
        if (this.confirmTimer) clearTimeout(this.confirmTimer);
        this.confirmTimer = setTimeout(() => {
          this.confirmTimer = undefined;
          void this.pollLocal();
        }, this.localConfirmMs);
      }
    }
    this.publish();
  }

  async pollCloud(): Promise<void> {
    const c = this.o.cloud;
    if (!c || this.stopped) return;
    const asked = Date.now();
    this.lastCloudPoll = asked;
    this.cloudPolling++;
    try {
      const raw = await c.session.data(c.deviceId);
      if (this.lastCloudWrite >= asked) return; // from before a change; the change brings its own reading
      // An empty answer is a failed reading. Only a filled-in answer without any thermostat value, from a device
      // that never gave one, is another Daikin product.
      if (!hasValues(raw)) throw new CloudError('empty or incomplete answer', 'transient');
      if (!isThermostatData(raw)) {
        if (this.cloudSeen) throw new CloudError('answer without thermostat values', 'transient');
        this.emit('unsupported');
        return;
      }
      this.cloudSeen = true;
      this.cloudRaw = raw;
      this.snap.extras = cloudToExtras(this.cloudRaw);
      this.snap.extrasUpdatedAt = Date.now();
      if (Date.now() >= this.ignoreCloudCoreUntil) this.cloudCore = cloudToCore(this.cloudRaw, c.name);
      if (!this.snap.cloudOk) this.o.log.info(`${this.label}: Daikin cloud connected.`);
      this.snap.cloudOk = true;
      this.cloudSaysOffline = false;
      this.cloudWarned = undefined;
    } catch (e) {
      this.fastReads.pause();
      // Warn once per kind of problem, not on every retry (e.g. while sign-in is paused for hours).
      const kind = e instanceof CloudError ? e.kind : 'other';
      if (this.snap.cloudOk || this.cloudWarned !== kind) {
        this.cloudWarned = kind;
        this.o.log.warn(
          `${this.label}: Daikin cloud unavailable: ${(e as Error).message}` +
            (this.snap.extrasUpdatedAt ? ' Keeping the last cloud values.' : ''),
        );
      }
      this.snap.cloudOk = false;
      if (e instanceof CloudError && e.kind === 'offline' && !this.cloudSaysOffline) {
        this.cloudSaysOffline = true;
        if (!this.o.local || this.localDown)
          this.o.log.warn(
            `${this.label}: Daikin reports the thermostat offline (no power or no Wi-Fi): Apple Home shows No Response until it answers.`,
          );
      }
    } finally {
      this.cloudPolling--;
    }
    this.publish();
  }

  /** Local values are used while fresh; otherwise the cloud's. */
  private publish(): void {
    const localFresh =
      !!this.localCore && !this.localDown && Date.now() - this.localCoreAt < Math.max(3 * this.localPollMs, 45_000);
    this.snap.localOk = localFresh;
    const next = localFresh ? 'local' : this.cloudCore && this.snap.cloudOk ? 'cloud' : undefined;
    if (Date.now() < this.holdCoreUntil && next === this.snap.coreSource) {
      // keep the value being sent; a switch of connection still goes through
    } else if (localFresh) {
      this.snap.core = this.localCore;
      this.snap.coreSource = 'local';
      this.snap.coreUpdatedAt = this.localCoreAt;
    } else if (this.cloudCore && this.snap.cloudOk) {
      this.snap.core = this.cloudCore;
      this.snap.coreSource = 'cloud';
      this.snap.coreUpdatedAt = this.snap.extrasUpdatedAt;
    }
    const route = this.snap.coreSource;
    if (route && route !== this.lastRoute) {
      if (this.lastRoute) this.o.log.info(`${this.label}: now using the ${route} connection for thermostat control`);
      this.lastRoute = route;
    }
    this.notify();
  }

  /** Tell the accessory. A failure there must never stop polling or crash Homebridge. */
  private notify(): void {
    try {
      this.emit('update', this.snap);
    } catch (e) {
      this.o.log.error(`${this.label}: update failed: ${(e as Error).message}`);
    }
  }

  /** Neither connection has answered for a while: Apple Home should say "No Response", not show old values. */
  get stale(): boolean {
    // Neither path can reach the thermostat, and Daikin confirms it is offline: say so at once.
    if (this.cloudSaysOffline && (!this.o.local || this.localDown)) return true;
    return !this.snap.coreUpdatedAt || Date.now() - this.snap.coreUpdatedAt > STALE_MS;
  }

  /**
   * Request a change. Rapid calls within the debounce window are merged into one write.
   * The snapshot is updated optimistically right away so the Home app reacts instantly.
   */
  control(req: ControlRequest): Promise<void> {
    const core = this.snap.core;
    if (!core) return Promise.reject(new Error('thermostat not available yet'));
    if (!this.pendingTimer && !this.writing) this.beforeChange = core;
    Object.assign(this.pending, stripUndefined(req));
    this.snap.core = { ...core, ...optimistic(core, this.pending) };
    this.holdCoreUntil = Date.now() + this.debounceMs + 8000;
    this.notify();
    // While a change is on its way, later taps only update what is sent next: one change, the last choice.
    if (!this.writing) {
      if (this.pendingTimer) clearTimeout(this.pendingTimer);
      this.pendingTimer = setTimeout(() => void this.flush(), this.debounceMs);
    }
    return new Promise((resolve, reject) => this.pendingWaiters.push({ resolve, reject }));
  }

  private writing = false;
  private async flush(): Promise<void> {
    this.writing = true;
    try {
      // Wait until the thermostat accepts a change, so taps made meanwhile are all in this one change.
      const local = this.o.local;
      if (local && !this.localDown && local.waitMs > 0) await new Promise((r) => setTimeout(r, local.waitMs));
      await this.flushOnce();
    } finally {
      this.writing = false;
      if (this.pendingWaiters.length && !this.pendingTimer)
        this.pendingTimer = setTimeout(() => void this.flush(), this.debounceMs);
    }
  }

  private async flushOnce(): Promise<void> {
    const req = this.pending;
    const waiters = this.pendingWaiters;
    this.pending = {};
    this.pendingWaiters = [];
    this.pendingTimer = undefined;
    try {
      await this.write(req);
      waiters.forEach((w) => w.resolve());
    } catch (e) {
      this.o.log.error(`${this.label}: change failed: ${(e as Error).message}`);
      if (e instanceof CloudError && e.kind === 'offline') this.cloudSaysOffline = true;
      waiters.forEach((w) => w.reject(e as Error));
      // Put the tile back to what the thermostat really has, then re-check.
      this.holdCoreUntil = 0;
      if (this.beforeChange) {
        this.snap.core = this.beforeChange;
        this.notify();
      }
      void this.pollLocal();
    }
  }

  private async write(req: ControlRequest): Promise<void> {
    const base = this.localCore && !this.localDown ? this.localCore : (this.cloudCore ?? this.snap.core)!;
    const mode = req.mode ?? base.mode;
    const changed =
      req.heatSetpoint !== undefined && req.coolSetpoint === undefined
        ? 'heat'
        : req.coolSetpoint !== undefined && req.heatSetpoint === undefined
          ? 'cool'
          : 'both';
    const sp = resolveSetpoints(
      { heat: req.heatSetpoint ?? base.heatSetpoint, cool: req.coolSetpoint ?? base.coolSetpoint },
      base.limits,
      base.deadband,
      mode,
      changed,
    );
    if (!base.availableModes.includes(mode)) throw new Error(`mode ${mode} is not available on this system`);

    const local = this.o.local;
    if (local && !this.localDown) {
      try {
        const send = () => local.control({ mode, heatSetpoint: sp.heat, coolSetpoint: sp.cool, fan: req.fan });
        try {
          await send();
        } catch (e) {
          // "Busy" is not "down": the client waits LOCAL_BUSY_WAIT_MS, then the thermostat accepts it.
          if (!(e instanceof LocalApiError && e.busy)) throw e;
          this.o.log.debug(`${this.label}: thermostat busy, retrying locally`);
          await send();
        }
        this.o.log.debug(
          `${this.label}: local write ok (mode ${mode}, heat ${sp.heat}, cool ${sp.cool}${req.fan !== undefined ? `, fan ${req.fan}` : ''})`,
        );
        // The next change is built on these values: it must not send the old mode or temperatures again.
        this.remember({ mode, heatSetpoint: sp.heat, coolSetpoint: sp.cool, fan: req.fan }, 'local');
        setTimeout(() => {
          this.holdCoreUntil = 0;
          void this.pollLocal(); // confirm what the thermostat accepted
        }, 1600);
        return;
      } catch (e) {
        // A refusal (bad value) must not be retried via the cloud; a network problem may be.
        if (e instanceof LocalApiError && !e.transient) throw e;
        if (!this.o.cloud) throw e;
        this.o.log.warn(
          `${this.label}: local write failed (${(e as Error).message}); sending through the Daikin cloud`,
        );
      }
    }
    const c = this.o.cloud;
    if (!c) throw new Error('thermostat is not reachable on the local network');
    // Temperatures go out only when one was asked for: a mode or fan change must not pause the schedule.
    const wantsTemp = changed !== 'both' || req.heatSetpoint !== undefined;
    const away = awayActive(this.cloudRaw);
    // While Away, the values in use are the Away ones. The end that was not changed keeps its saved Home value.
    const home = away ? homeSetpoints(this.cloudRaw) : {};
    const save = resolveSetpoints(
      {
        heat: req.heatSetpoint ?? home.heat ?? base.heatSetpoint,
        cool: req.coolSetpoint ?? home.cool ?? base.coolSetpoint,
      },
      base.limits,
      base.deadband,
      mode,
      changed,
    );
    const patch = controlToCloudPatch(
      { mode: req.mode, fan: req.fan, ...(wantsTemp ? { heatSetpoint: save.heat, coolSetpoint: save.cool } : {}) },
      this.cloudRaw,
    );
    await this.cloudWrite(patch);
    if (wantsTemp && away)
      this.o.log.warn(
        `${this.label}: Daikin Away is on (geofencing), so the thermostat keeps its Away temperatures. ` +
          'The new temperature was saved as the Home temperature and applies when Away ends.',
      );
    Object.assign(this.cloudRaw, patch);
    this.holdCoreUntil = 0;
    this.ignoreCloudCoreUntil = Date.now() + CLOUD_WRITE_STALE_MS;
    const sent = {
      mode,
      ...(wantsTemp && !away ? { heatSetpoint: save.heat, coolSetpoint: save.cool } : {}),
      fan: req.fan,
    };
    this.cloudCore ??= base;
    this.remember(sent, 'cloud');
    this.remember(sent, 'local'); // the thermostat has it too; the next local change starts from it
    if (wantsTemp && away && this.snap.core) {
      // Apple Home shows the Away temperatures that are still in use, not the saved Home one.
      this.snap.core = { ...this.snap.core, heatSetpoint: base.heatSetpoint, coolSetpoint: base.coolSetpoint };
      this.notify();
    }
    setTimeout(() => void this.pollCloud(), CLOUD_WRITE_STALE_MS + 1000);
  }

  /** Keep what was just sent as the stored values of one connection, until its next reading. */
  private remember(sent: Pick<ControlRequest, 'mode' | 'heatSetpoint' | 'coolSetpoint' | 'fan'>, where: Source): void {
    const core = where === 'local' ? this.localCore : this.cloudCore;
    if (!core) return;
    const next = { ...core, ...stripUndefined(sent) };
    if (where === 'local') this.localCore = next;
    else this.cloudCore = next;
  }

  /**
   * "Filter is changed, reset timer": restart Daikin's media filter count, with the two values the Daikin app
   * sends; the thermostat then clears the reminder itself. Checked on the next cloud
   * poll; if the thermostat ignored it, say so in the log rather than pretend.
   */
  async resetFilter(): Promise<void> {
    const c = this.o.cloud;
    if (!c) throw new Error('needs a Daikin cloud login');
    const f = this.snap.extras.filter;
    await this.cloudWrite({ alertMediaAirFilterDays: 0, alertMediaAirFilterRuntime: 0 });
    if (f) this.snap.extras = { ...this.snap.extras, filter: { ...f, change: false, daysUsed: 0 } };
    this.notify();
    this.o.log.info(`${this.o.label}: air filter timer reset.`);
    setTimeout(() => {
      void this.pollCloud().then(() => {
        const now = this.snap.extras.filter;
        if (now?.daysUsed !== undefined && now.daysUsed > 1) {
          this.o.log.warn(
            `${this.o.label}: the thermostat did not take the filter reset (still ${now.daysUsed} days). Use the Daikin app: Settings → reminders → media filter → restart timer.`,
          );
        }
      });
    }, CLOUD_WRITE_STALE_MS + 1000);
  }

  /**
   * Minimum heat/cool gap in Auto (°C). The same setting as in the Daikin app; the thermostat stores it,
   * so every screen follows it.
   */
  async setDeadband(c: number): Promise<void> {
    const cloud = this.o.cloud;
    let done = false;
    // Local API first (Daikin documents setpointDelta on POST /settings), the cloud as fallback.
    if (this.o.local && this.snap.localOk) {
      try {
        await this.o.local.setSetpointDelta(c);
        done = true;
      } catch (e) {
        this.o.log.debug(`${this.label}: local gap write failed: ${(e as Error).message}`);
      }
    }
    if (!done) {
      if (!cloud) throw new Error('needs the Local API or a Daikin cloud login');
      await cloud.session.write(cloud.deviceId, { tempDeltaMin: c });
    }
    for (const core of [this.localCore, this.cloudCore, this.snap.core]) if (core) core.deadband = c;
    this.o.log.info(`${this.label}: minimum Auto gap set to ${Math.round((c * 9) / 5)}°F (${c} °C).`);
    this.notify();
  }

  /** Cloud-only features (One Clean, Away, Schedule, Circulate Air speed, humidity target). */
  async cloudSet(field: 'oneClean' | 'schedule', on: boolean): Promise<void>;
  async cloudSet(field: 'away', on: boolean, resumeSchedule: boolean): Promise<void>;
  async cloudSet(field: 'humidity' | 'fanSpeed', value: number): Promise<void>;
  async cloudSet(
    field: 'oneClean' | 'away' | 'schedule' | 'fanSpeed' | 'humidity',
    v: boolean | number,
    resumeSchedule = false,
  ): Promise<void> {
    const c = this.o.cloud;
    if (!c) throw new Error('needs a Daikin cloud login');
    const x = this.snap.extras;
    let patch: Record<string, unknown>;
    let next: Partial<CloudExtras>;
    switch (field) {
      case 'oneClean':
        patch = { oneCleanFanActive: !!v };
        next = { oneCleanActive: !!v };
        break;
      case 'away':
      case 'schedule': {
        patch = field === 'away' ? awayPatch(!!v, resumeSchedule) : schedulePatch(!!v);
        const after = { ...this.cloudRaw, ...patch };
        next = { away: awayActive(after), schedule: scheduleState(after) };
        break;
      }
      case 'fanSpeed': {
        const sp = Math.max(0, Math.min(2, Math.round(Number(v))));
        patch = { fanCirculateSpeed: sp };
        next = { fanSpeed: sp };
        break;
      }
      case 'humidity': {
        if (!x.humidity) throw new Error('this system has no humidity control');
        patch = humidityPatch(x.humidity.field, Number(v), this.cloudRaw);
        next = { humidity: { ...x.humidity, target: patch[x.humidity.field] as number } };
        break;
      }
    }
    await this.cloudWrite(patch);
    Object.assign(this.cloudRaw, patch);
    this.snap.extras = { ...this.snap.extras, ...next };
    this.notify();
    // Away and Schedule change the temperatures in use: show them soon, not at the next routine check.
    if (field === 'away' || field === 'schedule') setTimeout(() => void this.pollLocal(), 2000);
    setTimeout(() => void this.pollCloud(), CLOUD_WRITE_STALE_MS + 1000);
  }
}

function optimistic(core: CoreState, p: ControlRequest): Partial<CoreState> {
  const out: Partial<CoreState> = {};
  if (p.mode !== undefined) out.mode = p.mode;
  if (p.fan !== undefined) out.fan = p.fan;
  const mode = p.mode ?? core.mode;
  if (p.heatSetpoint !== undefined || p.coolSetpoint !== undefined) {
    const changed =
      p.heatSetpoint !== undefined && p.coolSetpoint === undefined
        ? 'heat'
        : p.coolSetpoint !== undefined && p.heatSetpoint === undefined
          ? 'cool'
          : 'both';
    const sp = resolveSetpoints(
      { heat: p.heatSetpoint ?? core.heatSetpoint, cool: p.coolSetpoint ?? core.coolSetpoint },
      core.limits,
      core.deadband,
      mode,
      changed,
    );
    out.heatSetpoint = sp.heat;
    out.coolSetpoint = sp.cool;
  }
  return out;
}

const stripUndefined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Read the Local API on this timer tick? Always while it works; while it is down, every LOCAL_RETRY_MS. */
export function localRetryDue(down: boolean, lastAttempt: number, now: number): boolean {
  return !down || now - lastAttempt >= LOCAL_RETRY_MS - 1000;
}
