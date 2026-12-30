import type { API, Characteristic as Char, CharacteristicValue, PlatformAccessory, Service as Svc } from 'homebridge';
import { ThermostatDevice } from '../core/device.js';
import { HUMIDITY_LIMITS, HUMIDITY_STEP } from '../cloud/cloudMap.js';

const HUMIDITY_READD_DELAY_MS = 60_000;
import { normaliseSetpoint, ozonePpbToUgm3 } from '../core/temperature.js';
import { AirQuality, CoreState, DeviceSnapshot, FilterStatus, HumidityTarget, Mode, Running } from '../core/types.js';
import { newStoredFaults, raisesAlert } from '../core/faultCodes.js';
import { resend } from './resend.js';
import {
  AutoCleanSettings,
  AutoCleanState,
  autoCleanStep,
  markAutoStarted,
  oneCleanTap,
  particlesForAuto,
} from '../core/autoClean.js';

export interface Features {
  /** Circulate Air. Not set: only where the tile already exists (an earlier version made it by default). */
  fan?: boolean;
  emergencyHeatSwitch: boolean;
  outdoorSensors: boolean;
  airQuality: boolean;
  filter: boolean;
  humidity: boolean;
  oneClean: boolean;
  /** Cloud items say "No Response" while the Daikin cloud is unreachable (instead of only a fault mark). */
  cloudNoResponse: boolean;
  /** "System Problem" occupancy sensor (notifications in Apple Home). */
  problemAlert: boolean;
  /** Read-only Heating / Cooling / Fan sensors for automations. */
  stateSensors: boolean;
  /** Daikin's Away and Schedule as switches (opt-in). */
  awaySwitch: boolean;
  scheduleSwitch: boolean;
  /** Turning Away off also returns to the schedule. */
  resumeAfterAway: boolean;
  /** A "Reset Filter" switch (Apple Home shows no reset for filters); it turns itself off after resetting. */
  filterResetSwitch: boolean;
  /**
   * Circulate Air, One Clean and Emergency Heat as their own accessories (own tiles from the start).
   * Off: they sit inside the thermostat, and Apple Home's "Show as Separate Tiles" splits them on request.
   */
  separateTiles: boolean;
}

/** Parts that can live in their own accessory (Features.separateTiles). */
export type SeparablePart = 'fan' | 'oneclean-ap' | 'emheat';

/**
 * Where a separable part lives: its own accessory, or undefined for "inside the thermostat".
 * 'get' creates the own accessory when the option is on; 'drop' removes it (part not wanted, or option off);
 * 'peek' only looks. 'saved' says whether such an accessory exists at all, also with the option off.
 */
export type PartHost = (
  part: SeparablePart,
  name: string,
  mode: 'get' | 'drop' | 'peek' | 'saved',
) => PlatformAccessory | undefined;

type ServiceType = API['hap']['Service']['Switch'];

const SEPARABLE: SeparablePart[] = ['fan', 'oneclean-ap', 'emheat'];
/** Parts that go wherever One Clean is (Apple Home shows a filter only on an air purifier). */
const FOLLOWS_PURIFIER = ['filter', 'filterreset'];

const MODEL_NAMES: Record<string, string> = {
  ONETOUCH: 'ONE touch (DTST-TOU-A)',
  ONEPLUS: 'ONE+ (DTST-ONE-DA)',
  ONELITE: 'ONE lite',
};

/** Extras are considered stale (StatusFault) after this long without a cloud update. */
const STALE_MS = 30 * 60_000;

/**
 * One accessory per thermostat. The Thermostat service is primary; fan, emergency heat, indoor air-quality
 * services are linked to it so Apple Home groups them inside one tile. Service names are fixed (no live values).
 */
export class ThermostatAccessory {
  private readonly S: API['hap']['Service'];
  private readonly C: API['hap']['Characteristic'];
  private readonly thermo: Svc;
  private fan?: Svc;
  private emHeat?: Svc;
  private outTemp?: Svc;
  private outHum?: Svc;
  private aqIn?: Svc;
  private aqOut?: Svc;
  private filterSvc?: Svc;
  private filterReset?: Svc;
  private oneClean?: Svc;
  private away?: Svc;
  private schedule?: Svc;
  private problem?: Svc;
  private stHeat?: Svc;
  private stCool?: Svc;
  private stFan?: Svc;
  private problemUntil = 0;
  private problemText?: string;
  private lastActiveKey = '';
  private readonly auto: AutoCleanState;
  private lastAutoReading = 0;
  private lastPropsKey = '';

  constructor(
    private readonly api: API,
    readonly accessory: PlatformAccessory,
    private readonly device: ThermostatDevice,
    private readonly features: Features,
    private readonly log: { info(m: string): void; warn(m: string): void },
    private readonly autoOpts: {
      state?: AutoCleanState;
      save(s: AutoCleanState): void;
      settings: AutoCleanSettings;
      faultSeen?: () => number | undefined;
      saveFaultSeen?: (at: number) => void;
      partHost?: PartHost;
      /** A Daikin login is set, so the cloud is expected even while it is not connected (e.g. down at start-up). */
      cloudExpected?: () => boolean;
    },
  ) {
    this.partHost = autoOpts.partHost;
    this.auto = autoOpts.state ?? { armed: false, starts: 0 };
    this.S = api.hap.Service;
    this.C = api.hap.Characteristic;
    const { S, C } = this;

    this.thermo = accessory.getService(S.Thermostat) ?? accessory.addService(S.Thermostat, accessory.displayName);
    this.thermo.setPrimaryService(true);
    this.thermo.getCharacteristic(C.TargetHeatingCoolingState).onSet((v) => this.track(this.setMode(v as number)));
    this.thermo.getCharacteristic(C.TargetTemperature).onSet((v) => this.track(this.setTarget(v as number)));
    this.thermo
      .getCharacteristic(C.HeatingThresholdTemperature)
      .onSet((v) => this.track(this.setThreshold('heat', v as number)));
    this.thermo
      .getCharacteristic(C.CoolingThresholdTemperature)
      .onSet((v) => this.track(this.setThreshold('cool', v as number)));
    this.thermo.getCharacteristic(C.TemperatureDisplayUnits).onSet(() => {
      // The units follow the thermostat's own setting and cannot be changed from here: say so, not "done".
      this.redrawIn(50);
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.READ_ONLY_CHARACTERISTIC);
    });
    // Indoor humidity is added with its first reading (renderCore), so it never shows a made-up 0 %.
    for (const ch of [
      C.CurrentTemperature,
      C.TargetTemperature,
      C.HeatingThresholdTemperature,
      C.CoolingThresholdTemperature,
      C.CurrentHeatingCoolingState,
      C.TargetHeatingCoolingState,
      C.TemperatureDisplayUnits,
    ]) {
      const c = this.thermo.getCharacteristic(ch);
      c.onGet(this.resend.guard(c, () => this.requireCore(ch)));
    }

