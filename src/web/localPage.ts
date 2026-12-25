import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { Worker } from 'node:worker_threads';

export interface LocalPageSettings {
  enabled?: boolean;
  port?: number;
}

/** Everything the page can know. Plain data only: the page has no way to reach the thermostat. */
export interface LocalPageData {
  storageDir: string;
  /** What the page shows about each thermostat now, without addresses and serial numbers. */
  status: () => unknown[];
  /** Somebody is looking at the page now. */
  watching?: () => void;
  /** The same moment with readable names, for other programs. */
  now: () => unknown[];
  /** Settings the page's texts depend on. */
  config: () => Record<string, unknown>;
  /** The History page, shared with the settings window. */
  pageFile?: string | URL;
}

export const LOCAL_PAGE_PORT = 8590;
export const localPagePort = (v: unknown): number => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : LOCAL_PAGE_PORT;
};

const PAGE = new URL('../../homebridge-ui/public/index.html', import.meta.url);
const MAX_WAITING = 8;
const WORKER_MS = 30_000;

const home = new BlockList();
for (const [net, bits] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['100.64.0.0', 10], // private networks such as Tailscale
] as const)
  home.addSubnet(net, bits, 'ipv4');

/** Only devices on the home network, also when a router forwards the port by mistake. */
export const isHomeAddress = (a: string | undefined): boolean => {
  const ip = (a ?? '').replace(/^::ffff:/i, '');
  return isIP(ip) === 4 && home.check(ip, 'ipv4');
};

/** Names a home network uses. Stops a website from reading the page through its own domain name (DNS rebinding). */
export const isHomeHost = (host: string | undefined): boolean => {
  const h = (host ?? '').replace(/:\d+$/, '').toLowerCase();
  return isIP(h) === 4 || /^[a-z0-9_-]+(\.(local|lan|home|internal|home\.arpa))?$/.test(h);
};

class Refused extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Optional page on the home network that shows the system and its history. Information only: it answers GET requests
 * with data the plugin already has and refuses everything else. Off by default.
 */
