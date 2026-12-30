import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { identify } from './build.js';
import { Run } from './kernel.js';
import { HZ, type Recording, type Incident } from './protocol.js';
import { verifyIncident } from './session.js';
import { generate, isValidGoal, planRoute } from './world.js';

export function verify(recording: Recording): ReturnType<typeof verifyOriginal>;
export function verify(recording: Incident): ReturnType<typeof verifyIncident>;
export function verify(recording: Recording | Incident): ReturnType<typeof verifyIncident> | ReturnType<typeof verifyOriginal>;
export function verify(recording: Recording | Incident) {
  if (recording.version === 2) return verifyIncident(recording);
  return verifyOriginal(recording);
}

function verifyOriginal(recording: Recording) {
  const { scenario, commands, checks, stopTick } = recording;
  if (recording.version !== 1 || recording.hz !== HZ ||
      typeof recording.build !== 'string' || typeof recording.runtime !== 'string' ||
      !Array.isArray(commands) || !Array.isArray(checks) ||
      !Number.isSafeInteger(stopTick) || stopTick < 0 ||
      checks.length < Math.floor(stopTick / HZ) + 1) {
    throw new Error('Invalid or incomplete Stage 0 recording');
  }
  const world = generate(scenario);
  if (recording.revision !== world.revision) throw new Error('World revision mismatch');
  const run = new Run(world);
  let index = 0;
  function compare() {
    const expected = checks[index++];
    const actual = run.checks.at(-1)!;
    if (!expected || expected.tick !== actual.tick || expected.digest !== actual.digest) {
      throw new Error(`Replay diverged at checkpoint tick ${actual.tick} for entity 1`);
    }
  }
  compare();
  while (run.tick < stopTick) {
    const command = commands[run.commands.length];
    if (command && command.tick === run.tick + 1) {
      if (!command.point || !isValidGoal(world, command.point)) {
        throw new Error(`Invalid destination at tick ${command.tick}`);
      }
      const route = planRoute(world, run.position, command.point);
      if (!route) throw new Error(`Unreachable destination at tick ${command.tick}`);
      run.step({ command, route });
    } else {
      run.step();
    }
    if (run.checks.length > index) compare();
  }
  if (run.checks.at(-1)!.tick !== stopTick) {
    run.checks.push(run.checkpoint());
    compare();
  }
  if (run.commands.length !== commands.length || index !== checks.length) {
    throw new Error('Unexpected commands or checkpoints after playback');
  }
  return { tick: run.tick, commands: commands.length, checkpoints: index,
    digest: run.checks.at(-1)!.digest, position: run.position };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const path = process.argv[2];
    if (!path) throw new Error('Usage: npm run replay -- <recording.json>');
    const recording: Recording | Incident = JSON.parse(readFileSync(path, 'utf8'));
    const info = identify();
    if (recording.build !== info.build || recording.runtime !== info.runtime) {
      console.warn('Build or runtime differs. For a supported comparison use', recording.build, recording.runtime);
    }
    const result = verify(recording);
    console.log(`MATCH  tick ${result.tick}  commands ${result.commands}  checkpoints ${result.checkpoints}\n${result.digest}`);
    if (recording.version === 2 && recording.performance?.server?.latest) {
      const { server, client } = recording.performance;
      const { latest: end } = server;
      console.log(`At export  ${end.completed} trips  ${end.blocked} blocked  ${end.late} late ticks`);
      if (end.vehicles) {
        const v = end.vehicles;
        console.log(`Vehicles  ${v.maxSpeed.toFixed(1)} km/h peak  ${v.minClearance.toFixed(3)} m minimum clearance  ${v.safetyStops} safety stops`);
        if (v.destinations) {
          const { arrivals, redirects, excludedEnds } = v.destinations;
          console.log(`Destinations  arrivals ${arrivals}  redirects ${redirects}  excluded road ends ${excludedEnds}`);
        }
        const ownership = recording.performance?.server?.latest?.traffic?.ownership;
        if (ownership) console.log(`Occupants  ${ownership.aboard} aboard  ${ownership.waitingVehicles} vehicles waiting  ${ownership.boardings} boarded  ${ownership.alightings} exited`);
        if (v.parking) {
          const p = v.parking;
          console.log(`Parking  ${p.occupied}/${p.spaces} occupied  ${p.parking} entering  ${p.reversing} reversing`);
          console.log(`Parking trips  ${p.arrivals} arrivals  ${p.departures} departures  ${p.alternatives} alternatives`);
          const selected = recording.inspection?.selected?.vehicle?.parking;
          if (selected) {
            const bay = selected.space === undefined ? '' : ' · P' + selected.space;
            console.log(`Driver #${recording.focus}  ${selected.phase}  Lot ${selected.lot}${bay}` +
              (selected.reason ? '  ' + selected.reason : ''));
          }
        }
        if (v.junctions) {
          const j = v.junctions;
          console.log(`Junctions  ${j.passed} cleared  ${j.committed} committed  ${j.yielding} yielding  ${j.blockedExits} exits blocked`);
        }
        const stop = recording.inspection?.selected?.vehicle?.lastStop;
        if (stop) console.log(`Last stop  #${recording.focus}  ${stop.speed.toFixed(1)} km/h over ${stop.distance.toFixed(2)} m`);
      }
      if (end.traffic) {
        const t = end.traffic;
        const vehicles = end.vehicles?.destinations ? `${t.vehiclesMoving} vehicles moving` : `${t.vehicleTrips} vehicle checkpoints`;
        console.log(`Mixed traffic  ${vehicles}  ${t.yields} yields  ${t.resumes} resumes`);
        if (t.creeps !== undefined) console.log(`Busy crossings  ${t.creeps} slow starts after yielding`);
        console.log(`Clearance  ${t.closest?.toFixed(3) ?? '—'} m  ${t.impacts} impacts  ${t.overlaps} overlaps`);
      }
      if (end.pedestrians) {
        const p = end.pedestrians;
        console.log(`Pedestrians  ${p.walking} walking  ${p.visiting} visiting  ${p.offPavement} off pavement`);
        console.log(`Lots  ${p.arrivals} arrivals  ${p.unreachableLots} unreachable lots`);
        console.log(`Crossings  ${p.crossings} marked  ${p.unmarkedCrossings} unmarked`);
        if (p.progress) {
          const { stalled, peakStallId, peakStallTicks, peakStallLocation } = p.progress;
          console.log(`Progress  ${stalled} stalled at export` + (peakStallId
            ? `  peak ${(peakStallTicks / HZ).toFixed(2)} s for #${peakStallId} at ${peakStallLocation}` : '  no stalls recorded'));
        }
      }
      const running = server.samples?.slice().reverse().find(s => !s.paused) ?? end;
      console.log(`Server at tick ${running.tick}  ${running.hz} Hz  p99 ${running.p99Ms} ms`);
      const view = client?.samples?.slice().reverse().find(s => s.visible && !s.paused) ?? client?.latest;
      if (view) console.log(`Browser at tick ${view.tick}  ${view.fps} FPS  received ${view.receivedHz} Hz  max gap ${view.maxGapMs} ms`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
