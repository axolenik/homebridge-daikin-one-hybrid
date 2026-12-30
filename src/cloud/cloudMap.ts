import { cleanNumber, round1, saneGap, saneLimits } from '../core/temperature.js';
import { describeFault } from '../core/faultCodes.js';
import {
  ActiveFault,
  AirQuality,
  CloudExtras,
  FaultRecord,
  SystemInfo,
  SystemUnit,
  UnshownValues,
  ControlRequest,
  CoreState,
  EquipmentHealth,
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
/** Daikin's outdoor settings count 1 = off, 2 = on (0 or 255 = not reported). */
const offOn = (v: unknown): boolean | undefined => (v === 2 ? true : v === 1 ? false : undefined);
const t = (v: unknown) => cleanNumber(v, -60, 70);
const pct = (v: unknown) => cleanNumber(v, 0, 100);
/** Counts and index values, where 255 is a real number. "Not reported" is 32767 or more in these fields. */
const count = (v: unknown, max = 30_000, min = 0): number | undefined =>
  v === 255 && max >= 255 ? 255 : cleanNumber(v, min, max);
/** Cloud running codes 1-7 match the Local API. 8 = humidifier (the Local API's 8 is backup heat), 9 = dehumidifier. */
const cloudRunning = (v: unknown): number => {
  const n = cleanNumber(v, 1, 9);
  // 8 is a humidifier at work: the heat pump is idle. 9 is a separate dehumidifier (the app: "running dehumidifier"),
  // kept as its own code: the compressor is not running, so it is not cooling.
  return n === undefined || n === 8 ? 5 : n;
};
// Unset text fields come back as spaces, dashes or 0xFF bytes: treat all of those as missing.
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() && !/^[-\s]+$/.test(v) && /^[\x20-\x7e]+$/.test(v.trim()) ? v.trim() : undefined;

/** Which setpoints the thermostat is actually using (see API_NOTES A.3 "which setpoint to display"). */
/**
 * Daikin's Away is on: the thermostat follows hspAway/cspAway, not the Home set points. The flag alone decides.
 * geofencingEnabled is only the app's "receive geofencing events" box (the phone's location may switch Away):
 * measured on a real thermostat, Away switched on by hand works with that box off.
 */
export const awayActive = (d: Json): boolean => !!bool(d.geofencingAway);

/** The temperatures the thermostat uses, and shows on the Local API, while Away is on. */
export const awaySetpoints = (d: Json): { heat?: number; cool?: number } => ({
  // Without the Away pair in an answer, the temperatures in force during Away are that pair.
  heat: t(d.hspAway) ?? (awayActive(d) ? t(d.hspActive) : undefined),
  cool: t(d.cspAway) ?? (awayActive(d) ? t(d.cspActive) : undefined),
});

/** The saved Home temperatures, which is where a new temperature is always written. */
export const homeSetpoints = (d: Json): { heat?: number; cool?: number } => ({
  heat: t(d.hspHome),
  cool: t(d.cspHome),
});

function activeSetpoints(d: Json): { heat?: number; cool?: number } {
  if (awayActive(d)) return { heat: t(d.hspAway) ?? t(d.hspActive), cool: t(d.cspAway) ?? t(d.cspActive) };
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
  if (mode !== undefined && !Number.isInteger(mode)) return undefined; // 1.5 is no mode
  const indoorTemp = t(d.tempIndoor);
  const sp = activeSetpoints(d);
  if (mode === undefined || indoorTemp === undefined || sp.heat === undefined || sp.cool === undefined)
    return undefined;
  const modes: Mode[] = [Mode.Off];
  // Missing means capable (older data); false or 0 means not.
  const canHeat = d.ctSystemCapHeat === undefined || d.ctSystemCapHeat === null || !!d.ctSystemCapHeat;
  const canCool = d.ctSystemCapCool === undefined || d.ctSystemCapCool === null || !!d.ctSystemCapCool;
  // The installer's mode limit: 1 all, 2 heat only, 3 cool only, 4 Auto only (0 = not set).
  const limit = cleanNumber(d.modeLimit, 1, 4) ?? 1;
  if (canHeat && (limit === 1 || limit === 2)) modes.push(Mode.Heat);
  if (canCool && (limit === 1 || limit === 3)) modes.push(Mode.Cool);
  if (canHeat && canCool && (limit === 1 || limit === 4)) modes.push(Mode.Auto);
  if (bool(d.modeEmHeatAvailable)) modes.push(Mode.EmergencyHeat);
  const spMin = t(d.tempSPMin) ?? 10;
  const spMax = t(d.tempSPMax) ?? 32;
  const gap = saneGap(cleanNumber(d.tempDeltaMin, 0, 10));
  // A range narrower than the gap (an installer's lock on one temperature): both sides get the whole of it.
  const room = spMax - spMin >= gap;
  const fanAny = cleanNumber(d.fanCirculate, 0, 2);
  const fanRaw = fanAny !== undefined && Number.isInteger(fanAny) ? fanAny : undefined;
  return {
    name: str(d.deviceNameCustom) ?? name,
    mode: mode as Mode,
    availableModes: modes,
    running: cloudRunning(d.equipmentStatus),
    fan: (fanRaw ?? 0) as FanMode,
    indoorTemp,
    indoorHum: pct(d.humIndoor),
    heatSetpoint: sp.heat,
    coolSetpoint: sp.cool,
    // As in the Daikin app: heat stays one gap below the top, cool one gap above the bottom, inside the
    // equipment's own limits. The Local API reports the same numbers.
    limits: saneLimits(
      {
        heatMin: Math.max(spMin, t(d.EquipProtocolMinHeatSetpoint) ?? 10),
        heatMax: Math.min(room ? round1(spMax - gap) : spMax, t(d.EquipProtocolMaxHeatSetpoint) ?? 32),
        coolMin: Math.max(room ? round1(spMin + gap) : spMin, t(d.EquipProtocolMinCoolSetpoint) ?? 10),
        coolMax: Math.min(spMax, t(d.EquipProtocolMaxCoolSetpoint) ?? 32),
      },
      gap,
    ),
    deadband: gap,
    displayUnits: cleanNumber(d.units, 0, 1) === 1 ? 'C' : 'F',
  };
}

function aq(d: Json, side: 'Indoor' | 'Outdoor'): AirQuality | undefined {
  if (bool(d[`aq${side}Available`]) !== true) return undefined;
  const level = cleanNumber(d[`aq${side}Level`], 0, 5);
  if (side === 'Indoor') {
    return {
      level,
      particlesLevel: cleanNumber(d.aqIndoorParticlesLevel, 0, 5),
      particles: count(d.aqIndoorParticlesValue),
      vocLevel: cleanNumber(d.aqIndoorVOCLevel, 0, 5),
      voc: count(d.aqIndoorVOCValue),
      score: count(d.aqIndoorValue),
      // The app shows "calculating baseline values" for exactly this value: the numbers are not reliable yet.
      ...(d.aqIndoorValue === 1 ? { calibrating: true } : {}),
    };
  }
  return {
    level,
    aqi: count(d.aqOutdoorValue, 500),
    pm25: count(d.aqOutdoorParticles, 1000),
    ozone: count(d.aqOutdoorOzone, 1000),
  };
}

/**
 * Dehumidifying through the AC is the common case (no extra equipment), so it wins when the system can do it.
 * A humidifier only counts when one is actually connected.
 */
/** Apple Home's humidity slider moves in steps of this many percent. */
export const HUMIDITY_STEP = 5;

/** Both ends of Daikin's humidity range stay inside these (from the Daikin app, Dec 2026). */
export const HUMIDITY_LIMITS = [25, 75] as const;

/**
 * Cloud patch for a new humidity target, keeping Daikin's own rules (the Daikin app enforces them too):
 * the target snaps to a 5 % step, and the other end keeps at least humDeltaMin of distance, moving out of the
 * way like it does in the Daikin app. The target leaves room for that, so both ends stay inside HUMIDITY_LIMITS.
 */
export function humidityPatch(field: 'dehumSP' | 'humSP', value: number, d: Json, wanted?: number): Json {
  // The thermostat's own minimum. When it reports none, 10 is the one distance known to work: the Daikin app uses
  // it on every thermostat. The plugin's "Humidity gap" setting never goes below that.
  const own = cleanNumber(d.humDeltaMin, 0, 50) ?? 10;
  const gap = Math.max(wanted ?? 0, own);
  const min = HUMIDITY_LIMITS[0] + (field === 'dehumSP' ? gap : 0);
  const max = HUMIDITY_LIMITS[1] - (field === 'humSP' ? gap : 0);
  const target = Math.max(min, Math.min(max, Math.round(value / HUMIDITY_STEP) * HUMIDITY_STEP));
  const patch: Json = { [field]: target };
  if (field === 'dehumSP') {
    const low = cleanNumber(d.humSP, 0, 100);
    if (low !== undefined && low > target - gap) patch.humSP = target - gap;
  } else {
    const high = cleanNumber(d.dehumSP, 0, 100);
    if (high !== undefined && high < target + gap) patch.dehumSP = target + gap;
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
    daysUsed: count(d.alertMediaAirFilterDays, 10_000),
    daysLimit: count(d.alertMediaAirFilterDaysLimit, 10_000, 1),
  };
}

function service(d: Json): ServiceStatus | undefined {
  const due = bool(d.alertServiceActive);
  if (due === undefined) return undefined;
  return {
    // alertsServiceEnabled is NOT the reminder's own switch: on a real system it was false while the reminder was
    // set to 12 months and the Daikin app showed "time to schedule service". So only the active flag counts.
    due,
    daysUsed: count(d.alertServiceDays, 10_000),
    daysLimit: count(d.alertServiceDaysLimit, 10_000, 1),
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
const FAULT_FIELDS: [prefix: string, name: string, unitType?: string][] = [
  ['Stat', 'Thermostat'],
  ['AH', 'Air handler', 'AH'],
  ['IFC', 'Furnace', 'IFC'],
  ['Outdoor', 'Outdoor unit', 'Outdoor'],
  ['EEVCoil', 'Indoor coil', 'Coil'],
];
/** Unit types that mean "no such unit" in the Daikin app: its fault fields are not faults. */
const NO_UNIT = [0, 254, 255];
/** Daikin stores percentages as 0..200 (half-percent steps). */
const halfPct = (v: unknown): number | undefined => {
  const n = cleanNumber(v, 0, 200);
  return n === undefined ? undefined : n / 2;
};

/**
 * ctOutdoorOperationMode, named after the Daikin app. It changes within seconds on Daikin's server; the
 * same status as text (ctOutdoorMode) follows only every 6 to 7 minutes and said "Stop" while the compressor ran.
 */
const OUTDOOR_STATUS: Record<number, string> = {
  0: 'Stopped',
  1: 'Preparing', // "preparation for reboot" in the app; seen while the unit gets ready to start
  2: 'Pre cooling',
  3: 'Pre heating',
  4: 'Cooling startup',
  5: 'Cooling',
  6: 'Cooling oil return',
  7: 'Cooling pump down',
  8: 'Heating startup',
  9: 'Heating',
  10: 'Heating oil return',
  11: 'Defrost',
  12: 'Heating pump down',
  15: 'Pre defrost',
  16: 'Post defrost',
};

export function systemInfo(d: Json): SystemInfo | undefined {
  const units: SystemUnit[] = [];
  for (const [p, name] of UNIT_FIELDS) {
    const id = cleanNumber(d[`ct${p}UnitType`], 1, 254);
    if (id !== undefined && !units.some((u) => u.id === id)) units.push({ id, name });
  }
  const unitName = (id?: number) => units.find((u) => u.id === id)?.name;

  const activeFaults: ActiveFault[] = [];
  for (const [p, unit, type] of FAULT_FIELDS) {
    if (type && NO_UNIT.includes(d[`ct${type}UnitType`] as number)) continue;
    for (const level of ['critical', 'minor'] as const) {
      const code = cleanNumber(d[`ct${p}${level === 'critical' ? 'Critical' : 'Minor'}Fault`], 1, 254);
      // The app reads the outdoor unit's critical code 96 as "no fault".
      if (code === undefined || (p === 'Outdoor' && level === 'critical' && code === 96)) continue;
      activeFaults.push({ unit, level, code, info: describeFault(code, unit) });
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
    // A slot can also mean "quiet off from this time" (the app shows it as "off"): that is not a quiet schedule.
    if (name && enabled !== undefined && bool(d[`quietSched${i}SupressOnOff`]) !== false)
      schedules.push({ name, enabled });
  }
  const s: SystemInfo = {
    units,
    heatPumpHeatDemand: halfPct(d.ctOutdoorHeatRequestedDemand),
    heatPumpCoolDemand: halfPct(d.ctOutdoorCoolRequestedDemand),
    indoorHeatDemand: halfPct(d.ctAHHeatRequestedDemand) ?? halfPct(d.ctIFCHeatRequestedDemandPercent),
    indoorFanDemand: halfPct(d.ctAHFanCurrentDemandStatus) ?? halfPct(d.ctIFCFanRequestedDemandPercent),
    airflow: count(d.ctAHCurrentIndoorAirflow, 5000),
    airflowRequested: count(d.ctOutdoorRequestedIndoorAirflow, 5000),
    compressorRps: cleanNumber(d.ctCurrentCompressorRPS, 0, 200),
    outdoorWatts: times(count(d.ctOutdoorPower, 3000), 10),
    indoorWatts: !count(d.ctAHCurrentIndoorAirflow, 5000)
      ? count(d.ctAHCurrentIndoorAirflow, 5000)
      : times(count(d.ctIndoorPower, 30_000), 0.1),
    health: health(d),
    outdoorStatus:
      OUTDOOR_STATUS[cleanNumber(d.ctOutdoorOperationMode, 0, 254) ?? -1] ?? str(d.ctOutdoorMode)?.slice(0, 40),
    outdoorUnitTemp: ouF === undefined ? undefined : Math.round((((ouF / 10 - 32) * 5) / 9) * 10) / 10,
    quietActive: offOn(d.quietModeActive),
    quietEnabled: offOn(d.ctOutdoorQuietModeEnabled),
    quietSchedules: schedules.length ? schedules : undefined,
    activeFaults,
    faults,
  };
  return units.length || faults.length || s.heatPumpHeatDemand !== undefined ? s : undefined;
}

/** One byte each in Daikin's data, where 255 means "not reported". Kept as sent: no scale is applied. */
function unshown(d: Json): UnshownValues | undefined {
  const raw = (v: unknown) => cleanNumber(v, 0, 254);
  const u: UnshownValues = {
    inverterCurrent: raw(d.ctInverterCurrent),
    outdoorFanCurrent: raw(d.ctODFanMotorCurrent),
    outdoorFanTarget: raw(d.ctTargetODFanRPM),
    outdoorFanDemand: raw(d.ctOutdoorFanRequestedDemandPercentage),
    outdoorFrequency: raw(d.ctOutdoorFrequencyInPercent),
    indoorHeatDemand: raw(d.ctAHHeatRequestedDemand),
  };
  return Object.values(u).some((v) => v !== undefined) ? u : undefined;
}

const times = (v: number | undefined, by: number): number | undefined =>
  v === undefined ? undefined : Math.round(v * by * 10) / 10;

/** Names, scales and "not reported" values as in Daikin's own app. */
function health(d: Json): EquipmentHealth | undefined {
  const temp = (v: unknown): number | undefined => {
    const n = count(v, 3000, -600);
    return n === undefined ? undefined : round1(((n / 10 - 32) * 5) / 9);
  };
  const hours = (v: unknown) => count(v, 1_000_000);
  const psi = (v: unknown) => count(v, 1000);
  const h: EquipmentHealth = {
    compressorAmps: times(count(d.ctCompressorCurrent, 2000), 0.1),
    compressorHours: hours(d.ctOutdoorCompressorRunTime),
    outdoorFanRpm: count(d.ctOutdoorFanRPM, 5000),
    dischargeTemp: temp(d.ctOutdoorDischargeTemperature),
    outdoorCoilTemp: temp(d.ctOutdoorCoilTemperature),
    outdoorLiquidTemp: temp(d.ctOutdoorLiquidTemperature),
    outdoorSuctionTemp: temp(d.ctOutdoorSuctionTemperature),
    outdoorSuctionPsi: psi(d.ctOutdoorSuctionPressure),
    indoorFanHours: hours(d.ctAHFanRuntime),
    indoorLiquidTemp: temp(d.ctAHLiquidTemperature),
    indoorSuctionTemp: temp(d.ctAHSuctionTemperature),
    indoorPsi: psi(d.ctAHPressureSensor),
    superheatF: times(count(d.ctAHSuperHeatValue, 2000, -2000), 0.1),
  };
  return Object.values(h).some((v) => v !== undefined) ? h : undefined;
}

/** "Following" only when nothing overrides it: no hold and no Away (the same test as homebridge-daikin-oneplus). */
export function scheduleState(d: Json): ScheduleState | undefined {
  const on = bool(d.schedEnabled);
  if (on === undefined) return undefined;
  if (!on) return 'off';
  return (cleanNumber(d.schedOverride, 0, 254) ?? 0) === 0 && !awayActive(d) ? 'following' : 'hold';
}

/**
 * Leaving Away always clears a hold, like the Daikin app: otherwise the thermostat stays on the held temperature and
 * not on its schedule. With `resume`, a schedule that was on before Away is switched on again (the app switches it
 * off when it starts Away); one that was off stays off.
 */
export const awayPatch = (on: boolean, resume: boolean, scheduleWasOn = false): Json =>
  on
    ? { geofencingAway: true }
    : { geofencingAway: false, schedOverride: 0, ...(resume && scheduleWasOn ? { schedEnabled: true } : {}) };

/** Schedule on: follow it now (ends Away and any hold). Off: manual temperatures, and no hold left behind. */
export const schedulePatch = (on: boolean): Json =>
  on ? { geofencingAway: false, schedOverride: 0, schedEnabled: true } : { schedEnabled: false, schedOverride: 0 };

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
    unshown: unshown(d),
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
    // A new temperature ends Away, as in the Daikin app and on the thermostat itself (Local API).
    if (awayActive(current)) patch.geofencingAway = false;
  }
  if (req.fan !== undefined) patch.fanCirculate = req.fan;
  return patch;
}
