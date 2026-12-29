import { createHash } from 'node:crypto';
import { advance, type Point, type World, type Scenario } from './world.js';
import { HZ, type Build, type Checkpoint, type Command, type Recording } from './protocol.js';

// Both live execution and headless verification enter through this same step.
// The caller supplies a completed proposal. No clocks or worker timing enter here.
export class Run {
  tick = 0;
  position: Point;
  route: Point[] = [];
  path: Point[] = [];
  readonly commands: Command[] = [];
  readonly checks: Checkpoint[];

  constructor(readonly world: World) {
    this.position = world.start;
    this.checks = [this.checkpoint()];
  }

  step(accepted?: { command: Command; route: Point[] }): void {
    if (accepted) {
      const { command, route } = accepted;
      if (command.tick !== this.tick + 1 || command.seq !== this.commands.length + 1) {
        throw new Error('Out-of-order command');
      }
      this.commands.push(command);
      this.path = [this.position, ...route];
      this.route = route;
    }
    if (this.route.length) {
      const next = advance(this.position, this.route, this.world.speed / HZ);
      this.position = next.position;
      this.route = next.route;
    }
    this.tick++;
    if (accepted || this.tick % HZ === 0) this.checks.push(this.checkpoint());
  }

  checkpoint(): Checkpoint {
    const point = (p: Point) => [p.x, p.z];
    const state = [
      this.world.revision, this.tick, 1, point(this.position),
      this.route.map(point), this.commands.length, this.path.map(point),
    ];
    return { tick: this.tick, digest: createHash('sha256').update(JSON.stringify(state)).digest('hex') };
  }

  export(scenario: Scenario, info: Build): Recording {
    const checks = this.checks.slice();
    if (checks.at(-1)!.tick !== this.tick) checks.push(this.checkpoint());
    return {
      version: 1, ...info, scenario, revision: this.world.revision, hz: HZ,
      stopTick: this.tick, commands: this.commands.slice(), checks,
    };
  }
}
