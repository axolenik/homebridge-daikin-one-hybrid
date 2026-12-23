import { cleanNumber } from '../core/temperature.js';
import { describeFault } from '../core/faultCodes.js';
import {
  ActiveFault,
  AirQuality,
  CloudExtras,
  FaultRecord,
  SystemInfo,
  SystemUnit,
  ControlRequest,
  CoreState,
  Equipment,
  FanMode,
  FilterStatus,
  HumidityTarget,
  Mode,
  ScheduleState,
  ServiceStatus,
} from '../core/types.js';

type Json = Record<string, unknown>;
const bool = (v: unknown): boolean | undefined =>
  typeof v === 'boolean' ? v : v === 1 ? true : v === 0 ? false : undefined;
const t = (v: unknown) => cleanNumber(v, -60, 70);
const pct = (v: unknown) => cleanNumber(v, 0, 100);
// Unset text fields come back as spaces, dashes or 0xFF bytes: treat all of those as missing.
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() && !/^[-\s]+$/.test(v) && /^[\x20-\x7e]+$/.test(v.trim()) ? v.trim() : undefined;

/** Which setpoints the thermostat is actually using (see API_NOTES A.3 "which setpoint to display"). */
/** Daikin's geofencing Away is on: the thermostat follows hspAway/cspAway, not the Home set points. */
export const awayActive = (d: Json): boolean => !!bool(d.geofencingAway);

function activeSetpoints(d: Json): { heat?: number; cool?: number } {
  if (bool(d.geofencingAway)) return { heat: t(d.hspAway), cool: t(d.cspAway) };
  if (bool(d.schedEnabled) === false)
    return { heat: t(d.hspHome) ?? t(d.hspActive), cool: t(d.cspHome) ?? t(d.cspActive) };
  return { heat: t(d.hspActive), cool: t(d.cspActive) };
}

/**
 * Is this a Daikin ONE thermostat's data? Mini-splits and other devices on the same account have none of
 * these fields (they use idu*, odu*, adpt* instead), as homebridge-daikin-oneplus also checks.
 */
export function isThermostatData(d: Json): boolean {
  return ['mode', 'tempIndoor', 'hspActive', 'cspActive'].some((k) => d[k] !== undefined);
}

export function cloudToCore(d: Json, name: string): CoreState | undefined {
  const mode = cleanNumber(d.mode, 0, 6);
  const indoorTemp = t(d.tempIndoor);
  const sp = activeSetpoints(d);
  if (mode === undefined || indoorTemp === undefined || sp.heat === undefined || sp.cool === undefined)
    return undefined;
  const modes: Mode[] = [Mode.Off];
  // Missing means capable (older data); false or 0 means not.
  const canHeat = d.ctSystemCapHeat === undefined || d.ctSystemCapHeat === null || !!d.ctSystemCapHeat;
  const canCool = d.ctSystemCapCool === undefined || d.ctSystemCapCool === null || !!d.ctSystemCapCool;
  if (canHeat) modes.push(Mode.Heat);
  if (canCool) modes.push(Mode.Cool);
  if (canHeat && canCool) modes.push(Mode.Auto);
  if (bool(d.modeEmHeatAvailable)) modes.push(Mode.EmergencyHeat);
  const spMin = t(d.tempSPMin) ?? 10;
  const spMax = t(d.tempSPMax) ?? 32;
  const fanRaw = cleanNumber(d.fanCirculate, 0, 2);
  return {
    name: str(d.deviceNameCustom) ?? name,
    mode: mode as Mode,
    availableModes: modes,
    running: cleanNumber(d.equipmentStatus, 0, 20) ?? 5,
    fan: (fanRaw ?? 0) as FanMode,
    indoorTemp,
    indoorHum: pct(d.humIndoor),
    heatSetpoint: sp.heat,
    coolSetpoint: sp.cool,
    // The equipment's own heat limit (32.2 °C = 90 °F on a ONE touch); 30 °C if not reported.
    limits: {
      heatMin: spMin,
      heatMax: Math.min(spMax, t(d.EquipProtocolMaxHeatSetpoint) ?? 30),
      coolMin: Math.max(spMin, 12),
      coolMax: spMax,
    },
    deadband: cleanNumber(d.tempDeltaMin, 0, 10) ?? 1.7,
    displayUnits: cleanNumber(d.units, 0, 1) === 1 ? 'C' : 'F',
  };
}