export class LocalPage {
  private server?: Server;
  private settings: LocalPageSettings = {};
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly data: LocalPageData,
    private readonly log: { info(m: string): void; warn(m: string): void; debug(m: string): void },
  ) {}

  /** Turn on, off, or move to another port. */
  update(s: LocalPageSettings | undefined): void {
    const next = { enabled: s?.enabled === true, port: localPagePort(s?.port) };
    const move = next.enabled !== !!this.settings.enabled || next.port !== this.settings.port;
    const wasOn = this.settings.enabled;
    this.settings = next;
    if (!move) return;
    this.stop();
    if (next.enabled) this.start(next.port);
    else if (wasOn) this.log.info('Local page: off.');
  }

  stop(): void {
    const s = this.server;
    this.server = undefined;
    s?.close();
    s?.closeAllConnections();
  }

  get port(): number | undefined {
    const a = this.server?.address();
    return a && typeof a === 'object' ? a.port : undefined;
  }

  private start(port: number): void {
    const server = createServer((req, res) => {
      this.answer(req, res).catch((e: Error) => {
        if (!(e instanceof Refused)) this.log.debug(`local page: ${e.message}`);
        if (res.headersSent) return void res.destroy();
        const code = e instanceof Refused ? e.code : 500;
        this.send(res, code, 'text/plain; charset=utf-8', e instanceof Refused ? e.message : 'Something went wrong.');
      });
    });
    server.maxConnections = 60;
    server.headersTimeout = 10_000;
    server.requestTimeout = 10_000;
    server.keepAliveTimeout = 5_000;
    server.on('error', (e: NodeJS.ErrnoException) => {
      this.log.warn(
        e.code === 'EADDRINUSE'
          ? `Local page: port ${port} is already in use. Choose another port in the settings. Everything else works as usual.`
          : `Local page: ${e.message}`,
      );
      if (this.server === server) this.server = undefined;
    });
    server.listen(port, '0.0.0.0', () => this.log.info(`Local page: on, port ${port}, information only.`));
    this.server = server;
  }

  private send(
    res: ServerResponse,
    code: number,
    type: string,
    body: string,
    extra: Record<string, string> = {},
  ): void {
    res.writeHead(code, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      ...extra,
    });
    res.end(res.req.method === 'HEAD' ? undefined : body);
  }

  private json(res: ServerResponse, body: string): void {
    this.send(res, 200, 'application/json; charset=utf-8', body);
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isHomeAddress(req.socket.remoteAddress)) return void req.socket.destroy();
    if (!isHomeHost(req.headers.host)) throw new Refused(421, 'Open this page by its IP address.');
    const url = new URL(req.url ?? '/', 'http://page');
    const path = url.pathname;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      throw new Refused(405, 'This page only shows information. Nothing can be changed here.');
    }
    if (path === '/ping') return this.json(res, '{"app":"homebridge-daikin-one-hybrid"}');
    const p = Object.fromEntries(url.searchParams);
    switch (path) {
      case '/':
        return this.html(res);
      case '/page/status':
        // A header of its own, so that no other website can send it. All it does is refresh values sooner, within limits.
        if (req.headers['x-watching'] === '1') this.data.watching?.();
        return this.json(res, JSON.stringify(this.data.status()));
      case '/page/history':
        return this.json(res, await this.ask('history', p));
      case '/page/csv':
        return this.json(res, await this.ask('csv', p));
      case '/api/now':
        return this.json(res, JSON.stringify(this.data.now()));
      case '/api/readings':
        return this.json(res, await this.ask('readings', p));
      default:
        throw new Refused(404, 'Not found.');
    }
  }

  /** The page, with a one-time code so that only its own scripts run and it can only talk to this address. */
  private html(res: ServerResponse): void {
    const nonce = randomBytes(16).toString('base64');
    const conf = JSON.stringify(this.data.config()).replace(/</g, '\\u003c');
    const body = readFileSync(this.data.pageFile ?? PAGE, 'utf8').replaceAll('<script>', `<script nonce="${nonce}">`);
    const page = `${HEAD}<body><script nonce="${nonce}">${SHIM.replace('CONFIG', () => conf)}</script>${body}</body></html>`;
    this.send(res, 200, 'text/html; charset=utf-8', page, {
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    });
  }

  /** History questions run one at a time in their own thread. */
  private async ask(kind: 'history' | 'readings' | 'csv', p: Record<string, string>): Promise<string> {
    if (this.running) {
      if (this.waiting.length >= MAX_WAITING) throw new Refused(503, 'Busy. Try again in a moment.');
      await new Promise<void>((go) => this.waiting.push(go));
    }
    this.running++;
    try {
      const out = await new Promise<string>((ok, fail) => {
        const w = new Worker(new URL('./historyWorker.js', import.meta.url), {
          workerData: { kind, dir: this.data.storageDir, p },
        });
        const late = setTimeout(() => {
          fail(new Error('history took too long'));
          void w.terminate();
        }, WORKER_MS);
        w.once('message', ok);
        w.once('error', fail);
        w.once('exit', () => {
          clearTimeout(late);
          fail(new Error('history gave no answer')); // does nothing after an answer
        });
      });
      if (!out) throw new Refused(404, 'Unknown thermostat.');
      return out;
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}

const HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>Home climate</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230a6fd0'/%3E%3Cpath d='M16 6a3 3 0 0 0-3 3v8.200a5 5 0 1 0 6 0V9a3 3 0 0 0-3-3Z' fill='none' stroke='white' stroke-width='2.200'/%3E%3C/svg%3E">
<style>body{margin:0;background:#fff;font:15px/1.45 -apple-system,BlinkMacSystemFont,system-ui,"Segoe UI",sans-serif}#app{max-width:1800px;margin:0 auto}
@media(prefers-color-scheme:dark){body{background:#000}}</style></head>`;

/** Stands in for Homebridge's settings window. It knows three questions and cannot save anything. */
const SHIM = `window.DAIKIN_VIEW = true;
window.homebridge = (() => {
  const ask = { '/status': '/page/status', '/history': '/page/history', '/history-csv': '/page/csv' };
  const no = async () => { throw new Error('This page only shows information.'); };
  return { getPluginConfig: async () => [CONFIG], updatePluginConfig: no, savePluginConfig: no, toast: { success() {}, error() {} },
    request: async (path, { watching, ...p } = {}) => {
      if (!Object.hasOwn(ask, path)) return no();
      const r = await fetch(ask[path] + '?' + new URLSearchParams(p), watching ? { headers: { 'X-Watching': '1' } } : {});
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    } };
})();`;
