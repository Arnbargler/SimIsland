import assert from 'node:assert/strict';
import test from 'node:test';
import { engineeringMap } from '../src/map.js';
import { overlaps } from '../src/geometry.js';
import { compileNetwork, laneWidth, roadSections, stopDistance, streetPoint } from '../src/network.js';
import { biasLimit, directedLanes, movements, sweep, vehicleBody, vehicles } from '../src/turns.js';

// Run the same lane-position and body checks as the Turns inspector.
// A conflict at an extreme slider setting is a valid diagnostic.
const network = compileNetwork(engineeringMap().roads);
for (const profile of vehicles) {
  test(profile.name + ' • all road lab approaches at every 5 cm offset', t => {
    const limit = Math.round(100 * biasLimit(profile));
    const clear: number[] = [];
    let checks = 0;
    for (let cm = -limit; cm <= limit; cm += 5) {
      const lanes = directedLanes(network, cm / 100);
      let count = 0;
      for (const j of network.junctions) for (const m of movements(lanes, j)) {
        const { issues } = sweep(network, m, profile);
        checks++;
        if (!issues.length) count++;
        if (!cm || !m.sign) assert.deepEqual(issues, [], j.id + ' ' + m.label);
      }
      if (count === 40) clear.push(cm);
    }
    assert.equal(checks, 40 * (1 + 2 * limit / 5));
    for (const cm of [-10, -5, 0, 5, 10]) assert.ok(clear.includes(cm), 'missing clearance at ' + cm + ' cm');
    t.diagnostic(checks + ' sweeps. All 40 routes clear at offsets (cm) ' + clear.join(', '));
  });
}

// Sweep both directions between the stop bars. The front overhang can
// cross a painted line on a bend even if the rear axle stays centred.
test('the two curved links clear every vehicle, including a 10 cm shift to either side', t => {
  const roads = engineeringMap().roads.filter(r => r.bend);
  assert.equal(roads.length, 2);
  let checks = 0;
  for (const road of roads) for (const side of [-1, 1]) {
    const opposite = roadSections(road, 0, -side * laneWidth);
    const half = road.length / 2 - stopDistance;
    const steps = Math.ceil(2 * half / .1);
    for (let i = 0; i <= steps; i++) {
      const u = half * (2 * i / steps - 1);
      const origin = streetPoint(road, u, 0), right = streetPoint(road, u, side);
      // Rotate the unit right normal back to the direction of travel.
      const heading = { x: right.z - origin.z, z: origin.x - right.x };
      for (const shift of [-.1, 0, .1]) {
        const p = streetPoint(road, u, side * (laneWidth / 2 + shift));
        for (const vehicle of vehicles) {
          const body = vehicleBody(p, heading, vehicle);
          if (opposite.some(tile => overlaps(tile, body)) || network.sidewalks.some(tile => overlaps(tile, body))) {
            assert.fail(`${vehicle.name} crosses a lane edge on street ${road.id}, side ${side}, station ${u}, offset ${shift}`);
          }
          checks++;
        }
      }
    }
  }
  t.diagnostic(checks + ' poses across both bends and directions');
});
