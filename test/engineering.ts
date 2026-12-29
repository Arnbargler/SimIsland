import assert from 'node:assert/strict';
import test from 'node:test';
import { engineeringMap } from '../src/map.js';
import { walkDistrict } from './walking.js';

test('road lab • seed 42 • 1,000 walkers • every step and five-minute replay', t => {
  const { totals } = walkDistrict(t, engineeringMap(), 18000,
    'v2-island-42-1000-db897544eb6766524487156ae1e2515bf8d846b2e1e0d865b38d78780436b05b');
  assert.equal(totals.length, 21);
  for (const [i, crossing] of totals.entries()) {
    assert.ok(crossing.back && crossing.forward, `No two-way traffic at crossing ${i + 1}`);
  }
});
