import { createHash } from 'node:crypto';
import type { Arena, Scenario } from './arena.js';
import { bounds, districtMargin, lotGeometry, roadGeometry, engineeringMap, validateMap } from './map.js';
import { compileNetwork, type StreetPassages } from './network.js';
import { clearSegment, indexWalls, visibilityGraph } from './navigation.js';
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
  const used = new Set<number>();
  const pool: (Point & { order: number })[] = [];
  const step = 2.5;
  const width = Math.ceil((bounds.maxX - bounds.minX) / step);
  const height = Math.ceil((bounds.maxZ - bounds.minZ) / step);
  const left = Math.ceil(bounds.minX / step), top = Math.ceil(bounds.minZ / step);
  for (let margin = districtMargin; margin < 2 * step * Math.max(width, height); margin *= 2) {
    for (const area of regions) {
      const xmin = Math.max(left + 1, Math.ceil((area.minX - margin) / step));
      const xmax = Math.min(left + width - 1, Math.floor((area.maxX + margin) / step));
      const zmin = Math.max(top + 1, Math.ceil((area.minZ - margin) / step));
      const zmax = Math.min(top + height - 1, Math.floor((area.maxZ + margin) / step));
      for (let iz = zmin; iz <= zmax; iz++) {
        for (let ix = xmin; ix <= xmax; ix++) {
          const key = (iz - top) * width + ix - left;
          if (used.has(key)) continue;
          used.add(key);
          const x = ix * step + sample(seed, key, 0, 4) - .5;
          const z = iz * step + sample(seed, key, 0, 5) - .5;
          // Leave turning space near corners and keep starts and
          // automatic destinations clear of the crossing itself.
          if (arena.walls.every(w => outside(x, z, w, 1.5)) && asphalt.every(w => outside(x, z, w, 1))) {
            pool.push({ x, z, order: sample(seed, key, 0, 6) });
          }
        }
      }
    }
    if (pool.length >= Math.max(1200, 4 * count)) break;
  }
  if (pool.length < count) throw new Error('Insufficient room for the chosen population.');
  return pool.sort((a, b) => a.order - b.order).slice(0, 4000).map(({ x, z }) => ({ x, z }));
}

export function compileIsland(s: Scenario, sample: Sample): Arena {
  const map = validateMap(s.map === undefined ? engineeringMap() : s.map);
  const roads = map.roads.map(roadGeometry);
  const { barriers, passages, surfaces, guides } = compileNetwork(map.roads);
  const lots = map.lots.map(l => lotGeometry(map.roads.find(r => r.id === l.road)!, l));
  const walls = [...barriers, ...lots.map(l => l.pad)];
  const radius = .65;
  const id = createHash('sha256').update(JSON.stringify(map)).digest('hex');
  const arena: Arena = {
    scenario: { version: 2, layout: 'island', seed: s.seed, count: s.count, map },
    revision: `v2-island-${s.seed}-${s.count}-${id}`,
    bounds: { ...bounds }, radius, walls, index: indexWalls(bounds, walls, radius),
    starts: [], goals: [],
  };
  const pool = sites(arena, [...roads, ...lots].map(a => a.footprint), surfaces, sample);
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
