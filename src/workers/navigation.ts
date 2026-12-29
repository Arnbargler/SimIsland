import { workerData, type MessagePort } from 'node:worker_threads';
import { planRoute, type World } from '../world.js';
import type { RouteRequest, RouteResult } from '../protocol.js';

const { world, navDelay, sim }: { world: World; navDelay: number; sim: MessagePort } = workerData;
sim.on('message', (job: RouteRequest) => {
  if (job.revision !== world.revision) throw new Error('Unknown navigation revision');
  const result: RouteResult = { ...job, route: planRoute(world, job.from, job.point) };
  const reply = () => sim.postMessage(result);
  if (job.seq && navDelay) setTimeout(reply, navDelay);
  else reply();
});
