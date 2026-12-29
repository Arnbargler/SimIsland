import { parentPort } from 'node:worker_threads';
import { generate, type Scenario } from '../world.js';

parentPort!.on('message', (scenario: Scenario) => {
  const start = performance.now();
  const world = generate(scenario);
  parentPort!.postMessage({ world, generationMs: performance.now() - start });
});
