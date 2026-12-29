import assert from 'node:assert/strict';
import test from 'node:test';
import { engineeringMap } from '../src/map.js';
import { walkDistrict } from './walking.js';

test('road lab • seed 42 • 1,000 walkers • every step and 25-minute replay', t => {
  const { totals, windows } = walkDistrict(t, engineeringMap(), 90000,
    'v2-island-42-1000-c108044228434aaedc0f1c81dc2e408b5c93885f7e8bb9d011990d870916c1fb');
  assert.equal(totals.length, 21);
  const late = windows.slice(-5);
  for (const [i, crossing] of totals.entries()) {
    assert.ok(crossing.back && crossing.forward, `No two-way traffic at crossing ${i + 1}`);
    assert.ok(late.some(w => w.forward[i]) && late.some(w => w.back[i]), `Crossing ${i + 1} stalled`);
  }
});
