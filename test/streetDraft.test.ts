import assert from 'node:assert/strict';
import test from 'node:test';
import { lotGeometry, validateMap, type IslandMap, type Road } from '../src/map.js';
import { compileNetwork, minimumArm, minimumJunctionSpacing, streetPoint } from '../src/network.js';
import { curveBend, snapRadius, streetPlacement, streetSpan, streetTarget } from '../src/streetDraft.js';
import type { Point } from '../src/world.js';

function road(id: number, axis: Road['axis'], x: number, z: number, length = 200, bend = 0): Road {
  return { id, axis, x, z, length, crossing: 0, ...(bend ? { bend } : {}) };
}
function draft(...roads: Road[]): IslandMap { return { version: 1, roads, lots: [] }; }
const radius = snapRadius(1);
function draw(map: IslandMap, a: Point, b: Point, bend?: number, snap = radius) {
  const net = compileNetwork(map.roads);
  const span = streetSpan(net, streetTarget(net, a, snap), b, snap);
  const change = streetPlacement(map, span, bend);
  assert.equal(change.warning, undefined);
  return validateMap(change.map);
}

test('a near miss snaps to a T on either axis, with independent fine placement', () => {
  assert.ok(snapRadius(.25) > snapRadius(10));
  for (const axis of ['x', 'z'] as const) for (const sign of [1, -1]) {
    const base = road(1, axis, 0, 0), map = draft(base);
    const a = streetPoint(base, 0, 140 * sign);
    for (const error of [-16, -9, 9, 16]) {
      const b = streetPoint(base, 0, error);
      for (const connected of [draw(map, a, b), draw(map, b, a)]) {
        const net = compileNetwork(connected.roads);
        assert.deepEqual(net.junctions.map(j => [j.kind, j.x, j.z]), [['T', 0, 0]]);
        assert.equal(net.stopLines.length, 3);
      }
      assert.throws(() => draw(map, a, b, undefined, 0));
    }
    const through = draw(map, a, streetPoint(base, 0, -sign * 26));
    assert.equal(compileNetwork(through.roads).junctions[0].kind, 'four-way');
    assert.equal(through.roads[1].length, 140 + minimumArm);
  }
});

test('tips win near corners, then the first legal T or the next legal junction spacing', () => {
  const base = road(1, 'x', 0, 0, 400);
  const net = compileNetwork([base, road(2, 'z', 0, 0)]);
  const snap = (x: number) => streetTarget(net, { x, z: 10 }, radius);
  assert.deepEqual(snap(188).point, { x: 200, z: 0 });
  assert.ok(snap(188).end);
  assert.equal(snap(177).point.x, 200 - minimumArm);
  assert.equal(snap(-48).point.x, -minimumJunctionSpacing);
  assert.equal(snap(78).point.x, 78);
  assert.equal(snap(250).road, undefined);
  const corner = draw(draft(base), { x: 205, z: 150 }, { x: 202, z: -16 });
  assert.equal(compileNetwork(corner.roads).junctions[0].kind, 'corner');
});

test('straight extensions in either order preserve world-space entrances, driveways and crossings', () => {
  for (const axis of ['x', 'z'] as const) for (const sign of [1, -1]) {
    const first = road(1, axis, 0, 0), other = road(2, axis === 'x' ? 'z' : 'x', 0, 0);
    other[axis] = sign * 203;
    const map = draft(first, other);
    map.lots.push({ id: 1, road: 1, side: 1, offset: -46.5, width: 30, depth: 25, driveway: true });
    const old = structuredClone(map);
    const start = streetPoint(first, 105 * sign, 10);
    const end = streetPoint(first, 193 * sign, -6);
    const result = draw(map, start, end);
    assert.deepEqual(draw(map, end, start), result);
    assert.equal(result.roads.length, 2);
    assert.equal(result.roads[0].length, 303);
    assert.equal(result.roads[0][axis], sign * 51.5);
    assert.equal(result.roads[0].crossing, -sign * 51.5);
    assert.deepEqual(lotGeometry(result.roads[0], result.lots[0]), lotGeometry(first, map.lots[0]));
    assert.deepEqual(map, old);
    assert.deepEqual(validateMap(JSON.parse(JSON.stringify(result))), result);
  }
});

