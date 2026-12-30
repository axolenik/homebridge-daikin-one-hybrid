// How often the password may be sent when Daikin's sign-in goes wrong, and that a pause survives a restart.
// Counted over 24 hours with a mocked clock and a stand-in for Daikin's server. Reproduced by an independent
// review first: 481 password sign-ins a day for "too many requests" or "account locked" before the fix.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CloudSession, probeLogin, removeOldTokenFiles } from '../src/cloud/cloudClient.js';
import { quiet } from './sim/fakes.js';

type Answer = { status: number; body: unknown };
function daikin(t: TestContext, answer: (path: string, method: string, body: Record<string, unknown>) => Answer) {
  const calls: { path: string; method: string; body: Record<string, unknown>; auth?: string }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { method?: string; body?: string }) => {
    const path = new URL(url).pathname;
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const auth = (init as { headers?: Record<string, string> } | undefined)?.headers?.Authorization;
    calls.push({ path, method: init?.method ?? 'GET', body, auth });
    const a = answer(path, init?.method ?? 'GET', body);
    const text = typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => text } as Response;
  }) as typeof fetch;
  t.after(() => void (globalThis.fetch = real));
  return { calls, signIns: () => calls.filter((c) => c.path.endsWith('/login')).length };
}
const session = (dir: string, email = 'a@b.c', password = 'x') =>
  new CloudSession({ email, password, storageDir: dir, log: quiet });
const token = (extra: Record<string, unknown> = {}) => ({
  status: 200,
  body: { accessToken: 'A', refreshToken: 'R', accessTokenExpiresIn: 3600, ...extra },
});
const GOOD = { mode: 1, tempIndoor: 21, hspActive: 20, cspActive: 25 };

/** A reading every 3 minutes for a day, as the plugin takes them. */
async function day(t: TestContext, s: CloudSession): Promise<void> {
  for (let i = 0; i < 480; i++) {
    await s.data('dev1').catch(() => {});
    t.mock.timers.tick(180_000);
  }
}

for (const [what, refuse] of [
  ['"too many requests"', { status: 429, body: { message: 'Too Many Requests' } }],
  ['"account locked"', { status: 400, body: { message: 'AccountLocked' } }],
] as const) {
  test(`sign-in answered with ${what}: the password is sent a handful of times a day, not at every reading`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
    const d = daikin(t, () => refuse);
    await day(t, session(mkdtempSync(join(tmpdir(), 'dk-'))));
    assert.ok(d.signIns() <= 16, `${d.signIns()} sign-ins in a day`);
  });
}

test('sign-in that gets no proper answer: tried again after 1, 2, 4 ... minutes, at most once an hour', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const d = daikin(t, () => ({ status: 200, body: '<html>maintenance</html>' }));
  await day(t, session(mkdtempSync(join(tmpdir(), 'dk-'))));
  assert.ok(d.signIns() <= 32, `${d.signIns()} sign-ins in a day`);
});

test('a refused password is not sent again after a restart, or by the settings screen, before its pause is over', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const d = daikin(t, () => ({ status: 401, body: { message: 'NotAuthorizedException' } }));
  const dir = mkdtempSync(join(tmpdir(), 'dk-'));
  await session(dir, 'User@E.com')
    .data('dev1')
    .catch(() => {});
  const first = d.signIns();
  for (let restart = 0; restart < 10; restart++)
    await session(dir, 'User@E.com')
      .data('dev1')
      .catch(() => {});
  assert.equal(d.signIns(), first, 'ten restarts sent no further password');
  // A corrected password is tried at once.
  await session(dir, 'User@E.com', 'new-password')
    .data('dev1')
    .catch(() => {});
  assert.ok(d.signIns() > first);
});

