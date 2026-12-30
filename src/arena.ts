import { withEngineGeometry } from './turns.js';
import { MAX_VEHICLES } from './protocol.js';
import { compileDrive, driveCrossings, type DriveOptions, type TripPlan } from './drive.js';
import { sample } from './sample.js';
import { type Walks, type Ground, walkRoute } from './walking.js';
import { throughCrossings } from './crossings.js';
import { compileIsland, islandGoal, type District } from './island.js';
import type { IslandMap } from './map.js';
import { clearSegment, routeAcross, type indexWalls, type Waypoint } from './navigation.js';
export { clearSegment } from './navigation.js';
import type { Point, Rect } from './world.js';

export type Layout = 'open' | 'passage' | 'island';
export interface Scenario {
  version: 2;
  layout: Layout;
  seed: number;
  count: number;
  map?: IslandMap;
  travel?: 'lots' | 'free' | 'vehicles' | 'mixed';
  vehicleCount?: number; // Mixed runs use count for the pedestrian population.
  drive?: DriveOptions;
}
export interface Arena {
  fleet?: TripPlan[];
  creepAtCrossings?: boolean;
  vehicleDetours?: boolean;
  district?: District;
  walks?: Walks;
  legacyLotReplay?: boolean;
  archivedEngine?: true;
  archivedPedestrianTiming?: true;
  ground?: Ground;
  index?: ReturnType<typeof indexWalls>;
  scenario: Scenario;
  revision: string;
  bounds: Rect;
  walls: Rect[];
  radius: number;
  starts: Point[];
  goals: Point[];
}

export const approach = 14;
const gap = 7;
const wall = 0.02;

export function speed(seed: number, id: number) {
  return 4.5 + sample(seed, id, 0, 1) * 2;
}

export function nextGoal(arena: Arena, id: number, trip: number, from: Point): Point {
  const { seed, layout } = arena.scenario;
  const a = sample(seed, id, trip, 2), b = sample(seed, id, trip, 3);
  if (arena.district) return islandGoal(arena, arena.district.sites, from, a, b);
  if (layout === 'passage') {
    const side = from.x < 0 ? 1 : -1;
    return { x: side * (25 + a * 51), z: side * (12 + b * 30) };
  }
  // Reflect at the edges rather than bunching up on clamped coordinates.
  const angle = a * 2 * Math.PI;
  const distance = 5 + b * 58;
  const reflect = (p: number, limit: number) =>
    p > limit ? 2 * limit - p : p < -limit ? -2 * limit - p : p;
  return { x: reflect(from.x + Math.cos(angle) * distance, 79),
    z: reflect(from.z + Math.sin(angle) * distance, 49) };
}

export const legacyRevisions = ['lots', 'drive', 'mixed', 'mixed2', 'mixed3'] as const;

