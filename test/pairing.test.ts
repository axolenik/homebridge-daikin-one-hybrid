import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeviceStore, STORE_FILE } from '../src/pairing.js';

test('store keeps fault memory across restarts, private file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dh-store-'));
  new DeviceStore(dir).saveFaultSeen('u1', 1797207232000);
  assert.equal(new DeviceStore(dir).faultSeen('u1'), 1797207232000);
  assert.equal(statSync(join(dir, STORE_FILE)).mode & 0o777, 0o600);
});

test('data from the removed "its own device" option is cleaned up, the rest kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dh-store-'));
  writeFileSync(
    join(dir, STORE_FILE),
    JSON.stringify({
      devices: { u1: { uuid: 'u1', name: 'Main Room', ctx: {} } },
      pairing: { u1: { name: 'Main Room', setupURI: 'X-HM://x', paired: true } },
      status: { u1: { name: 'Main Room', updatedAt: 1, local: true, cloud: true } },
      faultSeen: { u1: 5 },
    }),
  );
  new DeviceStore(dir).clearPairing();
  const d = DeviceStore.read(join(dir, STORE_FILE));
  assert.equal(d.pairing, undefined);
  assert.equal(d.devices, undefined);
  assert.equal(d.status.u1.name, 'Main Room');
  assert.equal(d.faultSeen?.u1, 5);
});

test('store tolerates a missing or broken file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dh-store-'));
  assert.equal(new DeviceStore(dir).faultSeen('u1'), undefined);
  writeFileSync(join(dir, STORE_FILE), '{broken');
  assert.deepEqual(DeviceStore.read(join(dir, STORE_FILE)).status, {});
});
