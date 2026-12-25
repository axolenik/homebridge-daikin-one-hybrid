import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { STORE_FILE } from '../src/pairing.js';
import { historyFile } from '../src/core/history.js';
import { isHomeAddress, isHomeHost, LocalPage, localPagePort } from '../src/web/localPage.js';

const MIN = 60_000;
function storage(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dh-page-'));
  const status = {
    u1: { name: 'Main Room', serial: 'SECRET-SERIAL', host: '192.0.2.9', updatedAt: 1, local: true, cloud: true },
  };
  writeFileSync(join(dir, STORE_FILE), JSON.stringify({ status }));
  const now = Date.now();
  const rows = Array.from({ length: 20 }, (_, i) => ({
    t: now - (20 - i) * 3 * MIN,
    it: 25,
    ih: 50,
    run: i % 2 ? 1 : 5,
    md: 2,
    cs: 25,
  }));
  writeFileSync(historyFile(dir, 'u1'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return dir;
}

interface Answer {
  code: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}
const ask = (
  port: number,
  path: string,
  o: { method?: string; headers?: Record<string, string>; body?: string } = {},
) =>
  new Promise<Answer>((ok, fail) => {
    const r = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: o.method ?? 'GET',
        headers: { ...(o.body ? { 'Content-Length': String(o.body.length) } : {}), ...o.headers },
        agent: false,
      },
      (res) => {
        let body = '';
        res.on('data', (d: Buffer) => (body += d.toString()));
        res.on('end', () => ok({ code: res.statusCode ?? 0, body, headers: res.headers }));
      },
    );
    r.on('error', fail);
    r.end(o.body);
  });

const freePort = () =>
  new Promise<number>((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => ok(p));
    });
  });

const opened: LocalPage[] = [];
after(() => opened.forEach((p) => p.stop()));

async function open(dir = storage(), watching?: () => void) {
  const logs: string[] = [];
  const add = (m: string) => void logs.push(m);
  const page = new LocalPage(
    {
      storageDir: dir,
      pageFile: join(process.cwd(), 'homebridge-ui/public/index.html'),
      watching,
      status: () => [{ name: 'Main Room' }],
      now: () => [{ thermostat: 'Main Room' }],
      config: () => ({ historyDays: 90, x: '</script><b>' }),
    },
    { info: add, warn: add, debug: add },
  );
  opened.push(page);
  const port = await freePort();
  page.update({ enabled: true, port });
  for (let i = 0; i < 100 && !page.port; i++) await new Promise((r) => setTimeout(r, 10));
  return { page, port, logs };
}

test('local page: off unless switched on, and off again', async () => {
  const { page, port } = await open();
  assert.equal((await ask(port, '/ping')).code, 200);
  page.update({ enabled: false, port });
  await assert.rejects(ask(port, '/ping'));
  page.update(undefined);
  assert.equal(page.port, undefined);
});

test('local page: information only, every way of changing something is refused', async () => {
  const { page, port } = await open();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
    for (const path of ['/', '/login', '/page/status', '/page/history', '/api/now', '/api/readings', '/save'])
      assert.equal((await ask(port, path, { method, body: '{"mode":"off"}' })).code, 405, `${method} ${path}`);
  for (const path of ['/save', '/sign-in', '/page/save', '/config.json', '/../package.json', '/%2e%2e/package.json'])
    assert.equal((await ask(port, path)).code, 404, path);
  const html = (await ask(port, '/')).body;
  for (const [, code] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g))
    assert.doesNotThrow(() => new Script(code)); // compiles
  assert.match(html, /DAIKIN_VIEW = true/);
  page.stop();
});

