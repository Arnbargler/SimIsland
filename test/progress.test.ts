import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena } from '../src/arena.js';
import { Crowd } from '../src/crowd.js';
import { twoLotMap } from '../src/map.js';
import { inspect, Monitor } from '../src/monitor.js';
import { defaultScenario, HZ, STALL_TICKS } from '../src/protocol.js';

const island = () => generateArena({ ...defaultScenario, count: 1, map: twoLotMap() });

test('a doorway shuffle survives route repairs and clears only with physical forward progress', () => {
  const world = island();
  const { x, z } = world.starts[0] = world.walks!.entrances[0].door;
  const crowd = new Crowd(world, [[{ x, z: z - 5 }]]);
  const progress = crowd.progress!, route = crowd.route(1);
  // Feed accepted positions to the observer. The local guide alternates
  // every tick while the instantaneous wait remains zero.
  function observe(a: number, b: number) {
    crowd.x[0] = x + a; crowd.z[0] = z - b;
    crowd.tick++;
    if (route.length === 1) route.unshift({ x, z, detour: true, passRadius: .2 });
    else route.shift();
    progress.step(crowd);
  }
  for (let k = 1; k < STALL_TICKS; k++) observe(k % 2 ? .006 : 0, 0);
  assert.equal(progress.summary().stalled, 0);
  observe(0, 0);
  assert.equal(progress.summary().longestStallTicks, STALL_TICKS);
  observe(.75, 0); // a sidestep alone is not forward progress
  const snapshot = progress.locations().find(row => row.label === 'Lot 1')!;
  const report = inspect(crowd, 1);
  assert.equal(report.selected.stallTicks, STALL_TICKS + 1);
  assert.equal(report.longestStalls![0].entity, 1);
  assert.deepEqual(report.longestWaits, []);
  observe(0, .49);
  assert.equal(progress.summary().longestStallLocation, 'Lot 1');
  observe(0, .5);
  assert.equal(progress.summary().stalled, 0);
  assert.equal(progress.summary().peakStallTicks, STALL_TICKS + 2);
  assert.equal(snapshot.peakStallTicks, STALL_TICKS + 1);
  assert.equal(snapshot.stalls, 1);
  // Repeating that same trip out and back cannot keep resetting the clock.
  for (let k = 1; k <= STALL_TICKS; k++) observe(0, k % 2 ? -.5 : .5);
  assert.equal(progress.summary().longestStallId, 1);
  assert.equal(progress.locations().find(row => row.label === 'Lot 1')!.stalls, 2);
});

test('an unimpeded round trip records real arrivals, departures and crossings without counting visits as stalls', () => {
  const crowd = new Crowd(island());
  while (crowd.completed < 2 && crowd.tick < HZ * 300) crowd.step();
  assert.equal(crowd.completed, 2);
  const progress = crowd.progress!, places = progress.locations();
  assert.equal(progress.summary().peakStallTicks, 0);
  assert.equal(places.reduce((n, p) => n + (p.arrivals ?? 0), 0), 2);
  assert.equal(places.reduce((n, p) => n + (p.departures ?? 0), 0), 1);
  const stripe = places.find(row => row.label === 'Crosswalk 1')!;
  assert.ok(stripe.crossings! > 0);
  assert.equal(stripe.crossings, crowd.visits!.crossings);
  const stats = new Monitor(0, 0).read(crowd, true, 1, 0, true);
  assert.deepEqual(stats.latest.pedestrians!.progress, progress.summary());
  assert.deepEqual(progress.locations(), places);
});

test('junction entries count on approach and unmarked crossings retain their classification', () => {
  const world = island();
  world.walks!.junctions = [{ x: 70, z: 0 }];
  world.starts[0] = { x: 40, z: 5 };
  const crowd = new Crowd(world, [[{ x: 110, z: 5 }]]);
  const progress = crowd.progress!;
  for (let step = 0; step < HZ * 30; step++) {
    crowd.x[0] += 1 / HZ;
    crowd.tick++;
    progress.step(crowd);
  }
  progress.crossed({ x: 70, z: 0, nx: 0, nz: 1, marked: false });
  const junction = progress.locations().find(row => row.label === 'Junction 1')!;
  assert.equal(junction.junctionEntries, 1);
  assert.equal(junction.unmarkedCrossings, 1);
  assert.equal(junction.crossings, undefined);
});

test('a delay inside a pad belongs to that lot even far from the door', () => {
  const arena = island();
  const { door } = arena.walks!.entrances[0];
  arena.starts[0] = { x: door.x, z: door.z - 8 };
  const c = new Crowd(arena, [[{ x: door.x, z: door.z - 10 }]]);
  for (let i = 0; i < STALL_TICKS; i++) {
    c.tick++;
    c.progress!.step(c);
  }
  assert.equal(c.progress!.summary().longestStallLocation, 'Lot 1');
  assert.equal(c.progress!.locations()[0].arrivals, 0);
});
