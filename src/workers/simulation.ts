import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { Traffic } from '../traffic.js';
import { Fleet } from '../fleet.js';
import { RedirectError, Session } from '../session.js';
import { inspect, Monitor, visitStatus } from '../monitor.js';
import { validGoal, type Arena, type Scenario } from '../arena.js';
import type { Waypoint } from '../navigation.js';
import { encodePose } from '../poses.js';
import {
  EVERY, HZ, type Build, type Move, type NetworkEvent, type ServerMessage,
} from '../protocol.js';

interface Options {
  scenario: Scenario;
  info: Build;
  generation: MessagePort;
  nav: MessagePort;
  net: MessagePort;
}
const { scenario, info, generation, net, nav } = workerData as Options;
const observers = new Map<number, number>();
const events: NetworkEvent[] = [];
const moves: Extract<NetworkEvent, { type: 'move' }>[] = [];
const period = 1000 / HZ;
let session: Session;
let monitor: Monitor;
let runId = 0;
let paused = false;
let next = 0;

function send(id: number | null, body: ServerMessage) {
  net.postMessage({ id, body, replaceable: !paused && body.type === 'focus' });
}

function reject(id: number, message: string) { send(id, { type: 'error', message }); }

// One outstanding job per port. Only the simulation commits results, in
// command order. Inputs received during a worker wait stay in the queue.
function request<T>(port: MessagePort, job: unknown) {
  return new Promise<T>(resolve => {
    port.once('message', resolve);
    port.postMessage(job);
  });
}

function init(id: number, mapApplied = false) {
  const { bounds, revision, walls, radius, scenario, fleet } = session.world;
  observers.set(id, 1);
  send(id, { type: 'init', ...info, runId, scenario, world: { bounds, revision, walls, radius, map: scenario.map,
    ...(fleet && { vehicles: fleet.map(driver => driver.profile) }) },
    paused, ...(mapApplied && { mapApplied: true }) });
}

function focus(id: number, entity: number) {
  const crowd = session.actors;
  send(id, { type: 'focus', entity, goal: crowd.goal(entity), route: crowd.route(entity),
    waitTicks: crowd.waitTicks[entity - 1], trips: crowd.trips[entity - 1], ...visitStatus(crowd, entity) });
}

function publish(id: number | null = null) {
  const actors = session.actors;
  const { tick, x, z, blockedBy } = actors;
  const body = actors instanceof Fleet ? encodePose(runId, tick, x, z, blockedBy, undefined, actors)
    : actors instanceof Traffic ? encodePose(runId, tick, x, z, blockedBy, actors.visitingTicks, actors.fleet, actors.riding)
    : encodePose(runId, tick, x, z, blockedBy, actors.visits?.remaining);
  net.postMessage({ id, body, replaceable: !paused }, [body]);
  if (id !== null) focus(id, observers.get(id)!);
  else for (const [client, entity] of observers) focus(client, entity);
}

function readings(commit = false) {
  return monitor.read(session.actors, paused, observers.size, events.length + moves.length, commit);
}

// Build the candidate off the active session. A rejected draft leaves the
// installed navigation world, pending commands, run ID and recording intact.
async function reset(scenario: Scenario, mapAuthor?: number): Promise<string | undefined> {
  const built = await request<{ world: Arena; generationMs: number } | { error: string }>(generation, scenario);
  if ('error' in built) return built.error;
  const { world, generationMs } = built;
  const start = performance.now();
  const result = world.scenario.travel === 'vehicles' ? { routes: [] }
    : await request<{ routes: Waypoint[][] } | { error: string }>(nav, { world: world.fleet ? { ...world, fleet: undefined } : world });
  if ('error' in result) return result.error;
  const { routes } = result;
  const routeMs = performance.now() - start;
  session = new Session(world, routes);
  monitor = new Monitor(generationMs, routeMs);
  moves.length = 0;
  runId++;
  paused = false;
  for (const id of observers.keys()) init(id, id === mapAuthor);
  if (observers.size) {
    publish();
    send(null, { type: 'stats', stats: readings().latest });
  }
  next = performance.now() + period;
}

async function advance() {
  const start = performance.now();
  const event = moves.shift();
  let input: { command: Move; route?: Waypoint[] } | undefined;
  if (event) {
    const { point, entity } = event;
    const { actors, world, commands } = session;
    const command = { tick: session.tick + 1, seq: commands.length + 1, entity, point };
    // A driver needs its current directed lane and committed movement.
    // Resolve those in the fleet on the same tick as in replay.
    if (world.fleet) input = { command };
    else {
      const from = { x: actors.x[entity - 1], z: actors.z[entity - 1] };
      const result = await request<Omit<Move, 'point'> & { revision: string; route: Waypoint[] | null }>(
        nav, { revision: world.revision, command, from });
      monitor.route(performance.now() - start);
      if (result.revision !== world.revision || result.seq !== command.seq ||
          result.tick !== command.tick || result.entity !== entity) {
        throw new Error('Unexpected navigation result');
      }
      if (result.route) input = { command, route: result.route };
      else reject(event.id, 'Destination unreachable. Existing route retained.');
    }
  }

  try { session.step(input); }
  catch (error) {
    if (!event || !(error instanceof RedirectError)) throw error;
    reject(event.id, error.message);
    input = undefined;
    session.step();
  }
  if (event && input) {
    const { tick, seq, entity } = input.command;
    send(event.id, { type: 'accepted', tick, seq, entity });
  }
  const published = paused || session.tick % EVERY === 0;
  if (published && observers.size) publish();
  next += period;
  const end = performance.now();
  monitor.step(end - start, paused ? 0 : end - next, published && observers.size > 0);
}

