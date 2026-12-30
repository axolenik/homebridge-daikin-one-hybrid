import type { API, CharacteristicValue, PlatformAccessory, Service as Svc, WithUUID } from 'homebridge';
import type { ThermostatDevice } from '../core/device.js';
import { ozonePpbToUgm3 } from '../core/temperature.js';
import type { DeviceSnapshot } from '../core/types.js';
import { resend } from './resend.js';
import { aqiToHomeKit, levelToHomeKit, type Features } from './thermostatAccessory.js';

/** Values are flagged (StatusFault) after this long without a cloud update. A lost cloud shows "No Response" instead. */
const STALE_MS = 30 * 60_000;

/**
 * Outdoor readings from the Daikin cloud (temperature, humidity, air quality) as their own accessory, so they can
 * live in another room and a cloud problem only ever marks this tile, never the thermostat.
 */
export class OutdoorAccessory {
  private readonly S: API['hap']['Service'];
  private readonly C: API['hap']['Characteristic'];
  private temp?: Svc;
  private hum?: Svc;
  private aq?: Svc;
  private readonly hap: API['hap'];
  private wasDown = false;
  private readonly save: () => void;
  private readonly bound = new Set<string>();
  private readonly hadTiles: boolean;
  private readonly saidGone = new Set<string>();

  constructor(
    api: API,
    readonly accessory: PlatformAccessory,
    private readonly device: ThermostatDevice,
    private readonly features: Features,
    private readonly log?: { info(m: string): void },
  ) {
    this.S = api.hap.Service;
    this.C = api.hap.Characteristic;
    this.hap = api.hap;
    this.save = () => api.updatePlatformAccessories([accessory]);
    const info = accessory.getService(this.S.AccessoryInformation)!;
    info
      .setCharacteristic(this.C.Manufacturer, 'Daikin')
      .setCharacteristic(this.C.Model, 'Outdoor (from Daikin cloud)');
    // Saved by an earlier version, with tiles but without the note of which values Daikin sends: those tiles get
    // some readings' time before one of them is judged "never sent" (see noteSeen).
    this.hadTiles = ['outtemp', 'outhum', 'aqout'].some((sub) => accessory.services.some((s) => s.subtype === sub));
    this.build();
    device.on('update', this.onUpdate);
    this.render(device.snap);
  }

  private readonly onUpdate = (s: DeviceSnapshot): void => this.render(s);

  /** Stop following the thermostat (the accessory was removed). */
  dispose(): void {
    this.device.off('update', this.onUpdate);
  }

  /** Feature switches changed in the settings screen. */
  refresh(): void {
    this.build();
    this.render(this.device.snap);
  }

  /** At least one service always exists (HomeKit needs one); temperature is primary. */
  private build(): void {
    const { S } = this;
    // A tile is kept for a value that Daikin has sent for this home at least once (noted with the accessory). A
    // value it never sends (many homes have no outdoor air quality) gets no tile: it could only say "No Response"
    // or show a made-up number. Until the first reading, the tiles Homebridge saved stay as they are.
    const ctx = this.accessory.context as OutdoorContext;
    const seen = ctx.seen ?? {};
    const has = (type: typeof Svc.TemperatureSensor, sub: string): boolean =>
      !!this.accessory.getServiceById(type, sub);
    const keep = (k: keyof Seen, feature: boolean, exists: boolean): boolean =>
      feature && (!!seen[k] || (!ctx.read && exists));
    const o = this.features.outdoorSensors;
    let wantTemp = keep('t', o || !this.features.airQuality, has(S.TemperatureSensor, 'outtemp'));
    let wantHum = keep('h', o, has(S.HumiditySensor, 'outhum'));
    let wantAq = keep('a', this.features.airQuality, has(S.AirQualitySensor, 'aqout'));
    if (!wantTemp && !wantHum && !wantAq) {
      // HomeKit needs one. A tile that is there already stays; a new one is not made up next to it.
      if (has(S.TemperatureSensor, 'outtemp')) wantTemp = true;
      else if (has(S.HumiditySensor, 'outhum')) wantHum = true;
      else if (has(S.AirQualitySensor, 'aqout')) wantAq = true;
      else wantTemp = true;
    }
    this.temp = this.ensure(this.temp, wantTemp, S.TemperatureSensor, 'Outdoor Temperature', 'outtemp');
    this.hum = this.ensure(this.hum, wantHum, S.HumiditySensor, 'Outdoor Humidity', 'outhum');
    this.aq = this.ensure(this.aq, wantAq, S.AirQualitySensor, 'Outdoor Air Quality', 'aqout');
    const primary = this.temp ?? this.aq;
    primary?.setPrimaryService(true);
    for (const s of [this.hum, this.aq]) if (s && primary && s !== primary) primary.addLinkedService(s);
    // Reads while the Daikin cloud is down answer "No Response". Only this tile is affected, never the thermostat.
    for (const [s, ch] of this.items()) {
      const key = s.subtype ?? '';
      if (this.bound.has(key)) continue;
      this.bound.add(key);
      const c = s.getCharacteristic(ch);
      c.onGet(
        this.resend.guard(c, () => {
          if (this.cloudDown() || this.gone(s)) throw this.commError();
          return c.value;
        }),
      );
    }
    this.guardOthers();
  }

