import { withEngineGeometry } from './turns.js';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { Traffic } from './traffic.js';
import { Fleet } from './fleet.js';
import { Crowd } from './crowd.js';
import { type Arena, generateArena, engineRevision, pedestrianTimingRevision, legacyRevisions, plan, validGoal } from './arena.js';
import { HZ, type Checkpoint, type Move } from './protocol.js';
import type { Waypoint } from './navigation.js';

// A failed route request leaves the original trip and command log intact.
// Only the live worker may turn a rejection into an uncommanded step.
export class RedirectError extends Error {}

// This log only sees logical ticks. Inspector focus, performance samples and
// wall-clock pause duration are metadata and never participate in simulation.
export class Session {
  readonly actors: Crowd | Fleet | Traffic;
  get crowd() {
    if (this.actors instanceof Fleet) throw new Error('A driving run has no pedestrians.');
    return this.actors instanceof Traffic ? this.actors.crowd : this.actors;
  }
  readonly commands: Move[] = [];
  readonly checks: Checkpoint[];
  private inputDigest = '';

  constructor(readonly world: Arena, routes?: Waypoint[][]) {
    this.actors = withEngineGeometry(!!world.archivedEngine,()=>world.scenario.travel === 'mixed' ? new Traffic(world, routes)
      : world.fleet ? new Fleet(world.fleet,world.scenario.map,world.archivedPedestrianTiming) : new Crowd(world, routes));
    this.checks = [this.checkpoint()];
  }

  get tick() { return this.actors.tick; }

  step(input?: { command: Move; route?: Waypoint[] }) {
    if(this.world.archivedEngine)return withEngineGeometry(true,()=>this.advance(input));
    return this.advance(input);
  }

  private advance(input?: { command: Move; route?: Waypoint[] }) {
    if (input) {
      const { command: c, route } = input;
      if (c.tick !== this.tick + 1 || c.seq !== this.commands.length + 1) {
        throw new Error('Out-of-order movement command');
      }
      if (this.actors instanceof Crowd) {
        if (!route) throw new Error('Missing pedestrian route');
        this.actors.step({ entity: c.entity, point: c.point, route });
      } else {
        if (!this.world.scenario.drive?.destinations) throw new Error('Vehicle and mixed trips are autonomous.');
        const fleet = this.actors instanceof Traffic ? this.actors.fleet : this.actors;
        if (!Number.isInteger(c.entity) || c.entity < 1 || c.entity > fleet.x.length ||
            !Number.isFinite(c.point?.x) || !Number.isFinite(c.point?.z)) {
          throw new RedirectError(`Invalid vehicle destination at tick ${c.tick}`);
        }
        try { fleet.redirect(c.entity, c.point); }
        catch (error) {
          throw new RedirectError(error instanceof Error ? error.message : 'Destination unreachable.');
        }
        this.actors.step();
      }
      this.commands.push(c);
      this.inputDigest = createHash('sha256').update(this.inputDigest)
        .update(JSON.stringify([c.seq, c.tick, c.entity, c.point.x, c.point.z])).digest('hex');
    } else {
      this.actors.step();
    }
    if (input || this.tick % HZ === 0) this.checks.push(this.checkpoint());
  }

  checkpoint(): Checkpoint {
    const hash = createHash('sha256').update(JSON.stringify([this.world.revision, this.tick, this.inputDigest]));
    this.actors.hashInto(hash);
    return { tick: this.tick, digest: hash.digest('hex') };
  }

  capture() {
    const checks = this.checks.slice();
    if (checks.at(-1)!.tick !== this.tick) checks.push(this.checkpoint());
    return {
      version: 2 as const, scenario: this.world.scenario, revision: this.world.revision, hz: HZ,
      stopTick: this.tick, commands: this.commands.slice(), checks,
      ...(this.actors instanceof Traffic && this.actors.transit && { transit:this.actors.transit.capture() }),
      ...(this.actors instanceof Traffic && this.actors.occupants && { ownership: this.actors.occupants.capture() }),
    };
  }
}

export function verifyIncident(incident: ReturnType<Session['capture']>) {
  const { commands, checks, stopTick } = incident;
  if (typeof incident.revision !== 'string' || incident.hz !== HZ || !Array.isArray(commands) || !Array.isArray(checks) ||
      !Number.isSafeInteger(stopTick) || stopTick < 0 || checks.length < Math.floor(stopTick / HZ) + 1) {
    throw new Error('Invalid or incomplete crowd recording');
  }
  if (incident.scenario?.layout === 'island' && !incident.scenario.map) throw new Error('Missing island map');
  // Only playback can select older movement rules, never a map or live reset.
  const legacy = legacyRevisions.find(mode => incident.revision.startsWith('v2-' + mode + '-'));
  const archivedEngine=!incident.revision.endsWith(engineRevision);
  const motionRevision=archivedEngine?incident.revision:incident.revision.slice(0,-engineRevision.length);
  const world = generateArena(incident.scenario, legacy, archivedEngine,
    !motionRevision.endsWith(pedestrianTimingRevision));
  if (world.revision !== incident.revision) throw new Error('World revision mismatch');
  if (world.fleet && !world.scenario.drive?.destinations && commands.length) {
    throw new Error('Unexpected manual destinations during vehicle trips');
  }
  if (!world.fleet && world.walks && commands.length) throw new Error('Unexpected manual destinations during lot visits');
  const run = new Session(world);
  let next = 0;
  function compare(actual: Checkpoint) {
    const expected = checks[next++];
    if (expected?.tick !== actual.tick || expected.digest !== actual.digest) {
      throw new Error(`Replay diverged at checkpoint tick ${actual.tick}`);
    }
  }
  compare(run.checks[0]);
  while (run.tick < stopTick) {
    const c = commands[run.commands.length];
    if (!c || c.tick !== run.tick + 1) run.step();
    else if (world.fleet) run.step({ command: c });
    else {
      const i = c.entity - 1;
      if (!Number.isInteger(c.entity) || i < 0 || i >= world.scenario.count ||
          !c.point || !validGoal(world, c.point)) throw new Error(`Invalid move at tick ${c.tick}`);
      const route = plan(world, { x: run.crowd.x[i], z: run.crowd.z[i] }, c.point, false, c.entity);
      if (!route) throw new Error(`Route failed at tick ${c.tick}`);
      run.step({ command: c, route });
    }
    if (run.checks.length > next) compare(run.checks[next]);
  }
  const end = run.checkpoint();
  if (run.checks.at(-1)!.tick !== stopTick) compare(end);
  if (run.commands.length !== commands.length || next !== checks.length) {
    throw new Error('Unexpected commands or checkpoints after playback');
  }
  if (incident.transit && (!(run.actors instanceof Traffic) || !isDeepStrictEqual(incident.transit,run.actors.transit?.capture()))) throw new Error("Transit replay roster mismatch");
  if (incident.ownership && (!(run.actors instanceof Traffic) ||
      !isDeepStrictEqual(incident.ownership, run.actors.occupants?.capture()))) {
    throw new Error('Replay occupant roster mismatch');
  }
  return { tick: run.tick, commands: commands.length, checkpoints: next, digest: end.digest,
    completed: run.actors.completed };
}
