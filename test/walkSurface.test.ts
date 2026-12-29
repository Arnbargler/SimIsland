import assert from 'node:assert/strict';
import test from 'node:test';
import { polygon } from '../src/geometry.js';
import { compileNetwork, crossingWidth, laneWidth, pathRoad, pavementPoint, roadSections } from '../src/network.js';
import { buildSurface, onSurface } from '../src/walkSurface.js';

const box = (minX: number, minZ: number, maxX: number, maxZ: number) => ({ minX, minZ, maxX, maxZ });

test('a connector opens only its shared portion of a long edge, after worker transfer', () => {
  const surface = structuredClone(buildSurface([
    box(-50, -3, 50, 0), box(7, 0, 10, 5), box(3, 5, 12, 13),
  ]));
  assert.ok(onSurface(surface, 8, -1, 8, 12, .3));
  assert.ok(onSurface(surface, 7.3, -1, 7.3, 12, .3));
  assert.ok(!onSurface(surface, 7.29, -1, 7.29, 12, .3));
  assert.ok(!onSurface(surface, 6, -1, 6, 12, .3));
  assert.ok(!onSurface(surface, 6, 1, 6, 1, .3));
  assert.ok(!onSurface(surface, -40, -1, -40, 1, .3));
});

test('swept body clears concave corners even when the centre never leaves the pavement', () => {
  const surface = buildSurface([box(-4, -2, 0, 2), box(-1, -2, 4, 0), box(-4, -2, 0, 2)]);
  assert.ok(onSurface(surface, -1, .5, .5, -1, .3));
  assert.ok(!onSurface(surface, -1, .6, .6, -1, .3));
  assert.ok(!onSurface(surface, 1, -.1, 1, -.1, .3));
});

test('a narrow hole between rotated tiles cannot be skipped by a long step', () => {
  const point = (x: number, z: number) => ({ x: x * .8 - z * .6, z: z * .8 + x * .6 });
  const strip = (a: number, b: number) => polygon([point(a, -2), point(b, -2), point(b, 2), point(a, 2)]);
  const a = point(-50, 0), b = point(200, 0);
  const surface = buildSurface([strip(-60, 24), strip(24.001, 220)]);
  assert.ok(!onSurface(surface, a.x, a.z, b.x, b.z, .3));
  assert.ok(onSurface(buildSurface([strip(-60, 24), strip(24, 220)]), a.x, a.z, b.x, b.z, .3));
});

test('a curved sidewalk allows the painted crossing and rejects asphalt and the chord across a bend', () => {
  const road = pathRoad(1, { kind: 'curve', start: { x: -80, z: 0 }, apex: { x: 0, z: 80 }, end: { x: 80, z: 0 } });
  road.crossings = [11];
  const { sidewalks } = compileNetwork([road]);
  const surface = buildSurface([...sidewalks, ...roadSections(road, -laneWidth, laneWidth,
    11 - crossingWidth / 2, 11 + crossingWidth / 2)]);
  const fits = (u: number, v: number, side = 1) => {
    const a = pavementPoint(road, u, 5.5), b = pavementPoint(road, v, side * 5.5);
    return onSurface(surface, a.x, a.z, b.x, b.z, .3);
  };
  assert.ok(fits(11, 11, -1));
  assert.ok(!fits(30, 30, -1));
  assert.ok(!fits(-80, 80));
  for (let u = -100; u < 100; u += 2) assert.ok(fits(u, u + 2));
});
