import type { Arena } from './arena.js';
import { footprint } from './drive.js';
import type { Fleet } from './fleet.js';
import { corners } from './geometry.js';
import { insetLot } from './lots.js';
import { clearSegment, clearTiles, type Waypoint } from './navigation.js';
import type { Point, Rect } from './world.js';

// The same physical clearance is used by the final pedestrian sweep.
// A planning query may touch that limit without asking for an illegal step.
export const vehicleGap = .19;

// Read only the poses accepted by the fleet this tick. Never bake a car
// into the island or leave a corner in a walker's route after it drives off.
export class VehicleObstacles {
  private readonly bodies: Rect[] = [];
  private readonly stopped: Rect[] = [];
  private readonly padding: number;

  constructor(private readonly arena: Arena) {
    this.padding = arena.radius + vehicleGap - 1e-6;
  }

  update(fleet: Fleet) {
    this.bodies.length = this.stopped.length = 0;
    for (const d of fleet.drivers) {
      const box = footprint(d.pose, d.plan.profile);
      this.bodies.push(box);
      if (!d.speed) this.stopped.push(box);
    }
  }

  // Even a moving vehicle can cover a newly chosen crowd bypass.
  clear(x: number, z: number, to: Point) {
    return clearTiles(this.bodies, x, z, to.x, to.z, this.padding);
  }

  // Validate the whole temporary prefix, including the second point of
  // a group bypass. Original guides and the final destination are retained.
  valid(x: number, z: number, path: Waypoint[]) {
    for (const p of path) {
      if (!p.detour) break;
      if (!this.clear(x, z, p)) return false;
      x = p.x; z = p.z;
    }
    return true;
  }

  // Look only as far as the next obstruction. Compute a steering direction
  // around its actual rotated corners, allowing a sideways or backward first
  // step. Re-evaluate as the walker rounds a corner or the queue changes.
  guide(x: number, z: number, path: Waypoint[]): Point | undefined {
    const r = this.padding;
    for (const box of this.stopped) {
      if (x < box.minX - 2 || x > box.maxX + 2 || z < box.minZ - 2 || z > box.maxZ + 2) continue;
      let target = path[0];
      const obstacle = [box];
      if (clearTiles(obstacle, x, z, target.x, target.z, r)) continue;
      // A soft guide may itself be under a car. Look through it toward
      // the next leg, but never substitute for an actual trip destination.
      let k = 0;
      while (k + 1 < path.length && !clearTiles(this.stopped, target.x, target.z, target.x, target.z, r)) {
        target = path[++k];
      }
      const from = { x, z };
      // A circular body can graze a corner inside the square planning
      // margin. Allow a way out. The exact swept step still has veto.
      const startPad = clearTiles(this.stopped, x, z, x, z, r) ? r : this.arena.radius;
      const visible = (a: Point, b: Point, boxes = this.stopped) =>
        clearSegment(this.arena, a.x, a.z, b.x, b.z) &&
        clearTiles(boxes, a.x, a.z, b.x, b.z, a === from ? startPad : r);
      if (k && visible(from, target)) return target;
      // From a face, the shortest way past a rectangle needs at most
      // two corners. Check both sides against other vehicles and walls.
      const points = corners(insetLot(box, -r - .36));
      let best = Infinity, next: Point | undefined;
      for (const a of points) {
        if (!visible(from, a)) continue;
        const first = distance(from, a);
        // Only steer toward a. The final leg estimates which side to
        // take around this body. A second row of cars may need its own
        // manoeuvre once we get there, so it cannot veto both sides here.
        for (const b of points) {
          const cost = first + distance(a, b) + distance(b, target);
          if (cost >= best || (a !== b && !visible(a, b)) || !visible(b, target, obstacle)) continue;
          best = cost;
          next = a;
        }
      }
      return next;
    }
  }
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
