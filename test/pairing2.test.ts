// Which entry of Daikin's list a thermostat on the home network is paired with, the settings file with wrong kinds
// of values, and announcements on the network. Each case was first reproduced by an independent review of 0.4.5:
// a tile that showed and controlled another thermostat, and a wrong value that stopped the whole start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanConfig, pairWithCloud } from '../src/platform.js';
import { isHomeAddress, parseService } from '../src/local/discovery.js';

const U = { id: 'U', name: 'Upstairs' };
const D = { id: 'D', name: 'Downstairs' };

test('a thermostat is never paired with the entry of another saved thermostat', () => {
  // Daikin's list holds only Downstairs at this start; Upstairs is found on the network.
  assert.equal(
    pairWithCloud({ name: 'Upstairs' }, { savedId: 'U', listed: [D], taken: new Set(['D']), localNames: ['Upstairs'] }),
    undefined,
  );
  assert.equal(
    pairWithCloud({ name: 'Upstairs' }, { listed: [D], taken: new Set(['D']), localNames: ['Upstairs'] }),
    undefined,
  );
  assert.equal(
    pairWithCloud(
      { name: 'Upstairs' },
      { savedId: 'U', listed: [U, D], taken: new Set(['D']), localNames: ['Upstairs'] },
    ),
    U,
  );
});

test('two entries with the same name (two homes on one account) are not paired by guessing', () => {
  const other = { id: 'OTHER-HOME', name: 'Upstairs' };
  assert.equal(
    pairWithCloud({ name: 'Upstairs' }, { listed: [other, U], taken: new Set(), localNames: ['Upstairs'] }),
    undefined,
  );
  assert.equal(
    pairWithCloud({ name: 'Upstairs' }, { listed: [U, D], taken: new Set(), localNames: ['Upstairs', 'Upstairs'] }),
    undefined,
  );
});

test('the usual cases still pair: by name, and the only thermostat with the only entry', () => {
  assert.equal(
    pairWithCloud({ name: 'upstairs ' }, { listed: [U, D], taken: new Set(), localNames: ['Upstairs', 'Downstairs'] }),
    U,
  );
  assert.deepEqual(
    pairWithCloud(
      { name: 'Hallway' },
      { listed: [{ id: 'M', name: 'Main Room' }], taken: new Set(), localNames: ['Hallway'] },
    ),
    { id: 'M', name: 'Main Room' },
  );
  assert.equal(
    pairWithCloud({ name: 'Hallway' }, { listed: [U, D], taken: new Set(['D']), localNames: ['Hallway'] }),
    undefined,
  );
});

test('wrong kinds of values in a hand-edited settings file are dropped, not crashed on', () => {
  const c = cleanConfig({
    platform: 'DaikinOneHybrid',
    email: 123,
    password: { a: 1 },
    devices: {},
    ignore: 'Guest',
    localPollSeconds: '10s',
    features: 'yes',
  });
  assert.equal(c.email, undefined);
  assert.equal(c.password, undefined);
  assert.deepEqual(c.devices, []);
  assert.deepEqual(c.ignore, ['Guest']);
  assert.equal(c.localPollSeconds, undefined);
  assert.equal(c.features, undefined);
  const d = cleanConfig({
    devices: [null, 5, { host: ' 10.0.0.5 ', port: '8080' }, { port: 80 }],
    ignore: [5, null, 'A'],
    localPollSeconds: 2,
  });
  assert.deepEqual(d.devices, [{ host: '10.0.0.5', port: 8080, cloudName: undefined }]);
  assert.deepEqual(d.ignore, ['5', 'A']);
  assert.equal(d.localPollSeconds, 5);
  assert.deepEqual(cleanConfig(undefined).devices, []);
  // What the settings screen offers (up to 300 s) is kept; a port that is no port is left out, not bent into one.
  assert.equal(cleanConfig({ localPollSeconds: 300 }).localPollSeconds, 300);
  assert.equal(cleanConfig({ localPollSeconds: 900 }).localPollSeconds, 300);
  const said: string[] = [];
  const e = cleanConfig(
    {
      devices: [
        { host: 'a', port: 80.5 },
        { host: 'b', port: 70000 },
        { host: 'c', port: 0 },
      ],
      discovery: 'false',
      debug: 'maybe',
      features: { fan: 'false', oneClean: 'true', humidity: 7, filter: false },
    },
    (k) => said.push(k),
  );
  assert.deepEqual(
    e.devices?.map((d) => d.port),
    [undefined, undefined, undefined],
  );
  assert.equal(e.discovery, false);
  assert.equal(e.debug, undefined);
  assert.deepEqual(e.features, { fan: false, oneClean: true, filter: false });
  assert.deepEqual(said, ['port of a', 'port of b', 'port of c', 'debug', 'features.humidity']);
});

test('an announcement without its address record is taken from the address it was sent from', () => {
  const svc = { name: 'Main', host: 'daikinone-thermostat-abc.local', port: 80, txt: { brand: 'DK', api_ver: '1' } };
  assert.equal(parseService({ ...svc, addresses: [], referer: { address: '192.168.1.50' } })?.host, '192.168.1.50');
  assert.equal(parseService({ ...svc, addresses: [], referer: { address: '8.8.8.8' } }), undefined);
  assert.equal(parseService({ ...svc, addresses: ['fe80::1'] }), undefined);
});

test('an announcement is only taken with an address on a home network', () => {
  for (const a of ['192.168.1.50', '10.1.2.3', '172.16.0.9', '172.31.255.1', '169.254.3.4'])
    assert.equal(isHomeAddress(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '192.169.1.1', 'evil.example.com', '999.1.1.1', ''])
    assert.equal(isHomeAddress(a), false, a);
  const svc = (addresses: string[]) =>
    parseService({
      name: 'Main',
      host: 'daikinone-thermostat-abc.local',
      port: 80,
      addresses,
      txt: { brand: 'DK', api_ver: '1' },
    });
  assert.equal(svc(['192.168.1.50'])?.host, '192.168.1.50');
  assert.equal(svc(['8.8.8.8']), undefined);
  assert.equal(svc([]), undefined);
});