test('a thermostat that Daikin refuses with a fresh token costs one request per reading, and no sign-in each time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const d = daikin(t, (p) => (p.includes('/auth/') ? token() : { status: 403, body: { message: 'Forbidden' } }));
  await day(t, session(mkdtempSync(join(tmpdir(), 'dk-'))));
  const readings = d.calls.filter((c) => c.path.includes('/deviceData/')).length;
  const auth = d.calls.filter((c) => c.path.includes('/auth/')).length;
  assert.ok(readings <= 520, `${readings} readings`);
  assert.ok(auth <= 60, `${auth} sign-ins or renewals in a day`);
});

test('a token lifetime that is zero or no number is taken as an hour, not as "sign in before every request"', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  for (const life of [0, 'abc', -5, 120]) {
    const d = daikin(t, (p) =>
      p.includes('/auth/') ? token({ accessTokenExpiresIn: life }) : { status: 200, body: GOOD },
    );
    await day(t, session(mkdtempSync(join(tmpdir(), 'dk-'))));
    const auth = d.calls.filter((c) => c.path.includes('/auth/')).length;
    assert.ok(auth <= 30, `lifetime ${String(life)}: ${auth} sign-ins or renewals in a day`);
  }
});

test('the e-mail spelling that Daikin accepted is used for renewals and tried first', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const d = daikin(t, (p, _m, body) =>
    p.includes('/auth/')
      ? body.email === 'user@e.com'
        ? token()
        : { status: 401, body: { message: 'NotAuthorizedException' } }
      : { status: 200, body: GOOD },
  );
  await day(t, session(mkdtempSync(join(tmpdir(), 'dk-')), 'User@E.com'));
  const refused = d.calls.filter((c) => c.path.includes('/auth/') && c.body.email !== 'user@e.com').length;
  assert.equal(refused, 1, 'only the very first try used the spelling Daikin refuses');
});

test('a model or firmware in Daikin’s list that is not text does not reach the accessory', async (t) => {
  daikin(t, (p) =>
    p.includes('/auth/')
      ? token()
      : { status: 200, body: [{ id: 'dev1', name: 'Main', model: { a: 1 }, firmwareVersion: 7 }] },
  );
  const list = await session(mkdtempSync(join(tmpdir(), 'dk-'))).devices();
  assert.deepEqual(list, [{ id: 'dev1', name: 'Main', model: undefined, firmware: '7' }]);
});

// --- The rules after the second review of the sign-in: each of these was a new fault found in the first repair.

test('a renewal that gets no proper answer is not sent again at every reading', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let broken = false;
  const d = daikin(t, (p) =>
    p.includes('/auth/')
      ? broken
        ? { status: 500, body: '<html>error</html>' }
        : token()
      : { status: 200, body: GOOD },
  );
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  await s.data('dev1');
  broken = true; // from now on Daikin's sign-in service answers with an error page
  await day(t, s);
  const auth = d.calls.filter((c) => c.path.includes('/auth/')).length - 1;
  assert.ok(auth <= 80, `${auth} renewals and sign-ins in a day`);
});

test('a 403 page from a gateway is not a refused password: the login is kept and nothing is paused for hours', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let gateway = true;
  const d = daikin(t, (p) =>
    p.includes('/auth/')
      ? token()
      : gateway
        ? { status: 403, body: '<html><body>403 Forbidden</body></html>' }
        : { status: 200, body: GOOD },
  );
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  const err = (await s.data('dev1').catch((e: unknown) => e)) as { kind?: string; message: string };
  assert.equal(err.kind, 'transient');
  assert.doesNotMatch(err.message, /rejected|password/i);
  for (let i = 0; i < 20; i++) {
    await s.data('dev1').catch(() => {});
    t.mock.timers.tick(180_000);
  }
  assert.equal(d.signIns(), 1, 'the password was sent once, at the start');
  gateway = false;
  assert.deepEqual(await s.data('dev1'), GOOD, 'works again at the first reading after the gateway is fine');
});

