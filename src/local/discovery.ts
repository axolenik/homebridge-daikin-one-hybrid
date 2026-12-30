import { EventEmitter } from 'node:events';
import { Bonjour, Browser, Service } from 'bonjour-service';

export interface FoundThermostat {
  /** Lower-case MAC with colons, from the mDNS TXT record (stable identity). */
  mac?: string;
  name: string; // service instance name, e.g. "Main Room"
  host: string; // IPv4 address preferred, else hostname
  hostname?: string; // daikinone-thermostat-xxxxxx.local
  port: number;
  model?: string;
  firmware?: string;
  apiVersion?: number;
}

export const normaliseMac = (mac: string | undefined): string | undefined => {
  if (!mac) return undefined;
  const hex = mac.toLowerCase().replace(/[^0-9a-f]/g, '');
  return hex.length === 12 ? hex.match(/../g)!.join(':') : undefined;
};

/** An IPv4 address of a home network: 10.x, 172.16-31.x, 192.168.x, or link-local 169.254.x. */
export function isHomeAddress(a: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return false;
  const [x, y] = [Number(m[1]), Number(m[2])];
  if (m.slice(1).some((p) => Number(p) > 255)) return false;
  return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
}

/** A Daikin ONE Local API announcement: _http._tcp with TXT brand=DK and api_ver. */
export function isAnnouncement(s: Pick<Service, 'host' | 'txt'>): boolean {
  const txt = (s.txt ?? {}) as Record<string, unknown>;
  const str = (k: string): string | undefined => {
    const v = txt[k];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : Buffer.isBuffer(v) ? v.toString() : undefined;
  };
  const isDaikin = (str('brand') ?? '').toUpperCase() === 'DK' || /^daikinone-thermostat-/i.test(s.host ?? '');
  return isDaikin && str('api_ver') !== undefined;
}

/** The thermostat an announcement is about, or nothing when it is not one or names no address to reach it at. */
export function parseService(
  s: Pick<Service, 'name' | 'host' | 'port' | 'addresses' | 'txt'> & { referer?: { address?: string } },
): FoundThermostat | undefined {
  const txt = (s.txt ?? {}) as Record<string, unknown>;
  const str = (k: string): string | undefined =>
    typeof txt[k] === 'string' || typeof txt[k] === 'number'
      ? String(txt[k])
      : Buffer.isBuffer(txt[k])
        ? txt[k].toString()
        : undefined;
  if (!isAnnouncement(s)) return undefined;
  // A thermostat is on the home network: only an address of a private or link-local network is taken. An
  // announcement that names any other address (or only a host name) is not a thermostat to ask and control.
  // An announcement that came without its address record: the address it was sent from is the thermostat's own.
  const from = s.referer?.address;
  // A self-assigned 169.254 address is only taken when there is no other.
  const home = (s.addresses ?? []).filter((a) => isHomeAddress(a));
  const self = (a: string): boolean => a.startsWith('169.254.');
  const sender = from && isHomeAddress(from) ? from : undefined;
  const v4 = home.find((a) => !self(a)) ?? (sender && !self(sender) ? sender : undefined) ?? home[0] ?? sender;
  if (!v4) return undefined;
  return {
    mac: normaliseMac(str('mac')),
    name: s.name,
    host: v4,
    hostname: s.host,
    port: s.port || 80,
    model: str('model'),
    firmware: str('firmware'),
    apiVersion: Number(str('api_ver')),
  };
}

/**
 * Continuous mDNS browser. Emits 'found' for every (re)announcement, so IP changes heal themselves.
 * Events: 'found' (FoundThermostat), 'problem' (Error: the network search could not start or stopped),
 * 'unusable' (name: a thermostat announced itself without an address of the home network).
 */
export class ThermostatDiscovery extends EventEmitter {
  private bonjour?: Bonjour;
  private browser?: Browser;
  readonly found = new Map<string, FoundThermostat>(); // key: mac or host
  private readonly unusable = new Set<string>();

  start(): void {
    if (this.bonjour) return;
    let bonjour: Bonjour | undefined;
    try {
      bonjour = new Bonjour(undefined, (e: Error) => this.emit('problem', e));
      // When the mDNS port cannot be used, the library reports an 'error' that nothing listens to, and that
      // would stop Homebridge. The search is optional: report it and carry on without it.
      const mdns = (bonjour as unknown as { server?: { mdns?: EventEmitter } }).server?.mdns;
      mdns?.on('error', (e: Error) => this.emit('problem', e));
      this.bonjour = bonjour;
      this.browse();
    } catch (e) {
      // Started half-way: close what was opened, so no socket or listener is left behind.
      try {
        this.browser?.stop();
        bonjour?.destroy();
      } catch {
        /* nothing to close */
      }
      this.browser = undefined;
      this.bonjour = undefined;
      this.emit('problem', e as Error);
    }
  }

  private browse(): void {
    this.browser = this.bonjour!.find({ type: 'http' }, (svc: Service) => this.handle(svc));
    this.browser.on('txt-update', (svc: Service) => this.handle(svc));
    this.browser.on('srv-update', (svc: Service) => this.handle(svc));
  }

  /**
   * Ask the network again (e.g. after the local connection fails). A fresh browser is needed: the
   * existing one only reports a service once and ignores a changed IP address.
   */
  refresh(): void {
    if (!this.bonjour) return;
    this.browser?.stop();
    this.browse();
  }

  stop(): void {
    this.browser?.stop();
    this.bonjour?.destroy();
    this.browser = undefined;
    this.bonjour = undefined;
  }

  private handle(svc: Service): void {
    const t = parseService(svc);
    if (!t) {
      // A thermostat's announcement that cannot be used is said once, not dropped in silence.
      if (isAnnouncement(svc) && !this.unusable.has(svc.name)) {
        this.unusable.add(svc.name);
        this.emit('unusable', svc.name);
      }
      return;
    }
    this.found.set(t.mac ?? t.host, t);
    this.emit('found', t);
  }

  /** One-shot scan for the setup screen. */
  static async scan(durationMs = 4000): Promise<FoundThermostat[]> {
    const d = new ThermostatDiscovery();
    d.start();
    await new Promise((r) => setTimeout(r, durationMs));
    d.stop();
    return [...d.found.values()];
  }
}
