import assert from 'node:assert/strict';
import test from 'node:test';
import { crossingTestMap } from '../src/map.js';
import { walkDistrict } from './walking.js';

// Recreate the edited LAN district from placements alone. Stage 2.0 made
// 1,000 first arrivals before the second crossing stopped clearing. A
// wall-only experiment still jammed after 17 minutes, so run to the end.
test('seed 42 • two streets • 23 lots • 89891 ticks', t => {
  const { windows } = walkDistrict(t, crossingTestMap(), 89891,
    'v2-island-42-1000-e6023d44aae5b00d8daefbb911d0903acf9c4ed19ab0a01684cdfd21b4910caf');
  for (const [i, w] of windows.entries()) {
    assert.ok(w.back[1] >= 10 && w.forward[1] >= 10, `Second crossing stalled in window ${i + 1}`);
  }
});
