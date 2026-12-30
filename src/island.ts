import { busNetwork } from './busLayout.js';
import { parkingLayouts } from './parkingLayout.js';
import { addTurnarounds } from './turnaround.js';
import { compileWalks, compileGround, pedestrianRadius } from './walking.js';
import { createHash } from 'node:crypto';
import type { Arena, Scenario } from './arena.js';
import { bounds, editableMap, districtMargin, lotGeometry, roadGeometry, engineeringMap, validateMap } from './map.js';
import { compileNetwork, halfStreet, roadSections, type StreetPassages } from './network.js';
import { planes } from './geometry.js';
import { insetLot } from './lots.js';
import { clearSegment, indexWalls, turnMargin, visibilityGraph } from './navigation.js';
import type { Point, Rect } from './world.js';

export interface District {
  graph: ReturnType<typeof visibilityGraph>;
  sites: Point[];
  passages: StreetPassages[];
}

type Sample = (seed: number, id: number, trip: number, key: number) => number;

function outside(x: number, z: number, box: Rect, gap: number) {
  return x < box.minX - gap || x > box.maxX + gap || z < box.minZ - gap || z > box.maxZ + gap;
}

// Sample the same lattice around every street and parcel, including alleys
// and the open fringe. A shared cell ID prevents overlapping spawn regions
// from duplicating a site. Expand on small maps until the population fits.
function sites(arena: Arena, regions: Rect[], asphalt: Rect[], sample: Sample) {
  const { seed, count } = arena.scenario;
  // Keep the original lattice for legacy maps and their replay hashes.
  // A diagonal can span most of the island inside its bounding box.
  const paths = arena.scenario.map?.roads.some(r => r.path);
  const pool: (Point & { order: number })[] = [];
  const step = 2.5;
  const width = Math.ceil((bounds.maxX - bounds.minX) / step);
  const height = Math.ceil((bounds.maxZ - bounds.minZ) / step);
  const left = Math.ceil(bounds.minX / step), top = Math.ceil(bounds.minZ / step);
  const used = new Uint8Array(width * height);
  // Mark exclusions once, touching only the lattice near each tile. For
  // obstacles include the full ±0.5 m jitter, then test the actual site.
  function visit(box: Rect, margin: number, gap?: number) {
    const edges = paths && box.outline ? planes(box) : undefined;
    const xmin = Math.max(left + 1, Math.ceil((box.minX - margin) / step));
    const xmax = Math.min(left + width - 1, Math.floor((box.maxX + margin) / step));
    const zmin = Math.max(top + 1, Math.ceil((box.minZ - margin) / step));
    const zmax = Math.min(top + height - 1, Math.floor((box.maxZ + margin) / step));
    for (let iz = zmin; iz <= zmax; iz++) for (let ix = xmin; ix <= xmax; ix++) {
      const key = (iz - top) * width + ix - left;
      if (used[key]) continue;
      const x = ix * step + sample(seed, key, 0, 4) - .5;
      const z = iz * step + sample(seed, key, 0, 5) - .5;
      const clearance = gap ?? margin;
      if (edges?.some(n => x * n.x + z * n.z > n.d + clearance)) continue;
      if (gap === undefined) pool.push({ x, z, order: sample(seed, key, 0, 6) });
      else if (outside(x, z, box, gap)) continue;
      used[key] = 1;
    }
  }
  for (const wall of arena.walls) visit(wall, 1.5 + .5, 1.5);
  for (const surface of asphalt) visit(surface, 1 + .5, 1);
  for (let margin = districtMargin; margin < 2 * step * Math.max(width, height); margin *= 2) {
    for (const area of regions) visit(area, margin);
    if (pool.length >= Math.max(1200, 4 * count)) break;
  }
  if (pool.length < count) throw new Error('Insufficient room for the chosen population.');
  return pool.sort((a, b) => a.order - b.order).slice(0, 4000).map(({ x, z }) => ({ x, z }));
}

