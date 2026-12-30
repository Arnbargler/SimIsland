import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { redirectJourney } from '../src/destinations.js';
import { sampleCourse } from '../src/driveCourse.js';
import { Fleet } from '../src/fleet.js';
import { deadEndMap, engineeringMap, fourWayMap, lotGeometry, twoLotMap, type IslandMap } from '../src/map.js';
import { streetPoint } from '../src/network.js';
import { HZ } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';
import { vehicles } from '../src/turns.js';

const scenario: Scenario = { version: 2, layout: 'island', travel: 'vehicles', count: 1, seed: 42,
  drive: { profile: 0, direction: 0, speed: 50, network: true, destinations: true, stops: false } };

function fleet(map: IslandMap, profile = 0) {
  return new Fleet(generateArena({ ...scenario, map, drive: { ...scenario.drive!, profile } }).fleet!);
}

test('each vehicle can reach a point behind it on a single road, stop and continue from rest', () => {
  for (const profile of vehicles.keys()) {
    const f = fleet(twoLotMap(), profile), d = f.drivers[0];
    const sign = Math.sign(d.pose.z);
    const dest = { x: d.pose.x - 18 * sign, z: 2 * sign };
    f.redirect(1, dest);
    const goal = f.goal(1);
    assert.ok(Math.abs(goal.x - dest.x) < .21 && Math.sign(goal.z) === sign);
    assert.deepEqual(d.plan.course.junctions!.map(m => m.turn), ['turnaround', 'turnaround']);
    assert.equal(d.plan.course.links![0].id, d.plan.course.links!.at(-1)!.id);
    assert.deepEqual(f.route(1).at(-1), goal);
    let maxX = -Infinity, minX = Infinity;
    for (let i = 0; i < 110 * HZ && !d.dwell; i++) {
      const { x, z, heading } = d.pose;
      f.step();
      minX = Math.min(minX, d.pose.x);
      maxX = Math.max(maxX, d.pose.x);
      assert.ok(Math.hypot(x - d.pose.x, z - d.pose.z) <= 14 / HZ);
      assert.ok(Math.cos(heading - d.pose.heading) > .999);
    }
    assert.ok(minX < -140 && maxX > 140);
    assert.equal(f.stats().junctions!.passed, 2);
    assert.equal(f.stats().destinations!.arrivals, 1);
    assert.equal(f.stats().safetyStops, 0);
    assert.ok(f.stats().minClearance > 0);
    assert.equal(d.dwell, 2 * HZ);
    assert.equal(d.speed, 0);
    assert.equal(f.status(1).remaining, 0);
    assert.equal(f.status(1).destination!.manual, true);
    for (let i = 0; i < 2 * HZ; i++) {
      f.step();
      assert.ok(Math.hypot(d.pose.x - goal.x, d.pose.z - goal.z) < 1e-8);
    }
    assert.equal(f.status(1).destination!.manual, false);
    assert.ok(f.status(1).remaining > 0);
    f.step();
    assert.ok(d.speed > 0);
  }
});

test('safe same-lane goals avoid a detour, even with the requested position on a crossing', () => {
  const f = fleet(twoLotMap()), d = f.drivers[0];
  f.redirect(1, { x: 0, z: d.pose.z });
  assert.equal(d.plan.course.links!.length, 1);
  assert.ok(Math.abs(f.goal(1).x) < 10);
  assert.ok(d.plan.crossings!.length);
  for (const c of d.plan.crossings!) {
    const at = d.plan.course.stops[0];
    assert.ok(at < c.entry - .99 || at > c.exit + .99);
  }
});

test('selecting a lot on a curved road uses its own frontage and side of travel', () => {
  const map = engineeringMap(), f = fleet(map, 4);
  for (const lot of map.lots) {
    const road = map.roads.find(r => r.id === lot.road)!;
    if (!road.bend || !lot.offset) continue;
    const { footprint } = lotGeometry(road, lot);
    f.redirect(1, { x: (footprint.minX + footprint.maxX) / 2, z: (footprint.minZ + footprint.maxZ) / 2 });
    assert.equal(f.status(1).destination?.label, 'Lot ' + lot.id);
    const point = streetPoint(road, lot.offset, lot.side * 2);
    const goal = f.goal(1);
    assert.ok(Math.hypot(goal.x - point.x, goal.z - point.z) < 1);
  }
  assert.equal(f.stats().destinations!.redirects, 4);
});