  /** A tile whose value is not in this (good) reading keeps its last value and gets the fault mark. */
  private missing(s: Svc): boolean {
    const x = this.device.snap.extras;
    if (s === this.temp) return x.outdoorTemp === undefined;
    if (s === this.hum) return x.outdoorHum === undefined;
    return !x.aqOutdoor;
  }

  /** When each value was last in a reading, in this run. */
  private readonly lastAt: { t?: number; h?: number; a?: number } = {};
  /**
   * A tile whose value is not in the readings: never since this start (what Homebridge saved is from before it), or
   * not for a long time. It then says "No Response" like a lost cloud, instead of an old number shown as current.
   */
  private gone(s: Svc): boolean {
    // Air quality has a value of its own for this in HomeKit ("Unknown"): its tile shows that, never No Response
    // (many homes get no outdoor air quality from Daikin at all; that must not mark the whole accessory).
    return s !== this.aq && this.absent(s);
  }

  /** Not in the readings: never since this start, or not for half an hour. Said once in the log. */
  private absent(s: Svc): boolean {
    const key = s === this.temp ? 't' : s === this.hum ? 'h' : 'a';
    if (!this.missing(s)) {
      this.saidGone.delete(key);
      return false;
    }
    const at = this.lastAt[key];
    const now = Date.now();
    // (A moment in the future was noted before the system clock was set back: it counts as long ago.)
    const gone = at === undefined || at > now || now - at > STALE_MS;
    if (gone && !this.saidGone.has(key) && this.device.snap.cloudOk) {
      this.saidGone.add(key);
      const what = { t: 'outdoor temperature', h: 'outdoor humidity', a: 'outdoor air quality' }[key];
      this.log?.info(
        `${this.accessory.displayName}: Daikin's readings have no ${what} at the moment, so its tile shows ` +
          `${key === 'a' ? '"Unknown"' : 'No Response'} until it is sent again. (If this home never has it, switching ` +
          'the feature off in the settings removes the tile.)',
      );
    }
    return gone;
  }

  /** Note which values Daikin sends for this home, and add or drop tiles to match (see build). */
  private noteSeen(): void {
    const x = this.device.snap.extras;
    const ctx = this.accessory.context as OutdoorContext;
    const seen: Seen = { ...ctx.seen };
    const now = Date.now();
    if (x.outdoorTemp !== undefined) seen.t = !!(this.lastAt.t = now);
    if (x.outdoorHum !== undefined) seen.h = !!(this.lastAt.h = now);
    if (x.aqOutdoor) seen.a = !!(this.lastAt.a = now);
    if (ctx.read && JSON.stringify(seen) === JSON.stringify(ctx.seen ?? {})) return;
    ctx.seen = seen;
    if (!ctx.read && this.hadTiles) {
      // Tiles from an earlier version are all kept: a reading without a value is no proof that Daikin never
      // sends it, and taking a tile away would cost its room and automations. They count as "sent before".
      const has = (sub: string): boolean => this.accessory.services.some((s) => s.subtype === sub);
      if (has('outtemp')) seen.t = true;
      if (has('outhum')) seen.h = true;
      if (has('aqout')) seen.a = true;
    }
    ctx.read = true;
    this.save();
    this.build();
  }

  /** Reads that were refused: their values are announced again once they can be read (see Resend). */
  private readonly resend = resend;

  /**
   * The same for the other values of these tiles (fault flag, particles, ozone): none answers with a saved value.
   * Some of them only come into being with the first reading, so this is done again after each one.
   */
  private guardOthers(): void {
    for (const s of [this.temp, this.hum, this.aq]) {
      for (const ch of [this.C.StatusFault, this.C.PM2_5Density, this.C.OzoneDensity]) {
        if (!s?.testCharacteristic(ch)) continue;
        const c = s.getCharacteristic(ch);
        c.onGet(
          this.resend.guard(c, () => {
            if (this.cloudDown() || this.gone(s)) throw this.commError();
            return c.value;
          }),
        );
      }
    }
  }

  private items(): [Svc, WithUUID<new () => import('homebridge').Characteristic>][] {
    const { C } = this;
    const out: [Svc, WithUUID<new () => import('homebridge').Characteristic>][] = [];
    if (this.temp) out.push([this.temp, C.CurrentTemperature]);
    if (this.hum) out.push([this.hum, C.CurrentRelativeHumidity]);
    if (this.aq) out.push([this.aq, C.AirQuality]);
    return out;
  }