test('"Sign in" on the settings screen that works ends a pause, also for the plugin after its restart', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let locked = true;
  const d = daikin(t, (p) =>
    p.includes('/auth/')
      ? locked
        ? { status: 429, body: { message: 'Too Many Requests' } }
        : token()
      : { status: 200, body: p.endsWith('/devices') ? [] : GOOD },
  );
  const dir = mkdtempSync(join(tmpdir(), 'dk-'));
  await session(dir)
    .data('dev1')
    .catch(() => {});
  await session(dir)
    .data('dev1')
    .catch(() => {});
  assert.equal(d.signIns(), 1, 'paused: the restart sent no password');
  locked = false;
  assert.equal((await probeLogin('a@b.c', 'x', dir)).ok, true);
  const before = d.signIns();
  assert.deepEqual(await session(dir).data('dev1'), GOOD, 'the restarted plugin reads at once');
  assert.equal(d.signIns(), before, 'with the token the settings screen saved, not with another sign-in');
});

test('a saved token that is still good is used as it is at the start', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const d = daikin(t, (p) => (p.includes('/auth/') ? token() : { status: 200, body: GOOD }));
  const dir = mkdtempSync(join(tmpdir(), 'dk-'));
  await session(dir).data('dev1');
  const auth = () => d.calls.filter((c) => c.path.includes('/auth/')).length;
  const first = auth();
  for (let restart = 0; restart < 5; restart++) await session(dir).data('dev1');
  assert.equal(auth(), first, 'five restarts: no renewal and no sign-in');
});

test('one thermostat that Daikin refuses does not keep the others from being read', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  daikin(t, (p) =>
    p.includes('/auth/')
      ? token()
      : p.endsWith('/bad')
        ? { status: 403, body: { message: 'Forbidden' } }
        : { status: 200, body: GOOD },
  );
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  let good = 0;
  for (let i = 0; i < 480; i++) {
    await s.data('bad').catch(() => {});
    await s.data('good').then(
      () => good++,
      () => {},
    );
    t.mock.timers.tick(180_000);
  }
  assert.equal(good, 480, 'every reading of the good thermostat worked');
});

test('after hours without internet the cloud is back within minutes of the connection', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let online = true;
  daikin(t, (p) => {
    if (!online) throw new TypeError('fetch failed');
    return p.includes('/auth/') ? token() : { status: 200, body: GOOD };
  });
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  await s.data('dev1');
  online = false;
  for (let i = 0; i < 60; i++) {
    await s.data('dev1').catch(() => {}); // three hours: the token runs out, no renewal gets through
    t.mock.timers.tick(180_000);
  }
  online = true;
  let tries = 0;
  for (; tries < 30; tries++) {
    if (
      await s.data('dev1').then(
        () => true,
        () => false,
      )
    )
      break;
    t.mock.timers.tick(60_000);
  }
  assert.ok(tries <= 5, `back after ${tries} minutes`);
});

test('two days without internet: the sign-in problem is one line in the log, not one per try', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let online = true;
  daikin(t, (p) => {
    if (!online) throw new TypeError('fetch failed');
    return p.includes('/auth/') ? token() : { status: 200, body: GOOD };
  });
  const warns: string[] = [];
  const s = new CloudSession({
    email: 'a@b.c',
    password: 'x',
    storageDir: mkdtempSync(join(tmpdir(), 'dk-')),
    log: { ...quiet, warn: (m: string) => void warns.push(m) },
  });
  await s.data('dev1');
  online = false;
  await day(t, s);
  await day(t, s);
  assert.ok(warns.length <= 3, `${warns.length} warnings:\n${warns.slice(0, 5).join('\n')}`);
});

test('a token that Daikin ends minutes after handing it out is renewed at once, not waited out for an hour', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let valid = 'A1';
  let n = 1;
  const d = daikin(t, (p) => {
    if (p.includes('/auth/')) return token({ accessToken: (valid = `A${++n}`) });
    return d.calls.at(-1)?.auth === `Bearer ${valid}`
      ? { status: 200, body: GOOD }
      : { status: 401, body: { message: 'Unauthorized' } };
  });
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  assert.deepEqual(await s.data('dev1'), GOOD);
  t.mock.timers.tick(120_000);
  valid = 'ended-by-the-server';
  // The reading is refused, the token renewed, and the same reading answered: nothing is lost.
  assert.deepEqual(await s.data('dev1'), GOOD);
});

