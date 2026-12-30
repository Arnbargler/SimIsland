import { workerData, type MessagePort } from 'node:worker_threads';
import { generateArena, type Scenario } from '../arena.js';

const { sim }: { sim: MessagePort } = workerData;
sim.on('message', (scenario: Scenario) => {
  const start = performance.now();
  try {
    const world = generateArena(scenario);
    const buffers = new Set(world.fleet?.map(plan => plan.course.samples.distance.buffer));
    // All drivers of a model share lane and turn samples. Transfer each
    // buffer once, even if multiple variants point to the same geometry.
    const graphs = new Set(world.fleet?.map(plan => plan.journey?.graph));
    for (const graph of graphs) if (graph) {
      for (const lane of graph.lanes.values()) {
        for (const path of lane.paths) buffers.add(path.course.samples.distance.buffer);
        for (const turn of lane.exits.values()) buffers.add(turn.course.samples.distance.buffer);
      }
    }
    sim.postMessage({ world, generationMs: performance.now() - start }, [...buffers]);
  } catch (error) {
    sim.postMessage({ error: error instanceof Error ? error.message : 'Could not compile this map.' });
  }
});
