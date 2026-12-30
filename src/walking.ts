import { busLayouts } from './busLayout.js';
import { corners, planes } from './geometry.js';
import { insetLot, sections, type lotGeometry } from './lots.js';
import type { IslandMap } from './map.js';
import { clearSegment, type Waypoint } from './navigation.js';
import { roadAsphalt, pavementPoint, roadStation, sidewalkWidth, type compileNetwork, type Road } from './network.js';
import { sample } from './sample.js';
import { buildSurface, indexSurface, inside, onSurface, type WalkSurface } from './walkSurface.js';
import type { Point, Rect } from './world.js';

export const pedestrianRadius = .3;
const localRange = 14;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const mix = (a: Point, b: Point, t: number) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
const middle = (a: Point, b: Point) => mix(a, b, .5);
const clear = (s: WalkSurface, a: Point, b: Point, r = pedestrianRadius) => onSurface(s, a.x, a.z, b.x, b.z, r);

type Frontage = ReturnType<typeof lotGeometry>;
interface Entrance {
  id: number;
  node: number;
  door: Point;
  inside: Point;
  pad: Rect;
  next: Int32Array;
  direct: Int32Array;
}
type Physical = Parameters<typeof clearSegment>[0];
export interface Ground {
  preferred: WalkSurface;
  asphalt: WalkSurface;
  roads: Road[];
  crossings: { area: Rect; tiles: Rect[] }[];
}
interface Origin { node: number; lot?: number }

export interface Walks {
  physical: Physical;
  surface: WalkSurface;
  nodes: Point[];
  entrances: Entrance[];
  stops?: Entrance[];
  junctions: Point[];
  origins: Origin[];
  destinations: Int32Array;
  unreachableLots: number;
}

// Sample the middle of each *drawn* sidewalk, including the small tiles
// around junctions. Subdivide long straight pieces along their long axis.
function sidewalkNodes(tiles: Rect[]) {
  const points: Point[] = [];
  for (const tile of tiles) {
    const [a, b, c, d] = corners(tile);
    const across = distance(a, b) > distance(b, c);
    const start = across ? middle(a, d) : middle(a, b);
    const end = across ? middle(b, c) : middle(d, c);
    const n = Math.max(1, Math.ceil(distance(start, end) / 4));
    for (let i = 0; i < n; i++) points.push(mix(start, end, (i + .5) / n));
  }
  return points;
}

// Resolve all approaches to one entrance once at map generation. A queue
// relaxes the short weighted links in stable order. -1 means unreachable.
function towards(links: number[][], goal: number, large: boolean, relaxed = false) {
  const next = new Int32Array(links.length).fill(-1);
  const cost = new Float64Array(links.length).fill(Infinity);
  const queued = new Uint8Array(links.length);
  // Each guide can be pending only once. Reuse the space when a cheaper
  // route reopens one instead of appending every update to a growing list.
  const queue = new Int32Array(links.length + 1);
  queue[0] = goal;
  cost[goal] = 0;
  next[goal] = goal;
  for (let head = 0, tail = 1; head !== tail;) {
    const i = queue[head], edges = links[i];
    head = (head + 1) % queue.length;
    queued[i] = 0;
    for (let e = 0; e < edges.length; e += 3) {
      const j = edges[e], d = cost[i] + edges[e + (relaxed ? 2 : 1)];
      if (d + 1e-8 >= cost[j]) continue;
      cost[j] = d;
      next[j] = i;
      if (queued[j]) continue;
      queued[j] = 1;
      // Process nearby improvements first on larger maps. Retain FIFO
      // tie breaks for every map supported by earlier replay versions.
      if (large && head !== tail && d < cost[queue[head]]) {
        head = (head + queue.length - 1) % queue.length;
        queue[head] = j;
      } else {
        queue[tail] = j;
        tail = (tail + 1) % queue.length;
      }
    }
  }
  return next;
}

export function containsPadPoint(tile: Rect, x: number, z: number) {
  if (x < tile.minX || x > tile.maxX || z < tile.minZ || z > tile.maxZ) return false;
  if (tile.outline) for (const p of planes(tile)) if (x * p.x + z * p.z > p.d + 1e-8) return false;
  return true;
}