// --- Found by the third review.

test('a refused thermostat while renewals fail does not send the password at every reading', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const d = daikin(t, (p) =>
    p.endsWith('/login')
      ? token()
      : p.endsWith('/token')
        ? { status: 503, body: 'unavailable' }
        : p.endsWith('/bad')
          ? { status: 403, body: { message: 'Forbidden' } }
          : { status: 200, body: GOOD },
  );
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  let good = 0;
  for (let i = 0; i < 480; i++) {
    await s.data('bad').catch(() => {});
    await s.data('good').then(
      () => good++,
      () => {},
    );
    t.mock.timers.tick(180_000);
  }
  assert.ok(d.signIns() <= 60, `${d.signIns()} password sign-ins in a day`);
  assert.ok(good >= 440, `the good thermostat was read ${good} times of 480`);
});

test('after hours without internet, a short "too many requests" does not cost hours', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let mode: 'ok' | 'offline' | 'busy' = 'ok';
  daikin(t, (p) => {
    if (mode === 'offline') throw new TypeError('fetch failed');
    if (mode === 'busy') return { status: 429, body: { message: 'Too Many Requests' } };
    return p.includes('/auth/') ? token() : { status: 200, body: GOOD };
  });
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  await s.data('dev1');
  const minutes = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await s.data('dev1').catch(() => {});
      t.mock.timers.tick(60_000);
    }
  };
  mode = 'offline';
  await minutes(180);
  mode = 'busy';
  await minutes(10);
  mode = 'ok';
  let waited = 0;
  for (; waited < 400; waited++) {
    if (
      await s.data('dev1').then(
        () => true,
        () => false,
      )
    )
      break;
    t.mock.timers.tick(60_000);
  }
  assert.ok(waited <= 35, `readings work again after ${waited} minutes`);
});

test('a refusal that passed is forgotten: a token ended later is renewed at once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let valid = 'A1';
  let n = 1;
  let hiccup = 0;
  const d = daikin(t, (p) => {
    if (p.includes('/auth/')) return token({ accessToken: (valid = `A${++n}`) });
    if (hiccup-- > 0) return { status: 401, body: { message: 'Unauthorized' } };
    return d.calls.at(-1)?.auth === `Bearer ${valid}`
      ? { status: 200, body: GOOD }
      : { status: 401, body: { message: 'Unauthorized' } };
  });
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  await s.data('dev1');
  t.mock.timers.tick(600_000);
  hiccup = 2; // refused with the old and with the renewed token, once
  await s.data('dev1').catch(() => {});
  t.mock.timers.tick(180_000);
  assert.deepEqual(await s.data('dev1'), GOOD, 'it works again');
  t.mock.timers.tick(20 * 60_000);
  valid = 'ended-by-the-server';
  assert.deepEqual(await s.data('dev1'), GOOD, 'renewed, not held back by the earlier refusal');
});

test('a saved token with a line break in it is not used, and never written to the log', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const d = daikin(t, (p) => (p.includes('/auth/') ? token() : { status: 200, body: GOOD }));
  const dir = mkdtempSync(join(tmpdir(), 'dk-'));
  await session(dir).data('dev1');
  const file = join(dir, readdirSync(dir)[0]);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { tokens: { access: string } };
  saved.tokens.access = 'SECRET-TOKEN\nsecond-line';
  writeFileSync(file, JSON.stringify(saved));
  const said: string[] = [];
  const note = (m: string) => void said.push(m);
  const s = new CloudSession({
    email: 'a@b.c',
    password: 'x',
    storageDir: dir,
    log: { info: note, warn: note, debug: note },
  });
  const r = await s.data('dev1').catch((e: Error) => e);
  assert.deepEqual(r, GOOD, 'signed in again instead');
  assert.ok(!said.join('\n').includes('SECRET-TOKEN'));
  assert.ok(d.signIns() >= 1);
});