test('closing a block aligns two nearby tips by extending only the shorter straight', () => {
  const map = draft(road(1, 'z', -100, -5, 190), road(2, 'z', 100, 0));
  map.lots.push({ id: 1, road: 1, side: -1, offset: -52, width: 16, depth: 20 });
  for (const bend of [undefined, -18]) {
    const a = { x: -96, z: 94 }, b = { x: 94, z: 96 };
    const result = draw(map, a, b, bend);
    assert.deepEqual(draw(map, b, a, bend), result);
    assert.equal(result.roads[0].length, 200);
    assert.equal(result.roads[0].crossing, -5);
    assert.deepEqual(result.roads[1], map.roads[1]);
    assert.deepEqual(result.roads[2], { ...road(3, 'x', 0, 100, 200, bend), crossings: [] });
    assert.deepEqual(lotGeometry(result.roads[0], result.lots[0]), lotGeometry(map.roads[0], map.lots[0]));
    assert.deepEqual(compileNetwork(result.roads).junctions.map(j => j.kind), ['corner', 'corner']);
  }
  assert.equal(map.roads[0].length, 190);
});

test('a corner upgrades to a T and a four-way by extending the selected axis', () => {
  const block = draft(road(1, 'x', -100, 0), road(2, 'z', 0, -100));
  const tee = draw(block, { x: 1, z: 1 }, { x: 1, z: 130 });
  assert.equal(tee.roads.length, 2);
  assert.equal(compileNetwork(tee.roads).junctions[0].kind, 'T');
  const four = draw(tee, { x: 168, z: -6 }, { x: -12, z: 1 });
  assert.equal(four.roads.length, 2);
  assert.equal(compileNetwork(four.roads).junctions[0].kind, 'four-way');
});

test('straight bridges retain each authored crossing and link both pieces', () => {
  const map = draft(road(1, 'x', -160, 0), road(2, 'x', 160, 0));
  for (const direction of [-1, 1]) {
    const edited = draw(map, { x: direction * 50, z: 10 }, { x: -direction * 58, z: -4 });
    const net = compileNetwork(edited.roads);
    assert.equal(edited.roads.length, 2);
    assert.equal(net.continuations.length, 1);
    assert.deepEqual(net.crossings.map(c => edited.roads[c.road - 1].x + c.offset), [-160, 160]);
    assert.equal(streetTarget(net, net.continuations[0], radius).road, undefined);
  }
});

test('a curved tool never silently creates a straight road, shifts a bend or joins its interior', () => {
  const empty = draft(), net = compileNetwork([]);
  const a = { x: -100, z: 0 }, b = { x: 100, z: 0 };
  for (const [start, finish] of [[a, b], [b, a]]) {
    const span = streetSpan(net, { point: start }, finish, radius);
    assert.equal(curveBend(span, { x: 7, z: -21 }), -21);
    assert.equal(curveBend(span, { x: 100, z: 100 }), span.limit);
    for (const bend of [0, NaN, 1.5, span.limit + 1]) assert.ok(streetPlacement(empty, span, bend).warning);
  }
  assert.throws(() => draw(empty, a, { x: -12, z: 0 }, 4), /89 m/);
  const arc = draw(empty, a, b, -21);
  const tip = { x: 112, z: 9 };
  const tail = draw(arc, tip, { x: 300, z: 8 }, 18);
  assert.deepEqual(tail.roads[0], arc.roads[0]);
  assert.equal(compileNetwork(tail.roads).continuations.length, 1);
  const end = draw(tail, { x: 312, z: 0 }, { x: 420, z: 0 });
  assert.equal(compileNetwork(end.roads).continuations.length, 2);
  const mid = { x: 0, z: -21 };
  assert.equal(streetTarget(compileNetwork(arc.roads), mid, radius).road, undefined);
  assert.throws(() => draw(arc, mid, { x: 0, z: 160 }), /curved road/);
});

test('offset curved ends and obstructed lots remain invalid even with snapping enabled', () => {
  const curves = draft(road(1, 'z', -100, 0, 200, -18), road(2, 'z', 100, 12, 200, 18));
  assert.throws(() => draw(curves, { x: -100, z: 100 }, { x: 100, z: 112 }), /offset/);
  const map = draft(road(1, 'x', 0, 0));
  map.lots.push({ id: 1, side: 1, road: 1, width: 24, depth: 20, offset: 0 });
  assert.throws(() => draw(map, { x: 0, z: 12 }, { x: 0, z: 180 }), /overlap/);
});