// Surfaces describe walking cost, never collision. The crossing openings
// also belong to the asphalt, so leaving a stripe cannot finish a crossing.
export function compileGround(map: IslandMap, network: ReturnType<typeof compileNetwork>, lots: Frontage[]): Ground {
  const crossings = network.crossings.map(({ area, tiles }) => ({ area, tiles }));
  const stripes = crossings.flatMap(c => c.tiles);
  return {
    roads: map.roads, crossings,
    asphalt: indexSurface(network.surfaces),
    preferred: buildSurface([...network.sidewalks, ...stripes, ...lots.flatMap(l => [...sections(l.walk), l.pad])]),
  };
}

// Record the approach normal once on entering the road. A return to the
// same side is a sidestep. A complete traverse touching unmarked asphalt
// counts once even if it first started on the stripes.
export interface Traverse { x: number; z: number; nx: number; nz: number; marked: boolean }
export function startCrossing(ground: Ground, x: number, z: number, marked: boolean): Traverse {
  let best = Infinity, result!: Traverse;
  for (const road of ground.roads) {
    const at = roadStation(road, { x, z });
    const p = pavementPoint(road, at, 0), n = pavementPoint(road, at, 1);
    const d = (x - p.x) ** 2 + (z - p.z) ** 2;
    if (d >= best) continue;
    const nx = n.x - p.x, nz = n.z - p.z;
    const side = Math.sign((x - p.x) * nx + (z - p.z) * nz);
    result = { ...p, nx: nx * side, nz: nz * side, marked };
    best = d;
  }
  return result;
}

function candidates(entrances: Entrance[], from: Origin) {
  return entrances.filter(e => e.id !== from.lot && e.next[from.node] >= 0);
}

export function chooseVisit(walks: Walks, from: Origin, seed: number, id: number, trip: number) {
  const choices = candidates(walks.entrances, from);
  const target = choices[Math.floor(sample(seed, id, trip, 2) * choices.length)];
  // Spread visitors out across the interior. No slot is reserved on the way.
  const [a, b, c, d] = corners(insetLot(target.pad, .5));
  const u = .08 + sample(seed, id, trip, 3) * .84;
  const v = .08 + sample(seed, id, trip, 4) * .84;
  const goal = mix(mix(a, b, u), mix(d, c, u), v);
  return { destination: target.id, goal };
}

// Deterministic separated spawn sites. Start on connected sidewalks first.
// Very small maps can also start pedestrians inside the connected lots.
function populate(walks: Walks, sidewalk: WalkSurface, count: number, seed: number, ground: Ground) {
  const starts: Point[] = [], goals: Point[] = [];
  const { nodes, entrances } = walks;
  const order = nodes.map((_, i) => ({ i, rank: sample(seed, i, 0, 12) }))
    .filter(({ i }) => candidates(entrances, { node: i }).length >= 2)
    .sort((a, b) => a.rank - b.rank);
  const used = new Set<number>();
  function add(p: Point, origin: Origin) {
    starts.push(p);
    walks.origins.push(origin);
    const id = starts.length;
    const trip = chooseVisit(walks, origin, seed, id, 0);
    walks.destinations[id - 1] = trip.destination;
    goals.push(trip.goal);
  }
  // One global lattice shared across all overlapping regions. The small
  // jitter leaves at least .62 m between centres in adjacent cells.
  function trySite(x: number, z: number, origin: Origin, pad?: Rect | 'grass') {
    const key = x + 2048 * z;
    if (used.has(key)) return;
    const p = { x: .74 * x + .12 * (sample(seed, key, 0, 5) - .5),
      z: .74 * z + .12 * (sample(seed, key, 0, 6) - .5) };
    if (pad === 'grass') {
      const q = nodes[origin.node];
      if (inside(ground.asphalt, p.x, p.z) || inside(ground.preferred, p.x, p.z) ||
          !clearSegment(walks.physical, q.x, q.z, p.x, p.z)) return;
    } else if (pad ? !containsPadPoint(pad, p.x, p.z) : !clear(sidewalk, p, nodes[origin.node])) return;
    used.add(key);
    add(p, origin);
  }
  // Permute the 9 × 9 neighbourhood of each guide. Consider at most
  // one successful spawn per guide per round to distribute the crowd.
  const cursor = new Uint8Array(nodes.length);
  for (let round = 0; round < 81; round++) {
    const previous = starts.length;
    for (const { i, rank } of order) {
      const p = nodes[i], before = starts.length;
      while (cursor[i] < 81 && before === starts.length) {
        const cell = (cursor[i]++ * 37 + Math.floor(rank * 81)) % 81;
        trySite(Math.round(p.x / .74) + cell % 9 - 4, Math.round(p.z / .74) + Math.floor(cell / 9) - 4, { node: i });
      }
      if (starts.length === count) return { starts, goals };
    }
    if (previous === starts.length) break;
  }
  for (const e of entrances) {
    const origin = { node: e.node, lot: e.id };
    if (!candidates(entrances, origin).length) continue;
    const pad = insetLot(e.pad, .5);
    for (let z = Math.floor(pad.minZ / .74); z <= Math.ceil(pad.maxZ / .74); z++) {
      for (let x = Math.floor(pad.minX / .74); x <= Math.ceil(pad.maxX / .74); x++) {
        trySite(x, z, origin, pad);
        if (starts.length === count) return { starts, goals };
      }
    }
  }
  // Compact drafts may need more starting space than their sidewalks
  // and interiors provide. Use nearby open ground before reducing count.
  for (let ring = 1; ring <= 32; ring++) for (const { i } of order) {
    const x = Math.round(nodes[i].x / .74), z = Math.round(nodes[i].z / .74);
    for (let k = -ring; k < ring; k++) for (const sign of [-1, 1]) {
      trySite(x + k * sign, z + ring * sign, { node: i }, 'grass');
      if (starts.length === count) return { starts, goals };
      trySite(x + ring * sign, z - k * sign, { node: i }, 'grass');
      if (starts.length === count) return { starts, goals };
    }
  }
  throw new Error(`Room for ${starts.length} pedestrians. Lower the population or leave more space around the buildings.`);
}

