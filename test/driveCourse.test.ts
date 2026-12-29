import test from 'node:test';
import assert from 'node:assert/strict';
import { compileDriveCourse, coursePoints, sampleCourse } from '../src/driveCourse.js';
import { engineeringMap, starterMap, type IslandMap } from '../src/map.js';
import { compileNetwork, overlaps, pathRoad } from '../src/network.js';
import { biasLimit, vehicleBody, vehicles } from '../src/turns.js';

test('road lab loops close on the same tangent and clear the kerb between samples for every profile', () => {
  const map = engineeringMap(), network = compileNetwork(map.roads);
  for (const direction of [1, -1] as const) for (const [profile, vehicle] of vehicles.entries()) {
    const course = compileDriveCourse(map, profile, direction, 42, 1);
    const { length, stops, turns } = course;
    const samples = coursePoints(course.samples);
    assert.equal(turns.length, 4);
    assert.equal(stops.length, 6);
    assert.deepEqual(sampleCourse(course, length), sampleCourse(course, 0));
    assert.deepEqual(sampleCourse(course, -1), sampleCourse(course, length - 1));
    assert.deepEqual(samples.at(-1), { ...samples[0], distance: length });
    let rotation = 0;
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1], b = samples[i];
      const step = b.distance - a.distance;
      assert.ok(step > 0 && step <= .25001);
      assert.ok(a.clearance > .1);
      assert.ok(Math.abs(Math.atan(a.curvature * vehicle.wheelbase)) <= vehicle.lock * Math.PI / 180);
      rotation += step * a.curvature;
      const p = sampleCourse(course, a.distance + step / 2);
      const d = { x: Math.cos(p.heading), z: Math.sin(p.heading) };
      // Chord through the moving rear axle must line up with its heading.
      assert.ok(Math.abs((b.x - a.x) * d.z - (b.z - a.z) * d.x) < step * .0001);
      const body = vehicleBody(p, d, vehicle);
      // Independent polygon check between the compiler's endpoint poses.
      assert.ok(!network.sidewalks.some(tile => overlaps(body, tile)));
    }
    assert.ok(Math.abs(rotation - direction * 2 * Math.PI) < 1e-8);
    for (const station of stops) {
      const p = sampleCourse(course, station);
      const body = vehicleBody(p, { x: Math.cos(p.heading), z: Math.sin(p.heading) }, vehicle);
      assert.ok(!network.crossings.some(c => c.stripes.some(stripe => overlaps(body, stripe))));
      assert.ok(!turns.some(t => station >= t.start && station <= t.end));
    }
  }
});

test('transferred route samples retain precision and sequential previews wrap at the lap seam', () => {
  const original = compileDriveCourse(engineeringMap(), 4, -1, 42, 500);
  const distances = [0, .4, .8, original.samples.distance[123], original.length - .2, original.length + .2, -1, 2];
  const expected = distances.map(at => sampleCourse(original, at));
  const course = structuredClone(original, { transfer: [original.samples.distance.buffer] });
  assert.equal(original.samples.x.byteLength, 0);
  const cursor = { index: 0 };
  assert.deepEqual(distances.map(at => sampleCourse(course, at, cursor)), expected);
});

test('lane bias is repeatable per driver, eases away for turns and changes the physical path', () => {
  const map = engineeringMap();
  const a = compileDriveCourse(map, 0, 1, 42, 1);
  const b = compileDriveCourse(map, 0, 1, 42, 2);
  const copy = compileDriveCourse(map, 0, 1, 42, 1);
  assert.deepEqual(copy, a);
  for (const { start, end } of a.turns) {
    assert.equal(sampleCourse(a, start).offset, 0);
    assert.equal(sampleCourse(a, end).offset, 0);
  }
  const left = coursePoints(a.samples), right = coursePoints(b.samples);
  assert.ok(left.some(p => Math.abs(p.offset) > .1));
  assert.ok(left.every(p => Math.abs(p.offset) <= biasLimit(vehicles[0])));
  assert.ok(left.some((p, i) => Math.abs(p.offset - right[i].offset) > .1 &&
    Math.hypot(p.x - right[i].x, p.z - right[i].z) > .1));
});

test('rotated editor joins form a circuit in both directions without axis-aligned junctions', () => {
  const points = [{ x: -80, z: 0 }, { x: 0, z: -80 }, { x: 80, z: 0 }, { x: 0, z: 80 }];
  const roads = points.map((start, i) =>
    pathRoad(i + 1, { kind: 'line', start, end: points[(i + 1) % 4] }));
  for (const direction of [1, -1] as const) {
    const course = compileDriveCourse({ version: 1, roads, lots: [] }, 4, direction, 42, 1);
    assert.equal(course.turns.length, 4);
    assert.equal(course.stops.length, 4);
    assert.ok(course.samples.clearance.every(gap => gap > 0));
  }
});

test('open roads and turns that only fit a shorter body fail before any driving', () => {
  assert.throws(() => compileDriveCourse(starterMap(), 0, 1, 42, 1), /closed loop/);
  const points = [{ x: -50, z: -14 }, { x: 50, z: -14 }, { x: 50, z: 14 }, { x: -50, z: 14 }];
  const map: IslandMap = { version: 1, lots: [], roads: points.map((start, i) => {
    const end = points[(i + 1) % 4];
    return pathRoad(i + 1, i % 2 === 0 ? { kind: 'line', start, end }
      : { kind: 'curve', start, end, apex: { x: i === 1 ? 64 : -64, z: 0 } });
  }) };
  for (const direction of [1, -1] as const) {
    const bus = compileDriveCourse(map, 3, direction, 42, 1);
    assert.ok(bus.samples.clearance.every(gap => gap > 0));
  }
  assert.throws(() => compileDriveCourse(map, 4, 1, 42, 1), /stay in its lane/);
  assert.throws(() => compileDriveCourse(map, 4, -1, 42, 1), /sidewalk/);
});
