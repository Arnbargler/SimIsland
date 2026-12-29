import type { Hash } from 'node:crypto';
import type { Point } from './world.js';
import { HZ } from './protocol.js';
import { type Arena, approach, clearSegment, initialRoutes, nextGoal, plan, speed } from './arena.js';

interface Override { entity: number; point: Point; route: Point[] }

// Closest approach in relative motion. Endpoints alone miss discs that
// exchange sides during the tick or graze each other between samples.
export function sweptContact(x: number, z: number, dx: number, dz: number, diameter: number) {
  const toward = -(x * dx + z * dz);
  if (toward <= 0) return false; // Starts are separated.
  const t = Math.min(1, toward / (dx * dx + dz * dz));
  x += t * dx;
  z += t * dz;
  return x * x + z * z < diameter * diameter;
}

// Try the desired heading first. For a head-on meeting both participants
// prefer to pass on their own right.
const headings = [0, 25, -25, 50, -50, 72, -72, 92, -92, 120, -120].map(degrees => {
  const angle = degrees * Math.PI / 180;
  return { c: Math.cos(angle), s: Math.sin(angle) };
});

export class Crowd {
  tick = 0;
  moving = 0;
  completed = 0;
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly blockedBy: Int32Array;
  readonly waitTicks: Uint32Array;
  readonly trips: Uint32Array;
  private readonly paths: Point[][];
  private readonly distance: Float64Array;
  private readonly best: Float64Array;
  private readonly dx: Float64Array;
  private readonly dz: Float64Array;
  private readonly cells: Int32Array;
  private readonly next: Int32Array;
  private readonly nearby: Int32Array;
  private readonly stride: number;
  private readonly cellSize: number;

  constructor(readonly arena: Arena, routes = initialRoutes(arena)) {
    const n = arena.scenario.count;
    this.x = Float64Array.from(arena.starts, p => p.x);
    this.z = Float64Array.from(arena.starts, p => p.z);
    this.paths = routes.slice();
    this.distance = Float64Array.from(this.x, (_, i) => speed(arena.scenario.seed, i + 1) / HZ);
    this.blockedBy = new Int32Array(n);
    this.waitTicks = new Uint32Array(n);
    this.trips = new Uint32Array(n);
    this.best = new Float64Array(n).fill(Infinity);
    this.dx = new Float64Array(n);
    this.dz = new Float64Array(n);
    // Include both step lengths in the broad phase. A pair that can
    // contact this tick must begin in the same or an adjacent cell.
    this.cellSize = arena.radius * 4 + 2 * Math.max(...this.distance);
    const { minX, maxX, minZ, maxZ } = arena.bounds;
    this.stride = Math.ceil((maxX - minX) / this.cellSize) + 2;
    this.cells = new Int32Array(this.stride * (Math.ceil((maxZ - minZ) / this.cellSize) + 2));
    this.next = new Int32Array(n);
    this.nearby = new Int32Array(n);
  }

  route(entity: number): Point[] { return this.paths[entity - 1]; }
  goal(entity: number): Point { return this.paths[entity - 1].at(-1)!; }

  private cell(i: number) {
    const { minX, minZ } = this.arena.bounds;
    return 1 + Math.floor((this.x[i] - minX) / this.cellSize) +
      this.stride * (1 + Math.floor((this.z[i] - minZ) / this.cellSize));
  }

  private neighbours(i: number) {
    const cell = this.cell(i);
    let count = 0;
    for (let row = cell - this.stride; row <= cell + this.stride; row += this.stride) {
      for (let k = row - 1; k <= row + 1; k++) {
        for (let j = this.cells[k]; j >= 0; j = this.next[j]) {
          if (j === i) continue;
          const x = this.x[i] - this.x[j], z = this.z[i] - this.z[j];
          if (x * x + z * z <= this.cellSize * this.cellSize) this.nearby[count++] = j;
        }
      }
    }
    return count;
  }

  private blocker(i: number, count: number, dx: number, dz: number) {
    const x = this.x[i], z = this.z[i];
    if (!clearSegment(this.arena, x, z, x + dx, z + dz)) return -1;
    for (let k = 0; k < count; k++) {
      const j = this.nearby[k];
      if (sweptContact(x - this.x[j], z - this.z[j],
        dx - this.dx[j], dz - this.dz[j], 2 * this.arena.radius)) return j + 1;
    }
    return 0;
  }

