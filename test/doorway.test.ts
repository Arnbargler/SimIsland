import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena } from '../src/arena.js';
import { Crowd } from '../src/crowd.js';
import { twoLotMap } from '../src/map.js';
import { pathRoad } from '../src/network.js';
import type { Waypoint } from '../src/navigation.js';
import { defaultScenario, HZ } from '../src/protocol.js';
import { Session } from '../src/session.js';
import { checkPairs } from './walking.js';

// Two reductions of doorway jams in the seed 42 replay. Each route is
// initially clear, but a sidestep can hide the next leg behind the jamb.
function doorwayPair(opposing: boolean) {
  const map = twoLotMap();
  if (opposing) map.roads[0] = pathRoad(1, { kind: 'line', start: { x: -80, z: -60 }, end: { x: 80, z: 60 } });
  map.lots[1].offset = map.lots[0].offset;
  const arena = generateArena({ ...defaultScenario, map, count: 2 });
  const { door } = arena.walks!.entrances[0];
  const at = (x: number, z: number) => opposing
    ? { x: door.x + .8 * x - .6 * z, z: door.z + .6 * x + .8 * z }
    : { x: door.x + x, z: door.z + z };
  arena.starts = opposing ? [at(-1.25, -1), at(-1, -.28)] : [at(1.04, -.08), at(.35, .1)];
  arena.goals = opposing ? [at(-.5, 30), at(-8, -4)] : [at(4, -5), at(10, -5)];
  arena.walks!.destinations.set([opposing ? 2 : 1, 1]);
  const routes: Waypoint[][] = arena.goals.map(goal => [goal]);
  if (opposing) routes[0].unshift({ ...at(-.5, 7), passRadius: .9 });
  for (const [i, path] of routes.entries()) {
    let p = arena.starts[i];
    for (const q of path) {
      assert.ok(clearSegment(arena, p.x, p.z, q.x, q.z));
      p = q;
    }
  }

  const run = new Session(arena, routes), c = run.crowd;
  const x = c.x.slice(), z = c.z.slice(), order = [0, 1], arrived = [false, false];
  while (run.tick < 40 * HZ && !arrived.every(Boolean)) {
    run.step();
    checkPairs(run, x, z, order, 2 * (arena.radius + 1.8 / HZ));
    for (let i = 0; i < 2; i++) {
      assert.ok(Math.hypot(c.x[i] - x[i], c.z[i] - z[i]) <= 1.8 / HZ + 1e-9);
      assert.ok(clearSegment(arena, x[i], z[i], c.x[i], c.z[i]));
      if (arrived[i] || !c.trips[i]) continue;
      assert.deepEqual({ x: c.x[i], z: c.z[i] }, arena.goals[i]);
      assert.ok(c.visits!.remaining[i]);
      arrived[i] = true;
    }
    x.set(c.x);
    z.set(c.z);
  }
  assert.deepEqual(arrived, [true, true], 'both walkers must reach their original goals');
}

test('two arrivals clear the same door without shuffling against the jamb', () => doorwayPair(false));
test('a departing walker and an arrival pass each other in a rotated doorway', () => doorwayPair(true));

test('a physically blocked entrance records a real delay until the visitors leave', () => {
  const arena = generateArena({ ...defaultScenario, map: twoLotMap(), count: 4 });
  const { door } = arena.walks!.entrances[0];
  const at = (x: number, z: number) => ({ x: door.x + x, z: door.z + z });
  // Three solid visitors span the opening. Extend just their normal visit
  // countdown, leaving steering and subsequent departures under simulation.
  arena.starts = [at(0, 2), at(-1, -.05), at(0, -.05), at(1, -.05)];
  arena.walks!.destinations.fill(1);
  const goal = at(0, -5);
  const c = new Crowd(arena, [[goal], ...arena.starts.slice(1).map(p => [p])]);
  c.visits!.remaining.fill(65 * HZ, 1);
  while (c.tick < 64 * HZ) c.step();
  assert.equal(c.completed, 0);
  assert.ok(c.z[0] > door.z);
  const jam = c.progress!.summary();
  assert.equal(jam.stalled, 1);
  assert.equal(jam.longestStallId, 1);
  assert.equal(jam.longestStallLocation, 'Lot 1');
  assert.ok(jam.longestStallTicks > 60 * HZ);

  while (!c.trips[0] && c.tick < 80 * HZ) c.step();
  assert.equal(c.trips[0], 1);
  assert.deepEqual({ x: c.x[0], z: c.z[0] }, goal);
  assert.equal(c.progress!.stallTicks[0], 0);
  assert.ok(c.progress!.summary().peakStallTicks >= jam.longestStallTicks);
});