test('disconnected roads remain separate and failed redirects leave the original trip intact', () => {
  const map: IslandMap = { version: 1, roads: [-80, 80].map((z, i) =>
    ({ id: i + 1, axis: 'x', x: 0, z, length: 240, crossing: 0 })), lots: [] };
  const f = fleet(map), initial = f.drivers[0].plan;
  const before = f.goal(1);
  assert.throws(() => f.redirect(1, { x: 20, z: -f.z[0] }), /return route/);
  assert.throws(() => f.redirect(1, { x: 490, z: 490 }), /road lane/);
  assert.equal(f.drivers[0].plan, initial);
  assert.deepEqual(f.goal(1), before);
  assert.equal(f.stats().destinations!.redirects, 0);
  assert.ok(Math.sign(f.z[0]) === Math.sign(before.z));
});

test('a blocked road end cannot strand a driver or force a turn through the island boundary', () => {
  const map = deadEndMap();
  for (const road of map.roads) road.x += 180;
  const f = fleet(map);
  assert.equal(f.stats().destinations!.excludedEnds, 1);
  assert.throws(() => f.redirect(1, { x: 400, z: 2 }), /return route/);
  assert.throws(() => fleet({ ...map, roads: map.roads.slice(0, 1), lots: [] }), /return route|safe|clear/);
  for (const invalid of [{ direction: 1 as const }, { stops: true }, { network: false }]) {
    assert.throws(() => generateArena({ ...scenario, map, drive: { ...scenario.drive!, ...invalid } }), /both directions/);
  }
});

test('distance wins on an empty grid and a queue can change the route to the same goal', () => {
  const f = fleet(fourWayMap()), d = f.drivers[0];
  const point = { x: 80, z: -158 };
  const direct = redirectJourney(d.plan, d.pose.distance, 0, point, new Map());
  const links = direct.course.links!;
  assert.equal(links.length, 3);
  const queue = new Map([[links[1].id, 1500]]);
  const around = redirectJourney(d.plan, d.pose.distance, 0, point, queue);
  assert.ok(!around.course.links!.some(l => l.id === links[1].id));
  assert.ok(around.course.stops[0] > direct.course.stops[0]);
  assert.deepEqual(around.journey.target, direct.journey.target);
});

test('a redirect mid-turn preserves the committed path and replays through arrival and departure', () => {
  const run = new Session(generateArena({ ...scenario, map: deadEndMap() }));
  const f = run.actors;
  assert.ok(f instanceof Fleet);
  const d = f.drivers[0], turn = d.plan.course.junctions![0];
  while (run.tick < HZ * 50 && d.pose.distance < (turn.start + turn.end) / 2) run.step();
  assert.equal(f.status(1).junction?.state, 'committed');
  const before = d.pose, speed = d.speed;
  run.step({ command: { tick: run.tick + 1, seq: 1, entity: 1, point: { x: 68, z: 20 } } });
  assert.equal(f.status(1).destination?.label, 'Lot 13');
  assert.equal(f.status(1).junction?.state, 'committed');
  assert.equal(d.plan.course.junctions![0], turn);
  assert.deepEqual(sampleCourse(d.plan.course, before.distance), before);
  assert.ok(Math.abs(d.speed - speed) <= d.plan.deceleration / HZ + 1e-6);
  while (run.tick < HZ * 150 && f.status(1).destination!.manual) run.step();
  assert.equal(f.completed, 1);
  assert.equal(f.status(1).destination!.manual, false);
  const recording = JSON.parse(JSON.stringify(run.capture()));
  assert.equal(verifyIncident(recording).tick, run.tick);
});
