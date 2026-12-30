import type { FaultInfo } from './faultCodes.js';
/** Thermostat modes, shared by the Local API v1 and the Skyport cloud. */
export const enum Mode {
  Off = 0,
  Heat = 1,
  Cool = 2,
  Auto = 3,
  EmergencyHeat = 4,
  Fan = 5,
  Dry = 6,
}

/** Official `state` (local) / `equipmentStatus` (cloud) codes. */
export const enum Running {
  Cooling = 1,
  Dehumidifying = 2,
  Heating = 3,
  Fan = 4,
  Idle = 5,
  WaitingCool = 6,
  WaitingHeat = 7,
  AuxHeat = 8,
  /** A separate dehumidifier is running (cloud only); the heat pump itself is not. */
  Dehumidifier = 9,
}

/** 0 auto, 1 always on, 2 circulate on schedule. */
export type FanMode = 0 | 1 | 2;

export type Source = 'local' | 'cloud';

export interface Limits {
  heatMin: number;
  heatMax: number;
  coolMin: number;
  coolMax: number;
}

/** Core thermostat values: available from the Local API and the cloud. */
export interface CoreState {
  name: string;
  mode: Mode;
  availableModes: Mode[];
  running: number; // Running code; unknown values are kept as-is
  fan: FanMode;
  indoorTemp: number; // °C
  indoorHum?: number; // %
  heatSetpoint: number; // °C
  coolSetpoint: number; // °C
  limits: Limits;
  deadband: number; // °C, minimum heat/cool gap in Auto
  displayUnits: 'F' | 'C';
}

/**
 * Daikin air quality. Checked against the Daikin app:
 * - Indoor `level`: 0 = good, 1 = acceptable, 2 and up = "action recommended". Indoor particle/VOC *values* are
 *   Daikin's own relative index (the monitor learns a 7-day baseline), not µg/m³, so they are not exposed.
 * - Outdoor `aqi` is the standard US AQI (app: "moderate · AQI 53"); outdoor PM2.5 and ozone are real
 *   internet air-quality data.
 */
export interface AirQuality {
  level?: number; // Daikin enum, 0..3 indoors, 0..5 outdoors
  /** Indoor only: Daikin's particle and chemical (VOC) levels (0..3) and relative values. */
  particlesLevel?: number;
  particles?: number;
  vocLevel?: number;
  voc?: number;
  score?: number; // aqIndoorValue
  /** Indoor only: the sensor is still learning its baseline, so its numbers are not reliable yet. */
  calibrating?: boolean;
  aqi?: number; // outdoor: US AQI
  pm25?: number; // outdoor only, µg/m³
  ozone?: number; // outdoor only, ppb
}

/** Daikin's air-filter reminder (the app's "time to change air filter"). */
export interface FilterStatus {
  change: boolean;
  daysUsed?: number;
  daysLimit?: number;
}

export type ScheduleState = 'off' | 'following' | 'hold';

export interface HumidityTarget {
  field: 'dehumSP' | 'humSP';
  target: number;
}

/** Daikin's service reminder (app: Settings → reminders → service reminder). */
export interface ServiceStatus {
  due: boolean;
  daysUsed?: number;
  daysLimit?: number;
}

/** Connected equipment as listed in the Daikin app (Settings → equipment). */
export interface Equipment {
  outdoorModel?: string;
  outdoorSerial?: string;
  indoorModel?: string;
  indoorSerial?: string;
}

/** A unit the system reports (from the ct*UnitType fields). `id` is the number Daikin's fault list uses. */
export interface SystemUnit {
  id: number;
  name: string;
}

/** A fault the system reports right now (ct*CriticalFault / ct*MinorFault; 0 = none, 255 = unit not present). */
export interface ActiveFault {
  unit: string;
  level: 'critical' | 'minor';
  code: number;
  info?: FaultInfo;
}

/** One entry of Daikin's stored fault list (fault1..25), with Daikin's description when its table lists the code. */
export interface FaultRecord {
  at: number;
  code: number;
  unitId?: number;
  unit?: string;
  level?: number;
  info?: FaultInfo;
}

