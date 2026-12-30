import type { Session } from './session.js';
import { Traffic } from './traffic.js';
import { Fleet } from './fleet.js';
import { CONTROL_WAIT, HISTORY, type Inspection, type Stats, type VisitStatus } from './protocol.js';
import { round, timings } from './telemetry.js';

export class Monitor {
  private readonly start = performance.now();
  private window = this.start;
  private costs: number[] = [];
  private sent = 0;
  private late = 0;
  private maxLag = 0;
  private totalWait = 0;
  private lastWait = 0;
  private jobs = 0;
  private samples: Stats[] = [];
  peakQueue = 0;

  constructor(readonly generationMs: number, readonly initialRoutesMs: number) {}

  route(elapsed: number) {
    this.jobs++;
    this.lastWait = elapsed;
    this.totalWait += elapsed;
  }

  step(elapsed: number, lag: number, published: boolean) {
    if (lag > 0) this.late++;
    this.maxLag = Math.max(this.maxLag, lag);
    this.costs.push(elapsed);
    if (published) this.sent++;
  }

  due() { return performance.now() - this.window >= 1000; }

  read(crowd: Session['actors'], paused: boolean, clients: number, queued: number, commit = false) {
    const now = performance.now();
    const seconds = Math.max(now - this.window, 1) / 1000;
    let blocked = 0, longestWaitTicks = 0, longestWaitId = 0, distinctArrivals = 0;
    for (let i = 0; i < crowd.waitTicks.length; i++) {
      if (crowd.blockedBy[i]) blocked++;
      if (crowd.trips[i]) distinctArrivals++;
      if (crowd.waitTicks[i] > longestWaitTicks) {
        longestWaitTicks = crowd.waitTicks[i];
        longestWaitId = i + 1;
      }
    }
    const previous = this.samples.at(-1);
    const time = timings(this.costs);
    // Export current counters together with the last complete timing window.
    const current = {
      hz: round(this.costs.length / seconds), sentHz: round(this.sent / seconds),
      meanMs: time.meanMs, p95Ms: time.p95Ms, p99Ms: time.p99Ms, maxStepMs: time.maxMs,
    };
    const rates = previous && !commit ? previous : current;
    const people = crowd instanceof Traffic ? crowd.crowd : crowd;
    const pedestrians = people instanceof Fleet ? undefined : people.pedestrianStats();
    if (pedestrians?.progress && crowd instanceof Traffic) {
      const p = pedestrians.progress;
      if (p.longestStallId) p.longestStallId += crowd.vehicleCount;
      if (p.peakStallId) p.peakStallId += crowd.vehicleCount;
    }
    const latest: Stats = {
      tick: crowd.tick, elapsedMs: Math.round(now - this.start), paused,
      hz: rates.hz, sentHz: rates.sentHz, meanMs: rates.meanMs, p95Ms: rates.p95Ms,
      p99Ms: rates.p99Ms, maxStepMs: rates.maxStepMs,
      late: this.late, maxLagMs: round(this.maxLag), queued, peakQueue: this.peakQueue,
      lastWaitMs: round(this.lastWait), totalWaitMs: round(this.totalWait), jobs: this.jobs,
      generationMs: round(this.generationMs), initialRoutesMs: round(this.initialRoutesMs),
      clients, rssMiB: round(process.memoryUsage.rss() / 1048576),
      moving: crowd.moving, completed: crowd.completed, distinctArrivals, blocked, longestWaitTicks, longestWaitId,
      ...(pedestrians && { pedestrians }),
      ...(crowd instanceof Fleet && { vehicles: crowd.stats() }),
      ...(crowd instanceof Traffic && { vehicles: crowd.fleet.stats(), traffic: crowd.stats() }),
    };
    if (commit) {
      this.samples.push(latest);
      if (this.samples.length > HISTORY) this.samples.shift();
      this.window = now;
      this.costs = [];
      this.sent = 0;
    }
    return { latest, samples: this.samples, partial: { ...latest, ...current } };
  }
}

export function visitStatus(crowd: Session['actors'], entity: number): VisitStatus {
  if (crowd instanceof Fleet) return { vehicle: crowd.status(entity) };
  if (crowd instanceof Traffic) {
    const n = crowd.vehicleCount, yieldingTo = crowd.yieldingTo[entity - 1];
    const rider = crowd.occupants?.person(entity);
    const transitRider=crowd.transit?.person(entity);
    if(transitRider)return {transitRider,...(yieldingTo && {yieldingTo})};
    if (rider) return { rider, ...(yieldingTo && { yieldingTo }) };
    return { ...(entity <= n ? { vehicle: crowd.vehicleStatus(entity) } : visitStatus(crowd.crowd, entity - n)),
      ...(yieldingTo && { yieldingTo }) };
  }
  const { visits, progress } = crowd;
  if (!visits) return {};
  return { destinationLot: visits.destination[entity - 1], visitingTicks: visits.remaining[entity - 1],
    ...(progress && { stallTicks: progress.stallTicks[entity - 1] }) };
}

// A small, human-readable incident summary. Replay always reconstructs
// positions and decisions from the scenario and the accepted inputs.
export function inspect(crowd: Session['actors'], focus: number) {
  function describe(entity: number): Inspection {
    const i = entity - 1;
    return {
      entity, position: { x: crowd.x[i], z: crowd.z[i] }, route: crowd.route(entity),
      trips: crowd.trips[i], waitTicks: crowd.waitTicks[i],
      blockedBy: crowd.blockedBy[i] === CONTROL_WAIT ? 'traffic control' : crowd.blockedBy[i] === -1 ? 'wall' : crowd.blockedBy[i] || null,
      ...visitStatus(crowd, entity),
    };
  }
  const longest = (ticks: Uint32Array, offset = 0) => Array.from(ticks.keys())
    .filter(i => ticks[i] > 0)
    .sort((a, b) => ticks[b] - ticks[a] || a - b)
    .slice(0, 10).map(i => describe(i + 1 + offset));
  const people = crowd instanceof Traffic ? crowd.crowd : crowd;
  const progress = people instanceof Fleet ? undefined : people.progress;
  return { selected: describe(focus), longestWaits: longest(crowd.waitTicks),
    ...(progress && { longestStalls: longest(progress.stallTicks, crowd instanceof Traffic ? crowd.vehicleCount : 0) }) };
}