  private propose(i: number) {
    let path = this.paths[i];
    const x = this.x[i], z = this.z[i];
    // Gate waypoints guide a stream. Skip one when close enough to see
    // the next leg. Only actual arrival at the final point earns a trip.
    while (path.length > 1) {
      const ax = path[0].x - x, az = path[0].z - z;
      const passed = Math.abs(path[0].x) <= approach && ax * (path[1].x - path[0].x) < 0;
      if ((!passed && ax * ax + az * az > 25) ||
          !clearSegment(this.arena, x, z, path[1].x, path[1].z)) break;
      this.best[i] = Infinity;
      this.waitTicks[i] = 0;
      path = this.paths[i] = path.slice(1);
    }
    let vx = path[0].x - x, vz = path[0].z - z;
    const length = Math.sqrt(vx * vx + vz * vz);
    const count = this.neighbours(i);
    if (this.best[i] === Infinity) this.best[i] = length;
    let scale = length > this.distance[i] ? this.distance[i] / length : 1;
    let nearest = 0, closest = Infinity;
    // Steer away from near contacts. Keep right on a head-on approach,
    // or continue around the nearer side when already offset.
    if (count && length > .5) {
      const ux = vx / length, uz = vz / length;
      vx = ux;
      vz = uz;
      for (let k = 0; k < count; k++) {
        const j = this.nearby[k];
        if (this.arena.walls.length && x * this.x[j] < 0 &&
            !clearSegment(this.arena, x, z, this.x[j], this.z[j])) continue;
        const rx = x - this.x[j], rz = z - this.z[j];
        const sep = Math.sqrt(rx * rx + rz * rz);
        const pressure = Math.max(0, (2 - sep) * 1.8) / sep;
        vx += rx * pressure;
        vz += rz * pressure;
        const forward = -(rx * ux + rz * uz);
        const side = rz * ux - rx * uz;
        const inPath = forward > 0 && Math.abs(side) < 1.4;
        if (sep < closest && (inPath || pressure > 0)) {
          closest = sep;
          nearest = j + 1;
        }
        if (inPath) {
          const turn = (side < -.25 ? -1 : 1) * (.9 - Math.abs(side) * .6) * Math.max(0, Math.min(1, 2.8 - sep));
          vx -= turn * uz;
          vz += turn * ux;
        }
      }
      scale = this.distance[i] / Math.max(1, Math.sqrt(vx * vx + vz * vz));
    }
    let reason = 0;
    for (let k = 0; k < headings.length; k++) {
      const { c, s } = headings[k];
      const dx = (vx * c - vz * s) * scale, dz = (vx * s + vz * c) * scale;
      const blocked = this.blocker(i, count, dx, dz);
      if (blocked) {
        if (!k) reason = blocked;
        continue;
      }
      this.dx[i] = dx;
      this.dz[i] = dz;
      // Small side-to-side nudges in a queue are not sustained progress.
      // Compare with the closest approach to this waypoint, not last tick.
      const ax = path[0].x - (x + dx), az = path[0].z - (z + dz);
      const left = Math.sqrt(ax * ax + az * az);
      if (!left || (!reason && !nearest) || left <= this.best[i] - .02) {
        this.best[i] = left;
        this.blockedBy[i] = this.waitTicks[i] = 0;
        if (dx || dz) this.moving++;
        return;
      }
      reason ||= nearest;
      break;
    }
    this.blockedBy[i] = reason;
    this.waitTicks[i]++;
  }

  step(override?: Override) {
    const n = this.x.length;
    if (override) {
      if (override.entity < 1 || override.entity > n || !Number.isInteger(override.entity)) {
        throw new Error('Unknown entity');
      }
      this.best[override.entity - 1] = Infinity;
      this.waitTicks[override.entity - 1] = 0;
      this.paths[override.entity - 1] = override.route.length ? override.route : [override.point];
    }
    this.cells.fill(-1);
    this.dx.fill(0);
    this.dz.fill(0);
    this.moving = 0;
    for (let i = 0; i < n; i++) {
      const cell = this.cell(i);
      this.next[i] = this.cells[cell];
      this.cells[cell] = i;
    }
    // Rotate priority deterministically. Earlier movers must be safe
    // even if later ones stand still. Later movers sweep against the
    // earlier accepted velocities. A zero step is always safe.
    for (let k = 0; k < n; k++) this.propose((k + this.tick) % n);
    for (let i = 0; i < n; i++) {
      this.x[i] += this.dx[i];
      this.z[i] += this.dz[i];
      const path = this.paths[i];
      if (this.x[i] !== path[0].x || this.z[i] !== path[0].z) continue;
      this.best[i] = Infinity;
      if (path.length > 1) {
        this.paths[i] = path.slice(1);
      } else {
        this.completed++;
        const goal = nextGoal(this.arena, i + 1, ++this.trips[i], path[0]);
        this.paths[i] = plan(this.arena, path[0], goal, true)!;
      }
    }
    this.tick++;
  }

  hashInto(hash: Hash) {
    hash.update(JSON.stringify([this.arena.revision, this.tick, this.completed, this.moving]));
    for (const values of [this.x, this.z, this.blockedBy, this.waitTicks, this.trips, this.best]) {
      hash.update(values);
    }
    // Do not depend on object property insertion order across transports.
    for (const path of this.paths) {
      hash.update(JSON.stringify(path.map(p => [p.x, p.z])));
    }
  }
}
