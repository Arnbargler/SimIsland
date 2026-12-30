import type { Hash } from 'node:crypto';
import type { VehicleObstacles } from './vehicleObstacles.js';
import type { Waypoint } from './navigation.js';
import type { Point } from './world.js';
import { chooseVisit, rejoinWalk, startCrossing, type Traverse, walkRoute } from './walking.js';
import { WalkProgress } from './progress.js';
import { inside } from './walkSurface.js';
import { sample } from './sample.js';
import { CONTROL_WAIT, HZ, type PedestrianStats } from './protocol.js';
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

// Vehicle obstacles use negative codes below -1 inside the pedestrian solver.
// The mixed session translates these to stable, shared IDs for observers.
export interface RoadTraffic {
  readonly obstacles?: VehicleObstacles;
  obstruction(i: number, dx: number, dz: number): number;
  waitForSignal?(i:number,ux:number,uz:number,routeX:number,routeZ:number):boolean;
  avoid?(i: number, dx: number, dz: number, step: number, ux: number, uz: number): (Point & { vehicle: number }) | undefined;
}

export class Crowd {
  private traffic?: RoadTraffic;
  // Managed residents use the same walker solver while outside a vehicle.
  // 0 = ordinary trip, 1 = walking to a task, 2 = visiting, 3 = aboard.
  readonly activity?: Uint8Array;
  aboard(i: number) { return this.activity?.[i] === 3; }
  private idle(i: number) { return (this.activity?.[i] ?? 0) >= 2; }

  task(i: number, route: Waypoint[], activity: 0 | 1 | 2 | 3) {
    this.activity![i] = activity;
    this.paths[i] = route;
    this.best[i] = Infinity;
    this.dx[i] = this.dz[i] = this.lastX[i] = this.lastZ[i] = 0;
    this.waitTicks[i] = this.blockedBy[i] = 0;
    if (this.visits) {
      this.visits.remaining[i] = 0;
      this.visits.crossing[i] = null;
    }
  }
  displacement(i: number) { return { x: this.dx[i], z: this.dz[i] }; }

