import assert from 'node:assert/strict';
import test from 'node:test';
import { engineeringMap } from '../src/map.js';
import { compileNetwork, junctionReach, laneWidth, stopDistance, streetPoint } from '../src/network.js';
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
      for (const vehicle of vehicles) {
        const check = sweep(n, m, vehicle);
        const label = vehicle.name + ' ' + j.kind + ' ' + m.label;
        assert.deepEqual(check.issues, [], label);
        assert.ok(check.radius >= check.minimum, label);
        if (!check.exitRadius) assert.equal(check.radius, m.sign ? junctionReach - m.sign * 2 : Infinity);
        assert.deepEqual(check.samples[0].p, p);
        assert.deepEqual(check.samples.at(-1)!.p, m.exit.points[0]);
        for (let i = 1; i < check.samples.length; i++) {
          const a = check.samples[i - 1], b = check.samples[i];
          const dx = b.p.x - a.p.x, dz = b.p.z - a.p.z;
          const distance = Math.hypot(dx, dz);
          assert.ok(distance > 0 && distance <= .250001, label);
          assert.ok(a.heading.x * b.heading.x + a.heading.z * b.heading.z > .9998, label);
          // A rear axle cannot move sideways. Its chord must follow the
          // mean heading, including at both tangent points of a compound turn.
          const hx = a.heading.x + b.heading.x, hz = a.heading.z + b.heading.z;
          assert.ok(dx * hx + dz * hz > 0 && Math.abs(dx * hz - dz * hx) < 1e-8, label);
        }
      }
    }
  }
});

test('the 6 m minibus and all other profiles clear every road lab movement at zero offset', () => {
  const n = compileNetwork(engineeringMap().roads), lanes = directedLanes(n);
  const bus = vehicles.find(v => v.name === 'Minibus')!;
  assert.equal(vehicles.length, 5);
  assert.equal(bus.width, 2.1);
  assert.equal(bus.wheelbase, 3.5);
  assert.equal(bus.wheelbase + bus.front + bus.rear, 6);
  assert.equal(bus.passengers, 9);
  const routes = n.junctions.flatMap(j => movements(lanes, j));
  assert.equal(routes.length, 40);
  for (const vehicle of vehicles) for (const route of routes) {
    const check = sweep(n, route, vehicle);
    assert.deepEqual(check.issues, [], vehicle.name + ' ' + route.junction.id + ' ' + route.label);
  }
});

test('steering limit, kerb and opposing lane checks still catch unsafe positions', () => {
  const n = intersection();
  const movement = (sign: number, bias = 0) =>
    movements(directedLanes(n, bias), n.junctions[0]).find(m => m.sign === sign)!;
  for (const v of vehicles) {
    const limit = biasLimit(v);
    assert.ok(limit + v.width / 2 <= laneWidth / 2 - .2);
    assert.deepEqual(sweep(n, movement(0, limit), v).issues, []);
    assert.ok(sweep(n, movement(1, -limit), v).issues.includes('Opposing lane'));
    assert.ok(sweep(n, movement(-1, limit), v).issues.includes('Kerb'));
  }
  const engine = vehicles.find(v => v.name === 'Fire engine')!;
  const tight = sweep(n, movement(1), { ...engine, lock: 30 });
  assert.ok(tight.radius < tight.minimum && tight.issues.includes('Steering'));
  assert.deepEqual(tight.samples[0].issues, []);
  assert.ok(tight.exitRadius && tight.exitRadius > tight.minimum);
  assert.deepEqual(tight.samples.at(-1)!.issues, []);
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
