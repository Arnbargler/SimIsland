import assert from 'node:assert/strict';
import test from 'node:test';
import { networkMap } from '../src/map.js';
import { walkDistrict } from './walking.js';

test('seed 42 • six junctions • 21 crossings • 90000 ticks', t => {
  const { totals, windows } = walkDistrict(t, networkMap(), 90000,
    'v2-island-42-1000-207571ed3977b432a219fdf794b7a1d2cea58eb997fa00b58790eae820efe101');
  assert.equal(totals.length, 21);
  for (const [i, crossing] of totals.entries()) {
    assert.ok(crossing.back && crossing.forward, `No two-way traffic at crossing ${i + 1}`);
    const late = windows.slice(-5);
    assert.ok(late.some(w => w.forward[i]) && late.some(w => w.back[i]), `Crossing ${i + 1} stalled`);
  }
});