function aq(d: Json, side: 'Indoor' | 'Outdoor'): AirQuality | undefined {
  if (bool(d[`aq${side}Available`]) !== true) return undefined;
  const level = cleanNumber(d[`aq${side}Level`], 0, 3);
  if (side === 'Indoor') {
    return {
      level,
      particlesLevel: cleanNumber(d.aqIndoorParticlesLevel, 0, 3),
      particles: cleanNumber(d.aqIndoorParticlesValue, 0, 100000),
      vocLevel: cleanNumber(d.aqIndoorVOCLevel, 0, 3),
      voc: cleanNumber(d.aqIndoorVOCValue, 0, 100000),
      score: cleanNumber(d.aqIndoorValue, 0, 100000),
    };
  }
  return {
    level,
    aqi: cleanNumber(d.aqOutdoorValue, 0, 500),
    pm25: cleanNumber(d.aqOutdoorParticles, 0, 1000),
    ozone: cleanNumber(d.aqOutdoorOzone, 0, 1000),
  };
}

/**
 * Dehumidifying through the AC is the common case (no extra equipment), so it wins when the system can do it.
 * A humidifier only counts when one is actually connected.
 */
/** Apple Home's humidity slider moves in steps of this many percent. */
export const HUMIDITY_STEP = 5;

/** Each end of Daikin's humidity range, as the Daikin app allows it (checked on a ONE touch, Dec 2026). */
export const HUMIDITY_LIMITS = { humSP: [25, 70], dehumSP: [30, 75] } as const;

/**
 * Cloud patch for a new humidity target, keeping Daikin's own rules (the Daikin app enforces them too):
 * the target snaps to a 5 % step inside that end's limits (HUMIDITY_LIMITS), and the other end keeps at least
 * humDeltaMin of distance, moving out of the way like it does in the Daikin app.
 */
export function humidityPatch(field: 'dehumSP' | 'humSP', value: number, d: Json): Json {
  const [min, max] = HUMIDITY_LIMITS[field];
  const target = Math.max(min, Math.min(max, Math.round(value / HUMIDITY_STEP) * HUMIDITY_STEP));
  const gap = cleanNumber(d.humDeltaMin, 0, 50) ?? 10;
  const patch: Json = { [field]: target };
  if (field === 'dehumSP') {
    const low = cleanNumber(d.humSP, 0, 100);
    if (low !== undefined && low > target - gap) patch.humSP = Math.max(0, target - gap);
  } else {
    const high = cleanNumber(d.dehumSP, 0, 100);
    if (high !== undefined && high < target + gap) patch.dehumSP = Math.min(100, target + gap);
  }
  return patch;
}

function humidity(d: Json): HumidityTarget | undefined {
  const dehum = cleanNumber(d.dehumSP, 0, 100);
  if (bool(d.ctSystemCapDehumidification) === true && dehum !== undefined) return { field: 'dehumSP', target: dehum };
  const hum = cleanNumber(d.humSP, 0, 100);
  if ((cleanNumber(d.ctHumidifierConnection, 0, 254) ?? 0) > 0 && hum !== undefined)
    return { field: 'humSP', target: hum };
  return undefined;
}

function filter(d: Json): FilterStatus | undefined {
  const change = bool(d.alertMediaAirFilterActive);
  if (change === undefined) return undefined;
  return {
    change,
    daysUsed: cleanNumber(d.alertMediaAirFilterDays, 0, 10000),
    daysLimit: cleanNumber(d.alertMediaAirFilterDaysLimit, 1, 10000),
  };
}