export const engineRevision = '-engine9';
export const pedestrianTimingRevision = '-pedclock';
export function generateArena(s: Scenario, legacy?: typeof legacyRevisions[number],
  archivedEngine = legacy!==undefined && legacy!=='lots', archivedPedestrianTiming=archivedEngine): Arena {
  const arena=withEngineGeometry(archivedEngine,()=>compileArena(s,legacy));
  if(arena.fleet){
    if(arena.scenario.map?.controls?.some(c=>c.kind==='pedestrian')){
      if(archivedPedestrianTiming)arena.archivedPedestrianTiming=true;
      else arena.revision+=pedestrianTimingRevision;
    }
    if(archivedEngine)arena.archivedEngine=true;
    else arena.revision+=engineRevision;
  }
  return arena;
}
function compileArena(s: Scenario, legacy?: typeof legacyRevisions[number]): Arena {
  if (s?.version !== 2 || (s.layout !== 'open' && s.layout !== 'passage' && s.layout !== 'island') ||
      !Number.isInteger(s.seed) || s.seed < 0 || s.seed > 0xffffffff ||
      !Number.isInteger(s.count) || s.count < 1 || s.count > 1000) {
    throw new Error('Expected open, passage or island v2 with uint32 seed and 1–1000 entities');
  }
  if (s.drive?.occupants !== undefined && (typeof s.drive.occupants !== 'boolean' ||
      (s.drive.occupants && (s.travel !== 'mixed' || !s.drive.parking || s.count < (s.vehicleCount ?? 0))))) {
    throw new Error('Vehicle occupants require mixed traffic, parking and at least one resident per vehicle.');
  }
  if (s.drive?.transit && (s.travel !== 'mixed' || !s.drive.destinations || s.count < (s.map?.busRoutes ?? []).reduce((n,r)=>n+r.buses,0))) throw new Error('Bus service requires mixed point-to-point traffic, routes and enough residents.');
  if (s.travel === 'mixed') {
    const n = s.vehicleCount;
    if (s.layout !== 'island' || !n || !Number.isInteger(n) || n < 1 || n > MAX_VEHICLES || s.drive?.stops) {
      throw new Error(`Choose an island, 1–${MAX_VEHICLES} vehicles and continuous driving for mixed traffic.`);
    }
    const road = compileDrive({ ...s, travel: 'vehicles', count: n });
    const arena = compileIsland({ ...s, map: road.scenario.map }, sample);
    if ((s.drive?.occupants || s.drive?.transit) && !arena.walks) throw new Error('Vehicle occupants need at least two reachable lots.');
    if (!arena.walks) arena.goals = arena.starts.map((from, i) => nextGoal(arena, i + 1, 0, from));
    arena.scenario = { ...arena.scenario, travel: 'mixed', vehicleCount: n, drive: road.scenario.drive };
    const movement = legacy === 'mixed' || legacy === 'mixed2' || legacy === 'mixed3' ? legacy : 'mixed4';
    arena.revision = `v2-${movement}-` + arena.revision + '-' + road.revision;
    arena.creepAtCrossings = movement === 'mixed3' || movement === 'mixed4';
    arena.vehicleDetours = movement === 'mixed4';
    arena.fleet = road.fleet;
    if (legacy !== 'mixed') for (const plan of arena.fleet!) {
      plan.crossings ??= driveCrossings(plan, arena.ground!.crossings);
    }
    return arena;
  }
  if (s.vehicleCount !== undefined) throw new Error('Separate vehicle count requires mixed traffic.');
  if (s.travel === 'vehicles') return compileDrive(s, legacy === 'drive');
  if (s.drive !== undefined) throw new Error('Driving settings require vehicle travel.');
  if (s.travel !== undefined && ((s.travel !== 'lots' && s.travel !== 'free') || s.layout !== 'island')) {
    throw new Error('Lot travel requires an island.');
  }
  if (s.layout === 'island') {
    const arena = compileIsland(s, sample, legacy === 'lots');
    if (!arena.walks) arena.goals = arena.starts.map((from, i) => nextGoal(arena, i + 1, 0, from));
    return arena;
  }
  if (s.map !== undefined) throw new Error('Only island scenarios use a map');
  const arena: Arena = {
    scenario: { ...s },
    revision: `v2-${s.layout}-${s.seed}-${s.count}`,
    bounds: { minX: -80, maxX: 80, minZ: -50, maxZ: 50 },
    radius: 0.65, starts: [], goals: [],
    walls: s.layout === 'open' ? [] : [
      { minX: -wall, maxX: wall, minZ: -50, maxZ: -gap },
      { minX: -wall, maxX: wall, minZ: gap, maxZ: 50 },
    ],
  };
  for (let id = 1; id <= s.count; id++) {
    // Permute 40 x 25 spawn cells without retries. Jitter keeps at least
    // 1.6 m separation between centres and 0.78 m from the divider.
    const cell = ((id - 1) * 431 + s.seed) % 1000;
    const start = {
      x: 4 * (cell % 40) - 78 + (sample(s.seed, id, 0, 4) - .5) * 2.4,
      z: 4 * Math.floor(cell / 40) - 48 + (sample(s.seed, id, 0, 5) - .5) * 2.4,
    };
    arena.starts.push(start);
    arena.goals.push(nextGoal(arena, id, 0, start));
  }
  return arena;
}

export function validGoal(arena: Arena, point: Point): boolean {
  return Number.isFinite(point?.x) && Number.isFinite(point.z) &&
    clearSegment(arena, point.x, point.z, point.x, point.z);
}

