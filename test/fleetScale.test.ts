import assert from 'node:assert/strict';
import test from 'node:test';
import { TrafficGrid } from '../src/fleet.js';

test('traffic broad phase preserves every nearby ID and its tie order across cells and ticks', () => {
  const x = Float64Array.from({ length: 1000 }, (_, i) => (i * 97) % 1001 - 500);
  const z = Float64Array.from(x, (_, i) => (i * 281) % 1001 - 500);
  const grid = new TrafficGrid(x, z);
  const all = [...x.keys()];
  for (let tick = 0; tick < 2; tick++) {
    grid.update();
    for (const range of [25, 80, 100]) {
      for (let i = 0; i < x.length; i += 37) {
        const within = (j: number) => Math.hypot(x[i] - x[j], z[i] - z[j]) <= range;
        assert.deepEqual(grid.near(x[i], z[i], range).filter(within), all.filter(within));
      }
    }
    x.reverse();
  }
});