function service(d: Json): ServiceStatus | undefined {
  const due = bool(d.alertServiceActive);
  if (due === undefined) return undefined;
  return {
    due,
    daysUsed: cleanNumber(d.alertServiceDays, 0, 10000),
    daysLimit: cleanNumber(d.alertServiceDaysLimit, 1, 10000),
  };
}

function equipment(d: Json): Equipment | undefined {
  const e: Equipment = {
    outdoorModel: str(d.ctOutdoorModelNoCharacter1_15),
    outdoorSerial: str(d.ctOutdoorSerialNoCharacter1_15),
    indoorModel: str(d.ctAHModelNoCharacter1_15) ?? str(d.ctIFCModelNoCharacter1_15),
    indoorSerial: str(d.ctAHSerialNoCharacter1_15) ?? str(d.ctIFCSerialNoCharacter1_15),
  };
  return Object.values(e).some((v) => v !== undefined) ? e : undefined;
}

/** Unit-type fields, in the order a fault table lists them. 255 = not installed. */
const UNIT_FIELDS: [prefix: string, name: string][] = [
  ['Stat', 'Thermostat'],
  ['AH', 'Air handler'],
  ['IFC', 'Furnace'],
  ['Outdoor', 'Outdoor unit'],
  ['Coil', 'Indoor coil'],
];
const FAULT_FIELDS: [prefix: string, name: string][] = [
  ['Stat', 'Thermostat'],
  ['AH', 'Air handler'],
  ['IFC', 'Furnace'],
  ['Outdoor', 'Outdoor unit'],
  ['EEVCoil', 'Indoor coil'],
];
/** Daikin stores percentages as 0..200 (half-percent steps). */
const halfPct = (v: unknown): number | undefined => {
  const n = cleanNumber(v, 0, 200);
  return n === undefined ? undefined : n / 2;
};

export function systemInfo(d: Json): SystemInfo | undefined {
  const units: SystemUnit[] = [];
  for (const [p, name] of UNIT_FIELDS) {
    const id = cleanNumber(d[`ct${p}UnitType`], 1, 254);
    if (id !== undefined && !units.some((u) => u.id === id)) units.push({ id, name });
  }
  const unitName = (id?: number) => units.find((u) => u.id === id)?.name;

  const activeFaults: ActiveFault[] = [];
  for (const [p, unit] of FAULT_FIELDS) {
    for (const level of ['critical', 'minor'] as const) {
      const code = cleanNumber(d[`ct${p}${level === 'critical' ? 'Critical' : 'Minor'}Fault`], 1, 254);
      if (code !== undefined) activeFaults.push({ unit, level, code, info: describeFault(code, unit) });
    }
  }

  const faults: FaultRecord[] = [];
  for (let i = 1; i <= 25; i++) {
    const at = cleanNumber(d[`fault${i}Date`], 1_000_000_000, 4_000_000_000);
    const code = cleanNumber(d[`fault${i}Code`], 1, 254);
    if (at === undefined || code === undefined) continue;
    const unitId = cleanNumber(d[`fault${i}Equipment`], 1, 254);
    const unit = unitName(unitId);
    faults.push({
      at: at * 1000,
      code,
      unitId,
      unit,
      level: cleanNumber(d[`fault${i}Level`], 0, 254),
      info: describeFault(code, unit),
    });
  }
  faults.sort((a, b) => b.at - a.at);

  const ouF = cleanNumber(d.ctOutdoorAirTemperature, -400, 1400);
  const schedules: { name: string; enabled: boolean }[] = [];
  for (let i = 1; i <= 4; i++) {
    const name = typeof d[`quietModeSched${i}Name`] === 'string' ? String(d[`quietModeSched${i}Name`]).trim() : '';
    const enabled = bool(d[`quietModeSched${i}Enabled`]);
    if (name && enabled !== undefined) schedules.push({ name, enabled });
  }
  const s: SystemInfo = {
    units,
    heatPumpHeatDemand: halfPct(d.ctOutdoorHeatRequestedDemand),
    heatPumpCoolDemand: halfPct(d.ctOutdoorCoolRequestedDemand),
    indoorHeatDemand: halfPct(d.ctAHHeatRequestedDemand) ?? halfPct(d.ctIFCHeatRequestedDemandPercent),
    indoorFanDemand: halfPct(d.ctAHFanCurrentDemandStatus) ?? halfPct(d.ctIFCFanRequestedDemandPercent),
    outdoorUnitTemp: ouF === undefined ? undefined : Math.round((((ouF / 10 - 32) * 5) / 9) * 10) / 10,
    quietActive: bool(d.quietModeActive),
    quietEnabled: bool(d.ctOutdoorQuietModeEnabled),
    quietSchedules: schedules.length ? schedules : undefined,
    activeFaults,
    faults,
  };
  return units.length || faults.length || s.heatPumpHeatDemand !== undefined ? s : undefined;
}