test('local page: history, readings and CSV from the saved file, without addresses or serial numbers', async () => {
  const { page, port } = await open();
  const h = JSON.parse((await ask(port, '/page/history?days=1')).body) as {
    name: string;
    rows: unknown[];
    story: { hours: unknown[] };
  }[];
  assert.equal(h[0].name, 'Main Room');
  assert.equal(h[0].rows.length, 20);
  const r = (await ask(port, '/api/readings?days=1&thermostat=main%20room')).body;
  const list = JSON.parse(r) as { readings: { systemState: string; mode: string; coolSetpoint: number }[] }[];
  assert.equal(list[0].readings.length, 20);
  assert.deepEqual(
    [list[0].readings[1].systemState, list[0].readings[1].mode, list[0].readings[1].coolSetpoint],
    ['cooling', 'cool', 25],
  );
  assert.deepEqual(JSON.parse((await ask(port, '/api/readings?thermostat=other')).body), []);
  const csv = JSON.parse((await ask(port, '/page/csv?uuid=u1&days=1')).body) as { csv: string };
  assert.equal(csv.csv.trim().split('\n').length, 21);
  for (const bad of ['nope', '__proto__', '../../etc/passwd'])
    assert.equal((await ask(port, `/page/csv?uuid=${encodeURIComponent(bad)}`)).code, 404);
  assert.doesNotMatch(JSON.stringify(h) + r + csv.csv, /SECRET-SERIAL|192\.0\.2\.9/);
  const many = await Promise.all(Array.from({ length: 6 }, () => ask(port, '/page/history?days=1')));
  assert.ok(many.every((x) => x.code === 200));
  page.stop();
});

test('local page: strict headers, own scripts only, settings text cannot break out', async () => {
  const { page, port } = await open();
  const r = await ask(port, '/');
  const csp = String(r.headers['content-security-policy']);
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  assert.ok(nonce && r.body.includes(`nonce="${nonce}"`));
  assert.doesNotMatch(r.body, /<script>/);
  assert.ok(!r.body.includes('</script><b>'));
  assert.equal(r.headers['access-control-allow-origin'], undefined);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  page.stop();
});

test('local page: other names and other networks are refused', async () => {
  const { page, port } = await open();
  assert.equal((await ask(port, '/', { headers: { Host: 'evil.example.com' } })).code, 421);
  assert.equal((await ask(port, '/', { headers: { Host: `nas.local:${port}` } })).code, 200);
  page.stop();
  for (const ok of ['192.168.1.20:8590', 'nas', 'my-nas.local:8590', 'nas.home.arpa', 'localhost'])
    assert.ok(isHomeHost(ok), ok);
  for (const no of ['example.com', '192.168.1.20.evil.com', '', undefined]) assert.ok(!isHomeHost(no), String(no));
  for (const ok of ['192.168.0.5', '10.1.2.3', '172.31.0.1', '127.0.0.1', '::ffff:192.168.0.5'])
    assert.ok(isHomeAddress(ok), ok);
  for (const no of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '', undefined]) assert.ok(!isHomeAddress(no), String(no));
});

test('local page: a port already in use gives a warning, not a crash', async () => {
  const a = await open();
  const b = await open();
  b.page.update({ enabled: true, port: a.port });
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(b.logs.some((l) => l.includes('already in use')));
  assert.equal(b.page.port, undefined);
  a.page.stop();
  assert.deepEqual([8590, 8590, 8590, 9000].join(), [undefined, 80, 'x', 9000].map(localPagePort).join());
});

test('local page: only the page itself can say that somebody is looking', async () => {
  let n = 0;
  const { page, port } = await open(storage(), () => n++);
  await ask(port, '/page/status');
  await ask(port, '/api/now', { headers: { 'X-Watching': '1' } });
  assert.equal(n, 0);
  assert.equal((await ask(port, '/page/status', { headers: { 'X-Watching': '1' } })).code, 200);
  assert.equal(n, 1);
  // Another website would need permission for the header, and gets none.
  const asked = await ask(port, '/page/status', { method: 'OPTIONS', headers: { Origin: 'http://evil.example' } });
  assert.equal(asked.code, 405);
  assert.equal(asked.headers['access-control-allow-headers'], undefined);
  page.stop();
});
