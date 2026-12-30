import { corners, overlaps, polygon } from './geometry.js';
import {
  divisions, halfStreet, junctionReach, laneWidth, outerLane, roadSections, stopDistance, streetPoint,
  type compileNetwork, type Road,
} from './network.js';
import { pathMetrics } from './roadPath.js';
import type { Point } from './world.js';

type Network = ReturnType<typeof compileNetwork>;
export type Junction = Network['junctions'][number];

// Design examples in metres. Lock is the equivalent single front wheel angle in degrees.
export const vehicles = [
  { name: 'Small car',   width: 1.72, wheelbase: 2.45, front: .77, rear: .73, lock: 35 },
  { name: 'Sedan',       width: 1.88, wheelbase: 2.83, front: .94, rear: 1.03, lock: 35 },
  { name: 'Pickup',      width: 2.04, wheelbase: 3.70, front: .95, rear: 1.35, lock: 35 },
  { name: 'Minibus',     width: 2.10, wheelbase: 3.50, front: 1.00, rear: 1.50, lock: 36, passengers: 9 },
  { name: 'Fire engine', width: 2.50, wheelbase: 5.15, front: 1.10, rear: 2.75, lock: 38 },
];
type Vehicle = typeof vehicles[number];
// Replay profiles are immutable snapshots. Simulation and verification are
// synchronous within a worker, so an archived profile can be scoped to an
// individual generation/step without changing the live catalogue.
const currentEngine=vehicles[4];
const archivedEngine={...currentEngine,front:2.25};
export function withEngineGeometry<T>(archived:boolean,work:()=>T):T {
  const previous=vehicles[4];
  vehicles[4]=archived?archivedEngine:currentEngine;
  try { return work(); } finally { vehicles[4]=previous; }
}


export function biasLimit(vehicle: Vehicle) {
  // Leave 20 cm on either side, rounded down to a 5 cm slider increment.
  return Math.floor(((laneWidth - vehicle.width) / 2 - .2) * 20 + 1e-8) / 20;
}

function offset(p: Point, d: Point, ahead: number, right = 0): Point {
  return { x: p.x + ahead * d.x - right * d.z, z: p.z + ahead * d.z + right * d.x };
}

export function directedLanes(network: Network, bias = 0, allLanes = false) {
  const joined = new Set(network.junctions.map(j => j.id));
  const roads = new Map(network.passages.map(p => [p.road.id, p.road]));
  return network.links.flatMap(link => {
    const road = roads.get(link.road)!;
    const start = link.start + (joined.has(link.from) ? stopDistance : 0);
    const end = link.end - (joined.has(link.to) ? stopDistance : 0);
    const count = Math.max(1, Math.ceil((end - start) / 2));
    return [1, -1].flatMap(sign => (allLanes && road.lanes === 4 ? [0, 1] : [0]).map(index => {
      const side = road.path || road.axis === 'x' ? sign : -sign;
      const across = side * (outerLane(road) - index * laneWidth + bias);
      function direction(at: number) {
        if (!road.path) return road.axis === 'x' ? { x: sign, z: 0 } : { x: 0, z: sign };
        // A path's positive normal is always on its right. Rotate the
        // travel-side normal back to the tangent at this particular end.
        const centre = streetPoint(road, at, 0), right = streetPoint(road, at, side);
        return { x: right.z - centre.z, z: centre.x - right.x };
      }
      const points = Array.from({ length: count + 1 }, (_, i) =>
        streetPoint(road, i === count ? end : start + (end - start) * i / count, across));
      if (sign < 0) points.reverse();
      return { index, from: sign > 0 ? link.from : link.to, to: sign > 0 ? link.to : link.from,
        heading: direction(sign > 0 ? start : end), endHeading: direction(sign > 0 ? end : start), points };
    }));
  });
}
type Lane = ReturnType<typeof directedLanes>[number];

function compass(d: Point) {
  return d.x ? d.x > 0 ? 'E' : 'W' : d.z > 0 ? 'S' : 'N';
}

export function movements(lanes: Lane[], junction: Junction) {
  const exits = lanes.filter(l => l.from === junction.id);
  return lanes.filter(l => l.to === junction.id).flatMap(entry =>
    exits.filter(exit => exit.to !== entry.from).map(exit => {
      const d = entry.endHeading, e = exit.heading;
      const sign = d.x * e.z - d.z * e.x;
      const kind = sign > 0 ? 'Right' : sign < 0 ? 'Left' : 'Through';
      const label = compass({ x: -d.x, z: -d.z }) + ' → ' + compass(e) + ' · ' + kind;
      return { junction, entry, exit, sign, label };
    }));
}
type Movement = ReturnType<typeof movements>[number];