    device.on('update', (s: DeviceSnapshot) => this.render(s));
    // Also without a reading yet: the tiles Homebridge saved (Circulate Air, Emergency Heat, Away...) get their
    // handlers now, so that none of them answers by itself with a saved value or takes a command that goes nowhere.
    this.render(device.snap);
  }

  /** Feature switches changed in the settings screen: add/remove tiles now, without a restart. */
  refresh(): void {
    this.render(this.device.snap);
  }

  /** One Clean Auto settings changed in the settings screen. */
  setAutoSettings(s: AutoCleanSettings): void {
    this.autoOpts.settings = s;
  }

  /** Who started the One Clean cycle that is running now (for the history). */
  /** One line for the settings screen while the System Problem sensor is on. */
  get problemSummary(): string | undefined {
    return this.isProblem() ? this.problemText : undefined;
  }

  private isProblem(): boolean {
    const sys = this.device.snap.extras.system;
    // As in the Daikin app, only a critical fault raises the alert. Minor ones stay in the log and on the page.
    return !!sys && (raisesAlert(sys.activeFaults) || Date.now() < this.problemUntil);
  }

  private renderProblem(snap: DeviceSnapshot): void {
    const sys = snap.extras.system;
    if (sys && snap.cloudOk) {
      const active = sys.activeFaults
        .map((f) => `${f.unit} ${f.level} fault ${f.code}${f.info ? ` (${f.info.hex}: ${f.info.message})` : ''}`)
        .join(', ');
      if (active !== this.lastActiveKey) {
        if (raisesAlert(sys.activeFaults))
          this.log.warn(`${this.accessory.displayName}: Daikin reports a system fault now: ${active}.`);
        else if (active) this.log.info(`${this.accessory.displayName}: Daikin reports a minor fault: ${active}.`);
        else if (this.lastActiveKey) this.log.info(`${this.accessory.displayName}: the system fault has cleared.`);
        this.lastActiveKey = active;
        if (active) this.problemText = `Reported now: ${active}`;
      }
      const newest = sys.faults[0];
      const seen = this.autoOpts.faultSeen?.();
      if (newest && seen === undefined)
        this.autoOpts.saveFaultSeen?.(newest.at); // first run: older faults never alert
      else if (newest && seen !== undefined && newest.at > seen) {
        this.autoOpts.saveFaultSeen?.(newest.at);
        const what = (f: (typeof sys.faults)[number]): string =>
          `code ${f.code}${f.info ? ` (${f.info.hex}: ${f.info.message})` : ''}${f.unit ? ` on the ${f.unit.toLowerCase()}` : ''}, ${new Date(f.at).toLocaleString()}`;
        // As for active faults: only a critical entry raises the alert. A minor one is in the log and on the page.
        const { alert, minor } = newStoredFaults(sys.faults, seen);
        for (const f of minor)
          this.log.info(`${this.accessory.displayName}: new minor entry in Daikin's fault list: ${what(f)}.`);
        if (alert) {
          this.problemUntil = Date.now() + 60 * 60_000;
          this.problemText = `New in Daikin's fault list: ${what(alert)}`;
          this.log.warn(
            `${this.accessory.displayName}: ${this.problemText}. Check the thermostat's alerts for details.`,
          );
        }
      }
    }
    // Without a reading of Daikin's fault list the saved state stays: "no problem" would be made up.
    if (sys) this.problem?.updateCharacteristic(this.C.OccupancyDetected, this.isProblem() ? 1 : 0);
  }

  private renderStates(running: number): void {
    const { C } = this;
    this.stHeat?.updateCharacteristic(
      C.OccupancyDetected,
      running === Running.Heating || running === Running.AuxHeat ? 1 : 0,
    );
    this.stCool?.updateCharacteristic(
      C.OccupancyDetected,
      running === Running.Cooling || running === Running.Dehumidifying ? 1 : 0,
    );
    this.stFan?.updateCharacteristic(C.OccupancyDetected, running === Running.Fan ? 1 : 0);
  }

  /** Whether the Circulate Air tile is there, for the settings screen (its switch shows what Apple Home has). */
  get fanShown(): boolean {
    return !!this.fan;
  }

  get oneCleanBy(): 'auto' | 'manual' | undefined {
    if (!this.device.snap.extras.oneCleanActive) return undefined;
    return this.auto.autoStartedAt !== undefined ? 'auto' : 'manual';
  }
  get oneCleanAuto(): boolean {
    return this.auto.armed;
  }

  /** Draw the tiles again a moment later. An error in a timer would stop Homebridge, so it ends here in the log. */
  private redrawIn(ms: number): void {
    setTimeout(() => this.safely(() => this.render(this.device.snap)), ms);
  }
  private safely(f: () => void): void {
    try {
      f();
    } catch (e) {
      this.log.warn(`${this.accessory.displayName}: could not redraw a tile: ${(e as Error).message}`);
    }
  }

  /** HomeKit should show "No Response" when we truly have nothing, instead of made-up values. */
  private requireCore(ch: typeof Char.CurrentTemperature, s: Svc = this.thermo): CharacteristicValue {
    const v = s.getCharacteristic(ch).value;
    if (this.noData()) this.noResponse();
    return v as CharacteristicValue;
  }

  /** No reading of the thermostat yet (just started), or none for a long time. */
  private noData(): boolean {
    return !this.device.snap.core || this.device.stale;
  }

  private noResponse(): never {
    throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  private ensure(
    current: Svc | undefined,
    want: boolean,
    type: ServiceType,
    name: string,
    subtype: string,
  ): Svc | undefined {
    const separable = SEPARABLE.includes(subtype as SeparablePart);
    // The Air Filter follows One Clean into its own accessory (Apple Home shows filters only on air purifiers).
    const own = separable
      ? this.partHost?.(subtype as SeparablePart, name, want ? 'get' : 'drop')
      : FOLLOWS_PURIFIER.includes(subtype)
        ? this.purifierHost()
        : undefined;
    const host = own ?? this.accessory;
    const unbind = (): void => {
      for (const k of [...this.bound])
        if (k === subtype || k === `get:${subtype}` || k.startsWith(`${subtype}:`) || k.startsWith(`get:${subtype}:`))
          this.bound.delete(k);
    };
    // A separable part may sit in the other place (the option was switched): take it out there first.
    if (separable || FOLLOWS_PURIFIER.includes(subtype)) {
      const inThermo = this.accessory.getServiceById(type, subtype);
      if (inThermo && (own || !want)) {
        this.accessory.removeService(inThermo);
        unbind();
        current = undefined;
      }
    }
    const existing = current && host.services.includes(current) ? current : host.getServiceById(type, subtype);
    if (!want) {
      if (existing) {
        host.removeService(existing);
        unbind();
      }
      return undefined;
    }
    if (existing) return existing;
    unbind();
    const s = host.addService(type, name, subtype);
    s.addOptionalCharacteristic(this.C.ConfiguredName);
    s.setCharacteristic(this.C.ConfiguredName, name);
    if (host === this.accessory) this.thermo.addLinkedService(s);
    else if (separable) s.setPrimaryService(true); // the part itself leads its own accessory; the filter never does
    return s;
  }

  /**
   * Apple Home shows a filter (badge and "Replace Filter") only for an air purifier, not for a thermostat. Link the
   * Air Filter to One Clean when both are in this accessory; otherwise keep it on the thermostat (Eve shows it there).
   */
  /** One Clean's own accessory, when Separate tiles has put it there. */
  private purifierHost(): PlatformAccessory | undefined {
    const acc = this.partHost?.('oneclean-ap', '', 'peek');
    return acc && this.oneClean && acc.services.includes(this.oneClean) ? acc : undefined;
  }

  private linkFilter(): void {
    for (const f of [this.filterSvc, this.filterReset]) {
      if (f) this.linkToPurifier(f);
    }
  }

  private linkToPurifier(f: Svc): void {
    const sameAcc = (a: Svc | undefined): boolean =>
      !!a && [this.accessory, this.purifierHost()].some((acc) => acc?.services.includes(a) && acc.services.includes(f));
    const purifier = sameAcc(this.oneClean) ? this.oneClean : undefined;
    if (!purifier && !this.accessory.services.includes(f)) return;
    const owner = purifier ?? this.thermo;
    if (purifier && !this.accessory.services.includes(purifier) && !purifier.isPrimaryService) {
      purifier.setPrimaryService(true); // One Clean, not the filter, leads its own accessory
      f.setPrimaryService(false);
      announceConfig(purifier);
    }
    const other = owner === this.thermo ? purifier : this.thermo;
    if (other?.linkedServices.includes(f)) other.removeLinkedService(f);
    if (!owner.linkedServices.includes(f)) {
      owner.addLinkedService(f);
      announceConfig(owner);
    }
  }

  private render(snap: DeviceSnapshot): void {
    const { C, S } = this;
    const core = snap.core;
    const x = snap.extras;
    const info = this.accessory.getService(S.AccessoryInformation)!;
    info.updateCharacteristic(C.Manufacturer, 'Daikin');
    if (x.model || this.accessory.context.model) {
      const m = (x.model ?? this.accessory.context.model) as string;
      info.updateCharacteristic(C.Model, MODEL_NAMES[m.toUpperCase()] ?? m);
    }
    // Daikin leaves the thermostat's own serial empty (it reports the outdoor unit's and air handler's only):
    // show the thermostat's MAC address, its own unique ID, instead of Homebridge's "Default-SerialNumber".
    const ctx = this.accessory.context as { mac?: string; cloudId?: string };
    const serial = x.serial || (ctx.mac ? ctx.mac.toUpperCase() : undefined) || ctx.cloudId;
    if (serial && serial.length > 1) info.updateCharacteristic(C.SerialNumber, serial);
    const fw = x.firmware ?? (this.accessory.context.firmware as string | undefined);
    if (fw && /^\d+(\.\d+){0,2}$/.test(fw)) info.updateCharacteristic(C.FirmwareRevision, fw);

    if (core) this.renderCore(core);

    // Optional services; cloud-only ones appear once the cloud has provided data for them.
    const has = (sub: string): boolean =>
      this.accessory.services.some((sv) => sv.subtype === sub) ||
      (SEPARABLE.includes(sub as SeparablePart) && !!this.partHost?.(sub as SeparablePart, '', 'peek')) ||
      (FOLLOWS_PURIFIER.includes(sub) && !!this.purifierHost()?.services.some((sv) => sv.subtype === sub));
    // Whether the system has these is only known with a reading. Until then a tile that Homebridge saved is kept
    // (never added), so that it has its handlers from the start and answers "No Response" instead of by itself.
    // Circulate Air is off unless it is switched on. A tile that an earlier version made (it was on by default
    // then) is kept until it is switched off, so that an update takes nothing out of anyone's scenes.
    // (Looked for also in its own accessory with "Separate tiles" just switched off: it is then moved back in.)
    const fanWanted = this.features.fan ?? (has('fan') || !!this.partHost?.('fan', '', 'saved'));
    this.fan = this.ensure(this.fan, fanWanted && (!!core || has('fan')), S.Fanv2, 'Circulate Air', 'fan');
    this.emHeat = this.ensure(
      this.emHeat,
      // Once shown it stays: the local and cloud mode lists can differ briefly when switching routes.
      this.features.emergencyHeatSwitch && (!!core?.availableModes.includes(Mode.EmergencyHeat) || has('emheat')),
      S.Switch,
      'Emergency Heat',
      'emheat',
    );
    // Cloud-only services appear once the cloud has provided data, and stay (no churn on restarts).
    // Outdoor readings live in their own accessory (OutdoorAccessory) since 0.1.0-dev.19: remove them from here.
    // Cloud-only tiles need Daikin: with a login that is set (also while it is not connected) they are kept, and
    // without one they are taken away instead of showing saved values for ever.
    const cloudSwitch = this.device.hasCloud || this.cloudExpected();
    this.outTemp = this.ensure(this.outTemp, false, S.TemperatureSensor, 'Outdoor Temperature', 'outtemp');
    this.outHum = this.ensure(this.outHum, false, S.HumiditySensor, 'Outdoor Humidity', 'outhum');
    this.aqIn = this.ensure(
      this.aqIn,
      this.features.airQuality && cloudSwitch && (!!x.aqIndoor || has('aqin')),
      S.AirQualitySensor,
      'Indoor Air Quality',
      'aqin',
    );
    this.aqOut = this.ensure(this.aqOut, false, S.AirQualitySensor, 'Outdoor Air Quality', 'aqout');
    // One Clean is an air purifier since 0.1.0-dev.20 (Off / On / Auto). Drop the old tile.
    this.ensure(undefined, false, S.Switch, '', 'oneclean');
    // Opt-in, and only with the cloud (the Local API has neither).
    // While the cloud is expected but not connected yet, x has no values: a switch that exists is kept (has),
    // none is added. Only without a Daikin login are they taken away.
    this.away = this.ensure(
      this.away,
      this.features.awaySwitch && cloudSwitch && (x.away !== undefined || has('away')),
      S.Switch,
      'Away',
      'away',
    );
    this.schedule = this.ensure(
      this.schedule,
      this.features.scheduleSwitch && cloudSwitch && (x.schedule !== undefined || has('schedule')),
      S.Switch,
      'Schedule',
      'schedule',
    );
    this.oneClean = this.ensure(
      this.oneClean,
      this.features.oneClean && cloudSwitch && (x.oneCleanActive !== undefined || has('oneclean-ap')),
      S.AirPurifier,
      'One Clean',
      'oneclean-ap',
    );
    this.filterSvc = this.ensure(
      this.filterSvc,
      this.features.filter && cloudSwitch && (!!x.filter || has('filter')),
      S.FilterMaintenance,
      'Air Filter',
      'filter',
    );
    this.filterReset = this.ensure(
      this.filterReset,
      this.features.filterResetSwitch && !!this.filterSvc,
      S.Switch,
      'Reset Filter',
      'filterreset',
    );
    this.linkFilter();
    // Daikin-reported faults: on while a unit reports one, and for an hour after a new entry in Daikin's fault list.
    this.problem = this.ensure(
      this.problem,
      this.features.problemAlert && cloudSwitch && (!!x.system || has('problem')),
      S.OccupancySensor,
      'System Problem',
      'problem',
    );
    // Read-only running-state sensors (sensors, not switches, so they can't be tapped by mistake).
    const st = this.features.stateSensors && (!!core || has('st-heat'));
    this.stHeat = this.ensure(this.stHeat, st, S.OccupancySensor, 'Heating', 'st-heat');
    this.stCool = this.ensure(this.stCool, st, S.OccupancySensor, 'Cooling', 'st-cool');
    this.stFan = this.ensure(this.stFan, st, S.OccupancySensor, 'Fan Running', 'st-fan');
    this.renderProblem(snap);
    if (core) this.renderStates(core.running);
    this.bindOnce();

    // Warning triangle on the cloud sensors (outdoor temperature/humidity, air quality) as soon as the Daikin cloud
    // is lost, or when their values are old. A fault flag only marks that tile; an error would mark the whole thermostat.
    const cloudLost = this.device.hasCloud && !snap.cloudOk && !!snap.extrasUpdatedAt;
    const stale = cloudLost || !snap.extrasUpdatedAt || Date.now() - snap.extrasUpdatedAt > STALE_MS ? 1 : 0;
    const names = this.accessory.context as { fanRenamed?: boolean };
    if (this.fan && !names.fanRenamed) {
      // The tile was renamed in 0.1.0-dev.12. Done once: a tile the user later names "Fan" keeps that name.
      if (this.fan.getCharacteristic(C.ConfiguredName).value === 'Fan')
        this.fan.setCharacteristic(C.ConfiguredName, 'Circulate Air').setCharacteristic(C.Name, 'Circulate Air');
      names.fanRenamed = true;
    }
    if (this.fan) this.renderSpeed(this.fan, x.fanSpeed);
    this.renderHumidity(x.humidity);
    if (core && this.fan) {
      this.fan.updateCharacteristic(C.Active, core.fan !== 0 ? 1 : 0); // 1 always on, 2 on schedule
      const blowing =
        core.running === Running.Cooling ||
        core.running === Running.Heating ||
        core.running === Running.Fan ||
        core.running === Running.AuxHeat ||
        core.running === Running.Dehumidifying ||
        core.fan === 1;
      this.fan.updateCharacteristic(C.CurrentFanState, blowing ? 2 : 1);
    }
    if (core && this.emHeat) this.emHeat.updateCharacteristic(C.On, core.mode === Mode.EmergencyHeat);
    if (x.away !== undefined) this.away?.updateCharacteristic(C.On, x.away);
    if (x.schedule !== undefined) this.schedule?.updateCharacteristic(C.On, x.schedule === 'following');
    if (this.outTemp && x.outdoorTemp !== undefined)
      this.outTemp.updateCharacteristic(C.CurrentTemperature, x.outdoorTemp);
    if (this.outTemp) this.outTemp.updateCharacteristic(C.StatusFault, stale);
    if (this.outHum && x.outdoorHum !== undefined)
      this.outHum.updateCharacteristic(C.CurrentRelativeHumidity, x.outdoorHum);
    if (this.outHum) this.outHum.updateCharacteristic(C.StatusFault, stale);
    if (this.aqIn) this.renderAq(this.aqIn, x.aqIndoor, stale, 'indoor');
    if (this.aqOut) this.renderAq(this.aqOut, x.aqOutdoor, stale, 'outdoor');
    if (this.filterSvc) this.renderFilter(this.filterSvc, x.filter);
    this.runAuto(snap);
    // Not before Daikin has said whether a cycle runs: "off" would be made up, and announced to Apple Home.
    if (this.oneClean && x.oneCleanActive !== undefined) this.renderOneClean(this.oneClean, x.oneCleanActive);
    this.renderCloudOutage(snap);
    this.bindOnce(); // values that this drawing added get their handlers now, not at the next reading
    this.resend.flush();
  }

  /** The cloud-only items and the characteristic Apple Home reads to show each one. */
  private cloudItems(): [Svc | undefined, typeof Char.On][] {
    const { C } = this;
    return [
      [this.outTemp, C.CurrentTemperature],
      [this.outHum, C.CurrentRelativeHumidity],
      [this.aqIn, C.AirQuality],
      [this.aqOut, C.AirQuality],
      [this.filterSvc, C.FilterChangeIndication],
      [this.oneClean, C.Active],
      [this.away, C.On],
      [this.schedule, C.On],
      [this.problem, C.OccupancyDetected],
    ];
  }

  private cloudDown(): boolean {
    const s = this.device.snap;
    return this.features.cloudNoResponse && (this.device.hasCloud || this.cloudExpected()) && !s.cloudOk;
  }

  /**
   * A cloud-only tile that is its own accessory (Separate tiles) has no thermostat tile to drag along: it answers
   * "No Response" whenever Daikin has not answered, whatever the option says.
   */
  private ownTileDown(s: Svc): boolean {
    const snap = this.device.snap;
    return !this.accessory.services.includes(s) && (!snap.cloudOk || !snap.extrasUpdatedAt);
  }

  /**
   * While the Daikin cloud is unreachable, its items answer "No Response" (Apple's own wording for
   * "can't reach this right now"). Thermostat control keeps working locally. They come back by themselves.
   */
  private wasCloudDown = false;
  private renderCloudOutage(snap: DeviceSnapshot): void {
    const down = this.cloudDown();
    if (down) {
      const err = new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      for (const [s, ch] of this.cloudItems()) if (s) s.getCharacteristic(ch).updateValue(err);
    } else if (this.wasCloudDown) {
      // Push the real values again so the tiles leave "No Response" right away.
      this.wasCloudDown = false;
      const x = snap.extras;
      const { C } = this;
      if (this.outTemp && x.outdoorTemp !== undefined)
        this.outTemp.getCharacteristic(C.CurrentTemperature).updateValue(x.outdoorTemp);
      if (this.outHum && x.outdoorHum !== undefined)
        this.outHum.getCharacteristic(C.CurrentRelativeHumidity).updateValue(x.outdoorHum);
      for (const [s, ch] of this.cloudItems()) {
        if (s && ch !== C.CurrentTemperature && ch !== C.CurrentRelativeHumidity)
          s.getCharacteristic(ch).updateValue(s.getCharacteristic(ch).value as CharacteristicValue);
      }
    }
    if (down) this.wasCloudDown = true;
  }

  /** Reads that were refused: their values are announced again once they can be read (see Resend). */
  private readonly resend = resend;
  private bound = new Set<string>();
  private bindOnce(): void {
    const { C } = this;
    const bind = (key: string, s: Svc | undefined, f: () => void) => {
      if (s && !this.bound.has(key)) {
        this.bound.add(key);
        f();
      }
    };
    // Reads of cloud items while the cloud is down: "No Response". The same while there is no reading of the
    // thermostat at all: its tile says "No Response" then, and no saved value may stand beside it as if it were read.
    for (const [s, ch] of this.cloudItems()) {
      if (!s) continue;
      const key = `get:${s.subtype}`;
      if (this.bound.has(key)) continue;
      this.bound.add(key);
      const c = s.getCharacteristic(ch);
      c.onGet(
        this.resend.guard(c, () => {
          if (this.noData() || this.cloudDown() || this.ownTileDown(s)) this.noResponse();
          return c.value;
        }),
      );
    }
    // Reads of the thermostat's own items (not the cloud's) while there is no reading of it: "No Response".
    const own: [string, Svc | undefined, typeof Char.On][] = [
      ['get:fan', this.fan, C.Active],
      ['get:fan:state', this.fan?.testCharacteristic(C.CurrentFanState) ? this.fan : undefined, C.CurrentFanState],
      ['get:emheat', this.emHeat, C.On],
      ['get:st-heat', this.stHeat, C.OccupancyDetected],
      ['get:st-cool', this.stCool, C.OccupancyDetected],
      ['get:st-fan', this.stFan, C.OccupancyDetected],
      [
        'get:humidity',
        this.thermo.testCharacteristic(C.CurrentRelativeHumidity) ? this.thermo : undefined,
        C.CurrentRelativeHumidity,
      ],
    ];
    for (const [key, s, ch] of own)
      bind(key, s, () => {
        const c = s!.getCharacteristic(ch);
        c.onGet(this.resend.guard(c, () => this.requireCore(ch, s)));
      });
    // The other values of the cloud tiles (state, life, speed): the same answer as their main value.
    const others: [string, Svc | undefined, typeof Char.On][] = [
      ['get:oneclean-ap:current', this.oneClean, C.CurrentAirPurifierState],
      ['get:oneclean-ap:target', this.oneClean, C.TargetAirPurifierState],
      [
        'get:filter:life',
        this.filterSvc?.testCharacteristic(C.FilterLifeLevel) ? this.filterSvc : undefined,
        C.FilterLifeLevel,
      ],
      ['get:fan:speed', this.fan?.testCharacteristic(C.RotationSpeed) ? this.fan : undefined, C.RotationSpeed],
    ];
    for (const [key, s, ch] of others)
      bind(key, s, () => {
        const c = s!.getCharacteristic(ch);
        c.onGet(
          this.resend.guard(c, () => {
            // Circulate Air's own tile works without Daikin (on/off is the thermostat's): its speed keeps the last
            // value there, so that the whole tile does not say "No Response" while the fan can be switched.
            if (this.noData() || this.cloudDown() || (s !== this.fan && this.ownTileDown(s!))) this.noResponse();
            return c.value;
          }),
        );
      });
    bind('fan', this.fan, () =>
      this.fan!.getCharacteristic(C.Active).onSet((v) => {
        if (!this.device.snap.core) this.noResponse(); // nothing to send it to: say so instead of "done"
        const want = v === 1 ? 1 : 0;
        const cur = this.device.snap.core?.fan;
        if (want === 1 && cur !== undefined && cur !== 0) return this.nothingToSend(); // already circulating: keep it
        return this.run(this.device.control({ fan: want }));
      }),
    );
    bind('emheat', this.emHeat, () =>
      this.emHeat!.getCharacteristic(C.On).onSet((v) => {
        if (!this.device.snap.core) this.noResponse();
        const core = this.device.snap.core;
        const ctx = this.accessory.context as { modeBeforeEmHeat?: Mode; emHeatFromOff?: boolean };
        let mode = emergencyHeatTarget(core?.mode, !!v, ctx.modeBeforeEmHeat, core?.availableModes);
        if (mode === undefined) return this.nothingToSend();
        // Switched on here while the system was Off: switching it off goes back to Off, not to the last mode used.
        // Noted only once the thermostat took it, and dropped as soon as a reading shows emergency heat has ended
        // (renderCore), so that it can never send "Off" for emergency heat that was started some other way.
        const fromOff = !!v && core?.mode === Mode.Off;
        // The note counts only in the run that made it: after a restart nothing says what happened meanwhile.
        if (!v && ctx.emHeatFromOff && this.emHeatNotedAt > 0) mode = Mode.Off;
        return this.run(this.device.control({ mode })).then(() => {
          ctx.emHeatFromOff = fromOff;
          this.emHeatNotedAt = Date.now();
          this.api.updatePlatformAccessories([this.accessory]);
        });
      }),
    );
    bind('away', this.away, () =>
      this.away!.getCharacteristic(C.On).onSet(async (v) => {
        if (v) {
          // A "Leaving" scene can carry a temperature or a mode together with "Away on". Those are sent first and
          // Away last, in whatever order they are handled: a temperature sent after it would end Away again.
          await new Promise((r) => setTimeout(r, 30));
          await Promise.allSettled([...this.changes]);
        }
        return this.run(this.device.cloudSet('away', !!v, this.features.resumeAfterAway));
      }),
    );
    bind('schedule', this.schedule, () =>
      this.schedule!.getCharacteristic(C.On).onSet((v) => this.run(this.device.cloudSet('schedule', !!v))),
    );
    bind('oneclean-ap', this.oneClean, () => {
      const s = this.oneClean!;
      s.getCharacteristic(C.Active).onSet((v) => this.setOneCleanActive(v === 1));
      s.getCharacteristic(C.TargetAirPurifierState).onSet((v) => this.setOneCleanAuto(v === 1));
    });
    // Also while the cloud is expected but not connected and the speed is still there (kept by renderSpeed): a
    // change then gets an error like Away and Schedule do, instead of being taken and lost.
    const speedShown =
      this.device.hasCloud || (this.cloudExpected() && !!this.fan?.testCharacteristic(C.RotationSpeed));
    // Only once the speed is there (renderSpeed makes it with the first speed Daikin reports): asking for it here
    // would create it with a made-up 0 %.
    bind('fan:speed', speedShown && this.fan?.testCharacteristic(C.RotationSpeed) ? this.fan : undefined, () =>
      this.fan!.getCharacteristic(C.RotationSpeed).onSet((v) => {
        if (!this.device.snap.core) this.noResponse();
        const n = Number(v);
        if (n <= 0) return this.nothingToSend(); // 0 comes with "off", handled by Active
        return this.run(this.device.cloudSet('fanSpeed', speedFromPercent(n)));
      }),
    );
    // Apple's own "Reset Filter" button (shows on the Air Filter tile while a change is due).
    bind('filter', this.filterSvc, () =>
      this.filterSvc!.getCharacteristic(C.ResetFilterIndication).onSet(() => this.run(this.device.resetFilter())),
    );
    bind('filterreset', this.filterReset, () => {
      const sw = this.filterReset!;
      sw.getCharacteristic(C.On)
        .onGet(() => false)
        .onSet((v) => {
          if (!v) return;
          setTimeout(() => this.safely(() => sw.updateCharacteristic(C.On, false)), 1000); // a button: always springs back off
          return this.run(this.device.resetFilter());
        });
    });
  }

  private readonly aqMissingSaid = new Set<string>();
  private renderAq(s: Svc, a: AirQuality | undefined, stale: number, side: 'indoor' | 'outdoor'): void {
    const { C } = this;
    // A good reading without this value: the fault mark is on (written once, not off and on at every redraw).
    const live = this.device.snap;
    const none = !a && !!live.cloudOk && !!live.extrasUpdatedAt && this.device.hasCloud;
    s.updateCharacteristic(C.StatusFault, none ? 1 : stale);
    if (side === 'indoor') {
      // Earlier versions published Daikin's relative indoor index as PM2.5/VOC densities. Remove them.
      for (const ch of [C.PM2_5Density, C.VOCDensity])
        if (s.testCharacteristic(ch)) s.removeCharacteristic(s.getCharacteristic(ch));
    }
    if (!a) {
      // Daikin answers, but without this value (its air sensor is not available): HomeKit's own "Unknown", with
      // the fault mark, instead of the last level shown as current for as long as that lasts.
      if (none) {
        s.updateCharacteristic(C.AirQuality, C.AirQuality.UNKNOWN);
        if (!this.aqMissingSaid.has(side)) {
          this.aqMissingSaid.add(side);
          this.log.info(
            `${this.accessory.displayName}: Daikin's readings have no ${side} air quality at the moment; the tile shows "Unknown" until it is sent again.`,
          );
        }
      }
      return;
    }
    this.aqMissingSaid.delete(side);
    s.updateCharacteristic(
      C.AirQuality,
      side === 'outdoor' && a.aqi !== undefined ? aqiToHomeKit(a.aqi) : levelToHomeKit(a.level),
    );
    if (a.pm25 !== undefined) s.updateCharacteristic(C.PM2_5Density, Math.min(1000, a.pm25));
    if (a.ozone !== undefined) s.updateCharacteristic(C.OzoneDensity, Math.min(1000, ozonePpbToUgm3(a.ozone)));
  }

  /** Circulate Air speed for "always on" (Daikin app: low / medium / high). Cloud only, so only with a cloud login. */
  private renderSpeed(s: Svc, speed: number | undefined): void {
    const { C } = this;
    if (!this.device.hasCloud) {
      if (this.cloudExpected()) return; // not connected yet: leave the speed as it is
      if (s.testCharacteristic(C.RotationSpeed)) s.removeCharacteristic(s.getCharacteristic(C.RotationSpeed));
      return;
    }
    // Created with the first speed Daikin reports: before that it would show a made-up 0 %.
    if (speed === undefined && !s.testCharacteristic(C.RotationSpeed)) return;
    const ch = s.getCharacteristic(C.RotationSpeed);
    if (ch.props.minStep !== SPEED_STEP) {
      ch.setProps({ minValue: 0, maxValue: 100, minStep: SPEED_STEP });
      announceConfig(s);
    }
    if (speed !== undefined) s.updateCharacteristic(C.RotationSpeed, percentFromSpeed(speed));
  }

  /** One Clean as an air purifier: Off, On (Daikin's 3-hour cycle) or Auto (starts by itself on bad particles). */
  private renderOneClean(s: Svc, running: boolean): void {
    const { C } = this;
    s.updateCharacteristic(C.Active, running || this.auto.armed ? 1 : 0);
    s.updateCharacteristic(C.CurrentAirPurifierState, running ? 2 : this.auto.armed ? 1 : 0);
    s.updateCharacteristic(C.TargetAirPurifierState, this.oneCleanMode === 'auto' ? 1 : 0);
  }

  private async setOneCleanActive(on: boolean): Promise<void> {
    await this.applyOneCleanTap({ active: on });
  }
  private async setOneCleanAuto(auto: boolean): Promise<void> {
    await this.applyOneCleanTap({ auto });
  }

  private get oneCleanMode(): 'auto' | 'manual' {
    return this.auto.mode ?? 'auto';
  }

  private tapChain: Promise<void> = Promise.resolve();
  private tapGather?: { tap: { active?: boolean; auto?: boolean }; done: Promise<void> };
  /**
   * One request can carry two One Clean values (a scene, Siri: "off" and "Manual"). They arrive a moment apart, in
   * any order: they are taken together as the one end state that was asked for, so that neither is lost and none
   * starts a run that the other stops at once. Taps that come later are applied one after the other.
   */
  private applyOneCleanTap(tap: { active?: boolean; auto?: boolean }): Promise<void> {
    // Nothing known from Daikin, or it cannot be reached: said at once, not after waiting for a second value.
    if (!this.device.snap.extrasUpdatedAt || !this.device.snap.cloudOk) this.noResponse();
    if (this.tapGather) {
      Object.assign(this.tapGather.tap, tap);
      return this.tapGather.done;
    }
    const g = { tap: { ...tap }, done: Promise.resolve() };
    this.tapGather = g;
    g.done = new Promise<void>((r) => setTimeout(r, 30)).then(() => {
      this.tapGather = undefined;
      const mine = this.tapChain.then(() => this.oneCleanTapNow(g.tap));
      this.tapChain = mine.catch(() => undefined);
      return mine;
    });
    return g.done;
  }

  private async oneCleanTapNow(tap: { active?: boolean; auto?: boolean }): Promise<void> {
    // Whether a cycle runs is only known from Daikin. Before its first answer, or while it cannot be reached, "off"
    // could not stop one and "on" could not start one: say so instead of changing the tile.
    if (!this.device.snap.extrasUpdatedAt || !this.device.snap.cloudOk) this.noResponse();
    const running = !!this.device.snap.extras.oneCleanActive;
    const r = oneCleanTap({ mode: this.oneCleanMode, armed: this.auto.armed, running }, tap);
    // What has to be sent goes first. Only when Daikin took it is the choice kept and saved: a tap that fails
    // changes nothing.
    if (r.stop) await this.run(this.device.cloudSet('oneClean', false));
    if (r.start) await this.run(this.device.cloudSet('oneClean', true));
    if (r.mode !== this.oneCleanMode) {
      this.auto.mode = r.mode;
      this.autoOpts.save(this.auto);
    }
    this.setArmed(r.armed);
    if (!r.stop && !r.start) this.redrawIn(50);
  }

  private setArmed(on: boolean): void {
    if (this.auto.armed === on) return;
    this.auto.armed = on;
    this.autoOpts.save(this.auto);
    this.log.info(`${this.accessory.displayName}: One Clean Auto ${on ? 'on' : 'off'}.`);
    this.redrawIn(50);
  }

  /** Feed each new cloud reading to Auto and act on its decision. */
  private runAuto(snap: DeviceSnapshot): void {
    const at = snap.extrasUpdatedAt ?? 0;
    if (!this.oneClean || at === this.lastAutoReading) return;
    this.lastAutoReading = at;
    const lvl = particlesForAuto(snap.cloudOk ? snap.extras.aqIndoor : undefined);
    const before = JSON.stringify(this.auto);
    const act = autoCleanStep(
      this.auto,
      { now: Date.now(), particlesLevel: lvl, running: !!snap.extras.oneCleanActive },
      this.autoOpts.settings,
    );
    if (act.do === 'start') {
      markAutoStarted(this.auto, Date.now());
      this.log.info(`${this.accessory.displayName}: One Clean Auto: starting (${act.why}).`);
      this.device.cloudSet('oneClean', true).catch((e) => {
        this.auto.autoStartedAt = undefined;
        this.auto.starts = Math.max(0, this.auto.starts - 1);
        this.log.warn(`${this.accessory.displayName}: One Clean Auto could not start: ${(e as Error).message}`);
      });
    } else if (act.do === 'stop') {
      this.log.info(`${this.accessory.displayName}: One Clean Auto: stopping (${act.why}).`);
      this.device
        .cloudSet('oneClean', false)
        .catch((e) =>
          this.log.warn(`${this.accessory.displayName}: One Clean Auto could not stop: ${(e as Error).message}`),
        );
    }
    if (JSON.stringify(this.auto) !== before) this.autoOpts.save(this.auto);
  }

  /** Apple's native humidity slider on the thermostat: Daikin's dehumidify (or humidify) target. */
  private humBound = false;
  private readonly partHost?: PartHost;
  private cloudExpected(): boolean {
    return this.autoOpts.cloudExpected?.() ?? false;
  }
  private humTimer?: NodeJS.Timeout;
  private readonly bornAt = Date.now();
  private renderHumidity(h: HumidityTarget | undefined): void {
    const { C } = this;
    // Keep the slider while the cloud is briefly unreachable (h undefined), so the tile doesn't change shape.
    const want =
      this.features.humidity &&
      (this.device.hasCloud || this.cloudExpected()) && // gone with the Daikin login: it can only be set there
      (!!h || this.humBound || this.thermo.testCharacteristic(C.TargetRelativeHumidity));
    if (!want) {
      if (this.thermo.testCharacteristic(C.TargetRelativeHumidity))
        this.thermo.removeCharacteristic(this.thermo.getCharacteristic(C.TargetRelativeHumidity));
      this.humBound = false;
      return;
    }
    if (!this.humBound) {
      // One-time migration (see dropStaleHumidity): wait until the bridge is published so the slider
      // comes back with a new id, then remember that it is done.
      const ctx = this.accessory.context as { humidityIdVersion?: number };
      if (ctx.humidityIdVersion !== HUMIDITY_ID_VERSION) {
        if (Date.now() - this.bornAt < HUMIDITY_READD_DELAY_MS) {
          if (!this.humTimer)
            this.humTimer = setTimeout(
              () => this.safely(() => this.renderHumidity(this.device.snap.extras.humidity)),
              HUMIDITY_READD_DELAY_MS + 1000,
            );
          return;
        }
        ctx.humidityIdVersion = HUMIDITY_ID_VERSION;
        this.api.updatePlatformAccessories([this.accessory]);
        this.log.info(`${this.accessory.displayName}: humidity target refreshed for Apple Home (one-time).`);
      }
      this.humBound = true;
      // Full 0–100 range on purpose: Apple Home shows the value as a share of maxValue (60 of 65 → "92%")
      // when the range is narrowed. Daikin's limits (25–75 %) are applied on write and the slider snaps back.
      const humTarget = this.thermo.getCharacteristic(C.TargetRelativeHumidity);
      humTarget
        .setProps({ minValue: 0, maxValue: 100, minStep: HUMIDITY_STEP, description: 'Dehumidify Above' })
        .onGet(
          // (The characteristic itself is kept here: asking the service for it again would make a new one after
          // the slider was switched off.)
          this.resend.guard(humTarget, () => {
            if (this.noData() || this.cloudDown()) this.noResponse();
            return humTarget.value;
          }),
        )
        .onSet((v) => this.run(this.device.cloudSet('humidity', Number(v))));
      // The description also changes the configuration fingerprint once, so Apple Home must re-read this
      // characteristic (it kept an old 0–65 scale even after the range was fixed).
      // setProps alone is never announced: HAP only re-checks its configuration number at publish (when the
      // cached copy still held the old range) or on a configuration change. Without this, Apple Home keeps
      // an old range and converts values with it (it showed 60 % as 92 % and wrote 55 % as 36 %).
      announceConfig(this.thermo);
    }
    if (h) {
      const [min, max] = HUMIDITY_LIMITS;
      this.thermo.updateCharacteristic(C.TargetRelativeHumidity, Math.max(min, Math.min(max, h.target)));
    }
  }

  private renderFilter(s: Svc, f: FilterStatus | undefined): void {
    if (!f) return;
    const { C } = this;
    s.updateCharacteristic(C.FilterChangeIndication, f.change ? 1 : 0);
    if (f.daysUsed !== undefined && f.daysLimit) {
      s.updateCharacteristic(
        C.FilterLifeLevel,
        Math.max(0, Math.min(100, Math.round(100 * (1 - f.daysUsed / f.daysLimit)))),
      );
    }
  }

  private renderCore(core: CoreState): void {
    // Remember the last ordinary mode, so switching Emergency Heat off returns to it (also when emergency
    // heat was started from the Daikin app or the thermostat). Saved with the accessory, across restarts.
    const ctx = this.accessory.context as { modeBeforeEmHeat?: Mode; emHeatFromOff?: boolean };
    // Emergency heat is not on (any more), and that is not just the moment before the thermostat shows what was
    // sent a second ago: "it was started from Off" no longer applies.
    if (ctx.emHeatFromOff && core.mode !== Mode.EmergencyHeat && Math.abs(Date.now() - this.emHeatNotedAt) > 30_000) {
      ctx.emHeatFromOff = false;
      this.api.updatePlatformAccessories([this.accessory]);
    }
    if (core.mode !== Mode.EmergencyHeat && core.mode !== Mode.Off && ctx.modeBeforeEmHeat !== core.mode) {
      ctx.modeBeforeEmHeat = core.mode;
      this.api.updatePlatformAccessories([this.accessory]);
    }
    const { C } = this;
    const t = this.thermo;
    // Props first (limits come from the device; HomeKit's default heating max of 25 °C is too low).
    // In Auto the two dials stop at the minimum gap instead of pushing each other (no "jump").
    const key = JSON.stringify([core.limits, core.availableModes]);
    if (key !== this.lastPropsKey) {
      this.lastPropsKey = key;
      const L = core.limits;
      // The thermostat's own limits: narrowing these to keep the Auto gap made HAP refuse scenes and Siri
      // (each value is checked against the range before the other one arrives). The gap is applied in setThreshold.
      // A new characteristic holds HomeKit's default (0 or 10), outside the thermostat's range: the range is
      // first widened to hold both, the real value is written, and only then narrowed. Otherwise HAP logs a
      // warning for every new thermostat.
      const range = (ch: typeof Char.TargetTemperature, min: number, max: number, value: number): void => {
        const c = t.getCharacteristic(ch);
        const now = typeof c.value === 'number' ? c.value : value;
        c.setProps({ minValue: Math.min(min, now, value), maxValue: Math.max(max, now, value), minStep: 0.1 });
        c.updateValue(Math.max(min, Math.min(max, value)));
        c.setProps({ minValue: min, maxValue: max, minStep: 0.1 });
      };
      range(C.HeatingThresholdTemperature, L.heatMin, L.heatMax, core.heatSetpoint);
      range(C.CoolingThresholdTemperature, L.coolMin, L.coolMax, core.coolSetpoint);
      range(C.TargetTemperature, Math.min(L.heatMin, L.coolMin), Math.max(L.heatMax, L.coolMax), targetFor(core));
      t.getCharacteristic(C.CurrentTemperature).setProps({ minValue: -20, maxValue: 60, minStep: 0.1 });
      const valid = [0];
      if (core.availableModes.includes(Mode.Heat)) valid.push(1);
      if (core.availableModes.includes(Mode.Cool)) valid.push(2);
      if (core.availableModes.includes(Mode.Auto)) valid.push(3);
      t.getCharacteristic(C.TargetHeatingCoolingState).setProps({ validValues: valid });
    }
    t.updateCharacteristic(C.CurrentTemperature, core.indoorTemp);
    if (core.indoorHum !== undefined) t.updateCharacteristic(C.CurrentRelativeHumidity, core.indoorHum);
    t.updateCharacteristic(C.TemperatureDisplayUnits, core.displayUnits === 'F' ? 1 : 0);
    t.updateCharacteristic(C.TargetHeatingCoolingState, toHkMode(core.mode));
    t.updateCharacteristic(C.CurrentHeatingCoolingState, toHkCurrent(core.running));
    const tenth = (v: number): number => Math.round(v * 10) / 10; // no 22.200000000000003 for Apple Home
    t.updateCharacteristic(C.HeatingThresholdTemperature, tenth(core.heatSetpoint));
    t.updateCharacteristic(C.CoolingThresholdTemperature, tenth(core.coolSetpoint));
    t.updateCharacteristic(C.TargetTemperature, tenth(targetFor(core)));
  }

  private async setMode(v: number): Promise<void> {
    if (!this.device.snap.core) this.noResponse();
    const core = this.device.snap.core;
    // Heat while emergency heat is on: keep emergency heat (it is a kind of heat).
    if (v === 1 && core?.mode === Mode.EmergencyHeat) return this.nothingToSend();
    const mode = [Mode.Off, Mode.Heat, Mode.Cool, Mode.Auto][v] ?? Mode.Off;
    await this.run(this.device.control({ mode }));
  }

  /**
   * A command that needs nothing sent (already so). With no fresh reading that cannot be known: then it is
   * "No Response", not "done". Otherwise the tile is drawn again, so that it shows what the thermostat has.
   */
  private nothingToSend(): void {
    if (this.noData()) this.noResponse();
    this.redrawIn(50);
  }

  private emHeatNotedAt = 0;
  /** Mode and temperature commands that are still on their way (see the Away switch). */
  private readonly changes = new Set<Promise<void>>();
  private track(p: Promise<void>): Promise<void> {
    const seen = p.catch(() => undefined);
    this.changes.add(seen);
    void seen.then(() => this.changes.delete(seen));
    return p;
  }

  private lastTargetAt = 0;
  private async setTarget(v: number): Promise<void> {
    if (!this.device.snap.core) this.noResponse(); // not "done" for a change that cannot be sent
    // One request can carry a mode and the two Auto temperatures too, handled in any order a moment apart. Wait
    // for them: the mode decides which temperature this is, and in Auto the two temperatures win over it.
    const asked = (this.lastTargetAt = Date.now());
    await new Promise((r) => setTimeout(r, THRESHOLD_GATHER_MS + 80));
    // During Away a change is saved as the Home temperatures: start from those, not from the Away ones shown.
    await this.device.freshAway();
    const now = this.device.controlCore;
    if (!now) return this.noResponse();
    const val = normaliseSetpoint(v, now.displayUnits);
    if (now.mode === Mode.Heat || now.mode === Mode.EmergencyHeat)
      await this.run(this.device.control({ heatSetpoint: val }));
    else if (now.mode === Mode.Cool) await this.run(this.device.control({ coolSetpoint: val }));
    else if (now.mode === Mode.Auto) {
      // Siri "set it to 72" in Auto sends only this. Scenes send the two thresholds too: they win.
      // (A mark in the future is from before the system clock was set back: it does not count.)
      if (this.lastThresholdAt >= asked - THRESHOLD_GATHER_MS - 80 && this.lastThresholdAt <= Date.now()) return;
      const p = autoShift(now, val);
      await this.run(this.device.control({ heatSetpoint: p.heat, coolSetpoint: p.cool }));
    } else this.nothingToSend(); // Off: nothing to set
  }

  private lastThresholdAt = 0;

  private pendingTh: { heat?: number; cool?: number } = {};
  private thFlush?: Promise<void>;
  /**
   * A scene or Siri sends both Auto set points at once: collect them briefly and apply them as a pair.
   * A single slider drag in Auto stops at the gap instead of pushing the other set point (as the Daikin app does).
   */
  private async setThreshold(which: 'heat' | 'cool', v: number): Promise<void> {
    if (!this.device.snap.core) this.noResponse();
    const core = this.device.snap.core;
    if (!core) return;
    this.lastThresholdAt = Date.now();
    this.pendingTh[which] = normaliseSetpoint(v, core.displayUnits);
    this.thFlush ??= new Promise<void>((r) => setTimeout(r, THRESHOLD_GATHER_MS)).then(async () => {
      const pending = this.pendingTh;
      this.pendingTh = {};
      this.thFlush = undefined;
      await this.device.freshAway();
      const now = this.device.controlCore;
      if (!now) return this.noResponse();
      // Outside Auto the one temperature in use is the target: when the same request carries it, it wins.
      const sinceTarget = Date.now() - this.lastTargetAt;
      if (now.mode !== Mode.Auto && sinceTarget >= 0 && sinceTarget <= THRESHOLD_GATHER_MS * 2 + 80) return;
      const req = thresholdRequest(now, pending);
      await this.run(this.device.control(req));
    });
    await this.thFlush;
  }

  private async run(p: Promise<void>): Promise<void> {
    try {
      await p;
      // Homebridge keeps the value that was asked for. When it was cut to the allowed range (or pushed by the
      // Auto gap), draw the tile again right after, so that Apple Home reads what the thermostat has.
      this.redrawIn(50);
    } catch (e) {
      this.log.warn(`${this.accessory.displayName}: ${(e as Error).message}`);
      // The change didn't happen: put the tiles back to the real state after HomeKit has handled the error.
      this.redrawIn(300);
      throw new this.api.hap.HapStatusError(this.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
  }
}

export function toHkMode(m: Mode): number {
  switch (m) {
    case Mode.Heat:
    case Mode.EmergencyHeat:
      return 1;
    case Mode.Cool:
      return 2;
    case Mode.Auto:
      return 3;
    default:
      return 0;
  }
}

/** Orange/blue only while really running. */
export function toHkCurrent(running: number): number {
  switch (running) {
    case Running.Heating:
    case Running.AuxHeat:
      return 1;
    case Running.Cooling:
    case Running.Dehumidifying:
      return 2;
    default:
      return 0;
  }
}

/**
 * One temperature asked for in Auto: move the whole range so it is centred on it, keeping its width
 * (as ecobee and Nest do in Apple Home), inside the thermostat's limits.
 */
export function autoShift(core: CoreState, target: number): { heat: number; cool: number } {
  const L = core.limits;
  const width = Math.max(core.deadband, core.coolSetpoint - core.heatSetpoint);
  let heat = Math.round((target - width / 2) * 10) / 10;
  heat = Math.max(L.heatMin, Math.min(heat, L.heatMax, L.coolMax - width));
  // In the thermostat's own steps (whole °F or half °C), so that what is sent is what it will show.
  const step = normaliseSetpoint(heat, core.displayUnits);
  if (step >= L.heatMin && step <= L.heatMax) heat = step;
  let cool = normaliseSetpoint(Math.min(L.coolMax, Math.max(L.coolMin, heat + width)), core.displayUnits);
  if (cool - heat < core.deadband - 0.05 || cool > L.coolMax || cool < L.coolMin)
    cool = Math.round(Math.min(L.coolMax, Math.max(L.coolMin, heat + width)) * 10) / 10;
  return { heat, cool };
}

export function targetFor(core: CoreState): number {
  if (core.mode === Mode.Heat || core.mode === Mode.EmergencyHeat) return core.heatSetpoint;
  if (core.mode === Mode.Cool) return core.coolSetpoint;
  // Auto/Off: the setpoint nearest to the room temperature
  return core.indoorTemp <= (core.heatSetpoint + core.coolSetpoint) / 2 ? core.heatSetpoint : core.coolSetpoint;
}

const SPEED_STEP = 100 / 3;
/** Daikin circulate speed 0 low / 1 medium / 2 high ↔ HomeKit slider 33 / 67 / 100 %. */
export function percentFromSpeed(sp: number): number {
  return Math.round((Math.max(0, Math.min(2, sp)) + 1) * SPEED_STEP * 100) / 100;
}
export function speedFromPercent(p: number): number {
  return p <= 45 ? 0 : p <= 80 ? 1 : 2;
}

/** Daikin level (indoor 0 good, 1 acceptable, 2+ action recommended; outdoor 0 good … 5 hazardous) → HomeKit. */
export function levelToHomeKit(level: number | undefined): number {
  return level === undefined ? 0 : ([1, 2, 4, 5, 5, 5][level] ?? 0);
}

/** US AQI → HomeKit, matching the Daikin app's words (AQI 53 = "moderate" = HomeKit Fair). */
export function aqiToHomeKit(aqi: number): number {
  if (aqi <= 25) return 1; // excellent
  if (aqi <= 50) return 2; // good
  if (aqi <= 100) return 3; // fair (moderate)
  if (aqi <= 150) return 4; // inferior (unhealthy for sensitive groups)
  return 5; // poor
}

/** Allowed heat max / cool min in Auto: the other setpoint minus/plus the minimum gap (rounded to the display unit). */
/**
 * Tells HAP that a service's configuration changed, so it re-hashes the accessory database and, if anything
 * differs, raises the configuration number: that is what makes Apple Home re-read ranges (min/max/step).
 * Only for ranges that rarely change; never for the Auto dial limits, which move with every set point.
 */
export function announceConfig(s: Svc): void {
  s.emit('service-configurationChange' as never);
}

/** How long to wait for the other Auto set point of a scene or Siri request. */
const THRESHOLD_GATHER_MS = 120;

/**
 * Emergency Heat switch. On: enter emergency heat. Off: only if emergency heat is on, go back to the mode used
 * before it (Heat if unknown or no longer available); otherwise change nothing (scenes send "off" too).
 */
export function emergencyHeatTarget(
  current: Mode | undefined,
  on: boolean,
  previous?: Mode,
  available?: Mode[],
): Mode | undefined {
  if (on) return current === Mode.EmergencyHeat ? undefined : Mode.EmergencyHeat;
  if (current !== Mode.EmergencyHeat) return undefined;
  const ok =
    previous !== undefined &&
    previous !== Mode.EmergencyHeat &&
    previous !== Mode.Off &&
    (!available || available.includes(previous));
  return ok ? previous : Mode.Heat;
}

/** What to send for Apple Home threshold changes: both together as a pair; one alone in Auto stops at the gap. */
export function thresholdRequest(
  core: CoreState,
  p: { heat?: number; cool?: number },
): { heatSetpoint?: number; coolSetpoint?: number } {
  if (p.heat !== undefined && p.cool !== undefined) return { heatSetpoint: p.heat, coolSetpoint: p.cool };
  if (core.mode !== Mode.Auto) return p.heat !== undefined ? { heatSetpoint: p.heat } : { coolSetpoint: p.cool };
  const R = autoRanges(core);
  return p.heat !== undefined
    ? { heatSetpoint: Math.min(p.heat, R.heatMax) }
    : { coolSetpoint: Math.max(p.cool!, R.coolMin) };
}

export function autoRanges(core: CoreState): { heatMax: number; coolMin: number } {
  const L = core.limits;
  if (core.mode !== Mode.Auto) return { heatMax: L.heatMax, coolMin: L.coolMin };
  const f = core.displayUnits === 'F';
  const snap = (c: number, up: boolean): number => {
    // Stay inside the gap: heat rounds down, cool rounds up, to the thermostat's 0.5 °C steps.
    if (!f) return (up ? Math.ceil(c * 2 - 1e-6) : Math.floor(c * 2 + 1e-6)) / 2;
    const F = (c * 9) / 5 + 32;
    const r = up ? Math.ceil(F - 0.2) : Math.floor(F + 0.2);
    return Math.round((((r - 32) * 5) / 9) * 10) / 10;
  };
  return {
    heatMax: Math.max(L.heatMin, Math.min(L.heatMax, snap(core.coolSetpoint - core.deadband, false))),
    coolMin: Math.min(L.coolMax, Math.max(L.coolMin, snap(core.heatSetpoint + core.deadband, true))),
  };
}

/** Version of the humidity-target migration; see dropStaleHumidity. */
export const HUMIDITY_ID_VERSION = 3; // 2: 0–100 range; 3: steps of 5

/**
 * Apple Home kept an old 0–65 scale for the humidity target and kept using it after the range was fixed
 * and announced (it showed 60 % as 92 % and saved 55 % as 36 %). Removing the characteristic here, before
 * the bridge is published, lets HAP drop its id; it is added back after publishing with a new id, which
 * Apple Home has to read from scratch. Runs once per accessory (accessory.context.humidityIdVersion).
 */
export function dropStaleHumidity(api: API, accessory: PlatformAccessory): boolean {
  if ((accessory.context as { humidityIdVersion?: number }).humidityIdVersion === HUMIDITY_ID_VERSION) return false;
  const svc = accessory.getService(api.hap.Service.Thermostat);
  const C = api.hap.Characteristic.TargetRelativeHumidity;
  if (!svc || !svc.testCharacteristic(C)) return false;
  svc.removeCharacteristic(svc.getCharacteristic(C));
  return true;
}