// Keep routes across wide gaps between disconnected roads. Each guide
// can connect to its nearest visible neighbour outside its group. Expand
// the search until every door is linked or no further connection exists.
function bridgeRoads(nodes: Point[], links: number[][], doors: { node: number }[], anchors: number[],
                     area: Physical, shortcut: (i: number, j: number) => boolean) {
  const b = area.bounds;
  const span = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ);
  for (let radius = 2 * localRange; ; radius *= 2) {
    const group = new Int32Array(nodes.length).fill(-1);
    for (let a = 0; a < nodes.length; a++) {
      if (group[a] >= 0) continue;
      group[a] = a;
      const pending = [a];
      while (pending.length) {
        const edges = links[pending.pop()!];
        for (let e = 0; e < edges.length; e += 3) {
          const j = edges[e];
          if (group[j] < 0) { group[j] = a; pending.push(j); }
        }
      }
    }
    if (doors.every(d => group[d.node] === group[doors[0].node])) return;
    let added = false;
    for (const i of anchors) {
      const p = nodes[i];
      let best = radius ** 2, target = -1;
      for (let j = 0; j < nodes.length; j++) {
        if (group[i] === group[j]) continue;
        const q = nodes[j], d = (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
        if (d >= best || !clearSegment(area, p.x, p.z, q.x, q.z)) continue;
        best = d;
        target = j;
      }
      if (target >= 0 && shortcut(i, target)) added = true;
    }
    // Every successful pass merges at least two groups. A full scan
    // with no new edge leaves only physically disconnected groups.
    if (!added && radius > span) return;
  }
}

