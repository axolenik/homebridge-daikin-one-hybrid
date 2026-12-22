import type { API, CharacteristicValue, PlatformAccessory, Service as Svc, WithUUID } from 'homebridge';
import type { ThermostatDevice } from '../core/device.js';
import { ozonePpbToUgm3 } from '../core/temperature.js';
import type { DeviceSnapshot } from '../core/types.js';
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
  private readonly bound = new Set<string>();

  constructor(
    api: API,
    readonly accessory: PlatformAccessory,
    private readonly device: ThermostatDevice,
    private readonly features: Features,
  ) {
    this.S = api.hap.Service;
    this.C = api.hap.Characteristic;
    this.hap = api.hap;
    const info = accessory.getService(this.S.AccessoryInformation)!;
    info
      .setCharacteristic(this.C.Manufacturer, 'Daikin')
      .setCharacteristic(this.C.Model, 'Outdoor (from Daikin cloud)');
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
    const wantTemp = this.features.outdoorSensors || !this.features.airQuality;
    this.temp = this.ensure(this.temp, wantTemp, S.TemperatureSensor, 'Outdoor Temperature', 'outtemp');
    this.hum = this.ensure(this.hum, this.features.outdoorSensors, S.HumiditySensor, 'Outdoor Humidity', 'outhum');
    this.aq = this.ensure(this.aq, this.features.airQuality, S.AirQualitySensor, 'Outdoor Air Quality', 'aqout');
    const primary = this.temp ?? this.aq;
    primary?.setPrimaryService(true);
    for (const s of [this.hum, this.aq]) if (s && primary && s !== primary) primary.addLinkedService(s);
    // Reads while the Daikin cloud is down answer "No Response". Only this tile is affected, never the thermostat.
    for (const [s, ch] of this.items()) {
      const key = s.subtype ?? '';
      if (this.bound.has(key)) continue;
      this.bound.add(key);
      s.getCharacteristic(ch).onGet(() => {
        if (this.cloudDown()) throw this.commError();
        return s.getCharacteristic(ch).value;
      });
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
      return undefined;
    }
    if (existing) return existing;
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
    const cloudLost = this.cloudDown();
    if (cloudLost) {
      for (const [s, ch] of this.items()) s.getCharacteristic(ch).updateValue(this.commError());
      this.wasDown = true;
      return;
    }
    const restored = this.wasDown;
    this.wasDown = false;
    const fault = !snap.extrasUpdatedAt || Date.now() - snap.extrasUpdatedAt > STALE_MS ? 1 : 0;
    if (this.temp) {
      if (x.outdoorTemp !== undefined) this.temp.updateCharacteristic(C.CurrentTemperature, x.outdoorTemp);
      this.temp.updateCharacteristic(C.StatusFault, fault);
    }
    if (this.hum) {
      if (x.outdoorHum !== undefined) this.hum.updateCharacteristic(C.CurrentRelativeHumidity, x.outdoorHum);
      this.hum.updateCharacteristic(C.StatusFault, fault);
    }
    if (this.aq) {
      this.aq.updateCharacteristic(C.StatusFault, fault);
      const a = x.aqOutdoor;
      if (a) {
        this.aq.updateCharacteristic(C.AirQuality, a.aqi !== undefined ? aqiToHomeKit(a.aqi) : levelToHomeKit(a.level));
        if (a.pm25 !== undefined) this.aq.updateCharacteristic(C.PM2_5Density, Math.min(1000, a.pm25));
        if (a.ozone !== undefined)
          this.aq.updateCharacteristic(C.OzoneDensity, Math.min(1000, ozonePpbToUgm3(a.ozone)));
      }
    }
    // Back from an outage: push the values again so the tile leaves "No Response" at once.
    if (restored)
      for (const [s, ch] of this.items())
        s.getCharacteristic(ch).updateValue(s.getCharacteristic(ch).value as CharacteristicValue);
  }
}

/** Outdoor values come only from the cloud: without a reading the tile answers "No Response" instead of 0°. */
export function outdoorUnavailable(hasCloud: boolean, s: { cloudOk?: boolean; extrasUpdatedAt?: number }): boolean {
  return !hasCloud || !s.cloudOk || !s.extrasUpdatedAt;
}
