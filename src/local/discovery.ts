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

/** True for a Daikin ONE Local API announcement: _http._tcp with TXT brand=DK and api_ver. */
export function parseService(
  s: Pick<Service, 'name' | 'host' | 'port' | 'addresses' | 'txt'>,
): FoundThermostat | undefined {
  const txt = (s.txt ?? {}) as Record<string, unknown>;
  const str = (k: string): string | undefined =>
    typeof txt[k] === 'string' || typeof txt[k] === 'number'
      ? String(txt[k])
      : Buffer.isBuffer(txt[k])
        ? txt[k].toString()
        : undefined;
  const isDaikin = (str('brand') ?? '').toUpperCase() === 'DK' || /^daikinone-thermostat-/i.test(s.host ?? '');
  if (!isDaikin || str('api_ver') === undefined) return undefined;
  const v4 = (s.addresses ?? []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
  return {
    mac: normaliseMac(str('mac')),
    name: s.name,
    host: v4 ?? s.host,
    hostname: s.host,
    port: s.port || 80,
    model: str('model'),
    firmware: str('firmware'),
    apiVersion: Number(str('api_ver')),
  };
}

/**
 * Continuous mDNS browser. Emits 'found' for every (re)announcement, so IP changes heal themselves.
 * Events: 'found' (FoundThermostat), 'problem' (Error: the network search could not start or stopped).
 */
export class ThermostatDiscovery extends EventEmitter {
  private bonjour?: Bonjour;
  private browser?: Browser;
  readonly found = new Map<string, FoundThermostat>(); // key: mac or host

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
    if (!t) return;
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