function rectangle(p: Point, d: Point, back: number, front: number, left: number, right: number) {
  return polygon([offset(p, d, back, left), offset(p, d, front, left),
    offset(p, d, front, right), offset(p, d, back, right)]);
}

export function vehicleBody(p: Point, heading: Point, vehicle: Vehicle) {
  return rectangle(p, heading, -vehicle.rear, vehicle.wheelbase + vehicle.front,
    -vehicle.width / 2, vehicle.width / 2);
}

export function bendConflicts(road: Road): string[] {
  if (road.path) {
    const { radius, sweep } = pathMetrics(road.path);
    if (!sweep) return [];
    // A circular arc has constant steering and a constant radial body
    // envelope. Check both lanes across the entire piece, even when the
    // bend is shorter than a pair of junction approaches. The outside
    // boundary comes closest at the midpoint of each paved chord.
    const tiles = divisions(road);
    const chordFactor = Math.cos(sweep / (2 * tiles));
    const half = laneWidth / 2;
    return vehicles.filter(v => {
      const minimum = v.wheelbase / Math.tan(v.lock * Math.PI / 180);
      const reach = Math.max(v.wheelbase + v.front, v.rear);
      return (road.lanes===4?[radius-6,radius-2,radius+2,radius+6]:[radius-half,radius+half]).some(r =>
        r < minimum || v.width > laneWidth || Math.hypot(r + v.width / 2, reach) > (r + half) * chordFactor);
    }).map(v => v.name);
  }
  // Legacy cosine arches have varying curvature. Sample every 25 cm of
  // the chord between stop bars using the tangent at the centred rear axle.
  if (!road.bend) return [];
  const half = road.length / 2 - stopDistance, steps = Math.ceil(2 * half / .25);
  const reach = laneWidth / 2 + Math.max(...vehicles.map(v =>
    Math.hypot(Math.max(v.wheelbase + v.front, v.rear), v.width / 2)));
  const widest = Math.max(...vehicles.map(v => v.width));
  const issues = new Set<string>();
  for (const side of [-1, 1]) {
    const opposite = roadSections(road, 0, -side * laneWidth);
    const pavement = roadSections(road, side * laneWidth, side * halfStreet);
    const tiles = [...opposite, ...pavement].map(tile => ({
      tile, points: corners(tile),
      low: road.axis === 'x' ? tile.minX : tile.minZ,
      high: road.axis === 'x' ? tile.maxX : tile.maxZ,
    })).sort((a, b) => a.low - b.low);

    // Scan in increasing station order even in the reverse lane. Only
    // tiles within reach of a vehicle need a local clearance check.
    let first = 0;
    for (let i = 0; i <= steps; i++) {
      const u = half * (2 * i / steps - 1), along = road[road.axis] + u;
      const centre = streetPoint(road, u, 0), normal = streetPoint(road, u, side);
      const d = { x: normal.z - centre.z, z: centre.x - normal.x };
      const p = offset(centre, d, 0, laneWidth / 2);
      while (first < tiles.length && tiles[first].high < along - reach) first++;
      for (let k = first; k < tiles.length && tiles[k].low <= along + reach; k++) {
        const { tile, points } = tiles[k];
        // Project the tile once for the fleet. Run the same polygon test
        // as the inspector for any body these two axes cannot rule out.
        let left = Infinity, right = -Infinity, back = Infinity, front = -Infinity;
        for (const a of points) {
          const dx = a.x - p.x, dz = a.z - p.z;
          const lateral = dz * d.x - dx * d.z, forward = dx * d.x + dz * d.z;
          left = Math.min(left, lateral); right = Math.max(right, lateral);
          back = Math.min(back, forward); front = Math.max(front, forward);
        }
        if (left >= widest / 2 || right <= -widest / 2) continue;
        for (const v of vehicles) {
          if (left >= v.width / 2 || right <= -v.width / 2 ||
              back >= v.wheelbase + v.front || front <= -v.rear || issues.has(v.name)) continue;
          if (overlaps(vehicleBody(p, d, v), tile)) issues.add(v.name);
        }
      }
    }
  }
  return vehicles.filter(v => issues.has(v.name)).map(v => v.name);
}

