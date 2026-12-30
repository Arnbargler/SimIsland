import { corners, overlaps, polygon } from './geometry.js';
import { lotGeometry, sections } from './lots.js';
import { bounds, type IslandMap } from './map.js';
import { roadHalf, roadAsphalt, outerLane, sidewalkWidth, streetPoint, type compileNetwork, type Road } from './network.js';

type Network = ReturnType<typeof compileNetwork>;

// Keep the full fire engine clear of the opposing approach while its nose
// swings back onto the outbound lane. All dimensions are in metres.
const neck = 8, radius = 8, asphalt = 13;

function frame(road: Road, sign: number) {
  const end = sign * road.length / 2;
  const side = road.axis === 'x' ? sign : -sign;
  const origin = streetPoint(road, end, 0), right = streetPoint(road, end, side);
  const heading = Math.atan2(origin.x - right.x, right.z - origin.z);
  const c = Math.cos(heading), s = Math.sin(heading);
  const point = (x: number, z: number) => x === 0 ? streetPoint(road, end, side * z)
    : { x: origin.x + x * c - z * s, z: origin.z + x * s + z * c };
  return { point, heading };
}

// A short right swing, the long left arc around the bulb and a final
// right swing share tangent points. The first and last axle poses are
// on the original road end, facing opposite ways on different lanes.
export function turnaroundPath(road: Road, sign: number) {
  const { point, heading } = frame(road, sign);
  const lane = outerLane(road), swing = Math.acos((radius+lane)/(2*radius));
  const path = [];
  const step = .2;
  const line = Math.ceil(neck / step);
  for (let i = 0; i <= line; i++) {
    path.push({ ...point(neck * i / line, lane), heading, offset: 0 });
  }
  let x = neck, z = lane, angle = 0;
  for (const change of [swing, -Math.PI - 2 * swing, swing]) {
    const r = Math.sign(change) * radius;
    const n = Math.ceil(Math.abs(r * change) / step);
    const cx = x - r * Math.sin(angle), cz = z + r * Math.cos(angle);
    for (let i = 1; i <= n; i++) {
      const a = angle + change * i / n;
      x = cx + r * Math.sin(a);
      z = cz - r * Math.cos(a);
      path.push({ ...point(x, z), heading: heading + a, offset: 0 });
    }
    angle += change;
  }
  for (let i = line - 1; i >= 0; i--) {
    path.push({ ...point(neck * i / line, -lane), heading: heading - Math.PI, offset: 0 });
  }
  return path;
}

// A ring ends at the two edges of the attached road. Clip the inner
// and outer arcs separately so the entire sidewalk joins at the throat.
function bulb(road: Road, sign: number) {
  const { point } = frame(road, sign);
  const centre=neck+2*radius*Math.sin(Math.acos((radius+outerLane(road))/(2*radius)));
  function rim(r: number, width: number) {
    const angle = Math.PI - Math.asin(width / r);
    const arc = Array.from({ length: 49 }, (_, i) => {
      const a = angle * (1 - i / 24);
      return point(centre + r * Math.cos(a), r * Math.sin(a));
    });
    return [point(0, width), ...arc, point(0, -width)];
  }
  const inner = rim(asphalt, roadAsphalt(road));
  const outer = rim(asphalt + sidewalkWidth, roadHalf(road));
  const stripe = rim(asphalt - .2, roadAsphalt(road) - .2);
  const band = (edge: typeof inner) => inner.slice(1).map((p, i) =>
    polygon([inner[i], p, edge[i + 1], edge[i]]));
  const fill = (edge: typeof inner) => [
    polygon([edge[0], edge[1], edge.at(-2)!, edge.at(-1)!]), polygon(edge.slice(1, -1)),
  ];
  return { footprint: fill(outer), surface: fill(inner), sidewalk: band(outer), kerb: band(stripe) };
}

// Destination mode derives extra pavement only on clear ground. Keep
// authored roads and lots unchanged, including every original crossing.
// A rejected end remains closed to traffic. Road ID order breaks ties
// between two proposed bulbs that would otherwise occupy the same land.
export function addTurnarounds(map: IslandMap, network: Network): Set<string> {
  const available = new Set<string>();
  const open = network.passages.filter(p => p.openStart || p.openEnd);
  if (!open.length) return available;
  const roads = new Map(map.roads.map(r => [r.id, r]));
  const occupied = [...network.surfaces, ...network.sidewalks];
  for (const lot of map.lots) {
    const { footprint, walk, drive } = lotGeometry(roads.get(lot.road)!, lot);
    occupied.push(footprint, ...sections(walk));
    if (drive) occupied.push(...sections(drive));
  }
  for (const { road, openStart, openEnd } of open) for (const sign of [-1, 1]) {
    if (sign < 0 ? !openStart : !openEnd) continue;
    const { footprint, surface, sidewalk, kerb } = bulb(road, sign);
    if (footprint.some(tile => tile.minX < bounds.minX + 4 || tile.maxX > bounds.maxX - 4 ||
        tile.minZ < bounds.minZ + 4 || tile.maxZ > bounds.maxZ - 4 ||
        occupied.some(other => overlaps(tile, other)))) continue;
    occupied.push(...footprint);
    network.surfaces.push(...surface);
    network.barriers.push(...surface);
    network.sidewalks.push(...sidewalk);
    network.kerbs.push(...kerb);
    for (let i = 0; i < sidewalk.length; i += 4) {
      const [a, , c] = corners(sidewalk[i]);
      network.guides.push({ x: (a.x + c.x) / 2, z: (a.z + c.z) / 2 });
    }
    available.add((sign < 0 ? 'start-' : 'end-') + road.id);
  }
  return available;
}
