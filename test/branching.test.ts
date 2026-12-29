import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { clearSegment, generateArena } from '../src/arena.js';
import { bounds, validateMap, type IslandMap } from '../src/map.js';
import { compileNetwork, pathRoad, streetPoint } from '../src/network.js';
import { Session, verifyIncident } from '../src/session.js';
import { streetTarget } from '../src/streetDraft.js';
import { directedLanes } from '../src/turns.js';
import { add, toggle } from './roadPieces.js';

const blank: IslandMap = { version: 1, roads: [], lots: [] };
const build = (map: IslandMap) => generateArena({ version: 2, layout: 'island', count: 100, seed: 42, map });

function checkNode(map: IslandMap, arms: number) {
  const net = compileNetwork(map.roads);
  assert.equal(net.nodes.length, 1);
  assert.equal(net.nodes[0].arms, arms);
  assert.equal(net.junctions.length + net.continuations.length, 0);
  assert.equal(net.pathJoins.length, 1);
  const [join] = net.pathJoins;
  assert.equal(join.legs.length, arms);
  assert.equal(net.links.length, arms);
  assert.equal(new Set(join.legs.map(l => [l.road.id, l.sign].join('/'))).size, arms);
  assert.equal(directedLanes(net).filter(l => l.to === join.id).length, arms);
  assert.equal(net.crossings.length, 0);
  assert.ok(net.links.every(l => l.end > l.start && (l.from === join.id || l.to === join.id)));
  const area = { bounds, walls: net.barriers, radius: .65 };
  assert.ok(!clearSegment(area, join.x, join.z, join.x, join.z));
  return net;
}

test('the 498.5 m diagonal upgrades both occupied corners in either drawing direction', () => {
  let map = add(blank, 'straight', -386, -4, 370, -4);
  map = add(map, 'straight', 6, -334, 6, 304);
  map = add(map, 'curve', -386, -4, 6, -334, { x: -198, z: -422.5 });
  map = add(map, 'curve', 370, -4, 6, 304, { x: 184, z: 385.5 });
  const original = compileNetwork(map.roads);
  assert.equal(original.nodes.length, 5);
  for (const [x, z, ex, ez] of [[-380, -10, 12, 310], [12, 310, -380, -10]]) {
    const joined = add(map, 'angled', x, z, ex, ez);
    assert.deepEqual(joined.roads.slice(0, 4), map.roads);
    assert.equal(joined.roads[4].length.toFixed(1), '498.5');
    const net = compileNetwork(joined.roads);
    assert.equal(net.crossings.length, 0);
    assert.equal(net.nodes.length, 5);
    assert.deepEqual(net.nodes.map(n => n.arms).sort(), [2, 2, 3, 3, 4]);
    assert.equal(net.links.length, 7);
    const chord = net.links.find(l => l.road === 5)!;
    for (const id of [chord.from, chord.to]) {
      const join = net.pathJoins.find(j => j.id === id)!;
      assert.equal(join.legs.length, 3);
      assert.equal(net.links.filter(l => l.from === id || l.to === id).length, 3);
    }
    assert.ok(net.passages.every(p => !p.openStart && !p.openEnd));
    assert.deepEqual(compileNetwork(joined.roads.slice(0, 4)), original);
    assert.deepEqual(compileNetwork(joined.roads.slice().reverse()).nodes, net.nodes);
  }
  const connected = add(map, 'angled', -380, -10, 12, 310);
  const example = new URL('../../examples/diagonal-blocks.json', import.meta.url);
  assert.deepEqual(validateMap(JSON.parse(readFileSync(example, 'utf8'))), connected);
  assert.throws(() => build(connected), /crosswalk/);
  const striped = toggle(toggle(toggle(connected, 1, -232, -4), 1, 200, -4), 5, -190, 150);
  const restored = validateMap(JSON.parse(JSON.stringify(striped)));
  assert.deepEqual(restored, striped);
  const run = new Session(build(restored));
  for (let n = 0; n < 120; n++) run.step();
  assert.equal(verifyIncident(run.capture()).digest, run.checkpoint().digest);
});

test('snap to the centre of a junction and add a fifth arm or a through road', () => {
  let map = add(blank, 'straight', -200, 0, 200, 0);
  map = add(map, 'straight', 0, -200, 0, 200);
  const base = compileNetwork(map.roads);
  assert.equal(streetTarget(base, { x: 8, z: 1 }, 12).arms, 4);
  assert.equal(streetTarget(base, { x: 8, z: 1 }, 0).arms, undefined);
  const five = add(map, 'angled', 8, 1, 100, 100);
  const net = checkNode(five, 5);
  assert.equal(net.stopLines.length, 0);
  const six = add(five, 'angled', -100, -100, -6, -4);
  checkNode(six, 6);
  checkNode(add(map, 'angled', -100, -100, 100, 100), 6);
  assert.throws(() => add(five, 'angled', 0, 0, 200, 200), /same direction/);
});

test('a branch can snap to the side of a circular arc without reshaping its centreline', () => {
  const arc = add(blank, 'curve', -180, 0, 180, 0, { x: 0, z: -180 });
  for (const branch of [
    add(arc, 'straight', 30, -350, 30, -175),
    add(arc, 'straight', 30, -175, 30, -350),
    add(arc, 'angled', 4, -186, 20, -350),
    add(arc, 'angled', 12, -50, 4, -186),
  ]) {
    const net = checkNode(branch, 3);
    assert.deepEqual(branch.roads[0], arc.roads[0]);
    const j = net.pathJoins[0];
    assert.ok(Math.abs(Math.hypot(j.x, j.z) - 180) < 1e-6);
    const p = streetPoint(branch.roads[0], j.legs.find(l => l.road.id === 1)!.at, 0);
    assert.ok(Math.hypot(p.x - j.x, p.z - j.z) < 1e-6);
  }
  const inner = add(arc, 'straight', 6, 0, 6, -180);
  checkNode(add(inner, 'angled', 12, -183, -80, -340), 4);
  assert.throws(() => add(arc, 'angled', 0, -350, 0, -50), /Snap/);
});

test('tight forks use the available setback and keep the far sidewalk connected', () => {
  const fan = (length: number, angles: number[]) => validateMap({ ...blank, roads: angles.map((degrees, i) => {
    const theta = degrees * Math.PI / 180;
    return pathRoad(i + 1, { kind: 'line', start: { x: 0, z: 0 },
      end: { x: length * Math.cos(theta), z: length * Math.sin(theta) } });
  }) });
  for (const angles of [[0, 15], [0, 45, 90], [0, 45, 90, 135, 180, 225, 270, 315]]) {
    const map = fan(200, angles);
    checkNode(map, angles.length);
    assert.equal(build(map).starts.length, 100);
  }
  assert.throws(() => fan(40, [0, 15]), /Widen the angle/);
  assert.throws(() => fan(200, [0, 0]), /same direction/);
});
