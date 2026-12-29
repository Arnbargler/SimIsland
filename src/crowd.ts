import type { Hash } from 'node:crypto';
import type { Waypoint } from './navigation.js';
import type { Point } from './world.js';
import { HZ } from './protocol.js';
import { type Arena, approach, clearSegment, initialRoutes, nextGoal, plan, rejoin, speed } from './arena.js';

interface Override { entity: number; point: Point; route: Waypoint[] }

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

// Sample relative to the route, including room to yield. Ties favour the right.
const headings = [0, 25, -25, 50, -50, 72, -72, 90, -90, 115, -115, 145, -145, 180].map(degrees => {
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
  private readonly paths: Waypoint[][];
  private readonly distance: Float64Array;
  private readonly best: Float64Array;
  private readonly dx: Float64Array;
  private readonly dz: Float64Array;
  private readonly lastX: Float64Array;
  private readonly lastZ: Float64Array;
  private readonly aimX: Float64Array;
  private readonly aimZ: Float64Array;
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
    this.lastX = new Float64Array(n);
    this.lastZ = new Float64Array(n);
    this.aimX = new Float64Array(n);
    this.aimZ = new Float64Array(n);
    // Include both step lengths in the broad phase. A pair that can
    // contact this tick must begin in the same or an adjacent cell.
    this.cellSize = arena.radius * 4 + 2 * Math.max(...this.distance);
    const { minX, maxX, minZ, maxZ } = arena.bounds;
    this.stride = Math.ceil((maxX - minX) / this.cellSize) + 2;
    this.cells = new Int32Array(this.stride * (Math.ceil((maxZ - minZ) / this.cellSize) + 2));
    this.next = new Int32Array(n);
    this.nearby = new Int32Array(n);
  }

  route(entity: number): Waypoint[] { return this.paths[entity - 1]; }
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

  // When two nearby goals cannot both be occupied, reduce the avoidance
  // response of the nearer arrival. This grants no claim or collision exemption.
  private closerToConflictingGoal(i: number, j: number, remainingSq: number) {
    const diameterSq = 4 * this.arena.radius ** 2;
    if (remainingSq > diameterSq || this.paths[i].length > 1 || this.paths[j].length > 1) return false;
    const a = this.paths[i][0], b = this.paths[j][0];
    if ((a.x - b.x) ** 2 + (a.z - b.z) ** 2 >= diameterSq) return false;
    const otherSq = (b.x - this.x[j]) ** 2 + (b.z - this.z[j]) ** 2;
    return remainingSq < otherSq || (remainingSq === otherSq && i < j);
  }

  // Best safe approximation to the preferred velocity. On each heading,
  // the projected speed minimizes squared error. Try a shorter step if
  // there's too little room. Standing still is the baseline candidate.
  private steer(i: number, count: number, ux: number, uz: number, vx: number, vz: number) {
    const reason = this.blocker(i, count, vx, vz);
    if (!reason) {
      this.dx[i] = vx;
      this.dz[i] = vz;
      return 0;
    }
    // Island kerbs, pads and bounds are axis-aligned. A route-relative
    // sample can point slightly into a wall even when a slide along it is
    // clear. On wall contact, score the exact projections onto both axes
    // after the usual headings. They undergo the same full sweeps.
    const slide = reason === -1 && this.arena.district;
    const candidates = headings.length + (slide ? 2 : 0);
    let best = 0;
    for (let k = 0; k < candidates; k++) {
      let hx: number, hz: number;
      if (k < headings.length) {
        const { c, s } = headings[k];
        hx = ux * c - uz * s;
        hz = ux * s + uz * c;
      } else {
        hx = k === headings.length ? Math.sign(vx) : 0;
        hz = k === headings.length ? 0 : Math.sign(vz);
      }
      const speed = Math.min(this.distance[i], vx * hx + vz * hz);
      // Improvement in squared error over waiting, for a step of length d
      // along this heading, is d * (2 * speed - d).
      if (speed <= 0 || speed * speed <= best) continue;
      for (let attempt = 0; attempt < 2; attempt++) {
        const d = attempt ? speed * .5 : speed;
        const gain = d * (2 * speed - d);
        if (gain <= best) break;
        const dx = hx * d, dz = hz * d;
        if (this.blocker(i, count, dx, dz)) continue;
        best = gain;
        this.dx[i] = dx;
        this.dz[i] = dz;
        break;
      }
    }
    return reason;
  }

  private aim(i: number) {
    let path = this.paths[i];
    const x = this.x[i], z = this.z[i];
    // Gate waypoints guide a stream. Skip one when close enough to see
    // the next leg. Only actual arrival at the final point earns a trip.
    while (path.length > 1) {
      const ax = path[0].x - x, az = path[0].z - z;
      const passed = !this.arena.district && Math.abs(path[0].x) <= approach && ax * (path[1].x - path[0].x) < 0;
      const reach = path[0].passRadius ?? 5;
      if ((!passed && ax * ax + az * az > reach * reach) ||
          !clearSegment(this.arena, x, z, path[1].x, path[1].z)) break;
      this.best[i] = Infinity;
      this.waitTicks[i] = 0;
      path = this.paths[i] = path.slice(1);
    }
    const ax = path[0].x - x, az = path[0].z - z;
    const length = Math.sqrt(ax * ax + az * az);
    this.aimX[i] = length ? ax / length : 0;
    this.aimZ[i] = length ? az / length : 0;
  }

  private propose(i: number) {
    const path = this.paths[i];
    const x = this.x[i], z = this.z[i];
    const ax = path[0].x - x, az = path[0].z - z;
    const remainingSq = ax * ax + az * az;
    const length = Math.sqrt(remainingSq);
    const count = this.neighbours(i);
    if (this.best[i] === Infinity) this.best[i] = length;
    const step = this.distance[i];
    const ux = this.aimX[i], uz = this.aimZ[i];
    let vx = length > step ? ux * step : ax, vz = length > step ? uz * step : az;
    let nearest = 0, closest = Infinity;
    // Settle directly only with room for the whole final half metre.
    // Checking just one step here lets two neighbours alternate between
    // closing in on conflicting goals and backing away from contact.
    if (count && length && (length > .5 || this.blocker(i, count, ax, az))) {
      let crossing = 0, visible = 0;
      vx = ux;
      vz = uz;
      for (let k = 0; k < count; k++) {
        const j = this.nearby[k];
        if (this.arena.walls.length && !clearSegment(this.arena, x, z, this.x[j], this.z[j])) continue;
        visible++;
        // The cross product of unit headings measures sideways travel.
        // Use intentions so a stopped queue still has a direction.
        if (Math.abs(ux * this.aimZ[j] - uz * this.aimX[j]) > .8) crossing++;
        const rx = x - this.x[j], rz = z - this.z[j];
        const sep = Math.sqrt(rx * rx + rz * rz);
        // Less steering around neighbours already flowing along this leg.
        // Read only last tick's movement so both sides see the same history.
        const flow = Math.max(0, (this.lastX[j] * ux + this.lastZ[j] * uz) / this.distance[j]);
        const weight = this.closerToConflictingGoal(i, j, remainingSq) ? .5 : 1 - .4 * flow;
        // Traffic behind should be less able to push us into a queue.
        const forward = -(rx * ux + rz * uz);
        const facing = 1 + .25 * Math.min(0, forward / sep);
        const pressure = weight * facing * Math.max(0, (2 - sep) * 2) / sep;
        vx += rx * pressure;
        vz += rz * pressure;
        const side = rz * ux - rx * uz;
        const inPath = forward > 0 && Math.abs(side) < 1.4;
        if (sep < closest && (inPath || pressure > 0)) {
          closest = sep;
          nearest = j + 1;
        }
        if (inPath) {
          const turn = weight * (side < -.25 ? -1 : 1) * (.9 - Math.abs(side) * .6) *
            Math.max(0, Math.min(1, 2.8 - sep));
          vx -= turn * uz;
          vz += turn * ux;
        }
      }
      // Bear right when surrounded by crossing traffic. Keep ordinary
      // pairwise steering in sparse groups. This changes only preference.
      if (visible >= 4 && 2 * crossing > visible) {
        vx -= 2 * uz;
        vz += 2 * ux;
      }
      // Keep a forward preference when a direct step fits. Otherwise
      // allow pressure to make us yield, even backwards.
      const forward = vx * ux + vz * uz;
      if (forward < .2 && !this.blocker(i, count, ux * step, uz * step)) {
        vx += (.2 - forward) * ux;
        vz += (.2 - forward) * uz;
      }
      // Ease off under pressure. Limit the preferred backward component
      // to a quarter of cruising speed before blending with the last step.
      // Sweeps still have the final say and can stop a shape immediately.
      const retreat = -(vx * ux + vz * uz);
      const scale = step / Math.max(.8, Math.sqrt(vx * vx + vz * vz), retreat / .25);
      vx = .4 * vx * scale + .6 * this.lastX[i];
      vz = .4 * vz * scale + .6 * this.lastZ[i];
    }
    const reason = this.steer(i, count, ux, uz, vx, vz);
    // Measure sustained progress against the closest approach to this
    // waypoint. A small avoidance nudge alone doesn't clear a queue.
    const rx = path[0].x - (x + this.dx[i]), rz = path[0].z - (z + this.dz[i]);
    const left = Math.sqrt(rx * rx + rz * rz);
    if (!left || (!reason && !nearest) || left <= this.best[i] - .02) {
      this.best[i] = left;
      this.blockedBy[i] = this.waitTicks[i] = 0;
      if (this.dx[i] || this.dz[i]) this.moving++;
    } else {
      this.blockedBy[i] = reason || nearest;
      this.waitTicks[i]++;
    }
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
    // Freeze the previous displacements before reusing the proposal arrays.
    this.lastX.set(this.dx);
    this.lastZ.set(this.dz);
    if (override) this.lastX[override.entity - 1] = this.lastZ[override.entity - 1] = 0;
    this.dx.fill(0);
    this.dz.fill(0);
    this.moving = 0;
    for (let i = 0; i < n; i++) {
      // Freeze everyone's route direction before any neighbour reads it.
      this.aim(i);
      const cell = this.cell(i);
      this.next[i] = this.cells[cell];
      this.cells[cell] = i;
    }
    // Rotate priority deterministically. Earlier movers must be safe
    // even if later ones stand still. Later movers sweep against the
    // earlier accepted velocities. A zero step is always safe.
    for (let k = 0; k < n; k++) this.propose((k + this.tick) % n);
    for (let i = 0; i < n; i++) {
      const x = this.x[i], z = this.z[i];
      const tx = x + this.dx[i], tz = z + this.dz[i];
      this.x[i] = tx;
      this.z[i] = tz;
      const path = this.paths[i];
      if (tx !== path[0].x || tz !== path[0].z) {
        // Repair only the accepted move. Keep the original route suffix
        // and goal, and never count the detour as a completed trip.
        if (this.arena.walls.length && !clearSegment(this.arena, tx, tz, path[0].x, path[0].z)) {
          const via = rejoin(this.arena, { x: tx, z: tz }, path[0], { x, z });
          this.paths[i] = [via, ...path];
          this.best[i] = Infinity;
        }
        continue;
      }
      this.best[i] = Infinity;
      if (path.length > 1) {
        this.paths[i] = path.slice(1);
      } else {
        this.completed++;
        const goal = nextGoal(this.arena, i + 1, ++this.trips[i], path[0]);
        this.paths[i] = plan(this.arena, path[0], goal, true, i + 1)!;
      }
    }
    this.tick++;
  }

  hashInto(hash: Hash) {
    hash.update(JSON.stringify([this.arena.revision, this.tick, this.completed, this.moving]));
    // dx/dz are the only velocity history carried into the next tick.
    for (const values of [this.x, this.z, this.blockedBy, this.waitTicks, this.trips, this.best, this.dx, this.dz]) {
      hash.update(values);
    }
    // Do not depend on object property insertion order across transports.
    for (const path of this.paths) {
      hash.update(JSON.stringify(path.map(p => p.passRadius === undefined ? [p.x, p.z] : [p.x, p.z, p.passRadius])));
    }
  }
}