  tick = 0;
  moving = 0;
  completed = 0;
  readonly visits?: {
    destination: Int32Array;
    remaining: Uint32Array;
    crossing: (Traverse | null)[];
    crossings: number;
    unmarkedCrossings: number;
  };
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly blockedBy: Int32Array;
  readonly waitTicks: Uint32Array;
  readonly trips: Uint32Array;
  readonly progress?: WalkProgress;
  private readonly lotSteering: boolean;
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
    if (arena.scenario.drive?.occupants || arena.scenario.drive?.transit) this.activity = new Uint8Array(n);
    this.lotSteering = !!arena.walks && !arena.legacyLotReplay;
    if (arena.walks) {
      if (this.lotSteering) this.progress = new WalkProgress(arena);
      this.visits = { destination: arena.walks.destinations.slice(), remaining: new Uint32Array(n),
        crossing: Array(n).fill(null), crossings: 0, unmarkedCrossings: 0 };
    }
    this.distance = Float64Array.from(this.x, (_, i) => (arena.ground
      ? 1.15 + .65 * sample(arena.scenario.seed, i + 1, 0, 1) : speed(arena.scenario.seed, i + 1)) / HZ);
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
    this.cellSize = arena.ground ? 1.8 : arena.radius * 4 + 2 * Math.max(...this.distance);
    const { minX, maxX, minZ, maxZ } = arena.bounds;
    this.stride = Math.ceil((maxX - minX) / this.cellSize) + 2;
    this.cells = new Int32Array(this.stride * (Math.ceil((maxZ - minZ) / this.cellSize) + 2));
    this.next = new Int32Array(n);
    this.nearby = new Int32Array(n);
  }

  route(entity: number): Waypoint[] { return this.paths[entity - 1]; }
  goal(entity: number): Point { return this.paths[entity - 1].at(-1)!; }

  pedestrianStats(): PedestrianStats | undefined {
    if (!this.visits) return;
    let visiting = 0, offPavement = 0, riding = 0;
    const { preferred } = this.arena.ground!;
    for (let i = 0; i < this.x.length; i++) {
      if (this.aboard(i)) { riding++; continue; }
      if (this.activity?.[i] === 2) visiting++;
      if (!inside(preferred, this.x[i], this.z[i])) offPavement++;
    }
    for (const ticks of this.visits.remaining) if (ticks) visiting++;
    return { walking: this.x.length - visiting - riding, visiting, ...(this.activity && { riding }), offPavement, crossings: this.visits.crossings, unmarkedCrossings: this.visits.unmarkedCrossings,
      arrivals: this.completed, unreachableLots: this.arena.walks!.unreachableLots,
      ...(this.progress && { progress: this.progress.summary() }) };
  }

  private depart(i: number) {
    const walks = this.arena.walks!, { destination } = this.visits!;
    const lot = destination[i], node = walks.entrances.find(e => e.id === lot)!.node;
    const origin = { node, lot }, seed = this.arena.scenario.seed;
    const trip = chooseVisit(walks, origin, seed, i + 1, this.trips[i]);
    destination[i] = trip.destination;
    this.paths[i] = walkRoute(walks, this.goal(i + 1), origin, trip.destination, trip.goal, seed, i + 1);
    this.lastX[i] = this.lastZ[i] = 0;
  }

  private cell(x: number, z: number) {
    const { minX, minZ } = this.arena.bounds;
    return 1 + Math.floor((x - minX) / this.cellSize) +
      this.stride * (1 + Math.floor((z - minZ) / this.cellSize));
  }

  private neighbours(i: number) {
    const cell = this.cell(this.x[i], this.z[i]);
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
    if (this.traffic) {
      const vehicle = this.traffic.obstruction(i, dx, dz);
      if (vehicle) return -1 - vehicle;
    }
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
    // Straight kerbs, pads and bounds are axis-aligned. Score both
    // axis projections as well as the usual headings to catch a slide
    // along a straight wall. Every candidate still sweeps the actual
    // collision tiles, including rounded corners and sloped kerbs.
    const slide = reason === -1 && (this.arena.district || this.visits);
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

  // A temporary gap in a crowd can close before the walker reaches it.
  // Inspect only cells touching the guide, using the common pre-step poses.
  private occupied(i: number, p: Point) {
    const cell = this.cell(p.x, p.z), space = (2 * this.arena.radius) ** 2;
    for (let row = cell - this.stride; row <= cell + this.stride; row += this.stride) {
      for (let k = row - 1; k <= row + 1; k++) {
        for (let j = this.cells[k]; j >= 0; j = this.next[j]) {
          if (i !== j && (this.x[j] - p.x) ** 2 + (this.z[j] - p.z) ** 2 < space) return true;
        }
      }
    }
    return false;
  }

  private aim(i: number) {
    let path = this.paths[i];
    const x = this.x[i], z = this.z[i];
    const obstacles = this.traffic?.obstacles;
    // A moving queue can invalidate a previously safe temporary route.
    // Drop only its temporary prefix, never the original trip or its goal.
    if (obstacles && path[0].detour) {
      let k = 0;
      while (k + 1 < path.length && path[k].detour) k++;
      // Keep a guide around a wall or door jamb when a neighbour
      // temporarily occupies it. A straight rejoin would hit the wall.
      if (!obstacles.valid(x, z, path) || (this.occupied(i, path[0]) &&
          clearSegment(this.arena, x, z, path[k].x, path[k].z))) {
        path = this.paths[i] = path.slice(k);
        this.best[i] = Infinity;
      }
    }
    // Gate waypoints guide a stream. Skip one when close enough to see
    // the next leg. Only actual arrival at the final point earns a trip.
    while (path.length > 1) {
      const ax = path[0].x - x, az = path[0].z - z;
      // A walker who passed a guide to avoid someone can rejoin the
      // next leg anywhere along it without doubling back to the paint.
      const passed = path[0].detour ? false : this.visits
        ? (path[1].x - x) ** 2 + (path[1].z - z) ** 2 < (path[1].x - path[0].x) ** 2 + (path[1].z - path[0].z) ** 2
        : !this.arena.district && Math.abs(path[0].x) <= approach && ax * (path[1].x - path[0].x) < 0;
      const reach = path[0].passRadius ?? 5;
      if ((!passed && ax * ax + az * az > reach * reach) ||
          !clearSegment(this.arena, x, z, path[1].x, path[1].z) ||
          (path[1].detour && obstacles && !obstacles.clear(x, z, path[1]))) break;
      this.best[i] = Infinity;
      this.waitTicks[i] = 0;
      path = this.paths[i] = path.slice(1);
    }
    const target = obstacles?.guide(x, z, path) ?? path[0];
    const ax = target.x - x, az = target.z - z;
    const length = Math.sqrt(ax * ax + az * az);
    this.aimX[i] = length ? ax / length : 0;
    this.aimZ[i] = length ? az / length : 0;
  }

  // Local steering sees one or two bodies. When a whole group is
  // standing across the route, look along the row for a gap wide enough
  // to pass. The row can extend past a kerb or the edge of the stripes.
  private skirtGroup(i: number) {
    const path = this.paths[i];
    if (path[0].detour || this.visits?.remaining[i]) return;
    const x = this.x[i], z = this.z[i], ux = this.aimX[i], uz = this.aimZ[i];
    const count = this.neighbours(i);
    const diameter = 2 * this.arena.radius;
    let front = Infinity;
    for (let k = 0; k < count; k++) {
      const j = this.nearby[k], dx = this.x[j] - x, dz = this.z[j] - z;
      const d = dx * ux + dz * uz;
      if (d < .4 || d >= front || Math.abs(dz * ux - dx * uz) >= diameter) continue;
      if (this.lastX[j] ** 2 + this.lastZ[j] ** 2 < (.3 * this.distance[j]) ** 2) front = d;
    }
    if (!Number.isFinite(front)) return;
    // Look through intermediate guides covered by the group. The final
    // destination must stay in the route, even if someone occupies it.
    let resume = 0;
    while (resume < path.length && (path[resume].x - x) * ux + (path[resume].z - z) * uz < front + .6) resume++;
    if (resume === path.length) return;
    const row: number[] = [];
    for (let j = 0; j < this.x.length; j++) {
      if (j === i) continue;
      const dx = this.x[j] - x, dz = this.z[j] - z;
      if (Math.abs(dx * ux + dz * uz - front) > diameter) continue;
      if (this.lastX[j] ** 2 + this.lastZ[j] ** 2 < (.4 * this.distance[j]) ** 2) row.push(dz * ux - dx * uz);
    }
    if (row.length < 2) return;
    row.sort((a, b) => Math.abs(a) - Math.abs(b));
    let lo = 0, hi = 0, members = 0;
    for (const side of row) {
      if (side < lo - diameter || side > hi + diameter) continue;
      members++;
      lo = Math.min(lo, side - diameter);
      hi = Math.max(hi, side + diameter);
    }
    if (members < 2) return;
    const obstacles = this.traffic?.obstacles;
    const clear = (a: Point, b: Point) => clearSegment(this.arena, a.x, a.z, b.x, b.z) &&
      (!obstacles || obstacles.clear(a.x, a.z, b));
    let best = Infinity, bypass: Waypoint[] | undefined;
    for (const side of [hi + .26, lo - .26]) {
      const at = (d: number): Waypoint => ({ x: x + ux * d - uz * side, z: z + uz * d + ux * side,
        detour: true, passRadius: .27 });
      const a = at(Math.max(0, front - 1)), b = at(front + 1);
      if (obstacles && (this.occupied(i, a) || this.occupied(i, b))) continue;
      const cost = Math.abs(side) + (inside(this.arena.ground!.asphalt, a.x, a.z) ? 1 : 0);
      if (cost >= best || !clear({ x, z }, a) || !clear(a, b) || !clear(b, path[resume])) continue;
      best = cost;
      bypass = [a, b];
    }
    if (!bypass) return;
    this.paths[i] = [...bypass, ...path.slice(resume)];
    this.best[i] = Infinity;
    this.aim(i);
  }

  private propose(i: number) {
    const path = this.paths[i];
    const x = this.x[i], z = this.z[i];
    const ax = path[0].x - x, az = path[0].z - z;
    const remainingSq = ax * ax + az * az;
    const length = Math.sqrt(remainingSq);
    const count = this.neighbours(i);
    if (this.best[i] === Infinity) this.best[i] = length;
    // Walking over grass costs time. A kerb or painted stripe never
    // rejects a motion candidate, even well outside the planned route.
    const ground = this.arena.ground;
    const grass = ground && !inside(ground.preferred, x, z) && !inside(ground.asphalt, x, z);
    const step = this.distance[i] * (grass ? .8 : 1);
    const ux = this.aimX[i], uz = this.aimZ[i];
    if(this.traffic?.waitForSignal?.(i,ux,uz,length?ax/length:0,length?az/length:0)){
      this.blockedBy[i]=CONTROL_WAIT;this.waitTicks[i]++;return;
    }
    let vx = length > step ? ux * step : ax, vz = length > step ? uz * step : az;
    let nearest = 0, closest = Infinity;
    // Settle directly only with room for the whole final half metre.
    // Checking just one step here lets two neighbours alternate between
    // closing in on conflicting goals and backing away from contact.
    if (ground && count && length && (length > .45 || this.blocker(i, count, ax, az))) {
      // Resolve personal space in metres and anticipate opposing walkers.
      // Approach slowly behind a queue. Do not push a stopped queue into
      // a crossing or into the side of an entrance.
      let slow = 1, turn = 0, pushX = 0, pushZ = 0;
      for (let k = 0; k < count; k++) {
        const j = this.nearby[k];
        const rx = x - this.x[j], rz = z - this.z[j];
        const sep = Math.sqrt(rx * rx + rz * rz);
        const ahead = -(rx * ux + rz * uz), side = rz * ux - rx * uz;
        const facing = ux * this.aimX[j] + uz * this.aimZ[j];
        // Let the trailing walker yield. Pressure from a follower should
        // never steer the leader into the jamb. Ignore neighbours separated
        // by a wall for steering only. Body sweeps still apply to everyone.
        if (this.lotSteering && ((ahead <= 0 && facing > .5) ||
            !clearSegment(this.arena, x, z, this.x[j], this.z[j]))) continue;
        const pressure = Math.max(0, .8 - sep) * (ahead > 0 ? 5 : 3.5) / sep;
        pushX += rx * pressure;
        pushZ += rz * pressure;
        if (ahead > 0 && Math.abs(side) < .77) {
          const close = Math.min(1, (this.cellSize - sep) * 1.5);
          const weight = (1 - .8 * Math.max(0, facing)) * close;
          turn += (side < -.29 ? -1 : 1) * (1.22 - Math.abs(side) * 1.54) * weight;
          slow = Math.min(slow, Math.max(.15, (sep - .63 + .75 * Math.abs(side)) * 2.6));
        }
        if (sep < closest && (ahead > 0 || pressure > 0)) { closest = sep; nearest = j + 1; }
      }
      vx = ux * slow - uz * turn + pushX;
      vz = uz * slow + ux * turn + pushZ;
      const scale = step / Math.max(1, Math.sqrt(vx * vx + vz * vz));
      vx = .4 * vx * scale + .6 * this.lastX[i];
      vz = .4 * vz * scale + .6 * this.lastZ[i];
      const limit = Math.min(1, step / Math.hypot(vx, vz));
      vx *= limit;
      vz *= limit;
    } else if (!ground && count && length && (length > .5 || this.blocker(i, count, ax, az))) {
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
    // A step away is a steering preference. It must fit between the
    // neighbours and walls just like any other proposed walking step.
    const away = this.traffic?.avoid?.(i, vx, vz, step, ux, uz);
    if (away) {
      vx = away.x;
      vz = away.z;
      nearest = -1 - away.vehicle;
    }
    const reason = this.steer(i, count, ux, uz, vx, vz);
    // Measure sustained progress against the closest approach to this
    // waypoint. A small avoidance nudge alone doesn't clear a queue.
    const rx = path[0].x - (x + this.dx[i]), rz = path[0].z - (z + this.dz[i]);
    const left = Math.sqrt(rx * rx + rz * rz);
    const progress = ground ? step * .2 : .02;
    if (!left || (!reason && !nearest) || left <= this.best[i] - progress) {
      this.best[i] = left;
      this.blockedBy[i] = this.waitTicks[i] = 0;
      if (this.dx[i] || this.dz[i]) this.moving++;
    } else {
      this.blockedBy[i] = reason || nearest;
      this.waitTicks[i]++;
    }
  }

  step(override?: Override, traffic?: RoadTraffic) {
    this.traffic = traffic;
    const n = this.x.length;
    if (override) {
      if (this.visits) throw new Error('Lot trips cannot be redirected.');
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
      if (this.aboard(i)) continue;
      // Freeze everyone's route direction before any neighbour reads it.
      if (this.visits?.remaining[i]) {
        this.visits.remaining[i]--;
        if (!this.visits.remaining[i]) this.depart(i);
      }
      const cell = this.cell(this.x[i], this.z[i]);
      this.next[i] = this.cells[cell];
      this.cells[cell] = i;
    }
    for (let i = 0; i < n; i++) if (!this.aboard(i)) this.aim(i);
    if (this.arena.ground && this.tick) for (let i = 0; i < n; i++) if (!this.idle(i)) this.skirtGroup(i);
    // Rotate priority deterministically. Earlier movers must be safe
    // even if later ones stand still. Later movers sweep against the
    // earlier accepted velocities. A zero step is always safe.
    for (let k = 0; k < n; k++) {
      const i = (k + this.tick) % n;
      if (!this.idle(i) && !this.visits?.remaining[i]) this.propose(i);
    }
    for (let i = 0; i < n; i++) {
      // Visitors keep their position, identity and collision body.
      if (this.idle(i) || this.visits?.remaining[i]) continue;
      const x = this.x[i], z = this.z[i];
      const tx = x + this.dx[i], tz = z + this.dz[i];
      this.x[i] = tx;
      this.z[i] = tz;
      const path = this.paths[i];
      if (this.visits) {
        const ground = this.arena.ground!, entry = this.visits.crossing[i];
        if (inside(ground.asphalt, tx, tz)) {
          const marked = inside(ground.preferred, tx, tz);
          if (!entry) this.visits.crossing[i] = startCrossing(ground, tx, tz, marked);
          else if (!marked) entry.marked = false;
        } else if (entry) {
          if ((tx - entry.x) * entry.nx + (tz - entry.z) * entry.nz < 0) {
            this.progress?.crossed(entry);
            if (entry.marked) this.visits.crossings++;
            else this.visits.unmarkedCrossings++;
          }
          this.visits.crossing[i] = null;
        }
      }
      if (tx !== path[0].x || tz !== path[0].z) {
        // Repair only the accepted move. Keep the original route suffix
        // and goal, and never count the detour as a completed trip.
        if (this.arena.walls.length && !clearSegment(this.arena, tx, tz, path[0].x, path[0].z)) {
          const via: Waypoint = this.lotSteering ? rejoinWalk(this.arena, { x: tx, z: tz }, path[0], { x, z })
            : this.visits ? { x, z } : rejoin(this.arena, { x: tx, z: tz }, path[0], { x, z });
          if (via.detour && this.traffic?.obstacles && !this.traffic.obstacles.clear(tx, tz, via)) continue;
          this.paths[i] = [via, ...path];
          this.best[i] = Infinity;
        }
        continue;
      }
      this.best[i] = Infinity;
      if (path.length > 1) {
        this.paths[i] = path.slice(1);
      } else if (this.activity?.[i]) {
        // The transport controller handles the reached door or visit goal.
        this.blockedBy[i] = this.waitTicks[i] = 0;
      } else if (this.visits) {
        this.completed++;
        const trip = ++this.trips[i];
        this.visits.remaining[i] = HZ * 4 + Math.floor(HZ * 9 * sample(this.arena.scenario.seed, i + 1, trip, 8));
        this.waitTicks[i] = this.blockedBy[i] = 0;
      } else {
        this.completed++;
        const goal = nextGoal(this.arena, i + 1, ++this.trips[i], path[0]);
        this.paths[i] = plan(this.arena, path[0], goal, true, i + 1)!;
      }
    }
    this.tick++;
    this.progress?.step(this);
  }

  hashInto(hash: Hash) {
    if (this.activity) hash.update(this.activity);
    hash.update(JSON.stringify([this.arena.revision, this.tick, this.completed, this.moving]));
    // dx/dz are the only velocity history carried into the next tick.
    for (const values of [this.x, this.z, this.blockedBy, this.waitTicks, this.trips, this.best, this.dx, this.dz]) {
      hash.update(values);
    }
    if (this.visits) {
      const { destination, remaining, crossing, crossings, unmarkedCrossings } = this.visits;
      hash.update(destination).update(remaining).update(JSON.stringify([crossings, unmarkedCrossings, crossing]));
      // A kilometre of sidewalk can involve hundreds of guides. Hash
      // exact numeric values in batches without stringifying every leg
      // at each one-second checkpoint. Preserve legacy recordings below.
      const buffer = new Float64Array(8192);
      let used = 0;
      for (const path of this.paths) {
        buffer[used++] = path.length;
        for (const p of path) {
          if (used + 3 > buffer.length) {
            hash.update(buffer.subarray(0, used));
            used = 0;
          }
          buffer[used++] = p.x;
          buffer[used++] = p.z;
          // Earlier recordings had one detour radius. Modern routes
          // distinguish a turn around a wall from a group bypass.
          const radius = p.passRadius ?? -1;
          buffer[used++] = p.detour ? -2 - (this.lotSteering ? radius : 0) : radius;
        }
        if (used === buffer.length) {
          hash.update(buffer);
          used = 0;
        }
      }
      hash.update(buffer.subarray(0, used));
      return;
    }
    // Do not depend on object property insertion order across transports.
    for (const path of this.paths) {
      hash.update(JSON.stringify(path.map(p => p.detour ? [p.x, p.z, p.passRadius, true] : p.passRadius === undefined ? [p.x, p.z] : [p.x, p.z, p.passRadius])));
    }
  }
}
