import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { AutoCleanState } from './core/autoClean.js';
import type { SystemInfo } from './core/types.js';

/** What the settings screen shows about each thermostat (things Apple Home has no place for). */
export interface DeviceStatus {
  name: string;
  updatedAt: number;
  model?: string;
  firmware?: string;
  serial?: string;
  host?: string;
  local: boolean;
  cloud: boolean;
  route?: string;
  localDownSince?: number;
  cloudDownSince?: number;
  gapF?: number;
  server?: string;
  filter?: { change: boolean; daysUsed?: number; daysLimit?: number };
  service?: { due: boolean; daysUsed?: number; daysLimit?: number };
  equipment?: { outdoorModel?: string; outdoorSerial?: string; indoorModel?: string; indoorSerial?: string };
  running?: number;
  system?: SystemInfo;
  problem?: string;
  /** Whether the Circulate Air tile exists in Apple Home (the setting is off by default; old tiles are kept). */
  fanTile?: boolean;
  /** When Daikin's server was last read, for the page's "next update" countdown. */
  cloudAt?: number;
  /** How often Daikin's server is being read right now (ms). */
  cloudEvery?: number;
  /** When the thermostat was last read on the home network (ms since 1970), and how often it is read (ms). */
  localAt?: number;
  localEvery?: number;
}

// `devices` and `pairing` were used by the removed "its own device" option; kept only so old files are cleaned up.
interface StoreFile {
  devices?: Record<string, unknown>;
  pairing?: Record<string, unknown>;
  status: Record<string, DeviceStatus>;
  auto?: Record<string, AutoCleanState>;
  faultSeen?: Record<string, number>;
}

export const STORE_FILE = 'daikin-one-hybrid-devices.json';
/** Touched by the settings screen (its own process) while somebody looks at it. */
export const WATCH_FILE = 'daikin-one-hybrid-watching';

/** Small JSON store in the Homebridge storage folder: status for the settings screen, One Clean Auto and fault memory. */
export class DeviceStore {
  private readonly file: string;
  private data: StoreFile;

  constructor(storageDir: string) {
    this.file = join(storageDir, STORE_FILE);
    this.data = DeviceStore.read(this.file);
  }

  static read(file: string): StoreFile {
    try {
      const d = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoreFile>;
      return {
        devices: d.devices,
        pairing: d.pairing,
        status: d.status ?? {},
        auto: d.auto ?? {},
        faultSeen: d.faultSeen ?? {},
      };
    } catch {
      return { status: {} };
    }
  }

  saveStatus(uuid: string, status: DeviceStatus): void {
    this.data.status[uuid] = status;
    this.write();
  }

  autoState(uuid: string): AutoCleanState | undefined {
    const s = this.data.auto?.[uuid];
    return s ? { ...s } : undefined;
  }

  saveAutoState(uuid: string, s: AutoCleanState): void {
    (this.data.auto ??= {})[uuid] = { ...s };
    this.write();
  }

  /** Time of the newest Daikin fault record already reported, so old faults never alert again. */
  faultSeen(uuid: string): number | undefined {
    return this.data.faultSeen?.[uuid];
  }

  saveFaultSeen(uuid: string, at: number): void {
    (this.data.faultSeen ??= {})[uuid] = at;
    this.write();
  }

  clearPairing(): void {
    if (!this.data.pairing && !this.data.devices) return;
    delete this.data.pairing;
    delete this.data.devices;
    this.write();
  }

  private write(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
