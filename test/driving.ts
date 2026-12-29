import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena } from '../src/arena.js';
import { Fleet } from '../src/fleet.js';
import { footprint } from '../src/drive.js';
import { overlaps } from '../src/geometry.js';
import { engineeringMap, networkMap } from '../src/map.js';
import { HZ } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';
import { vehicles } from '../src/turns.js';

const settings = { version: 2, layout: 'island', travel: 'vehicles', seed: 42 } as const;

test('measure service stops from three cruise speeds on the same straight', t => {
  for (const speed of [20, 40, 60]) {
    const world = generateArena({ ...settings, count: 1, drive: { direction: 1, profile: 0, speed, stops: true } });
    const plan = world.fleet![0];
    // Use the uninterrupted top road, through the middle junction.
    const f = new Fleet([{ ...plan, start: plan.course.stops[0], destination: 1 }]);
    const goal = f.goal(1);
    let distance = 0, braking = false, previous = 0;
    for (let i = 0; i < HZ * 40 && !f.completed; i++) {
      const x = f.x[0], z = f.z[0];
      f.step();
      if (f.braking[0]) {
        if (!braking) assert.ok(Math.abs(previous * 3.6 - speed) < 1e-6);
        braking = true;
      }
      if (braking) distance += Math.hypot(f.x[0] - x, f.z[0] - z);
      previous = f.drivers[0].speed;
    }
    const v = f.status(1);
    assert.equal(f.completed, 1);
    assert.equal(v.speed, 0);
    assert.equal(v.remaining, 0);
    assert.deepEqual({ x: f.x[0], z: f.z[0] }, goal);
    assert.ok(v.lastStop && Math.abs(v.lastStop.speed - speed) < 1e-6);
    const expected = (speed / 3.6) ** 2 / (2 * plan.deceleration);
    // The first braking tick may use less than full service braking.
    // Its measurement begins at the previous pose, up to one tick early.
    assert.ok(distance >= expected - .001 && distance < expected + speed / (3.6 * HZ));
    assert.ok(Math.abs(v.lastStop.distance - distance) < .001);
    for (let i = 0; i < 2 * HZ; i++) {
      f.step();
      assert.equal(f.completed, 1);
      assert.equal(f.waitTicks[0], 0);
      assert.deepEqual({ x: f.x[0], z: f.z[0] }, goal);
    }
    assert.notDeepEqual(f.goal(1), goal);
    f.step();
    assert.ok(f.status(1).speed > 0);
    t.diagnostic(`${speed} km/h → ${distance.toFixed(3)} m, predicted ${expected.toFixed(3)} m`);
  }
});

for (const [name, map, count, profile] of [
  ['Road lab, every profile in both directions', engineeringMap(), 10, -1],
  ['Road network, opposing fire engines', networkMap(), 12, 4],
] as const) {
  test(name + ' • fixed-step motion, swept bodies and replay', t => {
    const world = generateArena({ ...settings, count, map, drive: { profile, direction: 0, speed: 60 } });
    const run = new Session(world), f = run.actors;
    assert.ok(f instanceof Fleet);
    const turned = new Set<number>();
    const previous = new Float64Array(count);
    let peak = 0;
    for (let tick = 0; tick < HZ * 200; tick++) {
      run.step();
      const bodies = f.drivers.map((d, i) => {
        const { plan, pose, speed } = d;
        const model = vehicles[plan.profile];
        assert.ok(speed >= 0 && speed <= plan.cruise);
        const acceleration = (speed - previous[i]) * HZ;
        assert.ok(acceleration <= plan.acceleration + 1e-6 && acceleration >= -plan.deceleration - 1e-6);
        previous[i] = speed;
        assert.ok(Math.abs(pose.curvature) * speed ** 2 <= plan.lateral + .01);
        const steering = f.status(i + 1).steering;
        assert.ok(Math.abs(steering) <= model.lock);
        if (steering * plan.direction > 8) turned.add(i);
        assert.ok(pose.clearance > 0);
        assert.equal(!!f.waitTicks[i], !!f.blockedBy[i]);
        if (d.dwell) assert.equal(speed, 0);
        peak = Math.max(peak, f.waitTicks[i]);
        return footprint(pose, plan.profile);
      });
      for (let i = 0; i < bodies.length; i++) {
        for (let j = 0; j < i; j++) assert.ok(!overlaps(bodies[i], bodies[j]));
      }
    }
    const stats = f.stats();
    assert.equal(stats.safetyStops, 0);
    assert.equal(stats.sweptChecks, run.tick * count);
    assert.equal(turned.size, count);
    assert.ok(f.trips.every(n => n >= 6));
    if (profile === 4) assert.ok(peak > 0, 'expected a real wait for a conflicting turn');
    const recording = JSON.parse(JSON.stringify(run.capture()));
    const match = verifyIncident(recording);
    assert.equal(match.digest, run.checkpoint().digest);
    t.diagnostic(`${match.completed} waypoints, ${stats.minClearance.toFixed(3)} m minimum clearance, ` +
      `${stats.sweptChecks} body sweeps, peak wait ${(peak / HZ).toFixed(2)} s, ${match.checkpoints} checkpoints matched`);
  });
}
