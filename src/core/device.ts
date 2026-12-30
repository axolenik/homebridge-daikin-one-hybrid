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
  awaySetpoints,
  schedulePatch,
  scheduleState,
} from '../cloud/cloudMap.js';
import { LocalApiError, LocalClient, localInfoToCore } from '../local/localClient.js';
import { resolveSetpoints } from './temperature.js';
import { CloudExtras, ControlRequest, CoreState, DeviceSnapshot, Mode, Source } from './types.js';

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
  /** How long Daikin's cloud may still answer with old values after a change (default 15 s). */
  cloudWriteStaleMs?: number;
  /** It answered as a Daikin ONE thermostat before (also before a restart): never take it for another product. */
  knownThermostat?: boolean;
  /** The plugin's "Humidity gap" setting in percent (never below the thermostat's own minimum). */
  humidityGap?: () => number | undefined;
  /** While the thermostat stays unreachable, ask the network search again at most this often (default 1 min). */
  lookAgainMs?: number;
  /** Kept across restarts: whether the schedule was on before Away. */
  remembered?: { scheduleBeforeAway?: boolean };
  /** Called when something to keep across restarts changed. */
  remember?: (s: { scheduleBeforeAway?: boolean }) => void;
}

const LOCAL_FAILS_BEFORE_DOWN = 3;
const LOCAL_RETRY_MS = 10_000; // while the Local API is down, check it again this often (local only, free)
const CLOUD_WRITE_STALE_MS = 15_000;
const OUTAGE_CLOUD_POLL_MS = 60_000;
/** While the thermostat stays unreachable, ask the network search to look again at most this often. */
const LOOK_AGAIN_MS = 60_000;
/** How long a change sent through the cloud may take to show on the thermostat's own answer. */
const VIA_CLOUD_MS = 20_000;
/** After a change sent through the cloud, read the thermostat itself this soon. */
const LOCAL_AFTER_CLOUD_MS = 2000;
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
  private readonly cloudStaleMs: number;
  /** A quick re-check after a missed local answer is scheduled or running. */
  private confirmTimer?: ReturnType<typeof setTimeout>;
  private localPolling = false;
  /** Daikin's cloud says the thermostat itself is offline (no power or no Wi-Fi). */
  private cloudSaysOffline = false;
  /** The cloud gave thermostat values at least once. */
  private cloudSeen: boolean;
  /** Whether the schedule was on at the last reading taken while not Away (the Daikin app switches it off for Away). */
  private scheduleBeforeAway?: boolean;
  private lastLookAgain = 0;
  /** A mode or fan change that went through the cloud while the local connection is in use, until it shows there. */
  private viaBefore?: ThermostatDevice['viaCloud'];
  private viaCloud?: {
    until: number;
    mode: CoreState['mode'];
    fan?: CoreState['fan'];
    heat?: number;
    cool?: number;
    /** Away was switched on or off through Daikin: there when the thermostat shows (or no longer shows) the Away pair. */
    away?: boolean;
    /** The thermostat showed that already when it was sent: its arrival cannot be seen, so some seconds are waited. */
    notBefore?: number;
  };
  private gapNoted = false;

  constructor(private o: DeviceOptions) {
    super();
    this.cloudSeen = !!o.knownThermostat;
    this.localPollMs = Math.max(5000, o.localPollMs ?? 10_000);
    this.cloudPollMs = Math.max(180_000, o.cloudPollMs ?? 180_000);
    this.fastReads = o.fastReads ?? new FastReads();
    this.debounceMs = o.writeDebounceMs ?? 400;
    this.localConfirmMs = o.localConfirmMs ?? 1000;
    this.cloudStaleMs = o.cloudWriteStaleMs ?? CLOUD_WRITE_STALE_MS;
    this.scheduleBeforeAway = o.remembered?.scheduleBeforeAway;
  }

  /** The schedule's state while not Away. Kept across restarts: after one during Away it could not be read again. */
  private noteSchedule(on: boolean): void {
    if (on === this.scheduleBeforeAway) return;
    this.scheduleBeforeAway = on;
    try {
      this.o.remember?.({ scheduleBeforeAway: on });
    } catch (e) {
      this.o.log.debug(`${this.label}: could not save the schedule state: ${(e as Error).message}`);
    }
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
  private lastLocalWrite = 0;
  /** When the cloud reading that is in use was asked for. */
  private cloudAppliedAsked = 0;
  /** Cloud readings that failed in a row, and the wait that "too many requests" has set for the routine ones. */
  private cloudFails = 0;
  private cloudBusy = 0;
  private cloudNotBefore = 0;
  private startCloudTimer(): void {
    void this.pollCloud();
    this.timers.push(
      setInterval(() => {
        this.clockCheck();
        // Told by Daikin to slow down: the routine readings wait. And the quicker rhythm for a lost local
        // connection is only for a cloud that answers; one that fails is not asked three times as often.
        if (Date.now() < this.cloudNotBefore) return;
        const fast = !!this.o.local && this.localDown && this.cloudFails === 0;
        if (Date.now() - this.lastCloudPoll >= (fast ? OUTAGE_CLOUD_POLL_MS : this.cloudPollMs) - 1000)
          void this.pollCloud();
      }, CLOUD_TICK_MS),
    );
  }

  /**
   * Somebody is looking at a page now (the pages say so about every 10 s). Reads the cloud when its values are older
   * than 10 s, within the daily allowance. Not while the local connection is lost: the cloud is read every minute then.
   */
  watch(now = Date.now()): void {
    this.lastWatchAt = now;
    if (!this.o.cloud || this.stopped || !this.snap.cloudOk || this.cloudPolling || this.localDown) return;
    if (now - this.lastCloudPoll < FAST_MS - 1000 || now - this.lastCloudWrite < this.cloudStaleMs) return;
    if (this.fastReads.take(now)) void this.pollCloud();
  }

  private lastWatchAt = 0;
  /**
   * How often Daikin's server is being read right now, for the page's countdown: every 10 s while a page is in use
   * and extra readings are allowed, every minute while the local connection is lost, every 3 minutes otherwise.
   */
  get cloudEveryMs(): number {
    return this.cloudEvery();
  }

  /** When the thermostat last answered on the home network (0 = not yet), and how often it is asked. For the page. */
  get localAt(): number {
    return this.localCoreAt;
  }

  get localEveryMs(): number {
    return this.localPollMs;
  }

  private cloudEvery(): number {
    if (this.o.local && this.localDown) return OUTAGE_CLOUD_POLL_MS;
    const now = Date.now();
    const watched = now - this.lastWatchAt < 2 * FAST_MS + 5000;
    return watched && this.snap.cloudOk && this.fastReads.available(now) ? FAST_MS : this.cloudPollMs;
  }

  private async cloudWrite(patch: Record<string, unknown>): Promise<void> {
    const c = this.o.cloud!;
    this.lastCloudWrite = Date.now();
    try {
      await c.session.write(c.deviceId, patch);
    } catch (e) {
      // Daikin may have taken it although the answer was lost; and the reading that an earlier change was waiting
      // for is skipped because of this try. Either way: look at what Daikin has, as after a change that worked.
      if (!this.stopped) setTimeout(() => void this.pollCloud(), this.cloudStaleMs + 1000);
      throw e;
    }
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
    if (this.reask) clearTimeout(this.reask);
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    if (this.confirmTimer) clearTimeout(this.confirmTimer);
    // A change that was still waiting is answered, not left open for ever.
    const waiters = this.pendingWaiters;
    this.pendingWaiters = [];
    this.pending = {};
    this.pendingTimer = undefined;
    waiters.forEach((w) => w.reject(new Error('the plugin is stopping')));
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

  private lastClock = 0;
  /**
   * The system clock was set back (a time correction): every moment noted before lies in the future now, and
   * would hold back readings, or keep a value "just sent" in place of what the thermostat has, for as long as the
   * step was. All of them are forgotten; the next readings then count as the first ones.
   */
  private clockCheck(): void {
    const now = Date.now();
    if (now + 60_000 < this.lastClock) {
      this.lastCloudWrite = this.lastLocalWrite = this.cloudAppliedAsked = this.lastCloudPoll = 0;
      this.cloudNotBefore = 0;
      this.ignoreCloudCoreUntil = this.holdCoreUntil = this.awayOffAt = this.lastLookAgain = 0;
      this.lastLocalAttempt = 0;
      this.viaCloud = undefined;
      this.sentChange = undefined;
      if (this.localCoreAt > now) this.localCoreAt = now;
      if ((this.snap.coreUpdatedAt ?? 0) > now) this.snap.coreUpdatedAt = now;
      if ((this.snap.extrasUpdatedAt ?? 0) > now) this.snap.extrasUpdatedAt = now;
    }
    this.lastClock = now;
  }

  private async readLocal(local: LocalClient): Promise<void> {
    this.clockCheck();
    try {
      // Limits or the Auto gap the thermostat did not send: the cloud's values for this thermostat first, then the
      // last ones seen.
      const fill = this.cloudCore && this.snap.cloudOk ? this.cloudCore : (this.localCore ?? this.cloudCore);
      const asked = Date.now();
      const info = await local.getInfo();
      if (this.lastLocalWrite > Date.now() + 2000) this.lastLocalWrite = 0; // noted before a small clock step back
      if (this.lastLocalWrite >= asked) {
        // Asked before a change that has been sent meanwhile: this answer is older than the change. Ask again.
        setTimeout(() => void this.pollLocal(), 300);
        return;
      }
      this.localCore = localInfoToCore(info, fill);
      if (this.awayOffAt && !this.showsAwayPair()) this.awayOffAt = 0; // the thermostat has left Away
      const guard = this.sentChange;
      if (guard?.by === 'local') {
        const l = this.localCore;
        const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.06;
        // The thermostat itself no longer has what was sent (changed at the wall, or elsewhere): the guard ends.
        if (
          l.mode !== guard.sent.mode ||
          !near(l.heatSetpoint, guard.sent.heatSetpoint) ||
          !near(l.coolSetpoint, guard.sent.coolSetpoint)
        )
          this.sentChange = undefined;
      }
      const sent = this.viaCloud;
      if (sent) {
        const l = this.localCore;
        const near = (a: number, b?: number): boolean => b === undefined || Math.abs(a - b) < 0.06;
        const arrived =
          l.mode === sent.mode &&
          (sent.fan === undefined || l.fan === sent.fan) &&
          near(l.heatSetpoint, sent.heat) &&
          near(l.coolSetpoint, sent.cool) &&
          (sent.away === undefined || this.showsAwayPair() === sent.away) &&
          Date.now() >= (sent.notBefore ?? 0);
        if (arrived || Date.now() >= sent.until) this.viaCloud = undefined;
        else
          this.localCore = {
            ...l,
            mode: sent.mode,
            ...(sent.fan !== undefined ? { fan: sent.fan } : {}),
            ...(sent.heat !== undefined ? { heatSetpoint: sent.heat } : {}),
            ...(sent.cool !== undefined ? { coolSetpoint: sent.cool } : {}),
          };
      }
      this.localCoreAt = Date.now();
      if (this.localDown) {
        this.o.log.info(`${this.label}: local connection is back (${local.host})`);
        // The cloud was failing too (e.g. the thermostat had no Wi-Fi): ask it now instead of at the next
        // routine check, so cloud-only tiles (Outdoor, air quality) recover with the thermostat.
        if (this.o.cloud && !this.snap.cloudOk && Date.now() >= this.cloudNotBefore) void this.pollCloud();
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
        // What is shown and what the next change is built on now comes from Daikin: ask it at once.
        // (Not while Daikin has asked for fewer requests: a Wi-Fi that comes and goes must not undo that wait.)
        if (this.o.cloud && Date.now() >= this.cloudNotBefore) void this.pollCloud();
        this.o.log.warn(
          `${this.label}: local connection lost (${(e as Error).message}).` +
            (this.o.cloud ? ' Using the Daikin cloud until it is back.' : ''),
        );
        this.lookAgain(true);
      } else if (this.localDown) {
        this.lookAgain(); // keep looking for it (the thermostat may have a new address)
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

  /** Have the network search look for the thermostat again. A failure there must not stop the readings. */
  private lookAgain(now = false): void {
    if (!now && Date.now() - this.lastLookAgain < (this.o.lookAgainMs ?? LOOK_AGAIN_MS)) return;
    this.lastLookAgain = Date.now();
    try {
      this.o.onLocalLost?.();
    } catch (e) {
      this.o.log.debug(`${this.label}: searching the network again failed: ${(e as Error).message}`);
    }
  }

  async pollCloud(): Promise<void> {
    const c = this.o.cloud;
    if (!c || this.stopped) return;
    const asked = Date.now();
    this.clockCheck();
    // For a while after a change Daikin's cloud still answers with the values from before it. Do not ask during that
    // time: the change has its own reading right after it, and the routine one is simply taken a little later.
    if (asked - this.lastCloudWrite < this.cloudStaleMs) return;
    this.lastCloudPoll = asked;
    this.cloudPolling++;
    try {
      const raw = await c.session.data(c.deviceId);
      if (this.stopped) return; // stopped while the answer was on its way: nothing is taken or said any more
      if (this.lastCloudWrite >= asked) return; // from before a change; the change brings its own reading
      if (asked < this.cloudAppliedAsked) return; // a reading asked later has already answered: this one is older
      this.cloudAppliedAsked = asked;
      // An empty answer is a failed reading. Only a filled-in answer without any thermostat value, from a device
      // that never gave one, is another Daikin product.
      if (!hasValues(raw)) throw new CloudError('empty or incomplete answer', 'transient');
      if (!isThermostatData(raw)) {
        if (this.cloudSeen) throw new CloudError('answer without thermostat values', 'transient');
        this.emit('unsupported');
        return;
      }
      // A reading always has the mode, the room temperature and the set points. One without them is a piece of an
      // answer: a failed reading. Taking it would wipe what is known (Away, schedule, filter), call the cloud
      // "connected", and leave the tile without a state and without a word in the log.
      if (!cloudToCore(raw, c.name))
        throw new CloudError('answer without the mode, room temperature and set points', 'transient');
      this.cloudSeen = true;
      // Daikin still answers with the values from before a change sent through it: then its Away flag and its saved
      // Home temperatures are from before it too. What was sent stays on top of such a reading.
      const sentNow = this.sentChange;
      const asRead = cloudToCore(raw, c.name); // judged as Daikin sent it, before anything is laid over it
      const stillOld = !!sentNow?.patch && Date.now() < sentNow.until && this.fromBefore(sentNow, asRead);
      this.cloudRaw = stillOld ? { ...raw, ...sentNow.patch } : raw;
      // After a change on the home network nothing else asks Daikin again soon: do, until it has caught up.
      // (A few times: a thermostat that does not reach Daikin at all is not asked about every 16 s for minutes.)
      if (stillOld && sentNow.by === 'local' && (sentNow.asked = (sentNow.asked ?? 0) + 1) <= 4) this.askAgain();
      if (!awayActive(raw) && typeof raw.schedEnabled === 'boolean') this.noteSchedule(raw.schedEnabled);
      this.snap.extras = cloudToExtras(this.cloudRaw);
      this.snap.extrasUpdatedAt = Date.now();
      if (Date.now() >= this.ignoreCloudCoreUntil) this.cloudCore = this.overSentChange(asRead);
      if (!this.snap.cloudOk) this.o.log.info(`${this.label}: Daikin cloud connected.`);
      this.snap.cloudOk = true;
      this.cloudFails = 0;
      this.cloudBusy = 0;
      this.cloudNotBefore = 0;
      this.cloudSaysOffline = false;
      this.cloudWarned = undefined;
    } catch (e) {
      if (this.stopped) return; // stopped meanwhile: no warning for it, and no pause of the quick readings
      if (asked < this.cloudAppliedAsked) return; // a reading asked later has answered well meanwhile
      const how = e instanceof CloudError ? e.kind : 'transient';
      // The quick readings for a watched page are one allowance for the account: they pause for trouble with
      // Daikin itself, not because one thermostat is switched off or is no longer on the account.
      if (how === 'transient' || how === 'auth') this.fastReads.pause();
      this.cloudFails++;
      // Counted for itself: one "too many requests" after an hour without internet is a first one, not a twentieth.
      this.cloudBusy = e instanceof CloudError && e.status === 429 ? this.cloudBusy + 1 : 0;
      if (this.cloudBusy) this.cloudNotBefore = Date.now() + Math.min(60, 3 * 2 ** (this.cloudBusy - 1)) * 60_000;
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
    if (this.stopped) return; // an answer that came after the stop changes nothing any more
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
    if (this.stopped) return Promise.reject(new Error('the plugin is stopping'));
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
      if (!this.stopped) await this.flushOnce();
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
      // A later change that fails puts the tile back to these values, not to the ones from before this change.
      this.beforeChange = (this.localCore && !this.localDown ? this.localCore : this.cloudCore) ?? this.beforeChange;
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

  /** The thermostat (its local reading) shows Daikin's Away temperatures on the ends its mode uses. */
  private showsAwayPair(): boolean {
    const l = this.o.local && !this.localDown ? this.localCore : undefined;
    if (!l) return false;
    const a = awaySetpoints(this.cloudRaw);
    const same = (x?: number, y?: number): boolean => x !== undefined && y !== undefined && Math.abs(x - y) < 0.06;
    if (l.mode === Mode.Cool) return same(l.coolSetpoint, a.cool);
    if (l.mode === Mode.Heat || l.mode === Mode.EmergencyHeat) return same(l.heatSetpoint, a.heat);
    return same(l.heatSetpoint, a.heat) && same(l.coolSetpoint, a.cool);
  }

  /** When Away was switched off from here (the thermostat follows some seconds later). */
  private awayOffAt = 0;

  /**
   * Is Daikin's Away in force for a change made now? Daikin's flag says so. On the home network the thermostat
   * itself is asked too, because it leaves Away by itself when a temperature is set on it: with the flag on, Away is
   * in force only while the thermostat still shows its Away temperatures. With the flag off, the one case is the 20
   * seconds after Away was switched off from here, while the thermostat still shows them. Everything else that
   * only looks like Away (a temperature set by hand to the Away value, a schedule period with the same numbers) is
   * not guessed: see freshAway().
   */
  private awayNow(): boolean {
    if (!this.o.cloud) return false;
    const flag = awayActive(this.cloudRaw);
    const local = !!this.o.local && !this.localDown && !!this.localCore;
    if (!local) return flag;
    const shows = this.showsAwayPair();
    return flag ? shows : shows && this.justLeftAway();
  }

  /**
   * The thermostat shows the Away temperatures, but Daikin's last reading (up to 3 minutes old) says "not Away":
   * Away may have been switched on in the Daikin app or by location a moment ago, or the numbers are simply the
   * same. Daikin is asked before the change is built, so that it is built on what is true.
   */
  async freshAway(): Promise<void> {
    if (!this.o.cloud || !this.snap.cloudOk || awayActive(this.cloudRaw)) return;
    if (!this.showsAwayPair() || this.justLeftAway()) return;
    const a = awaySetpoints(this.cloudRaw);
    const h = homeSetpoints(this.cloudRaw);
    const differs = (x?: number, y?: number): boolean => x === undefined || y === undefined || Math.abs(x - y) >= 0.06;
    if (!differs(a.heat, h.heat) && !differs(a.cool, h.cool)) return; // the same numbers: nothing to tell apart
    if (Date.now() - (this.snap.extrasUpdatedAt ?? 0) < 5000) return; // just asked
    if (Date.now() - this.lastCloudWrite >= this.cloudStaleMs) return this.soon(this.pollCloud());
    // Right after a change through Daikin its readings are not taken (they lag). The Away flag alone is asked
    // for: "Away on" from elsewhere is newer than anything sent from here.
    const c = this.o.cloud;
    const raw = await this.soon(c.session.data(c.deviceId));
    if (raw && hasValues(raw) && awayActive(raw))
      for (const k of ['geofencingAway', 'schedOverride', 'hspAway', 'cspAway'])
        if (raw[k] !== undefined) this.cloudRaw[k] = raw[k];
  }

  /** A reading that a change waits for: a few seconds at most, then the change goes on with what is known. */
  private soon<T>(p: Promise<T>, ms = 3000): Promise<T | undefined> {
    return Promise.race([p.catch(() => undefined), new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]);
  }

  private reask?: NodeJS.Timeout;
  /**
   * Daikin answered with values from before a change: it is asked once more a little later. One such question at
   * a time, however many readings (routine ones, those for a watched page) found the same thing meanwhile.
   */
  private askAgain(): void {
    if (this.stopped || this.reask) return;
    this.reask = setTimeout(() => {
      this.reask = undefined;
      void this.pollCloud();
    }, this.cloudStaleMs + 1000);
  }

  /** Away was switched off from here, and the thermostat has not shown anything else since (3 minutes at most). */
  private justLeftAway(): boolean {
    return this.awayOffAt > 0 && Date.now() - this.awayOffAt < 180_000;
  }

  /**
   * A change is built on the last reading and carries the values it does not change along. A reading that is old
   * may miss what was set at the wall or in the Daikin app since: then that would be put back. So an old reading
   * is taken again first when the change goes through Daikin alone (its readings are minutes apart).
   */
  private async freshBase(): Promise<void> {
    const now = Date.now();
    // On the home network the thermostat is read at the "Local refresh" rhythm (10 s unless set longer), and a
    // change is built on that reading: an extra one here would make every change wait behind it when the
    // thermostat has just gone silent.
    if (!!this.o.local && !this.localDown) return;
    if (!this.o.cloud || !this.snap.cloudOk) return;
    if (now - this.lastCloudWrite < this.cloudStaleMs || now - (this.snap.extrasUpdatedAt ?? 0) < 10_000) return;
    await this.soon(this.pollCloud(), 1500);
  }

  /**
   * The values a change is built on. Normally what is shown. During Away the thermostat shows its Away
   * temperatures, but a change is saved as the Home temperatures: so it starts from the saved Home ones.
   */
  get controlCore(): CoreState | undefined {
    const core = this.snap.core;
    if (!core || !this.awayNow()) return core;
    const h = homeSetpoints(this.cloudRaw);
    return { ...core, heatSetpoint: h.heat ?? core.heatSetpoint, coolSetpoint: h.cool ?? core.coolSetpoint };
  }

  private async write(req: ControlRequest): Promise<void> {
    await this.freshAway();
    await this.freshBase();
    // An earlier change is still on its way to the thermostat through Daikin: this one follows the same way, so
    // that the earlier one cannot arrive after it and undo it.
    const onItsWay = !!this.viaCloud && Date.now() < this.viaCloud.until && this.snap.cloudOk;
    // What an earlier change sent through Daikin, and the thermostat does not show yet: kept for the one that
    // follows it the same way, so that its readings do not bring the old values back in between.
    this.viaBefore = this.viaCloud && Date.now() < this.viaCloud.until ? this.viaCloud : undefined;
    this.viaCloud = undefined; // what was kept for an earlier change must not overwrite this one
    const base = this.localCore && !this.localDown ? this.localCore : (this.cloudCore ?? this.snap.core)!;
    const mode = req.mode ?? base.mode;
    const changed =
      req.heatSetpoint !== undefined && req.coolSetpoint === undefined
        ? 'heat'
        : req.coolSetpoint !== undefined && req.heatSetpoint === undefined
          ? 'cool'
          : 'both';
    // Temperatures were asked for. A mode or fan change alone must not pause the schedule or end Away.
    const wantsTemp = changed !== 'both' || req.heatSetpoint !== undefined;
    // While Away the thermostat reports its Away temperatures. A new temperature ends Away (the thermostat does that
    // by itself on a local change, the Daikin app sends it), and what is sent is saved as the Home temperatures. So
    // the end that was not changed comes from the saved Home value, never from the Away one.
    const away = this.awayNow();
    // (Also while "Away on" is on its way to the thermostat: what it shows then is about to be replaced.)
    const home = away || this.viaBefore?.away ? homeSetpoints(this.cloudRaw) : {};
    const sp = resolveSetpoints(
      {
        heat: req.heatSetpoint ?? home.heat ?? base.heatSetpoint,
        cool: req.coolSetpoint ?? home.cool ?? base.coolSetpoint,
      },
      base.limits,
      base.deadband,
      mode,
      changed,
    );
    // Only a mode that is asked for is checked: the one the thermostat is in already needs no permission.
    if (req.mode !== undefined && req.mode !== base.mode && !base.availableModes.includes(mode))
      throw new Error(`mode ${mode} is not available on this system`);

    const local = this.o.local;
    // The thermostat has just stopped answering and Daikin is reachable: do not wait for more time-outs first.
    const failing = (this.localFails > 0 || onItsWay) && !!this.o.cloud && this.snap.cloudOk;
    const canLocal = !!local && !this.localDown;
    if (canLocal && failing) {
      try {
        await this.writeCloud(req, mode, sp, wantsTemp, away, base);
        return;
      } catch (e) {
        // Daikin did not take it, and the thermostat itself may well answer: it is sent there after all.
        this.o.log.debug(`${this.label}: cloud write failed (${(e as Error).message}); sending it to the thermostat`);
      }
    }
    const useLocal = canLocal;
    // Daikin says Away is on. A mode or fan change alone then goes through Daikin (which leaves Away as it is) even
    // when the thermostat's temperatures do not match the Away pair known here: that pair may be out of date.
    const awayFlag = awayActive(this.cloudRaw);
    // A local change always carries both temperatures. During Away a mode or fan change goes through the cloud
    // first, which sends that one value only (as the Daikin app does) and leaves Away as it is. If the cloud does
    // not take it, it goes to the thermostat directly after all, with the Home temperatures.
    if ((away || awayFlag) && !wantsTemp && useLocal && this.snap.cloudOk) {
      try {
        await this.writeCloud(req, mode, sp, false, true, base);
        return;
      } catch (e) {
        this.o.log.warn(
          `${this.label}: the Daikin cloud did not take the change (${(e as Error).message}); sending it to the thermostat directly`,
        );
      }
    }
    if (local && useLocal) {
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
        const sentLocal = { mode, heatSetpoint: sp.heat, coolSetpoint: sp.cool, fan: req.fan };
        this.remember(sentLocal, 'local');
        // Daikin's copy too: if this connection is lost next, the tile and the next change come from that copy, and
        // its own reading from before this change must not come back for a while.
        this.lastLocalWrite = Date.now();
        const was = this.cloudCore;
        this.remember(sentLocal, 'cloud');
        this.ignoreCloudCoreUntil = Date.now() + this.cloudStaleMs;
        const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.06;
        // Only when the mode or a temperature really changed: a reading with the old ones can then be told apart.
        const changedSome =
          !!was && (was.mode !== mode || !near(was.heatSetpoint, sp.heat) || !near(was.coolSetpoint, sp.cool));
        // A guard that is still running (a temperature that ended Away a moment ago) is not lost by the next
        // change: a fan change keeps it as it is, another change carries its patch and its "before" along.
        const running = this.sentChange && Date.now() < this.sentChange.until ? this.sentChange : undefined;
        this.sentChange =
          was && changedSome
            ? {
                until: Date.now() + STALE_MS,
                before: [was.mode, was.heatSetpoint, was.coolSetpoint],
                sent: { mode, heatSetpoint: sp.heat, coolSetpoint: sp.cool },
                by: 'local',
                patch: running?.patch,
                earlier: running ? [running.before, ...(running.earlier ?? [])].slice(0, 4) : undefined,
              }
            : running;
        // The thermostat keeps what it was sent as its Home temperatures: Daikin's copy of them here follows, so
        // that a change during a later Away starts from these and not from older ones.
        if (wantsTemp && !awayFlag && this.cloudRaw.hspHome !== undefined)
          Object.assign(this.cloudRaw, { hspHome: sp.heat, cspHome: sp.cool });
        if (away) {
          // Both temperatures went out, so show both: the end that was not changed is the Home one now.
          if (this.snap.core) this.snap.core = { ...this.snap.core, heatSetpoint: sp.heat, coolSetpoint: sp.cool };
          // With a new temperature the thermostat ends Away and keeps these as its Home temperatures (measured).
          // After a mode or fan change alone, the next cloud reading tells whether Away is still on.
          if (wantsTemp && awayFlag) {
            const ended = { geofencingAway: false, hspHome: sp.heat, cspHome: sp.cool };
            // Daikin's next readings may still say "Away", with the Away temperatures: those are from before
            // this change too, also when Away was switched on only a moment ago and no reading has shown it.
            const aw = awaySetpoints(this.cloudRaw);
            const awayPair: [CoreState['mode'], number, number] = [
              base.mode,
              aw.heat ?? base.heatSetpoint,
              aw.cool ?? base.coolSetpoint,
            ];
            // Always a guard of its own for this (ten minutes, ended by the thermostat's own readings), whatever
            // guard was running: the values from before that one stay known with it.
            const g = this.sentChange;
            this.sentChange = {
              until: Date.now() + STALE_MS,
              before: awayPair,
              sent: { mode, heatSetpoint: sp.heat, coolSetpoint: sp.cool },
              by: 'local',
              patch: ended,
              earlier: g ? [g.before, ...(g.earlier ?? [])].slice(0, 5) : undefined,
            };
            this.awayEnded(ended);
          } else this.notify();
          this.lastCloudWrite = Date.now();
          setTimeout(() => void this.pollCloud(), this.cloudStaleMs + 1000);
        }
        setTimeout(() => {
          if (!this.changeWaiting()) this.holdCoreUntil = 0; // a newer change keeps its own values shown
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
    await this.writeCloud(req, mode, sp, wantsTemp, away, base);
  }

  /** Send a change through the Daikin cloud. Temperatures go out only when one was asked for. */
  private async writeCloud(
    req: ControlRequest,
    mode: CoreState['mode'],
    sp: { heat: number; cool: number },
    wantsTemp: boolean,
    away: boolean,
    base: CoreState,
  ): Promise<void> {
    if (!this.o.cloud) throw new Error('thermostat is not reachable on the local network');
    // With the temperatures goes "Away off" when Away is on.
    const patch = controlToCloudPatch(
      { mode: req.mode, fan: req.fan, ...(wantsTemp ? { heatSetpoint: sp.heat, coolSetpoint: sp.cool } : {}) },
      this.cloudRaw,
    );
    await this.cloudWrite(patch);
    if (!this.changeWaiting()) this.holdCoreUntil = 0;
    this.ignoreCloudCoreUntil = Date.now() + this.cloudStaleMs;
    // The thermostat gets this from Daikin a moment later. Until its own answer shows it (or 20 s have passed), what
    // was sent stays on its readings, so that neither the tile nor the next change falls back to the old values.
    if (this.o.local) {
      // When the thermostat shows these values already, their arrival cannot be seen: then some seconds are waited
      // before a change may go to it directly again (it would be overtaken by this one arriving late).
      const l = this.localCore;
      const close = (a: number, b: number): boolean => Math.abs(a - b) < 0.06;
      const shownAlready =
        !!l &&
        l.mode === mode &&
        (req.fan === undefined || l.fan === req.fan) &&
        (!wantsTemp || (close(l.heatSetpoint, sp.heat) && close(l.coolSetpoint, sp.cool)));
      const kept = this.viaBefore;
      this.viaCloud = {
        until: Date.now() + VIA_CLOUD_MS,
        mode,
        fan: req.fan ?? kept?.fan,
        heat: wantsTemp ? sp.heat : kept?.heat,
        cool: wantsTemp ? sp.cool : kept?.cool,
        notBefore: shownAlready ? Date.now() + 10_000 : undefined,
      };
    }
    const sent = { mode, ...(wantsTemp ? { heatSetpoint: sp.heat, coolSetpoint: sp.cool } : {}), fan: req.fan };
    this.cloudCore ??= base;
    // Daikin can still answer with the values from before this change at its next reading. Such a reading does not
    // replace what was sent; it is asked again until the guard ends (about a minute).
    const was = this.cloudCore;
    const after = {
      mode,
      heatSetpoint: wantsTemp ? sp.heat : was.heatSetpoint,
      coolSetpoint: wantsTemp ? sp.cool : was.coolSetpoint,
    };
    const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.06;
    const changedSome =
      was.mode !== after.mode ||
      !near(was.heatSetpoint, after.heatSetpoint) ||
      !near(was.coolSetpoint, after.coolSetpoint);
    // A change that follows another within the time Daikin can lag: a reading may still show what was there
    // before the first one. Those values, and what the first one sent, stay known with this change.
    const prev =
      this.sentChange && this.sentChange.by === 'cloud' && Date.now() < this.sentChange.until
        ? this.sentChange
        : undefined;
    this.sentChange =
      changedSome || prev
        ? {
            until: Date.now() + this.cloudStaleMs * 3 + 5000,
            before: [was.mode, was.heatSetpoint, was.coolSetpoint],
            sent: after,
            by: 'cloud',
            patch: { ...prev?.patch, ...patch },
            earlier: prev ? [prev.before, ...(prev.earlier ?? [])].slice(0, 4) : undefined,
          }
        : undefined;
    this.remember(sent, 'cloud');
    this.remember(sent, 'local'); // the thermostat has it too; the next local change starts from it
    // Both temperatures went out: show both (during Away the end that was not changed is the Home one now).
    if (wantsTemp && this.snap.core)
      this.snap.core = { ...this.snap.core, heatSetpoint: sp.heat, coolSetpoint: sp.cool };
    // (Also when the thermostat does not show Away yet: "Away on" was sent a moment ago and this ends it.)
    if (wantsTemp && (away || patch.geofencingAway === false)) this.awayEnded(patch);
    else {
      Object.assign(this.cloudRaw, patch);
      if (wantsTemp) this.notify();
    }
    // Daikin's server answers with old values for a while after a change. The thermostat itself does not: where it
    // can be reached on the home network, ask it shortly, which costs Daikin nothing.
    if (this.o.local) setTimeout(() => void this.pollLocal(), LOCAL_AFTER_CLOUD_MS);
    setTimeout(() => void this.pollCloud(), this.cloudStaleMs + 1000);
  }

  /**
   * A change was sent (to the thermostat on the home network, or to Daikin). Daikin's next reading can still have
   * exactly the values from before it: it has not heard from the thermostat yet (the thermostat lost its Wi-Fi
   * right after), or it is simply slow. Such a reading is not newer than what was sent: the sent values stay. Any
   * other reading is taken as it is. The guard ends by itself: after 10 minutes for a local change, after two more
   * readings for a cloud change, and at once when another change is sent or the thermostat itself shows otherwise.
   */
  private sentChange?: {
    until: number;
    before: [CoreState['mode'], number, number];
    sent: { mode: CoreState['mode']; heatSetpoint: number; coolSetpoint: number };
    by: Source;
    /** How often Daikin was asked again because of this change. */
    asked?: number;
    /** What went to Daikin (or what the change means for Daikin's Away and Home values). */
    patch?: Record<string, unknown>;
    /** The values before the changes just before this one: Daikin can answer with those too, while it lags. */
    earlier?: [CoreState['mode'], number, number][];
  };
  /** Is this reading one from before the change (or from before the ones right before it)? */
  private fromBefore(c: NonNullable<ThermostatDevice['sentChange']>, read: CoreState | undefined): boolean {
    if (!read) return false;
    const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.06;
    return [c.before, ...(c.earlier ?? [])].some(
      ([mode, heat, cool]) => read.mode === mode && near(read.heatSetpoint, heat) && near(read.coolSetpoint, cool),
    );
  }
  private overSentChange(read: CoreState | undefined): CoreState | undefined {
    const c = this.sentChange;
    if (!c || !read) return read;
    const old = this.fromBefore(c, read);
    if (Date.now() >= c.until || !old) {
      this.sentChange = undefined;
      return read;
    }
    // Sent through Daikin and still not there: ask once more a little later.
    if (c.by === 'cloud') this.askAgain();
    return { ...read, ...c.sent };
  }

  /** A change is waiting to be sent or is being collected. */
  private changeWaiting(): boolean {
    return !!this.pendingTimer || this.pendingWaiters.length > 0;
  }

  /** A new temperature ended Away: keep that until the next cloud reading confirms it. */
  private awayEnded(patch: Record<string, unknown>): void {
    Object.assign(this.cloudRaw, patch);
    this.snap.extras = { ...this.snap.extras, away: false, schedule: scheduleState(this.cloudRaw) };
    this.o.log.info(`${this.label}: the new temperature ended Daikin's Away, as it does in the Daikin app.`);
    this.notify();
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
    }, this.cloudStaleMs + 1000);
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
      await this.cloudWrite({ tempDeltaMin: c });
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
    if (this.stopped) throw new Error('the plugin is stopping');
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
        const scheduleWasOn = this.scheduleBeforeAway ?? this.cloudRaw.schedEnabled === true;
        patch = field === 'away' ? awayPatch(!!v, resumeSchedule, scheduleWasOn) : schedulePatch(!!v);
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
        const wanted = this.o.humidityGap?.();
        if (wanted !== undefined && wanted < 10 && typeof this.cloudRaw.humDeltaMin !== 'number' && !this.gapNoted) {
          this.gapNoted = true;
          this.o.log.info(
            `${this.label}: this thermostat does not report a smaller humidity distance, so 10% is kept.`,
          );
        }
        patch = humidityPatch(x.humidity.field, Number(v), this.cloudRaw, wanted);
        next = { humidity: { ...x.humidity, target: patch[x.humidity.field] as number } };
        break;
      }
    }
    if (field === 'away' && v) {
      // A scene can carry a temperature together with "Away on". The temperature goes first: sent after Away, it
      // would end Away again (that is what a new temperature does at Daikin).
      await new Promise((r) => setTimeout(r, 150));
      for (let i = 0; i < 50 && (this.changeWaiting() || this.writing); i++)
        await new Promise((r) => setTimeout(r, 100));
    }
    const wasAway = awayActive(this.cloudRaw);
    // Away reaches the thermostat through Daikin some seconds later. From the moment it is sent, a temperature or
    // mode set after it follows the same way, so that it cannot get there first and be overtaken.
    const cur = this.snap.core;
    const still = this.viaCloud && Date.now() < this.viaCloud.until ? this.viaCloud : undefined;
    const onWay =
      this.o.local && cur && field === 'away'
        ? (this.viaCloud = {
            until: Date.now() + VIA_CLOUD_MS + 15_000,
            mode: still?.mode ?? cur.mode,
            fan: still?.fan,
            // With "Away on" the thermostat will show its Away temperatures: temperatures of a change before it
            // are not kept over its readings (they could never be seen to arrive). With "Away off" they are.
            heat: v ? undefined : still?.heat,
            cool: v ? undefined : still?.cool,
            away: !!v,
            // Its arrival cannot be seen when the thermostat shows that already, when Daikin says it is so
            // already (the last reading of the thermostat may be from before an earlier "Away" got there), or
            // when Daikin's answers do not name the Away temperatures.
            notBefore:
              this.showsAwayPair() === !!v ||
              wasAway === !!v ||
              typeof this.cloudRaw.hspAway !== 'number' ||
              (!!v && !!still) // an earlier change is still on its way: what the thermostat shows is not the news
                ? Date.now() + 10_000
                : undefined,
          })
        : undefined;
    try {
      await this.cloudWrite(patch);
    } catch (e) {
      if (onWay && this.viaCloud === onWay) this.viaCloud = still; // what was on its way before still is
      throw e;
    }
    if (onWay && this.viaCloud === onWay) onWay.until = Date.now() + VIA_CLOUD_MS;
    Object.assign(this.cloudRaw, patch);
    if (field === 'away' || field === 'schedule') {
      this.sentChange = undefined;
      if (wasAway && !awayActive(this.cloudRaw)) {
        // Away is off: the Home temperatures are in force again. The thermostat follows in some seconds (awayNow
        // covers that), and Daikin's copy here is set to them now, so that a change through the cloud in the
        // meantime is not built on the Away temperatures.
        this.awayOffAt = Date.now();
        const h = homeSetpoints(this.cloudRaw);
        if (this.cloudCore && h.heat !== undefined && h.cool !== undefined) {
          this.cloudCore = { ...this.cloudCore, heatSetpoint: h.heat, coolSetpoint: h.cool };
          this.ignoreCloudCoreUntil = Date.now() + this.cloudStaleMs;
          if (this.snap.coreSource === 'cloud') this.snap.core = this.cloudCore;
        }
      }
    }
    // A schedule switched by the plugin itself counts at once, also during Away: switched off there, it must not
    // come back on when Away ends.
    if (field === 'schedule') this.noteSchedule(!!v);
    this.snap.extras = { ...this.snap.extras, ...next };
    this.notify();
    // Away and Schedule change the temperatures in use: show them soon, not at the next routine check.
    if (field === 'away' || field === 'schedule') setTimeout(() => void this.pollLocal(), 2000);
    setTimeout(() => void this.pollCloud(), this.cloudStaleMs + 1000);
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
