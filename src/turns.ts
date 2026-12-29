import { overlaps, polygon } from './geometry.js';
import { halfStreet, laneWidth, stopDistance, streetPoint, type compileNetwork } from './network.js';
import type { Point } from './world.js';

type Network = ReturnType<typeof compileNetwork>;
export type Junction = Network['junctions'][number];

// Design examples in metres. Lock is the equivalent single front wheel angle in degrees.
export const vehicles = [
  { name: 'Small car',   width: 1.72, wheelbase: 2.45, front: .77, rear: .73, lock: 35 },
  { name: 'Sedan',       width: 1.88, wheelbase: 2.83, front: .94, rear: 1.03, lock: 35 },
  { name: 'Pickup',      width: 2.04, wheelbase: 3.70, front: .95, rear: 1.35, lock: 35 },
  { name: 'Bus',         width: 2.55, wheelbase: 6.10, front: 2.55, rear: 3.35, lock: 36 },
  { name: 'Fire engine', width: 2.50, wheelbase: 5.15, front: 2.25, rear: 2.75, lock: 38 },
];
type Vehicle = typeof vehicles[number];

export function biasLimit(vehicle: Vehicle) {
  // Leave 20 cm on either side, rounded down to a 5 cm slider increment.
  return Math.floor(((laneWidth - vehicle.width) / 2 - .2) * 20 + 1e-8) / 20;
}

function offset(p: Point, d: Point, ahead: number, right = 0): Point {
  return { x: p.x + ahead * d.x - right * d.z, z: p.z + ahead * d.z + right * d.x };
}

export function directedLanes(network: Network, bias = 0) {
  const joined = new Set(network.junctions.map(j => j.id));
  const roads = new Map(network.passages.map(p => [p.road.id, p.road]));
  return network.links.flatMap(link => {
    const road = roads.get(link.road)!;
    const start = link.start + (joined.has(link.from) ? stopDistance : 0);
    const end = link.end - (joined.has(link.to) ? stopDistance : 0);
    const count = Math.ceil((end - start) / 2);
    return [1, -1].map(sign => {
      const heading = road.axis === 'x' ? { x: sign, z: 0 } : { x: 0, z: sign };
      const across = (heading.x - heading.z) * (laneWidth / 2 + bias);
      const points = Array.from({ length: count + 1 }, (_, i) =>
        streetPoint(road, start + (end - start) * i / count, across));
      if (sign < 0) points.reverse();
      return { from: sign > 0 ? link.from : link.to, to: sign > 0 ? link.to : link.from, heading, points };
    });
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
      const d = entry.heading, e = exit.heading;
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

// Sample rear axle poses between the lane ends. The two straights meet
// a quarter circle tangent to both and concentric with the inner kerb.
export function sweep(network: Network, movement: Movement, vehicle: Vehicle) {
  const { junction, entry, exit, sign } = movement;
  const d = entry.heading, e = exit.heading;
  const start = entry.points.at(-1)!, end = exit.points[0];
  const centre = offset(offset(junction, d, -halfStreet), e, halfStreet);
  const first = offset(start, d, stopDistance - halfStreet);
  const radius = sign ? Math.hypot(first.x - centre.x, first.z - centre.z) : Infinity;
  const minimum = vehicle.wheelbase / Math.tan(vehicle.lock * Math.PI / 180);
  const nose = vehicle.wheelbase + vehicle.front;
  const reach = stopDistance + nose;
  const approach = rectangle(junction, d, -reach, -halfStreet, -laneWidth, 0);
  const departure = rectangle(junction, e, halfStreet, reach, -laneWidth, 0);
  const nearby = network.sidewalks.filter(r => r.minX < junction.x + reach && r.maxX > junction.x - reach &&
    r.minZ < junction.z + reach && r.maxZ > junction.z - reach);

  // The whole oriented box is checked against the sidewalk tiles at each
  // pose. This catches a kerb cutting into the side between the axles.
  function inspect(p: Point, heading: Point, turning: boolean) {
    const body = rectangle(p, heading, -vehicle.rear, nose, -vehicle.width / 2, vehicle.width / 2);
    const issues: string[] = [];
    if (turning && radius < minimum) issues.push('Steering');
    if (nearby.some(tile => overlaps(body, tile))) issues.push('Kerb');
    if (overlaps(body, approach) || overlaps(body, departure)) issues.push('Opposing lane');
    return { p, heading, body, issues };
  }

  const samples: ReturnType<typeof inspect>[] = [];
  function line(p: Point, heading: Point, length: number) {
    const steps = Math.ceil(length / .25);
    for (let i = 0; i < steps; i++) samples.push(inspect(offset(p, heading, length * i / steps), heading, false));
  }

  if (!sign) line(start, d, 2 * stopDistance);
  else {
    const run = stopDistance - halfStreet;
    line(start, d, run);
    for (let i = 0; i < 90; i++) {
      const angle = sign * i * Math.PI / 180;
      const heading = offset({ x: 0, z: 0 }, d, Math.cos(angle), Math.sin(angle));
      samples.push(inspect(offset(centre, heading, 0, -sign * radius), heading, true));
    }
    line(offset(end, e, -run), e, run);
  }
  samples.push(inspect(end, e, false));
  const issues = [...new Set(samples.flatMap(s => s.issues))];
  return { radius, minimum, samples, issues };
}
