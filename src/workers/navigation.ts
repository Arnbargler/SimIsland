import { workerData, type MessagePort } from 'node:worker_threads';
import { initialRoutes, plan, type Arena } from '../arena.js';
import type { Move } from '../protocol.js';
import type { Point } from '../world.js';

type Request = { world: Arena } | { revision: string; command: Move; from: Point };
const { navDelay, sim }: { navDelay: number; sim: MessagePort } = workerData;
let world: Arena;
sim.on('message', (job: Request) => {
  if ('world' in job) {
    try {
      const routes = initialRoutes(job.world);
      world = job.world;
      sim.postMessage({ routes });
    } catch (e) {
      sim.postMessage({ error: e instanceof Error ? e.message : 'Unable to route the starting trips.' });
    }
    return;
  }
  if (job.revision !== world.revision) throw new Error('Unknown navigation revision');
  const { tick, seq, entity, point } = job.command;
  const route = plan(world, job.from, point, false, entity);
  const reply = () => sim.postMessage({ tick, seq, entity, revision: world.revision, route });
  if (navDelay) setTimeout(reply, navDelay);
  else reply();
});