export function compileIsland(s: Scenario, sample: Sample, legacyLotReplay = false): Arena {
  let map = validateMap(s.map === undefined ? engineeringMap() : s.map);

  const visiting = (s.travel === 'lots' || s.travel === 'mixed') && map.lots.length >= 2;
  if (s.travel) map = editableMap(map); // Freeze the stripes in historical presets.
  const network = compileNetwork(map.roads);
  if (s.drive?.destinations) addTurnarounds(map, network);
  busNetwork(map, network);
  const { barriers, passages, surfaces, guides } = network;
  const parking = s.drive?.parking ? parkingLayouts(map) : undefined;
  const lots = map.lots.map(l => parking?.get(l.id)?.frontage ?? lotGeometry(map.roads.find(r => r.id === l.road)!, l));
  const id = createHash('sha256').update(JSON.stringify(map)).digest('hex');
  const ground = s.travel && compileGround(map, network, lots);
  if (visiting && ground) {
    const walls = lots.flatMap(l => l.walls);
    const physical = { bounds, radius: pedestrianRadius, walls, index: indexWalls(bounds, walls, pedestrianRadius) };
    const { walks, starts, goals } = compileWalks(map, network, lots, s.count, s.seed, physical, ground);
    return {
      scenario: { version: 2, layout: 'island', seed: s.seed, count: s.count, map, travel: 'lots' },
      revision: `v2-${legacyLotReplay ? 'lots' : 'lots2'}-${s.seed}-${s.count}-${id}`,
      ...physical, ground, walks, starts, goals, legacyLotReplay,
    };
  }
  // The visibility graph derives its own corners for axis-aligned pads.
  for (const { pad } of lots) if (pad.outline) guides.push(...insetLot(pad, -turnMargin).outline!);
  const walls = [...(ground ? [] : barriers), ...lots.map(l => l.pad)];
  const radius = ground ? pedestrianRadius : .65;
  const arena: Arena = {
    scenario: { version: 2, layout: 'island', seed: s.seed, count: s.count, map, ...(ground && { travel: 'free' }) },
    ...(ground && { ground }),
    revision: `v2-${ground ? 'free' : 'island'}-${s.seed}-${s.count}-${id}`,
    bounds: { ...bounds }, radius, walls, index: indexWalls(bounds, walls, radius),
    starts: [], goals: [],
  };
  const regions = map.roads.flatMap(r => r.path ? roadSections(r, -halfStreet, halfStreet) : [roadGeometry(r).footprint]);
  const pool = sites(arena, [...regions, ...lots.map(l => l.footprint)], surfaces, sample);
  arena.starts = pool.slice(0, s.count);
  arena.district = { graph: visibilityGraph(arena, guides), sites: pool, passages };
  return arena;
}

export function islandGoal(arena: Arena, pool: Point[], from: Point, a: number, b: number) {
  let index = Math.floor(a * pool.length);
  // Avoid trivial trips. Keep a small offset between destinations chosen
  // from the same site while staying inside its walkable clearance.
  while ((pool[index].x - from.x) ** 2 + (pool[index].z - from.z) ** 2 < 25) {
    index = (index + 1) % pool.length;
  }
  // Prefer nearby errands, with a threefold estimated distance cost for
  // detours. A small random sample still produces longer trips between
  // blocks without funnelling every walker into the same narrow opening.
  let best = Infinity, site = pool[index];
  for (let k = 0; k < 8; k++) {
    const p = pool[(index + k) % pool.length];
    const squared = (p.x - from.x) ** 2 + (p.z - from.z) ** 2;
    if (squared < 25) continue;
    const score = clearSegment(arena, from.x, from.z, p.x, p.z) ? squared : squared * 9;
    if (score < best) { best = score; site = p; }
  }
  return { x: site.x + (b - .5) * .2, z: site.z };
}