// --- Found by the fourth review.

test('a password refused in one e-mail spelling counts as refused, whatever the other spelling runs into', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const d = daikin(t, (_p, _m, body) => {
    if (body.email === 'User@E.com') return { status: 401, body: { message: 'NotAuthorizedException' } };
    throw new TypeError('fetch failed'); // the lower-case try gets no answer
  });
  await day(t, session(mkdtempSync(join(tmpdir(), 'dk-')), 'User@E.com'));
  assert.ok(d.signIns() <= 20, `${d.signIns()} sign-ins with a refused password in a day`);
});

test('two refused requests at once do not leave a good token marked as run out', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let signIn = true;
  daikin(t, (p) => {
    if (p.includes('/auth/')) return signIn ? token({ accessTokenExpiresIn: 86_400 }) : { status: 503, body: 'x' };
    return p.endsWith('/good') ? { status: 200, body: GOOD } : { status: 403, body: { message: 'Forbidden' } };
  });
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  await s.data('good');
  signIn = false; // the sign-in addresses are down; the token itself is good for a day
  let good = 0;
  for (let i = 0; i < 60; i++) {
    await Promise.all([s.data('bad1').catch(() => {}), s.data('bad2').catch(() => {})]);
    await s.data('good').then(
      () => good++,
      () => {},
    );
    t.mock.timers.tick(180_000);
  }
  assert.equal(good, 60, 'the good thermostat was read every time');
});

test('token files of other accounts are removed, also behind one that was cut off; the current one stays', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dk-'));
  const file = (n: string) => join(dir, `daikin-one-hybrid-${n}.json`);
  const tokens = JSON.stringify({ host: 'legacy', tokens: { access: 'a', refresh: 'r', expiresAt: 1 } });
  writeFileSync(file('000000000000'), '');
  writeFileSync(file('ffffffffffff'), tokens);
  writeFileSync(join(dir, 'daikin-one-hybrid-devices.json'), '{}');
  const s = session(dir, 'a@b.c');
  const mine = (s as unknown as { cacheFile: string }).cacheFile;
  writeFileSync(mine, tokens);
  await removeOldTokenFiles(dir, 'a@b.c');
  assert.deepEqual(readdirSync(dir).sort(), ['daikin-one-hybrid-devices.json', mine.split('/').pop()].sort());
});

test('while the renewal and the password both wait, the list retry is told so, and lands when the wait ends', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let online = true;
  const d = daikin(t, (path) => (path.endsWith('/devices') ? { status: 200, body: [] } : token()));
  const answered = globalThis.fetch;
  globalThis.fetch = (async (...a: Parameters<typeof fetch>) => {
    if (!online) throw new TypeError('fetch failed');
    return answered(...a);
  }) as typeof fetch;
  const s = session(mkdtempSync(join(tmpdir(), 'dk-')));
  await s.devices(); // signed in: a token and a renewal token are saved
  t.mock.timers.tick(2 * 3600_000); // the token has run out
  online = false; // a power cut: no internet yet
  assert.equal(s.loginBlockedUntil, 0);
  await s.devices().catch(() => {}); // the list at the start
  await s.data('dev1').catch(() => {}); // the thermostat's first reading
  const before = d.calls.length;
  const until = s.loginBlockedUntil;
  assert.ok(until > Date.now(), 'a wait is reported');
  assert.ok(until - Date.now() <= 60_000, 'and it is the first, short one');
  // A try inside the wait sends nothing, so a retry planned there would be an empty one.
  await s.devices().catch(() => {});
  assert.equal(d.calls.length, before);
  online = true;
  t.mock.timers.tick(until - Date.now() + 1000);
  await s.devices();
  assert.ok(d.calls.length > before, 'the first try after the wait reaches Daikin');
});
