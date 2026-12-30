import type { Arena } from './arena.js';
import type { Crowd } from './crowd.js';
import type { Waypoint } from './navigation.js';
import { pavementPoint } from './network.js';
import { HZ, PROGRESS_METRES, STALL_TICKS, type CongestionLocation, type WalkSummary } from './protocol.js';
import { containsPadPoint, type Traverse } from './walking.js';
import type { Point } from './world.js';

interface Track extends Point {
  tick: number;
  remaining: number;
  guide?: Point;
  tail: number;
  visit?: CongestionLocation;
  junction?: CongestionLocation;
  stall?: CongestionLocation;
}

function location(label: string, centre?: Point): CongestionLocation {
  return { label, centre, stalls: 0, peakStallTicks: 0, peakStallId: 0 };
}

function nearest(places: CongestionLocation[], x: number, z: number, radius: number) {
  let result: CongestionLocation | undefined, best = radius * radius;
  for (const place of places) {
    const p = place.centre!;
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < best) { best = d; result = place; }
  }
  return result;
}

// A local avoidance or repair point can appear and vanish every other tick.
// Measure to the next original guide plus its unchanged route suffix. Only
// recompute the suffix when that guide changes. The goal is always retained.
function onward(track: Track, path: Waypoint[]) {
  let k = 0;
  while (k + 1 < path.length && (path[k].detour || path[k].passRadius === undefined)) k++;
  const guide = path[k];
  if (guide !== track.guide) {
    track.guide = guide;
    track.tail = 0;
    for (++k; k < path.length; k++) {
      track.tail += Math.hypot(path[k].x - path[k - 1].x, path[k].z - path[k - 1].z);
    }
    if (track.remaining === Infinity) {
      track.remaining = Math.hypot(guide.x - track.x, guide.z - track.z) + track.tail;
    }
  }
  return guide;
}

// Observes completed ticks only. No state here affects routes, steering,
// arrival credit or replay hashes. One track per walker, one row per place.
export class WalkProgress {
  readonly stallTicks: Uint32Array;
  private readonly tracks: Track[];
  private readonly doors: CongestionLocation[];
  private readonly lots = new Map<number, CongestionLocation>();
  private readonly stripes: CongestionLocation[] = [];
  private readonly junctions: CongestionLocation[];
  private readonly other = location('Elsewhere');
  private peak = this.other;

  constructor(arena: Arena) {
    this.doors = arena.walks!.entrances.map(({ id, door }) => {
      const place = location('Lot ' + id, door);
      place.arrivals = place.departures = 0;
      this.lots.set(id, place);
      return place;
    });
    for (const road of arena.ground!.roads) for (const offset of road.crossings ?? []) {
      const place = location('Crosswalk ' + (this.stripes.length + 1), pavementPoint(road, offset, 0));
      place.crossings = 0;
      this.stripes.push(place);
    }
    this.junctions = arena.walks!.junctions.map(({ x, z }, i) => ({
      ...location('Junction ' + (i + 1), { x, z }), junctionEntries: 0,
    }));
    this.stallTicks = new Uint32Array(arena.starts.length);
    this.tracks = arena.starts.map(({ x, z }) => ({
      x, z, tick: 0, remaining: Infinity, tail: 0, junction: nearest(this.junctions, x, z, 15),
    }));
  }

  // Attribute a completed crossing using the centreline projected at entry.
  // An unmarked traversal near a stripe is still counted as unmarked.
  crossed(entry: Traverse) {
    const { x, z, marked } = entry;
    const place = nearest(this.stripes, x, z, 10) ?? nearest(this.junctions, x, z, 15) ?? this.other;
    const key = marked ? 'crossings' : 'unmarkedCrossings';
    place[key] = (place[key] ?? 0) + 1;
  }

  step(crowd: Crowd) {
    const { tick, visits } = crowd;
    for (let i = 0; i < this.tracks.length; i++) {
      const t = this.tracks[i], x = crowd.x[i], z = crowd.z[i];
      // Car errands have their own phases and wait diagnostics.
      if (crowd.activity?.[i]) { this.stallTicks[i] = 0; continue; }
      // Count approaches independently of completed crossings. A walker
      // starting inside the zone must exit before another entry can count.
      if (tick % HZ === 0) {
        const junction = nearest(this.junctions, x, z, 15);
        if (junction && junction !== t.junction) junction.junctionEntries!++;
        t.junction = junction;
      }
      if (visits!.remaining[i]) {
        if (!t.visit) {
          t.visit = this.lots.get(visits!.destination[i])!;
          t.visit.arrivals!++;
          t.stall = undefined;
          this.stallTicks[i] = 0;
          t.x = x; t.z = z;
        }
        continue;
      }
      if (t.visit) {
        t.visit.departures!++;
        t.visit = t.guide = undefined;
        t.remaining = Infinity;
        t.tick = tick - 1;
      }
      const guide = onward(t, crowd.route(i + 1));
      // A shortcut alone cannot erase a delay, nor can repeatedly taking
      // the same few steps back and forth. Require displacement AND a new
      // best remaining distance since the last half-metre of progress.
      if ((x - t.x) ** 2 + (z - t.z) ** 2 >= PROGRESS_METRES ** 2) {
        const left = Math.sqrt((guide.x - x) ** 2 + (guide.z - z) ** 2) + t.tail;
        if (left <= t.remaining - PROGRESS_METRES) {
          t.remaining = left; t.x = x; t.z = z; t.tick = tick;
          t.stall = undefined;
          this.stallTicks[i] = 0;
          continue;
        }
      }
      const delay = tick - t.tick;
      if (delay < STALL_TICKS) continue;
      this.stallTicks[i] = delay;
      if (!t.stall) {
        // A walker can also be waiting for someone to vacate a point deep
        // inside a building. Attribute it to the actual pad, even on a bend.
        const lot = crowd.arena.walks!.entrances.find(e => containsPadPoint(e.pad, x, z));
        t.stall = lot ? this.lots.get(lot.id)! : nearest(this.doors, x, z, 4) ??
          nearest(this.stripes, x, z, 10) ?? nearest(this.junctions, x, z, 15) ?? this.other;
        t.stall.stalls++;
      }
      const place = t.stall;
      if (delay > place.peakStallTicks) {
        if (delay > this.peak.peakStallTicks) this.peak = place;
        place.peakStallTicks = delay;
        place.peakStallId = i + 1;
        place.peakAtTick = tick;
        place.peakPosition = { x, z };
      }
    }
  }

  summary(): WalkSummary {
    let stalled = 0, longestStallTicks = 0, longestStallId = 0;
    for (let i = 0; i < this.stallTicks.length; i++) {
      const ticks = this.stallTicks[i];
      if (ticks) stalled++;
      if (ticks > longestStallTicks) { longestStallTicks = ticks; longestStallId = i + 1; }
    }
    const { peakStallTicks, peakStallId, label } = this.peak;
    return { stalled, longestStallTicks, longestStallId,
      longestStallLocation: longestStallId ? this.tracks[longestStallId - 1].stall!.label : '',
      peakStallTicks, peakStallId, peakStallLocation: peakStallId ? label : '' };
  }

  locations() {
    return structuredClone([...this.doors, ...this.stripes, ...this.junctions, this.other]);
  }
}
