import { createHash } from 'node:crypto';
import { Traffic } from './traffic.js';
import { Fleet } from './fleet.js';
import { Crowd } from './crowd.js';
import { type Arena, generateArena, plan, validGoal } from './arena.js';
import { HZ, type Checkpoint, type Move } from './protocol.js';
import type { Waypoint } from './navigation.js';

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
    this.actors = world.scenario.travel === 'mixed' ? new Traffic(world, routes)
      : world.fleet ? new Fleet(world.fleet) : new Crowd(world, routes);
    this.checks = [this.checkpoint()];
  }

  get tick() { return this.actors.tick; }

  step(input?: { command: Move; route: Waypoint[] }) {
    if (input && this.world.fleet) throw new Error('Vehicle and mixed trips are autonomous.');
    if (input) {
      const { command: c, route } = input;
      if (c.tick !== this.tick + 1 || c.seq !== this.commands.length + 1) {
        throw new Error('Out-of-order movement command');
      }
      this.crowd.step({ entity: c.entity, point: c.point, route });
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
  // The movement revision is part of the checkpoint hash. Only playback
  // can select the original lot steering, never a map or live reset.
  const world = generateArena(incident.scenario, incident.revision.startsWith('v2-lots-'),
    incident.revision.startsWith('v2-drive-'));
  if (world.revision !== incident.revision) throw new Error('World revision mismatch');
  if (world.fleet && commands.length) throw new Error('Unexpected manual destinations during vehicle trips');
  if (world.walks && commands.length) throw new Error('Unexpected manual destinations during lot visits');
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
    if (c && c.tick === run.tick + 1) {
      const i = c.entity - 1;
      if (!Number.isInteger(c.entity) || i < 0 || i >= world.scenario.count ||
          !c.point || !validGoal(world, c.point)) throw new Error(`Invalid move at tick ${c.tick}`);
      const route = plan(world, { x: run.crowd.x[i], z: run.crowd.z[i] }, c.point, false, c.entity);
      if (!route) throw new Error(`Route failed at tick ${c.tick}`);
      run.step({ command: c, route });
    } else run.step();
    if (run.checks.length > next) compare(run.checks[next]);
  }
  const end = run.checkpoint();
  if (run.checks.at(-1)!.tick !== stopTick) compare(end);
  if (run.commands.length !== commands.length || next !== checks.length) {
    throw new Error('Unexpected commands or checkpoints after playback');
  }
  return { tick: run.tick, commands: commands.length, checkpoints: next, digest: end.digest,
    completed: run.actors.completed };
}