/** "Following" only when nothing overrides it: no hold and no Away (the same test as homebridge-daikin-oneplus). */
export function scheduleState(d: Json): ScheduleState | undefined {
  const on = bool(d.schedEnabled);
  if (on === undefined) return undefined;
  if (!on) return 'off';
  return (cleanNumber(d.schedOverride, 0, 254) ?? 0) === 0 && !awayActive(d) ? 'following' : 'hold';
}

/** Leaving Away. With `resume`, the hold is cleared too: otherwise the thermostat stays on it, not on the schedule. */
export const awayPatch = (on: boolean, resume: boolean): Json =>
  on
    ? { geofencingAway: true }
    : { geofencingAway: false, ...(resume ? { schedOverride: 0, schedEnabled: true } : {}) };

/** Schedule on: follow it now (ends Away and any hold). Off: the thermostat keeps to its manual temperatures. */
export const schedulePatch = (on: boolean): Json =>
  on ? { geofencingAway: false, schedOverride: 0, schedEnabled: true } : { schedEnabled: false };

export function cloudToExtras(d: Json): CloudExtras {
  return {
    outdoorTemp: t(d.tempOutdoor),
    outdoorHum: pct(d.humOutdoor),
    aqIndoor: aq(d, 'Indoor'),
    aqOutdoor: aq(d, 'Outdoor'),
    filter: filter(d),
    service: service(d),
    equipment: equipment(d),
    humidity: humidity(d),
    oneCleanActive: bool(d.oneCleanFanActive),
    away: bool(d.geofencingAway),
    schedule: scheduleState(d),
    fanSpeed: cleanNumber(d.fanCirculateSpeed, 0, 2),
    emergencyHeatAvailable: bool(d.modeEmHeatAvailable),
    system: systemInfo(d),
    serial: str(d.ctStatSerialNoCharacter1_15),
    firmware: str(d.statFirmware),
    model: str(d.statModel),
  };
}

/**
 * Build a cloud write for a thermostat change. Setpoints go to *Home; if a schedule is running we
 * request a hold (schedOverride 1) so the change sticks, like the app does.
 */
export function controlToCloudPatch(req: ControlRequest, current: Json): Json {
  const patch: Json = {};
  if (req.mode !== undefined) patch.mode = req.mode;
  if (req.heatSetpoint !== undefined || req.coolSetpoint !== undefined) {
    if (req.heatSetpoint !== undefined) patch.hspHome = Math.round(req.heatSetpoint * 10) / 10;
    if (req.coolSetpoint !== undefined) patch.cspHome = Math.round(req.coolSetpoint * 10) / 10;
    if (bool(current.schedEnabled)) patch.schedOverride = 1;
  }
  if (req.fan !== undefined) patch.fanCirculate = req.fan;
  return patch;
}
