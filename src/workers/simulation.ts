import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { Run } from '../kernel.js';
import { isValidGoal, type Scenario, type World } from '../world.js';
import {
  EVERY, HZ, type Build, type Command, type NetworkEvent, type RouteRequest,
  type RouteResult, type ServerMessage, type Stats,
} from '../protocol.js';

interface Options {
  world: World;
  scenario: Scenario;
  info: Build;
  generationMs: number;
  net: MessagePort;
  nav: MessagePort;
}
const { world, scenario, info, generationMs, net, nav } = workerData as Options;
const run = new Run(world);
const queue: NetworkEvent[] = [];
const stats: Stats = {
  hz: 0, sentHz: 0, meanMs: 0, p95Ms: 0, p99Ms: 0, late: 0, lastWaitMs: 0,
  totalWaitMs: 0, jobs: 0, clients: 0, generationMs,
};

function send(id: number | null, body: ServerMessage) {
  net.postMessage({ id, body });
}

// Stage 0 has one entity and at most one outstanding job. Hold the tick
// while it runs. Incoming commands cannot replace a route mid-step.
async function request(command: Command) {
  const job: RouteRequest = { ...command, revision: world.revision, from: run.position };
  const result = await new Promise<RouteResult>(resolve => {
    nav.once('message', resolve);
    nav.postMessage(job);
  });
  if (result.revision !== world.revision || result.seq !== job.seq || result.tick !== job.tick) {
    throw new Error('Unexpected navigation result');
  }
  return result.route;
}

// The preview is a read-only route. Only an explicit move starts the journey.
const preview = await request({ seq: 0, tick: 0, point: world.goal });
if (!preview) throw new Error('Scenario destination is unreachable');
net.on('message', (event: NetworkEvent) => {
  const { id } = event;
  if (event.type === 'connect') {
    stats.clients++;
    send(id, { type: 'init', ...info, world, scenario, preview });
  } else if (event.type === 'disconnect') {
    stats.clients--;
  } else if (event.type === 'move' && !isValidGoal(world, event.point)) {
    send(id, { type: 'error', message: 'Choose open ground inside the boundary.' });
  } else if (queue.length >= 64) {
    send(id, { type: 'error', message: 'Command queue full. Try again shortly.' });
  } else {
    queue.push(event);
  }
});

async function step() {
  // Serialize exports with moves so an export after a click includes it.
  while (queue.length) {
    const event = queue.shift()!;
    if (event.type === 'export') {
      send(event.id, { type: 'recording', recording: run.export(scenario, info) });
      continue;
    }
    if (event.type !== 'move') continue;
    const command = { tick: run.tick + 1, seq: run.commands.length + 1, point: event.point };
    const start = performance.now();
    const route = await request(command);
    stats.lastWaitMs = performance.now() - start;
    stats.totalWaitMs += stats.lastWaitMs;
    stats.jobs++;
    if (route) {
      run.step({ command, route });
      send(event.id, { type: 'accepted', seq: command.seq, tick: run.tick });
      return;
    }
    send(event.id, { type: 'error', message: 'Destination unreachable. Existing route retained.' });
    break;
  }
  run.step();
}

const period = 1000 / HZ;
let windowStart = performance.now();
let next = windowStart + period;
let sent = 0;
let costs: number[] = [];
async function pump() {
  const start = performance.now();
  if (start < next) {
    setTimeout(pump, Math.ceil(next - start));
    return;
  }
  await step();
  if (run.tick % EVERY === 0) {
    send(null, { type: 'snapshot', tick: run.tick, entity: 1, position: run.position,
      route: run.route, path: run.path, seq: run.commands.length, stats });
    sent++;
  }
  next += period;
  const end = performance.now();
  if (end > next) stats.late++;
  costs.push(end - start);
  const elapsed = end - windowStart;
  if (elapsed >= 1000) {
    const n = costs.length;
    costs.sort((a, b) => a - b);
    stats.hz = n * 1000 / elapsed;
    stats.sentHz = sent * 1000 / elapsed;
    stats.meanMs = costs.reduce((a, b) => a + b, 0) / n;
    stats.p95Ms = costs[Math.ceil(n * 0.95) - 1];
    stats.p99Ms = costs[Math.ceil(n * 0.99) - 1];
    costs = [];
    sent = 0;
    windowStart = end;
  }
  // Service messages between catch-up steps. Do not skip logical time.
  if (end >= next) setImmediate(pump);
  else setTimeout(pump, Math.ceil(next - end));
}
parentPort!.postMessage({ type: 'ready' });
void pump();
