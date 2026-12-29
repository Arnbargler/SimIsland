import assert from 'node:assert/strict';
import test from 'node:test';
import { pathMetrics, pathPoint, pathStation, quarterPath, readPath, type RoadPath } from '../src/roadPath.js';
import type { Point } from '../src/world.js';

function near(a: number, b: number, tolerance = 1e-8) {
  assert.ok(Math.abs(a - b) < tolerance, `${a} differs from ${b}`);
}

function close(a: Point, b: Point) {
  near(a.x, b.x);
  near(a.z, b.z);
}

function verify(path: RoadPath) {
  const saved = readPath(JSON.parse(JSON.stringify(path)));
  assert.deepEqual(saved, path);
  const { length, sweep } = pathMetrics(path);
  const half = length / 2;
  assert.deepEqual(pathPoint(path, -half, 0), path.start);
  assert.deepEqual(pathPoint(path, half, 0), path.end);
  const reversed = { ...path, start: path.end, end: path.start };
  near(pathMetrics(reversed).sweep, -sweep);
  for (let i = -10; i <= 10; i++) {
    const at = half * i / 10;
    const a = pathPoint(path, at - .0001, 0), b = pathPoint(path, at + .0001, 0);
    const tx = (b.x - a.x) / .0002, tz = (b.z - a.z) / .0002;
    const p = pathPoint(path, at, 0), right = pathPoint(path, at, 1);
    near(Math.hypot(tx, tz), 1, 1e-6);
    near(right.x - p.x, -tz, 2e-6);
    near(right.z - p.z, tx, 2e-6);
    for (const across of [-7, 0, 2, 7]) {
      const pt = pathPoint(path, at, across);
      near(pathStation(path, pt), at);
      close(pt, pathPoint(reversed, -at, -across));
      assert.deepEqual(pt, pathPoint(saved, at, across));
    }
  }
  for (const sign of [-1, 1]) {
    const a = pathPoint(path, sign * half, 3);
    const b = pathPoint(path, sign * (half + 12), 3);
    near(Math.hypot(b.x - a.x, b.z - a.z), 12);
    near(pathStation(path, b), sign * half);
  }
}

test('angled roads use physical distance and a right normal in all directions', () => {
  for (const [x, z] of [[0, 100], [-60, 80], [-80, -60], [60, -80], [80, 60]]) {
    const path: RoadPath = { kind: 'line', start: { x: 0, z: 0 }, end: { x, z } };
    assert.deepEqual(pathMetrics(path), { length: 100, radius: Infinity, sweep: 0 });
    close(pathPoint(path, 0, 7), { x: x / 2 - .07 * z, z: z / 2 + .07 * x });
    verify(path);
  }
});

test('curves pass through the actual second click, including off-centre and semicircular arcs', () => {
  for (const sign of [1, -1]) for (const angle of [-3, -.2, 1.4]) {
    const point = (a: number) => ({ x: 142 + 50 * Math.cos(angle + sign * a), z: -84 + 50 * Math.sin(angle + sign * a) });
    for (const delta of [.7, 1.9, Math.PI]) {
      const path: RoadPath = { kind: 'curve', start: point(0), apex: point(.2), end: point(delta) };
      const { radius, sweep, length } = pathMetrics(path);
      near(radius, 50);
      near(sweep, sign * delta);
      near(length, 50 * delta);
      near(pathStation(path, path.apex), 10 - length / 2);
      close(pathPoint(path, 10 - length / 2, 0), path.apex);
      verify(path);
    }
  }
});

test('quarter bends turn exactly 90 degrees from either side of the same chord', () => {
  for (const flip of [false, true]) {
    const right = !flip;
    const path = quarterPath({ x: 0, z: 0 }, { x: 50, z: 50 }, flip);
    const { radius, length, sweep } = pathMetrics(path);
    near(radius, 50);
    near(length, 25 * Math.PI);
    near(sweep, right ? Math.PI / 2 : -Math.PI / 2);
    close(pathPoint(path, -length / 2, 2), right ? { x: 0, z: 2 } : { x: -2, z: 0 });
    close(pathPoint(path, length / 2, 2), right ? { x: 48, z: 50 } : { x: 50, z: 52 });
    verify(path);
    verify(quarterPath({ x: 16, z: 73 }, { x: -85, z: 20 }, flip));
    verify(quarterPath({ x: 0, z: 0 }, { x: 14, z: 14 }, flip));
  }
});

test('invalid control points, overly tight arcs and false quarter turns are rejected before placement', () => {
  const start = { x: 0, z: 0 }, end = { x: 100, z: 0 };
  const curve = { kind: 'curve', start, apex: { x: 50, z: 20 }, end };
  for (const bad of [null, {}, { ...curve, kind: 'other' }, { ...curve, start: end },
    { ...curve, kind: 'bend' }, { ...curve, apex: start }, { ...curve, apex: end },
    { ...curve, apex: { x: 35, z: 0 } }, { ...curve, apex: { x: 50, z: 51 } },
    { ...curve, apex: null }, { ...curve, end: { x: NaN, z: 1 } }, { ...curve, start: { x: '3', z: 0 } },
    { ...curve, start: { x: Infinity, z: 50 } }, { ...curve, end: { x: 501, z: 10 } },
    quarterPath(start, { x: 13, z: 13 }, false)]) {
    assert.throws(() => readPath(bad));
  }
  const path = readPath({ ...curve, preview: true, length: 999 });
  assert.deepEqual(path, curve);
  path.apex.z = 0;
  assert.throws(() => pathMetrics(path), /straight line/);
});
