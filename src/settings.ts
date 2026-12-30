export const PLATFORM_NAME = 'DaikinOneHybrid';
export const PLUGIN_NAME = 'homebridge-daikin-one-hybrid';

export interface ManualDevice {
  /** Fixed IP/hostname, for networks where mDNS discovery can't reach the thermostat. */
  host: string;
  port?: number;
  /** Optional: name of the matching thermostat in the Daikin account, when names differ. */
  cloudName?: string;
}

export interface HybridConfig {
  platform: string;
  name?: string;
  email?: string;
  password?: string;
  discovery?: boolean; // default true
  devices?: ManualDevice[];
  /** Thermostats to leave out of Apple Home: name, IP address or MAC address. */
  ignore?: string[];
  localPollSeconds?: number; // default 10
  /** Set by the settings screen when the user chose to go on without a Daikin login. The plugin does nothing with it. */
  localOnly?: boolean;
  /** Minimum heat/cool gap in Auto, °F (3, 4 or 5). Unset: leave the thermostat's own setting. */
  autoGapF?: number;
  /** Distance kept between the humidify and dehumidify targets, in percent: 5 or 10. Not set: the thermostat's own. */
  humidityGap?: number;
  features?: {
    fan?: boolean; // default off; a tile made by an earlier version stays until this is set to false
    emergencyHeatSwitch?: boolean; // default true
    outdoorSensors?: boolean; // default true
    airQuality?: boolean; // default true
    filter?: boolean; // default true
    humidity?: boolean; // default true
    oneClean?: boolean; // default true
    filterResetSwitch?: boolean; // default false: a Reset Filter switch next to One Clean
    problemAlert?: boolean; // default true: "System Problem" sensor, on while Daikin reports a fault
    awaySwitch?: boolean; // default false: Daikin's Away as a switch
    scheduleSwitch?: boolean; // default false: Daikin's schedule as a switch
    resumeAfterAway?: boolean; // default false: turning Away off also returns to the schedule
    stateSensors?: boolean; // default false: read-only Heating / Cooling / Fan sensors for automations
    separateTiles?: boolean; // default false: Circulate Air, One Clean and Emergency Heat as their own accessories
    cloudNoResponse?: boolean; // default false: Apple Home marks the WHOLE grouped thermostat "No Response" if any item fails
  };
  /** One Clean Auto rules (see core/autoClean.ts for defaults). */
  oneCleanAuto?: {
    startLevel?: number;
    startMinutes?: number;
    stopMinutes?: number;
    minRunMinutes?: number;
    maxRunMinutes?: number;
    restHours?: number;
    maxPerDay?: number;
  };
  /** How long readings are kept: 90 (default), 180 or 365 days. */
  historyDays?: number;
  /** Also send each reading to the user's own server. Off by default. */
  historyPush?: { enabled?: boolean; url?: string; key?: string };
  /** Information-only page on the home network. Off by default. */
  localPage?: { enabled?: boolean; port?: number };
  debug?: boolean;
}
