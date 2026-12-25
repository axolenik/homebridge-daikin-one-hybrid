import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConnLog, NO_CLOUD_ROW_MS } from '../src/core/connLog.js';
import { story } from '../src/core/history.js';

const M = 60_000;
const both = (at: number) => ({ localOk: true, cloudOk: true, extrasUpdatedAt: at });

test('ConnLog: one full row per cloud reading, both connections held', () => {
  const c = new ConnLog();
  assert.equal(c.next({ localOk: true, cloudOk: false }, 0), undefined); // before the cloud's first answer
  const p = c.next(both(1), 1)!;
  assert.deepEqual(p, { kind: 'full', lc: 1, cc: 1 });
  c.saved(p, both(1), 1);
  assert.equal(c.next(both(1), 10_000), undefined); // the same cloud reading again
  assert.deepEqual(c.next(both(3 * M), 3 * M), { kind: 'full', lc: 1, cc: 1 });
});

test('ConnLog: a cloud outage is saved with the local values, and the row after it is clean', () => {
  const c = new ConnLog();
  let p = c.next(both(1), 1)!;
  c.saved(p, both(1), 1);
  const down = { localOk: true, cloudOk: false, extrasUpdatedAt: 1 };
  assert.equal(c.next(down, M), undefined); // too soon after the last row
  p = c.next(down, 1 + NO_CLOUD_ROW_MS)!;
  assert.deepEqual(p, { kind: 'local', lc: 1, cc: 0 });
  c.saved(p, down, 1 + NO_CLOUD_ROW_MS);
  assert.equal(c.next(down, 5 * M), undefined);
  // The cloud answers again: that outage is already recorded, so this row says the cloud is fine.
  assert.deepEqual(c.next(both(6 * M), 6 * M), { kind: 'full', lc: 1, cc: 1 });
});

test('ConnLog: a short cloud drop between two rows counts for the next row', () => {
  const c = new ConnLog();
  const p = c.next(both(1), 1)!;
  c.saved(p, both(1), 1);
  assert.equal(c.next({ localOk: true, cloudOk: false, extrasUpdatedAt: 1 }, M), undefined);
  assert.deepEqual(c.next(both(2 * M), 2 * M), { kind: 'full', lc: 1, cc: 0 });
});

test('ConnLog: both lost gives a row that holds no values', () => {
  const c = new ConnLog();
  const p = c.next(both(1), 1)!;
  c.saved(p, both(1), 1);
  const none = { localOk: false, cloudOk: false, extrasUpdatedAt: 1 };
  assert.deepEqual(c.next(none, 4 * M), { kind: 'none', lc: 0, cc: 0 });
});

test('ConnLog: without a local connection set up, lc stays undefined', () => {
  const c = new ConnLog();
  assert.deepEqual(c.next({ localOk: false, cloudOk: true, extrasUpdatedAt: 5 }, 5), {
    kind: 'full',
    lc: undefined,
    cc: 1,
  });
});

test('story: cloud and local losses are separate stretches; a row without values is not counted as recorded', () => {
  const s = story([
    { t: 0, it: 22, run: 5, lc: 1, cc: 1 },
    { t: 3 * M, it: 22, run: 5, lc: 1, cc: 0 },
    { t: 6 * M, lc: 0, cc: 0 },
    { t: 9 * M, it: 22, run: 5, lc: 1, cc: 1 },
  ]);
  assert.deepEqual(
    s.flags.map((f) => [f[0] / M, f[1] / M, f[2]]),
    [
      [3, 9, 'cloud'],
      [6, 9, 'local'],
    ],
  );
  assert.equal(s.hours[0].min, 9); // 0-3, 3-6 and 9-12: the row at 6 only records the outage
});