// One safe step can put a wall corner between us and the next waypoint.
// Find the shortest visible two-leg connection to that same waypoint.
// The old position is always a valid fallback: both legs have been swept.
export function rejoin(arena: Arena, from: Point, target: Point, previous: Point): Point {
  // Use the same turning clearance as the district graph. Rejoining at
  // minimum clearance steers both directions into a single point beside
  // the pad, where neither walker can get past the other.
  const r = arena.radius;
  let via = previous, shortest = Infinity;
  if (arena.district) {
    for (const p of arena.district.graph.nodes) {
      if (!clearSegment(arena, from.x, from.z, p.x, p.z) ||
          !clearSegment(arena, p.x, p.z, target.x, target.z)) continue;
      const distance = Math.hypot(p.x - from.x, p.z - from.z) + Math.hypot(target.x - p.x, target.z - p.z);
      if (distance < shortest) { shortest = distance; via = p; }
    }
    return via;
  }
  for (const wall of arena.walls) {
    for (const x of [wall.minX - r, wall.maxX + r]) {
      for (const z of [wall.minZ - r, wall.maxZ + r]) {
        if (!clearSegment(arena, from.x, from.z, x, z) ||
            !clearSegment(arena, x, z, target.x, target.z)) continue;
        const distance = Math.hypot(x - from.x, z - from.z) + Math.hypot(target.x - x, target.z - z);
        if (distance < shortest) {
          shortest = distance;
          via = { x, z };
        }
      }
    }
  }
  return via;
}

export function plan(arena: Arena, from: Point, to: Point, circulating = false, entity = 1): Waypoint[] | null {
  if (arena.walks || arena.scenario.travel === 'vehicles') return null; // Autonomous trips have their own destinations.
  if (!validGoal(arena, from) || !validGoal(arena, to)) return null;
  if (arena.district) {
    const direct = clearSegment(arena, from.x, from.z, to.x, to.z);
    if (direct && !circulating) return [to];
    const route = direct ? [to] : routeAcross(arena, arena.district.graph, from, to);
    if (!route) return null;
    return throughCrossings(arena, arena.district.passages, from, route, sample(arena.scenario.seed, entity, 0, 7));
  }
  const circuit = arena.scenario.layout === 'passage' && circulating && from.x * to.x < 0;
  if (!arena.walls.length || (!circuit && clearSegment(arena, from.x, from.z, to.x, to.z))) {
    return [to];
  }
  // Through traffic keeps right. These are steering targets, never
  // reservations. Actual motion must still pass all collision tests.
  const dir = to.x > from.x ? 1 : -1;
  const lane = dir * (1.5 + Math.floor(Math.abs(to.z * 3.7 + to.x * 2.1) % 4) * 1.5);
  const route: Point[] = [];
  // The autonomous benchmark uses a circuit. Turn around on the outer
  // side of the room to avoid cutting straight across the oncoming flow.
  // Explicit user commands are free to cross that flow.
  if (circulating && from.z * dir < 0 && Math.abs(from.x) > 2) {
    const turnX = -dir * Math.max(Math.abs(from.x), 25 + Math.abs(from.z) * .45);
    route.push({ x: turnX, z: dir * (Math.abs(from.z) * .9 + 4) });
  }
  if (Math.abs(from.x) > approach) route.push({ x: -dir * approach, z: lane });
  route.push({ x: -dir * (wall + arena.radius), z: lane });
  route.push({ x: dir * (wall + arena.radius), z: lane });
  if (Math.abs(to.x) > 10) route.push({ x: dir * 10, z: lane });
  route.push(to);
  return route;
}

export function initialRoutes(arena: Arena): Waypoint[][] {
  if (arena.scenario.travel === 'vehicles') return []; // Generation already compiled complete vehicle paths.
  return arena.starts.map((from, i) => {
    if (arena.walks) return walkRoute(arena.walks, from, arena.walks.origins[i], arena.walks.destinations[i],
      arena.goals[i], arena.scenario.seed, i + 1);
    const route = plan(arena, from, arena.goals[i], true, i + 1);
    if (!route) throw new Error(`No route to the starting destination for #${i + 1}.`);
    return route;
  });
}