export function compileWalks(map: IslandMap, network: ReturnType<typeof compileNetwork>,
                             lots: Frontage[], count: number, seed: number, physical: Physical, ground: Ground) {
  const sidewalk = buildSurface(network.sidewalks);
  const nodes = sidewalkNodes(network.sidewalks).filter(p => clear(sidewalk, p, p));
  const bridges: [number, number][] = [];
  for (const { road, offset } of network.crossings) {
    const r = map.roads.find(r => r.id === road)!;
    bridges.push([nodes.length, nodes.length + 1]);
    nodes.push(pavementPoint(r, offset, -(roadAsphalt(r)+sidewalkWidth/2)), pavementPoint(r, offset, roadAsphalt(r)+sidewalkWidth/2));
  }
  const surface = ground.preferred;
  const doors = lots.map(({ door, access, pad, walk }, i) => {
    const id = map.lots[i].id;
    const dir = 1 / distance(access, door);
    const inside = mix(door, access, -.65 * dir);
    // Align with the walkway, including offset doors beside driveways.
    // Project past the midpoint of its sidewalk edge onto the pavement.
    const mouth = walk.outline
      ? middle(walk.outline[1], walk.outline.at(-2)!)
      : mix(door, access, dir * (access.x === door.x ? walk.maxZ - walk.minZ : walk.maxX - walk.minX));
    const p = { x: mouth.x + (access.x - door.x) * dir * 1.4, z: mouth.z + (access.z - door.z) * dir * 1.4 };
    const node = nodes.push(p) - 1;
    if (!clearSegment(physical, p.x, p.z, inside.x, inside.z)) {
      throw new Error(`Lot ${id} needs a clear walkway from its entrance to the sidewalk.`);
    }
    return { id, door, pad, inside, node };
  });

  const stops = busLayouts(map).map(site => ({
    id:-site.stop.id,node:nodes.push(site.anchor)-1,door:site.anchor,inside:site.anchor,pad:site.shelter
  }));

  // An ordinary walk strongly prefers marked crossings. Some walkers
  // accept a shorter detour before taking a shortcut. Every edge is
  // available to both groups at a finite cost if it clears the buildings.
  const links = nodes.map(() => [] as number[]);
  function link(i: number, j: number, cost = 1, relaxed = cost) {
    const d = distance(nodes[i], nodes[j]);
    links[i].push(j, d * cost, d * relaxed);
    links[j].push(i, d * cost, d * relaxed);
  }
  function shortcut(i: number, j: number) {
    const p = nodes[i], q = nodes[j];
    if (!clearSegment(physical, p.x, p.z, q.x, q.z)) return false;
    const m = middle(p, q);
    if (inside(ground.asphalt, m.x, m.z)) link(i, j, 12, 4);
    else link(i, j, 3, 1.5);
    return true;
  }
  const order = nodes.map((_, i) => i).sort((a, b) => nodes[a].x - nodes[b].x);
  for (let a = 0; a < order.length; a++) {
    const i = order[a], p = nodes[i];
    for (let b = a - 1; b >= 0; b--) {
      const j = order[b], q = nodes[j];
      if (p.x - q.x > localRange) break;
      const d = distance(p, q);
      if (d > localRange) continue;
      if (clear(sidewalk, p, q, .65)) {
        if (d <= 6) link(i, j);
      } else shortcut(i, j);
    }
  }
  for (const [i, j] of bridges) if (clear(surface, nodes[i], nodes[j])) link(i, j);

  // Separate roads can be joined on foot across open land. Only build
  // these longer sight lines when the local links leave lots isolated.
  const large = doors.length > 32; // Previous lot limit.
  const connected = towards(links, doors[0].node, large);
  if (doors.some(e => connected[e.node] < 0)) {
    const streetCount = nodes.length;
    for (const { pad } of lots) for (const p of corners(insetLot(pad, -.65))) {
      if (!clearSegment(physical, p.x, p.z, p.x, p.z)) continue;
      nodes.push(p);
      links.push([]);
    }
    const anchors = [...doors.map(e => e.node), ...nodes.slice(streetCount).map((_, i) => streetCount + i)];
    // Preserve every sight line on the original small maps. A large draft
    // would feed millions of long links to both searches for every entrance.
    // Start locally instead and bridge disconnected groups across open land.
    const range = large ? localRange : Infinity;
    for (const i of anchors) for (let j = 0; j < Math.max(streetCount, i); j++) {
      if (i === j || Math.abs(nodes[i].x - nodes[j].x) > range || Math.abs(nodes[i].z - nodes[j].z) > range) continue;
      shortcut(i, j);
    }
    if (large) bridgeRoads(nodes, links, doors, anchors, physical, shortcut);
  }
  const entrances = doors.map(e => ({
    ...e, next: towards(links, e.node, large), direct: towards(links, e.node, large, true),
  }));
  const stopEntrances=stops.map(e=>({...e,next:towards(links,e.node,large),direct:towards(links,e.node,large,true)}));
  const unreachableLots = entrances.filter(e => !candidates(entrances, { node: e.node, lot: e.id }).length).length;
  if (unreachableLots === entrances.length) {
    throw new Error('No two lots share a walking route. Check building clearance around the entrances.');
  }
  const junctions = network.nodes.filter(n => n.kind !== 'continuation').map(({ x, z }) => ({ x, z }));
  const walks: Walks = { physical, surface, nodes, entrances, ...(stops.length && {stops:stopEntrances}), junctions, origins: [], destinations: new Int32Array(count), unreachableLots };
  return { walks, ...populate(walks, sidewalk, count, seed, ground) };
}

