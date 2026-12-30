import assert from 'node:assert/strict';
import test from 'node:test';
import { overlaps } from '../src/geometry.js';
import { compileNetwork, laneWidth, roadSections, stopDistance, streetPoint, type Road } from '../src/network.js';
import { bendConflicts, vehicleBody, vehicles } from '../src/turns.js';

function street(length: number, bend: number, axis: Road['axis']): Road {
  return { id: 1, x: 17, z: -31, axis, length, crossing: 0, bend };
}

test('centred bend warnings follow street length, axis and both signs of the bend', () => {
  for (const axis of ['x', 'z'] as const) for (const sign of [-1, 1]) {
    for (const bend of [0, 20, 24, 31]) assert.deepEqual(bendConflicts(street(200, sign * bend, axis)), []);
    for (const bend of [35, 40]) {
      assert.deepEqual(bendConflicts(street(200, sign * bend, axis)), ['Fire engine']);
    }
    assert.deepEqual(bendConflicts(street(120, sign * 12, axis)), ['Fire engine']);
    assert.deepEqual(bendConflicts(street(120, sign * 5, axis)), []);
    assert.deepEqual(bendConflicts(street(160, sign * 12, axis)), []);
    assert.deepEqual(bendConflicts(street(800, sign * 80, axis)), []);
  }
});

test('the editor agrees with a full 10 cm sweep either side of the clearance threshold', () => {
  for (const road of [street(160, -14, 'z'), street(160, 20, 'x')]) {
    const network = compileNetwork([road]);
    const conflicts = new Set<string>();
    const half = road.length / 2 - stopDistance;
    for (const side of [-1, 1]) {
      const opposite = roadSections(road, 0, -side * laneWidth);
      for (let i = 0; i <= 20 * half; i++) {
        const u = i / 10 - half;
        const centre = streetPoint(road, u, 0), normal = streetPoint(road, u, side);
        const heading = { x: normal.z - centre.z, z: centre.x - normal.x };
        const p = streetPoint(road, u, side * laneWidth / 2);
        for (const vehicle of vehicles) {
          const body = vehicleBody(p, heading, vehicle);
          if (opposite.some(r => overlaps(r, body)) || network.sidewalks.some(r => overlaps(r, body))) {
            conflicts.add(vehicle.name);
          }
        }
      }
    }
    assert.deepEqual(bendConflicts(road), [...conflicts]);
  }
});
