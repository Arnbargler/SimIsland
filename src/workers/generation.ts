import { workerData, type MessagePort } from 'node:worker_threads';
import { generateArena, type Scenario } from '../arena.js';

const { sim }: { sim: MessagePort } = workerData;
sim.on('message', (scenario: Scenario) => {
  const start = performance.now();
  try {
    const world = generateArena(scenario);
    const buffers = world.fleet?.map(plan => plan.course.samples.distance.buffer);
    sim.postMessage({ world, generationMs: performance.now() - start }, buffers);
  } catch (error) {
    sim.postMessage({ error: error instanceof Error ? error.message : 'Could not compile this map.' });
  }
});