/** Readings of the units themselves, as Daikin's own app labels them. Temperatures °C. */
export interface EquipmentHealth {
  compressorAmps?: number;
  compressorHours?: number;
  outdoorFanRpm?: number;
  dischargeTemp?: number;
  outdoorCoilTemp?: number;
  outdoorLiquidTemp?: number;
  outdoorSuctionTemp?: number;
  outdoorSuctionPsi?: number;
  indoorFanHours?: number;
  indoorLiquidTemp?: number;
  indoorSuctionTemp?: number;
  indoorPsi?: number;
  /** A difference, °F. Means something only while cooling or dehumidifying. */
  superheatF?: number;
}

/**
 * Read-only system details from the Daikin cloud, limited to fields whose meaning is verified
 * (cross-checked with live data and the open-source Home Assistant integration).
 */
export interface SystemInfo {
  units: SystemUnit[];
  /** Requested demand, %: Daikin stores 0..200 in half-percent steps. */
  heatPumpHeatDemand?: number;
  heatPumpCoolDemand?: number;
  indoorHeatDemand?: number;
  indoorFanDemand?: number;
  /** Air the indoor unit reports moving, and what the outdoor unit asks for, CFM. 0 when off. */
  airflow?: number;
  airflowRequested?: number;
  /** Compressor speed, turns per second. 0 when off. */
  compressorRps?: number;
  /** Power Daikin reports now, W. Not checked against a meter. */
  outdoorWatts?: number;
  /** Only while air moves: with the fan off Daikin keeps reporting a fixed 100 W. */
  indoorWatts?: number;
  health?: EquipmentHealth;
  /** What the outdoor unit says it is doing, in Daikin's words, for example "Cooling startup". */
  outdoorStatus?: string;
  /** The outdoor unit's own air sensor, °C (stored as tenths of °F). */
  outdoorUnitTemp?: number;
  quietActive?: boolean;
  quietEnabled?: boolean;
  quietSchedules?: { name: string; enabled: boolean }[];
  activeFaults: ActiveFault[];
  /** Newest first. */
  faults: FaultRecord[];
}

/** Values only the cloud provides. All optional: missing means "no data". */
/**
 * Outdoor unit values kept for checking Daikin's power figure later. Saved in History exactly as Daikin sends them and
 * shown nowhere: their units are not confirmed.
 */
export interface UnshownValues {
  inverterCurrent?: number;
  outdoorFanCurrent?: number;
  outdoorFanTarget?: number;
  outdoorFanDemand?: number;
  outdoorFrequency?: number;
  indoorHeatDemand?: number;
}

export interface CloudExtras {
  unshown?: UnshownValues;
  outdoorTemp?: number;
  outdoorHum?: number;
  aqIndoor?: AirQuality;
  aqOutdoor?: AirQuality;
  filter?: FilterStatus;
  service?: ServiceStatus;
  equipment?: Equipment;
  /** Humidity target the system can act on: dehumidify (AC) or humidify (humidifier installed). */
  humidity?: HumidityTarget;
  oneCleanActive?: boolean;
  /** Daikin's Away is on (the thermostat uses its Away temperatures). */
  away?: boolean;
  /** Daikin's schedule: off, being followed, or on but paused by a hold or Away. */
  schedule?: ScheduleState;
  /** Circulate Air speed for "always on": 0 low, 1 medium, 2 high. */
  fanSpeed?: number;
  emergencyHeatAvailable?: boolean;
  system?: SystemInfo;
  serial?: string;
  firmware?: string;
  model?: string;
}

export interface DeviceSnapshot {
  core?: CoreState;
  coreSource?: Source;
  coreUpdatedAt?: number;
  extras: CloudExtras;
  extrasUpdatedAt?: number;
  localOk: boolean;
  cloudOk: boolean;
}

/** A requested change from HomeKit. Unset fields keep their current value. */
export interface ControlRequest {
  mode?: Mode;
  heatSetpoint?: number;
  coolSetpoint?: number;
  fan?: FanMode;
}
