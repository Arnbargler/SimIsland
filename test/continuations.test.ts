import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, plan } from '../src/arena.js';
import { validateMap } from '../src/map.js';
import { compileNetwork, laneWidth, sidewalkWidth, type Road } from '../src/network.js';
import { Session, verifyIncident } from '../src/session.js';
import { directedLanes } from '../src/turns.js';

function segment(id: number, axis: Road['axis'], centre: number, bend = 0): Road {
  return { id, x: 0, z: 0, axis, [axis]: centre, length: 200, crossing: 0, ...(bend ? { bend } : {}) };
}

function district(...roads: Road[]) {
  return validateMap({ version: 1, lots: [], roads });
}

test('straight and curved ends share a lane node in both directions, with no new junction or signals', () => {
  for (const axis of ['x', 'z'] as const) for (const left of [0, 20]) for (const right of [0, -20]) {
    const a = segment(2, axis, -100, left), b = segment(1, axis, 100, right);
    const net = compileNetwork(district(a, b).roads);
    assert.deepEqual(net, compileNetwork([a, b]));
    assert.equal(net.continuations.length, 1);
    const [join] = net.continuations;
    assert.deepEqual([join.before, join.after, join.x, join.z], [a.id, b.id, 0, 0]);
    assert.equal(net.junctions.length, 0);
    assert.equal(net.stopLines.length, 0);
    assert.deepEqual(net.crossings.map(c => [c.road, c.offset, c.automatic]), [[1, 0, false], [2, 0, false]]);
    assert.equal(net.links.length, 2);
    assert.deepEqual(net.passages.map(p => [p.road.id, p.openStart, p.openEnd]),
      [[1, false, true], [2, true, false]]);
    for (const shift of [-.1, 0, .1]) {
      const lanes = directedLanes(net, shift);
      const entries = lanes.filter(lane => lane.to === join.id);
      assert.equal(entries.length, 2);
      for (const entry of entries) {
        const exit = lanes.find(l => l.from === join.id && l.to !== entry.from);
        assert.ok(exit);
        assert.deepEqual(entry.heading, exit.heading);
        assert.deepEqual(entry.points.at(-1), exit.points[0]);
        assert.equal(exit.points[0][axis], 0);
      }
    }
  }
});

test('walking along the sidewalk stays open across a continuation and crossing the seam stays blocked', () => {
  for (const axis of ['x', 'z'] as const) {
    const map = district(segment(1, axis, -100, 18), segment(2, axis, 100, -18));
    const world = generateArena({ version: 2, layout: 'island', seed: 42, count: 16, map });
    const net = compileNetwork(map.roads);
    const mid = laneWidth + sidewalkWidth / 2;
    const point = (u: number, v: number) => axis === 'x' ? { x: u, z: v } : { x: v, z: u };
    for (const sign of [-1, 1]) {
      const from = point(-10, sign * mid), to = point(10, sign * mid);
      assert.deepEqual(plan(world, from, to, true), [to]);
      for (const u of [-.1, 0, .1]) {
        const p = point(u, sign * mid), q = point(u, -sign * mid);
        assert.ok(net.sidewalks.some(r => p.x >= r.minX && p.x <= r.maxX && p.z >= r.minZ && p.z <= r.maxZ));
        assert.ok(!clearSegment(world, p.x, p.z, q.x, q.z));
        assert.ok(plan(world, p, q, true), 'walkers can still reach the other side via marked crossings');
      }
    }
    const run = new Session(world), pointOnPath = point(0, mid);
    const route = plan(world, world.starts[0], pointOnPath);
    assert.ok(route);
    run.step({ command: { tick: 1, seq: 1, entity: 1, point: pointOnPath }, route });
    for (let n = 0; n < 120; n++) run.step();
    const replay = structuredClone(run.capture());
    replay.scenario.map!.roads.reverse();
    assert.equal(verifyIncident(replay).digest, run.checkpoint().digest);
  }
});

test('a chain of bends can connect to a real junction without adding stops between segments', () => {
  const map = district(segment(1, 'x', -200, -18), segment(2, 'x', 0, 20), segment(3, 'x', 200),
    { ...segment(4, 'z', 0), x: 135 });
  const net = compileNetwork(map.roads);
  assert.equal(net.continuations.length, 2);
  assert.deepEqual(net.junctions.map(j => j.kind), ['four-way']);
  assert.equal(net.stopLines.length, 4);
  assert.equal(net.crossings.filter(c => c.automatic).length, 4);
  assert.ok(!net.passages[1].openStart && !net.passages[1].openEnd);
  const [first, second] = net.continuations;
  assert.ok(net.links.some(l => l.road === 2 && l.from === first.id && l.to === second.id));
});

test('continuations reject near misses and overlaps but a shared end can become a junction', () => {
  const a = segment(1, 'x', -100), b = segment(2, 'x', 100);
  for (const move of [{ x: 101 }, { x: 99 }, { z: 1 }]) assert.throws(() => district(a, { ...b, ...move }));
  assert.throws(() => district({ ...a, bend: 20 }, { ...b, x: -100, z: 40, bend: -20 }));
  const crossing = segment(3, 'z', 0);
  for (const x of [-34, 34]) assert.throws(() => district(a, b, { ...crossing, x }));
  const net = compileNetwork(district(a, b, crossing).roads);
  assert.equal(net.continuations.length + net.junctions.length, 0);
  assert.equal(net.pathJoins.length, 1);
  assert.equal(net.pathJoins[0].kind, 'four-way');
  assert.equal(net.links.length, 4);
});
