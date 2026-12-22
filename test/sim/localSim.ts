import http from 'node:http';
import { AddressInfo } from 'node:net';

/**
 * Fake Daikin ONE touch Local API v1, modelled on recordings from a real unit (fw 4.1.6) and field reports:
 * empty 200 on successful writes, {"error":true} refusals for out-of-range values or a too-small Auto gap,
 * and "Too many requests" when a request arrives too soon after a write.
 */
export class LocalSim {
  info = {
    name: 'Main Room',
    mode: 2,
    availableModes: [0, 1, 2, 3, 4],
    state: 5,
    fan: 0,
    fanState: 0,
    tempUnits: 0,
    spaceTemp: 26.5,
    heatSetpoint: 23.9,
    coolSetpoint: 26.7,
    coolSetpointMax: 32,
    coolSetpointMin: 12.8,
    heatSetpointMax: 29.2,
    heatSetpointMin: 10,
    setpointDelta: 2.8,
    spaceHum: 50,
  };
  down = false;
  busyWindowMs = 100;
  requests: { method: string; path: string; body?: string }[] = [];
  private lastWrite = 0;
  private server = http.createServer((req, res) => this.handle(req, res));

  async start(): Promise<number> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return (this.server.address() as AddressInfo).port;
  }
  stop(): Promise<void> {
    return new Promise((r) => {
      this.server.closeAllConnections();
      this.server.close(() => r());
    });
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (this.down) {
      req.socket.destroy();
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      this.requests.push({ method: req.method!, path: req.url!, body: body || undefined });
      const json = (o: unknown) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      if (Date.now() - this.lastWrite < this.busyWindowMs) {
        res.writeHead(200);
        res.end('Too many requests');
        return;
      }
      if (req.method === 'GET' && req.url === '/')
        return json({ api_ver: 1, type: 'residential', model: 'ONETOUCH', brand: 'DK', firmware: '4.1.6' });
      if (req.method === 'GET' && req.url === '/query/info') return json(this.info);
      if (req.method === 'POST' && req.url === '/control') {
        const p = new URLSearchParams(body);
        const mode = p.has('mode') ? Number(p.get('mode')) : this.info.mode;
        const heat = p.has('heatSetpoint') ? Number(p.get('heatSetpoint')) : this.info.heatSetpoint;
        const cool = p.has('coolSetpoint') ? Number(p.get('coolSetpoint')) : this.info.coolSetpoint;
        const i = this.info;
        if (
          heat < i.heatSetpointMin ||
          heat > i.heatSetpointMax ||
          cool < i.coolSetpointMin ||
          cool > i.coolSetpointMax
        ) {
          return json({ error: true, reason: 'setpoint out of range' });
        }
        if (mode === 3 && cool - heat < i.setpointDelta - 1e-6)
          return json({ error: true, reason: 'setpoints too close' });
        if (!i.availableModes.includes(mode)) return json({ error: true, reason: 'invalid mode' });
        Object.assign(i, { mode, heatSetpoint: heat, coolSetpoint: cool });
        if (p.has('fan')) i.fan = Number(p.get('fan'));
        this.lastWrite = Date.now();
        res.writeHead(200);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
  }
}