async function control(event: NetworkEvent) {
  const { id } = event;
  if (event.type === 'connect') {
    init(id);
    if (paused) publish(id);
    send(id, { type: 'stats', stats: readings().latest });
    return;
  }
  if (event.type === 'disconnect') {
    observers.delete(id);
    return;
  }
  // Apply in queue order using the active settings, even if another
  // browser restarted the simulation while this draft was being edited.
  if (event.type === 'applyMap') {
    const { seed, count, drive: oldDrive, vehicleCount } = session.world.scenario;
    const { map } = event;
    let drive=oldDrive?.transit&&!map.busRoutes?.length?{...oldDrive,transit:false}:oldDrive;
    if(drive && (map.roads.some(r=>r.lanes===4)||map.controls?.length)) drive={...drive,destinations:true,direction:0,network:true,stops:false};
    const error = await reset({ version: 2, layout: 'island', seed, count, map,
      ...(vehicleCount ? { travel: 'mixed', drive, vehicleCount }
        : drive ? { travel: 'vehicles', drive } : { travel: map.lots.length >= 2 ? 'lots' : 'free' }) }, id);
    if (error) reject(id, error);
    return;
  }
  if (!('runId' in event) || event.runId !== runId) return reject(id, 'Run changed. Please try again.');
  if ('entity' in event && (event.entity < 1 || event.entity > session.actors.x.length)) {
    return reject(id, 'Unknown shape ID.');
  }

  switch (event.type) {
    case 'select':
      observers.set(id, event.entity);
      return focus(id, event.entity);
    case 'move':
      if (session.world.fleet) {
        if (!session.world.scenario.drive?.destinations) {
          return reject(id, 'Drivers follow the circuit. Select an actor to inspect it.');
        }
        if (event.entity > session.world.fleet.length) return reject(id, 'Choose a vehicle to redirect.');
        moves.push(event);
        return;
      }
      if (session.world.walks) {
        return reject(id, 'Pedestrians choose their own lots. Switch to free roam to redirect a dot.');
      }
      if (!validGoal(session.world, event.point)) return reject(id, session.world.district
          ? 'Choose walkable ground inside the island and clear of solid pads.'
          : 'Choose open ground inside the boundary.');
      moves.push(event);
      return;
    case 'export': {
      const selected = observers.get(id) ?? 1;
      const actors = session.actors;
      const congestion = actors instanceof Fleet ? undefined : session.crowd.progress?.locations();
      if (congestion && actors instanceof Traffic) {
        for (const place of congestion) if (place.peakStallId) place.peakStallId += actors.vehicleCount;
      }
      send(id, { type: 'recording', recording: {
        ...session.capture(), ...info, focus: selected,
        ...(congestion && { congestion }),
        ...(actors instanceof Traffic && { trafficEvents: actors.events }),
        inspection: inspect(session.actors, selected), performance: { server: readings() },
      } });
      return;
    }
    case 'reset': {
      const error = await reset(event.scenario);
      if (error) reject(id, error);
      return;
    }
    case 'pause':
      paused = true;
      publish();
      break;
    case 'resume':
      if (paused) next = performance.now() + period;
      paused = false;
      break;
    case 'step':
      if (!paused) return reject(id, 'Pause the simulation before stepping.');
      await advance();
      break;
  }
  send(null, { type: 'state', runId, paused, tick: session.tick });
  send(null, { type: 'stats', stats: readings().latest });
}

async function pump() {
  // Process a move before a subsequent export. While paused, a queued
  // destination only enters the recording when step or resume commits it.
  while (events.length && (paused || !moves.length)) await control(events.shift()!);
  if (!paused && performance.now() >= next) await advance();
  if (monitor.due()) send(null, { type: 'stats', stats: readings(true).latest });
  const delay = paused ? 15 : Math.ceil(next - performance.now());
  if (delay > 0) setTimeout(pump, delay);
  else setImmediate(pump);
}

const startupError = await reset(scenario);
if (startupError) throw new Error(startupError);
net.on('message', (event: NetworkEvent) => {
  const size = events.length + moves.length;
  if (size >= 64 && event.type !== 'connect' && event.type !== 'disconnect' && (event.type === 'move' || events.length >= 64)) {
    return reject(event.id, 'Command queue full. Try again shortly.');
  }
  events.push(event);
  monitor.peakQueue = Math.max(monitor.peakQueue, size + 1);
});
parentPort!.postMessage({ type: 'ready', revision: session!.world.revision });
void pump();
