import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, speed } from '../src/arena.js';
import { Crowd } from '../src/crowd.js';
import { crossingWidth, starterMap } from '../src/map.js';
import { HZ } from '../src/protocol.js';

// At the edge of the crossing, a walker aims diagonally toward the opposite
// sidewalk. A neighbour alongside pushes its preferred step into the kerb.
// The route-relative headings miss the narrow gap parallel to the kerb.
function firstStep(axis: 'x' | 'z', boxedIn: boolean) {
  const map = starterMap();
  map.roads[0].axis = axis;
  const arena = generateArena({ version: 2, layout: 'island', seed: 42, count: boxedIn ? 4 : 2, map });
  const point = (x: number, z: number) => axis === 'x' ? { x, z } : { x: -z, z: x };
  const edge = crossingWidth / 2 - arena.radius;
  const gap = 2 * arena.radius + .00001;
  arena.starts = [point(edge, 0), point(edge - gap, 0)];
  if (boxedIn) arena.starts.push(point(edge, -gap), point(edge, gap));
  const routes = arena.starts.map((_, i) => [point(i === 1 ? 3 : 4, -6.5)]);
  const crowd = new Crowd(arena, routes);
  // #1 proposes first, while its neighbours still occupy their starts.
  crowd.step();
  const start = arena.starts[0], x = crowd.x[0], z = crowd.z[0];
  assert.ok(clearSegment(arena, start.x, start.z, x, z));
  assert.ok(Math.hypot(x - start.x, z - start.z) <= speed(42, 1) / HZ);
  assert.deepEqual(crowd.route(1), routes[0]);
  assert.equal(crowd.completed, 0);
  return { x, z, start };
}

for (const axis of ['x', 'z'] as const) {
  const street = axis === 'x' ? 'east–west' : 'north–south';
  test(`a safe slide along a kerb preserves the intended trip on the ${street} street`, () => {
    const { x, z, start } = firstStep(axis, false);
    if (axis === 'x') {
      assert.equal(x, start.x);
      assert.ok(z < start.z);
    } else {
      assert.equal(z, start.z);
      assert.ok(x > start.x);
    }
  });

  test(`neighbours can block both slides along the ${street} street`, () => {
    const { x, z, start } = firstStep(axis, true);
    assert.equal(Math.hypot(x - start.x, z - start.z), 0);
  });
}