  private commError(): Error {
    return new this.hap.HapStatusError(this.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  /** No cloud reading to show: unreachable now, or never reached (wrong login, not on the account). */
  private cloudDown(): boolean {
    return outdoorUnavailable(this.device.hasCloud, this.device.snap);
  }

  private ensure(
    current: Svc | undefined,
    want: boolean,
    type: typeof Svc.TemperatureSensor,
    name: string,
    subtype: string,
  ): Svc | undefined {
    const existing = current ?? this.accessory.getServiceById(type, subtype);
    if (!want) {
      if (existing) this.accessory.removeService(existing);
      this.bound.delete(subtype); // added again later, it gets its read handler again
      return undefined;
    }
    if (existing) return existing;
    // A tile that is made now has no value yet: nothing noted for it counts, so that it says "No Response" (or
    // "Unknown") until its value comes, and not the 0 a new tile starts with.
    delete this.lastAt[subtype === 'outtemp' ? 't' : subtype === 'outhum' ? 'h' : 'a'];
    const s = this.accessory.addService(type, name, subtype);
    s.addOptionalCharacteristic(this.C.ConfiguredName);
    s.setCharacteristic(this.C.ConfiguredName, name);
    return s;
  }

  private render(snap: DeviceSnapshot): void {
    const { C } = this;
    const x = snap.extras;
    const e = x.equipment;
    const info = this.accessory.getService(this.S.AccessoryInformation)!;
    if (e?.outdoorModel) info.updateCharacteristic(C.Model, e.outdoorModel);
    if (e?.outdoorSerial) info.updateCharacteristic(C.SerialNumber, e.outdoorSerial);
    // Cloud down: the whole Outdoor tile shows "No Response" (Apple Home ignores the fault flag on sensors).
    this.guardOthers();
    const cloudLost = this.cloudDown();
    if (cloudLost) {
      for (const [s, ch] of this.items()) s.getCharacteristic(ch).updateValue(this.commError());
      this.wasDown = true;
      return;
    }
    const restored = this.wasDown;
    this.wasDown = false;
    this.noteSeen();
    const old = !snap.extrasUpdatedAt || Date.now() - snap.extrasUpdatedAt > STALE_MS;
    const fault = (s: Svc): number => (old || this.missing(s) ? 1 : 0);
    if (this.temp) {
      if (x.outdoorTemp !== undefined) this.temp.updateCharacteristic(C.CurrentTemperature, x.outdoorTemp);
      this.temp.updateCharacteristic(C.StatusFault, fault(this.temp));
    }
    if (this.hum) {
      if (x.outdoorHum !== undefined) this.hum.updateCharacteristic(C.CurrentRelativeHumidity, x.outdoorHum);
      this.hum.updateCharacteristic(C.StatusFault, fault(this.hum));
    }
    if (this.aq) {
      const a = x.aqOutdoor;
      const unknown = !a && this.absent(this.aq);
      this.aq.updateCharacteristic(C.StatusFault, unknown ? 1 : fault(this.aq));
      if (unknown) {
        this.aq.updateCharacteristic(C.AirQuality, C.AirQuality.UNKNOWN);
        // Its numbers would be old ones shown as current: they go, and come back with the next value.
        for (const ch of [C.PM2_5Density, C.OzoneDensity])
          if (this.aq.testCharacteristic(ch)) this.aq.removeCharacteristic(this.aq.getCharacteristic(ch));
      }
      if (a) {
        this.aq.updateCharacteristic(C.AirQuality, a.aqi !== undefined ? aqiToHomeKit(a.aqi) : levelToHomeKit(a.level));
        if (a.pm25 !== undefined) this.aq.updateCharacteristic(C.PM2_5Density, Math.min(1000, a.pm25));
        if (a.ozone !== undefined)
          this.aq.updateCharacteristic(C.OzoneDensity, Math.min(1000, ozonePpbToUgm3(a.ozone)));
      }
    }
    for (const [s, ch] of this.items()) if (this.gone(s)) s.getCharacteristic(ch).updateValue(this.commError());
    // Back from an outage: push the values again so the tile leaves "No Response" at once.
    if (restored)
      for (const [s, ch] of this.items().filter(([t]) => !this.gone(t)))
        s.getCharacteristic(ch).updateValue(s.getCharacteristic(ch).value as CharacteristicValue);
    this.guardOthers(); // values that this reading added
    this.resend.flush();
  }
}

/** Which outdoor values Daikin has sent for this home: temperature, humidity, air quality. */
interface Seen {
  t?: boolean;
  h?: boolean;
  a?: boolean;
}
interface OutdoorContext {
  seen?: Seen;
  /** A good cloud reading has been taken since tiles follow the values (0.4.5). */
  read?: boolean;
}

/** A reading with at least one outdoor value: only then is there anything to show in an Outdoor accessory. */
export function hasOutdoorValue(x: { outdoorTemp?: number; outdoorHum?: number; aqOutdoor?: unknown }): boolean {
  return x.outdoorTemp !== undefined || x.outdoorHum !== undefined || !!x.aqOutdoor;
}

/** Outdoor values come only from the cloud: without a reading the tile answers "No Response" instead of 0°. */
export function outdoorUnavailable(hasCloud: boolean, s: { cloudOk?: boolean; extrasUpdatedAt?: number }): boolean {
  return !hasCloud || !s.cloudOk || !s.extrasUpdatedAt;
}
