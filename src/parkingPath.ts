import { pack, sampleCourse, type DriveCourse, type DriveSample } from './driveCourse.js';
import { corners, overlaps } from './geometry.js';
import { halfStreet } from './network.js';
import { parkingFrame, turnRadius, type Bay, type ParkingLayout } from './parkingLayout.js';
import { footprint } from './roadSpace.js';
import { vehicles } from './turns.js';
import type { Rect } from './world.js';

const angle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const quarter = Math.PI / 2;
const increment = .12;

export interface Manoeuvre {
  bay: Bay;
  entry: DriveCourse;
  exit: DriveCourse;
  clearAt: number;
  mergeAt: number;
  forwardRoom: number;
}

function course(poses: DriveSample[], id: string): DriveCourse {
  const points: DriveSample[] = [];
  let length = 0;
  for (const pose of poses) {
    const previous = points.at(-1);
    if (previous) {
      const step = Math.hypot(pose.x - previous.x, pose.z - previous.z);
      if (step < 1e-8) continue;
      previous.curvature = angle(pose.heading - previous.heading) / step;
      length += step;
    }
    points.push({ ...pose, distance: length, curvature: 0 });
  }
  return { open: true, samples: pack(points), length, links: [{ id, start: 0, end: length }],
    junctions: [], turns: [], stops: [length] };
}

// Start on an actual lane sample, retaining the driver's lateral position.
// Derive the first radius from that pose so the axle ends on the driveway
// centreline. Never rotate a vehicle in place or bridge a gap with a snap.
function approach(site: ParkingLayout, p: DriveSample) {
  const frame = parkingFrame(site), start = frame.local(p), heading = angle(p.heading - site.heading);
  const radius = (site.throat - start.x) / (1 - Math.sin(heading));
  return { frame, start, heading, radius };
}

export function parkingGate(site: ParkingLayout, lane: DriveCourse, profile: number) {
  const { world } = parkingFrame(site);
  const goal = world(site.throat - turnRadius, 2), s = lane.samples;
  let nearest = -1, distance = Infinity;
  for (let i = 0; i < s.length; i++) {
    const squared = (s.x[i] - goal.x) ** 2 + (s.z[i] - goal.z) ** 2;
    if (squared < distance) { distance = squared; nearest = i; }
  }
  if (nearest < 0 || distance > 2.25) return;
  const station = s.distance[nearest], v = vehicles[profile];
  // The approach and the entire turn must be clear of either junction.
  const span = site.kind === 'double' ? 6.5 : 0;
  if (station < v.rear + 2 || station + turnRadius + span + 5 > lane.length) return;
  const { radius, heading, start } = approach(site, sampleCourse(lane, station));
  if (Math.abs(heading) > .32 || radius < v.wheelbase / Math.tan(v.lock * Math.PI / 180) + .05 ||
      start.z + radius * Math.cos(heading) > site.front + 4.3) return;
  return station;
}

export function parkingPath(site: ParkingLayout, bay: Bay, lane: DriveCourse, station: number,
                            profile: number): Manoeuvre | undefined {
  const v = vehicles[profile], nose = v.wheelbase + v.front;
  const p = sampleCourse(lane, station);
  const { frame, start, heading, radius } = approach(site, p);
  const poses: DriveSample[] = [p];
  let { x, z } = start, h = heading;
  let valid = true;
  function emit(a: number, b: number, yaw: number) {
    poses.push({ ...frame.world(a, b), heading: site.heading + yaw, distance: 0, curvature: 0, offset: 0,
      clearance: Math.min(1.65 - v.width / 2, 5.6 - (nose + v.rear) / 2) });
  }
  function straight(length: number) {
    if (length < -1e-6) { valid = false; return; }
    const n = Math.ceil(length / increment);
    const dx = length * Math.cos(h), dz = length * Math.sin(h);
    for (let k = 1; k <= n; k++) emit(x + dx * k / n, z + dz * k / n, h);
    x += dx; z += dz;
  }
  function arc(change: number, r = turnRadius) {
    const n = Math.ceil(r * Math.abs(change) / increment);
    const signed = Math.sign(change) * r;
    const cx = x - signed * Math.sin(h), cz = z + signed * Math.cos(h);
    for (let k = 1; k <= n; k++) {
      const a = h + change * k / n;
      x = cx + signed * Math.sin(a);
      z = cz - signed * Math.cos(a);
      emit(x, z, a);
    }
    h += change;
  }
  const centre = (nose - v.rear) / 2;
  if (site.kind === 'double') straight((bay.x - site.throat) / Math.cos(h));
  arc(quarter - h, radius);
  if (site.kind === 'single' || site.kind === 'double') {
    straight(bay.z - centre - z);
  } else {
    straight(site.aisle - turnRadius - z);
    arc(-quarter);
    if (site.kind === 'angled') {
      const a = bay.heading;
      const run = (bay.z - z - turnRadius * (1 - Math.cos(a))) / Math.sin(a);
      straight(bay.x - x - turnRadius * Math.sin(a) - run * Math.cos(a));
      arc(a);
      straight(run - centre);
    } else {
      // Two tangent opposite arcs move laterally from the aisle into a
      // long parallel bay, leaving the vehicle lined up with the aisle.
      const a = Math.acos(1 - (bay.z - z) / (2 * turnRadius));
      straight(bay.x - centre - x - 2 * turnRadius * Math.sin(a));
      arc(a);
      arc(-a);
    }
  }
  if (!valid || !Number.isFinite(x + z) ||
      Math.hypot(x + centre * Math.cos(h) - bay.x, z + centre * Math.sin(h) - bay.z) > .001) return;
  const id = 'parking/' + site.lot + '/' + bay.id;
  const entry = course(poses, id), exit = course(poses.reverse(), id);
  const s = entry.samples;
  let clearAt = 0, mergeAt = 0, forwardRoom = 0;
  const lock = Math.tan(v.lock * Math.PI / 180) / v.wheelbase;
  for (let i = 0; i < s.length; i++) {
    if (Math.abs(s.curvature[i]) > lock) return;
    const body = footprint({ x: s.x[i], z: s.z[i], heading: s.heading[i] }, profile);
    if (overlaps(body, site.frontage.pad, .12)) return;
    for (const corner of corners(body)) {
      const q = frame.local(corner);
      if (q.z < halfStreet + .5) {
        clearAt = s.distance[i];
        forwardRoom = Math.max(forwardRoom, q.x - start.x);
      }
      if (q.z < halfStreet + 1.5) mergeAt = s.distance[i];
    }
  }
  // Stop on the lot before backing across the sidewalk into a busy lane.
  // Allow for the front corner swinging outward during the turn.
  return { bay, entry, exit, clearAt: clearAt + .25,
    mergeAt: Math.max(0, exit.length - mergeAt - .25), forwardRoom: forwardRoom + .5 };
}

// Paths are sampled at most 12 cm apart. Pad the sampled body for its
// translation and corner swing when testing against a stationary vehicle.
export function passesParked(path: DriveCourse, profile: number, parked: Rect) {
  const s = path.samples;
  for (let i = 0; i < s.length; i++) {
    if (overlaps(footprint({ x: s.x[i], z: s.z[i], heading: s.heading[i] }, profile), parked, .22)) return false;
  }
  return true;
}
