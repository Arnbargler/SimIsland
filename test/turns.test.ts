import assert from 'node:assert/strict';
import test from 'node:test';
import { compileNetwork, laneWidth, stopDistance, streetPoint } from '../src/network.js';
import { biasLimit, directedLanes, movements, sweep, vehicles } from '../src/turns.js';

function intersection(x = 0, z = 0) {
  return compileNetwork([
    { id: 1, x, z: 0, length: x ? 80 : 160, axis: 'x', crossing: 0 },
    { id: 2, x: 0, z, length: z ? 80 : 160, axis: 'z', crossing: 0 },
  ]);
}

test('right-hand lane ends match the stop bars and every legal turn across all junction orientations', () => {
  for (const x of [-40, 0, 40]) for (const z of [-40, 0, 40]) {
    const n = intersection(x, z), lanes = directedLanes(n), j = n.junctions[0];
    const arms = 4 - Number(!!x) - Number(!!z);
    const moves = movements(lanes, j);
    assert.equal(lanes.length, 2 * arms);
    assert.equal(n.stopLines.length, arms);
    assert.equal(new Set(moves.map(m => m.label)).size, arms * (arms - 1));
    for (const m of moves) {
      assert.notEqual(m.entry.from, m.exit.to);
      const d = m.entry.heading, p = m.entry.points.at(-1)!;
      assert.equal(p.x * d.x + p.z * d.z, -stopDistance);
      assert.equal(p.z * d.x - p.x * d.z, laneWidth / 2);
      assert.ok(n.stopLines.some(r => r.minX <= p.x && r.maxX >= p.x && r.minZ <= p.z && r.maxZ >= p.z));
      const check = sweep(n, m, vehicles[1]);
      assert.deepEqual(check.issues, [], j.kind + ' ' + m.label);
      assert.equal(check.radius, m.sign ? 10 - m.sign * 2 : Infinity);
      assert.deepEqual(check.samples[0].p, p);
      assert.deepEqual(check.samples.at(-1)!.p, m.exit.points[0]);
      for (let i = 1; i < check.samples.length; i++) {
        const a = check.samples[i - 1], b = check.samples[i];
        const distance = Math.hypot(a.p.x - b.p.x, a.p.z - b.p.z);
        assert.ok(distance > 0 && distance <= .251);
        assert.ok(a.heading.x * b.heading.x + a.heading.z * b.heading.z > .9998);
      }
    }
  }
});

test('a swept body distinguishes steering limits, kerb strikes and crossing into opposing traffic', () => {
  const n = intersection();
  const [small, sedan, pickup, bus, engine] = vehicles;
  const movement = (sign: number, bias = 0) =>
    movements(directedLanes(n, bias), n.junctions[0]).find(m => m.sign === sign)!;
  const right = movement(1), left = movement(-1);
  for (const v of vehicles) {
    assert.ok(biasLimit(v) + v.width / 2 <= laneWidth / 2 - .2);
    assert.deepEqual(sweep(n, movement(0, biasLimit(v)), v).issues, []);
  }
  assert.deepEqual(sweep(n, right, small).issues, []);
  assert.deepEqual(sweep(n, right, pickup).issues, ['Opposing lane']);
  assert.deepEqual(sweep(n, movement(1, .2), pickup).issues, []);
  assert.deepEqual(sweep(n, movement(-1, biasLimit(sedan)), sedan).issues, ['Kerb']);
  assert.deepEqual(sweep(n, left, engine).issues, ['Kerb']);
  const wide = sweep(n, right, bus);
  assert.ok(wide.radius < wide.minimum && wide.issues.includes('Steering'));
  assert.deepEqual(wide.samples[0].issues, []);
  assert.ok(wide.samples.some(s => s.issues.includes('Opposing lane')));
  assert.ok(!sweep(n, movement(1, -biasLimit(bus)), bus).issues.includes('Steering'));
});

test('lanes follow a curved centreline on its local normals and join at the straight end', () => {
  const road = { id: 1, x: -120, z: 0, length: 240, axis: 'x' as const, crossing: 0, bend: 32 };
  const curved = directedLanes(compileNetwork([road]), .25);
  assert.deepEqual(curved[0].points[40], streetPoint(road, -40, 2.25));
  assert.deepEqual(curved[1].points[80], streetPoint(road, -40, -2.25));
  const n = compileNetwork([road, { id: 2, x: 0, z: 0, length: 160, axis: 'z', crossing: 0 }]);
  const lanes = directedLanes(n);
  assert.deepEqual(lanes[0].points.at(-1), { x: -stopDistance, z: 2 });
  assert.equal(movements(lanes, n.junctions[0]).length, 6);
  for (const m of movements(lanes, n.junctions[0])) assert.deepEqual(sweep(n, m, vehicles[1]).issues, []);
});