// Follow the shared route with a personal right-side preference. A guide
// may move only if both adjacent legs still clear the actual pavement.
// A tight corner can therefore absorb the offset without slicing the kerb.
export function walkRoute(walks: Walks, from: Point, origin: Origin, destination: number,
                          goal: Point, seed: number, id: number): Waypoint[] {
  const { nodes, entrances, surface } = walks;
  const target = [...entrances,...(walks.stops ?? [])].find(e => e.id === destination)!;
  const guides: Point[] = [from];
  const source = origin.lot && [...entrances,...(walks.stops ?? [])].find(e => e.id === origin.lot);
  if (source) guides.push(source.inside);
  const next = sample(seed, id, 0, 9) < .15 ? target.direct : target.next;
  for (let i = origin.node; ; i = next[i]) {
    const p = nodes[i];
    if (distance(p, guides.at(-1)!) > 1e-8) guides.push(p);
    if (i === target.node) break;
  }
  guides.push(target.inside, goal);
  const offset = .32 + sample(seed, id, 0, 7) * .68;
  const route: Waypoint[] = [];
  let last = from;
  for (let k = 1; k < guides.length - 1; k++) {
    const a = guides[k - 1], p = guides[k], b = guides[k + 1];
    const before = distance(a, p), after = distance(p, b);
    let dx = (p.x - a.x) / before + (b.x - p.x) / after;
    let dz = (p.z - a.z) / before + (b.z - p.z) / after;
    // Follow the direction of the walkway at both ends. A turn into a
    // broad interior should not push the exit stream into the doorway.
    if (p === target.inside || b === target.inside) {
      dx = target.inside.x - nodes[target.node].x;
      dz = target.inside.z - nodes[target.node].z;
    } else if (source && (p === source.inside || a === source.inside)) {
      dx = nodes[source.node].x - source.inside.x;
      dz = nodes[source.node].z - source.inside.z;
    }
    const scale = Math.hypot(dx, dz);
    let guide = p;
    if (scale > .1) for (const f of [offset, offset / 2]) {
      const q = { x: p.x - dz * f / scale, z: p.z + dx * f / scale };
      if (clear(surface, last, q) && clear(surface, q, b) &&
          clearSegment(walks.physical, last.x, last.z, q.x, q.z) &&
          clearSegment(walks.physical, q.x, q.z, b.x, b.z)) { guide = q; break; }
    }
    route.push({ ...guide, passRadius: .9 });
    last = guide;
  }
  route.push(goal);
  return route;
}

// A clear sidestep can put the edge of a doorway in front of the next leg.
// Turn around the jamb with room to pass instead of retracing that sidestep.
// Each candidate has to clear the real walls on both legs. A rotated wall
// uses its local corners, not the corners of its axis-aligned bounding box.
export function rejoinWalk(area: Physical, from: Point, target: Point, previous: Point): Waypoint {
  // Release the temporary guide within one body width once the next
  // leg is clear. Two walkers need not occupy the same turning point.
  const guide = (p: Point): Waypoint => ({ ...p, passRadius: area.radius * 2, detour: true });
  const visible = (p: Point) => clearSegment(area, from.x, from.z, p.x, p.z) &&
    clearSegment(area, p.x, p.z, target.x, target.z);
  for (const space of [.45, .01]) {
    let best = Infinity, via: Point | undefined;
    const margin = area.radius + space;
    for (const wall of area.walls) {
      if (Math.max(from.x, target.x) < wall.minX - area.radius ||
          Math.min(from.x, target.x) > wall.maxX + area.radius ||
          Math.max(from.z, target.z) < wall.minZ - area.radius ||
          Math.min(from.z, target.z) > wall.maxZ + area.radius) continue;
      for (const p of corners(insetLot(wall, -margin))) {
        const cost = distance(from, p) + distance(p, target);
        if (cost >= best || !visible(p)) continue;
        via = p;
        best = cost;
      }
    }
    if (via) return guide(via);
  }
  // For very tight geometry the previous clear leg is still available.
  // Rejoin as far along it as possible from the newly accepted position.
  let t = 1;
  while (t > 1e-6) {
    const p = mix(previous, target, t);
    if (visible(p)) return guide(p);
    t *= .5;
  }
  return previous;
}