// Choose the connector from the whole body's centred sweep. The outer
// front corner of a long vehicle can run wide even if its axle clears.
// A compound turn uses a tighter first arc and unwinds onto a tangent
// exit arc. Keep that choice fixed while testing different lane offsets.
interface Arc { radius: number; until: number }
const quarter = Math.PI / 2;
const degree = Math.PI / 180;
const wideTurns = {
  right: [{ radius: 6.7, until: 74 * degree }, { radius: 45, until: quarter }],
  left: [{ radius: 7, until: 72 * degree }, { radius: 56, until: quarter }],
};

function connector(sign: number, inset: number, vehicle: Vehicle): Arc[] {
  if (!sign) return [];
  const centred = junctionReach - sign * laneWidth / 2;
  const outer = Math.hypot(centred + vehicle.width / 2, vehicle.wheelbase + vehicle.front);
  const limit = sign > 0 ? junctionReach : junctionReach + laneWidth;
  if (outer > limit) return sign > 0 ? wideTurns.right : wideTurns.left;
  return [{ radius: junctionReach - inset, until: quarter }];
}

export function sweep(network: Network, movement: Movement, vehicle: Vehicle) {
  const { junction, entry, exit, sign } = movement;
  const d = entry.endHeading, e = exit.heading;
  const start = entry.points.at(-1)!, end = exit.points[0];
  // Work in a local frame aligned with the incoming and outgoing roads.
  const inset = (start.x - junction.x) * e.x + (start.z - junction.z) * e.z;
  const arcs = connector(sign, inset, vehicle);
  const radius = arcs[0]?.radius ?? Infinity;
  const minimum = vehicle.wheelbase / Math.tan(vehicle.lock * Math.PI / 180);
  const nose = vehicle.wheelbase + vehicle.front;
  const reach = stopDistance + nose;
  const approach = rectangle(junction, d, -reach, -junctionReach, -laneWidth, 0);
  const departure = rectangle(junction, e, junctionReach, reach, -laneWidth, 0);
  const nearby = network.sidewalks.filter(r => r.minX < junction.x + reach && r.maxX > junction.x - reach &&
    r.minZ < junction.z + reach && r.maxZ > junction.z - reach);

  // The whole oriented box is checked against the sidewalk tiles at each
  // pose. This catches a kerb cutting into the side between the axles.
  function inspect(p: Point, heading: Point, localRadius = Infinity) {
    const body = vehicleBody(p, heading, vehicle);
    const issues: string[] = [];
    if (localRadius < minimum) issues.push('Steering');
    if (nearby.some(tile => overlaps(body, tile))) issues.push('Kerb');
    if (overlaps(body, approach) || overlaps(body, departure)) issues.push('Opposing lane');
    return { p, heading, body, issues };
  }

  const samples: ReturnType<typeof inspect>[] = [];
  function line(p: Point, heading: Point, length: number) {
    const steps = Math.ceil(length / .25);
    for (let i = 0; i < steps; i++) samples.push(inspect(offset(p, heading, length * i / steps), heading));
  }

  if (!sign) line(start, d, 2 * stopDistance);
  else {
    // Integrate each arc in the two road directions. The total advance
    // defines the tangent points on both straights, including on a left turn.
    let advance = 0, turn = 0, angle = 0;
    for (const arc of arcs) {
      advance += arc.radius * (Math.sin(arc.until) - Math.sin(angle));
      turn += arc.radius * (Math.cos(angle) - Math.cos(arc.until));
      angle = arc.until;
    }
    const approachLength = stopDistance - inset - advance;
    const exitLength = stopDistance - inset - turn;
    line(start, d, approachLength);
    let origin = offset(start, d, approachLength);
    angle = 0;
    for (const arc of arcs) {
      const span = arc.until - angle;
      const steps = Math.ceil(span * Math.max(1 / degree, arc.radius / .25));
      const position = (a: number) => offset(offset(origin, d, arc.radius * (Math.sin(a) - Math.sin(angle))),
        e, arc.radius * (Math.cos(angle) - Math.cos(a)));
      for (let i = 0; i < steps; i++) {
        const a = angle + span * i / steps;
        const heading = offset({ x: 0, z: 0 }, d, Math.cos(a), sign * Math.sin(a));
        samples.push(inspect(position(a), heading, arc.radius));
      }
      origin = position(arc.until);
      angle = arc.until;
    }
    line(origin, e, exitLength);
  }
  samples.push(inspect(end, e));
  const issues = [...new Set(samples.flatMap(s => s.issues))];
  return { radius, exitRadius: arcs[1]?.radius, minimum, samples, issues };
}
