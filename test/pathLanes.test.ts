import assert from 'node:assert/strict';
import test from 'node:test';
import { overlaps } from '../src/geometry.js';
import { compileNetwork, halfStreet, laneWidth, pathRoad, roadSections, streetPoint } from '../src/network.js';
import { quarterPath, type RoadPath } from '../src/roadPath.js';
import { bendConflicts, directedLanes, vehicleBody, vehicles } from '../src/turns.js';
import type { Point } from '../src/world.js';

function near(a: Point, b: Point) {
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-8, JSON.stringify({ actual: a, expected: b }));
}

test('angled roads keep the right lane and lateral bias facing either end', () => {
  const start = { x: 25, z: -12 }, end = { x: -35, z: -92 };
  const road = pathRoad(1, { kind: 'line', start, end });
  assert.deepEqual(bendConflicts(road), []);
  const net = compileNetwork([road]);
  for (const bias of [-.4, 0, .3]) {
    const lanes = directedLanes(net, bias);
    assert.equal(lanes.length, 2);
    for (const [i, lane] of lanes.entries()) {
      const sign = i ? -1 : 1;
      const shift = sign * (laneWidth / 2 + bias);
      const at = (p: Point) => ({ x: p.x + .8 * shift, z: p.z - .6 * shift });
      near(lane.points[0], at(i ? end : start));
      near(lane.points.at(-1)!, at(i ? start : end));
      near(lane.heading, { x: -.6 * sign, z: -.8 * sign });
      near(lane.endHeading, lane.heading);
    }
  }
});

test('a short soft bend still has two complete lanes with distinct start and end tangents', () => {
  const path = quarterPath({ x: 0, z: 0 }, { x: 20, z: 20 }, false);
  const road = pathRoad(1, path);
  const [inside, outside] = directedLanes(compileNetwork([road]));
  near(inside.heading, { x: 1, z: 0 });
  near(inside.endHeading, { x: 0, z: 1 });
  near(outside.heading, { x: 0, z: -1 });
  near(outside.endHeading, { x: -1, z: 0 });
  for (const [lane, radius] of [[inside, 18], [outside, 22]] as const) {
    assert.ok(lane.points.length > 2);
    for (const p of lane.points) assert.ok(Math.abs(Math.hypot(p.x, p.z - 20) - radius) < 1e-8);
  }
  near(inside.points[0], { x: 0, z: 2 });
  near(inside.points.at(-1)!, { x: 18, z: 20 });
  near(outside.points[0], { x: 22, z: 20 });
  near(outside.points.at(-1)!, { x: 0, z: -2 });
});

// Independently compare the radial envelope with full, oriented vehicle
// footprints at 10 cm steps, including the polygonal kerb near the limit.
function sampledConflicts(path: RoadPath) {
  const road = pathRoad(1, path), steps = Math.ceil(road.length * 10);
  const issues = new Set<string>();
  for (const sign of [-1, 1]) {
    const tiles = [...roadSections(road, 0, -sign * laneWidth),
      ...roadSections(road, sign * laneWidth, sign * halfStreet)];
    for (let i = 0; i <= steps; i++) {
      const u = road.length * (i / steps - .5);
      const a = streetPoint(road, u, 0), b = streetPoint(road, u, sign);
      const p = streetPoint(road, u, sign * laneWidth / 2);
      for (const v of vehicles) {
        const body = vehicleBody(p, { x: b.z - a.z, z: a.x - b.x }, v);
        if (tiles.some(tile => overlaps(tile, body))) issues.add(v.name);
      }
    }
  }
  return vehicles.filter(v => issues.has(v.name)).map(v => v.name);
}

test('curve warnings agree with sampled clearance in either direction, including the chord inset', () => {
  for (const flip of [false, true]) {
    for (const radius of [14, 27, 28, 60]) {
      const path = quarterPath({ x: 0, z: 0 }, { x: radius, z: radius }, flip);
      const issues = bendConflicts(pathRoad(1, path));
      assert.deepEqual(issues, radius < 28 ? ['Fire engine'] : []);
      assert.deepEqual(issues, sampledConflicts(path));
    }
    const through: RoadPath = { kind: 'curve', start: { x: -30, z: 0 }, end: { x: 30, z: 0 },
      apex: { x: 18, z: flip ? 24 : -24 } };
    assert.deepEqual(bendConflicts(pathRoad(1, through)), sampledConflicts(through));
  }
});

test('lane ends meet without trimming at a path continuation and an angled T', () => {
  const run = pathRoad(1, { kind: 'line', start: { x: -100, z: 0 }, end: { x: 0, z: 0 } });
  const bend = pathRoad(2, quarterPath({ x: 0, z: 0 }, { x: 40, z: 40 }, false));
  const branch = pathRoad(3, { kind: 'line', start: { x: -100, z: 80 }, end: { x: -50, z: 0 } });
  const net = compileNetwork([run, bend, branch]);
  assert.equal(net.junctions.length, 0);
  const join = net.pathJoins.find(j => j.kind === 'continuation')!;
  const tee = net.pathJoins.find(j => j.kind === 'T')!;
  assert.ok(join && tee);
  const lanes = directedLanes(net);
  assert.equal(lanes.length, 8);
  for (const lane of lanes.filter(l => l.to === join.id)) {
    const next = lanes.find(l => l.from === join.id && l.to !== lane.from)!;
    near(lane.points.at(-1)!, next.points[0]);
    near(lane.endHeading, next.heading);
  }
  const entering = lanes.filter(l => l.to === tee.id);
  assert.equal(entering.length, 3);
  for (const lane of entering) {
    const end = lane.points.at(-1)!;
    near(end, { x: tee.x - laneWidth / 2 * lane.endHeading.z, z: tee.z + laneWidth / 2 * lane.endHeading.x });
  }
});
