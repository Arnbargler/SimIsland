import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { generateArena } from '../src/arena.js';
import { identify } from '../src/build.js';
import { footprint } from '../src/drive.js';
import { deadEndMap, engineeringMap } from '../src/map.js';
import { clearTiles } from '../src/navigation.js';
import { parkingLabMap } from '../src/parkingLayout.js';
import { HZ, type RiderStatus } from '../src/protocol.js';
import { Session } from '../src/session.js';
import { Traffic } from '../src/traffic.js';

// Exercise today's steering with the recorded island and seed. Playback
// itself would select the old rules and reproduce the original gridlock.
const { SIMISLAND_REPLAY, MIXED_NETWORK, MIXED_OUTPUT, MIXED_DESTINATIONS, MIXED_PARKING, MIXED_OCCUPANTS } = process.env;
const source = SIMISLAND_REPLAY ? JSON.parse(readFileSync(SIMISLAND_REPLAY, 'utf8')) : undefined;
assert.ok(MIXED_DESTINATIONS === undefined || MIXED_DESTINATIONS === '0' || MIXED_DESTINATIONS === '1');
assert.ok(MIXED_PARKING === undefined || MIXED_PARKING === '0' || MIXED_PARKING === '1');
assert.ok(MIXED_OCCUPANTS === undefined || MIXED_OCCUPANTS === '0' || MIXED_OCCUPANTS === '1');
const occupants = MIXED_OCCUPANTS === '1';
const parking = occupants || MIXED_PARKING === '1';
const destinations = parking || MIXED_DESTINATIONS === '1';
const { map, seed } = source ? source.scenario : { map: parking ? parkingLabMap() : destinations ? deadEndMap() : engineeringMap(), seed: 42 };
const vehicleCount = Number(process.env.MIXED_VEHICLES ?? (parking && source?.scenario.vehicleCount || 24));
const seconds = Number(process.env.MIXED_SECONDS ?? 3600);
assert.ok(map?.roads && Number.isInteger(seed), 'Supply an island replay with a map and seed');
assert.ok(Number.isSafeInteger(seconds * HZ) && Number.isInteger(seconds) && seconds > 0);
assert.ok(MIXED_NETWORK === undefined || MIXED_NETWORK === '0' || MIXED_NETWORK === '1');
const network = MIXED_NETWORK === undefined ? destinations || vehicleCount > 12 : MIXED_NETWORK === '1';
const world = generateArena({ version: 2, layout: 'island', map, seed, count: occupants && source ? source.scenario.count : 1000, travel: 'mixed',
  vehicleCount, drive: { profile: -1, direction: 0, speed: destinations ? source?.scenario.drive?.speed ?? 40 : 40,
    network, ...(destinations && { destinations }), ...(parking && { parking }), ...(occupants && { occupants }) } });
const run = new Session(world), traffic = run.actors;
assert.ok(traffic instanceof Traffic);
const { fleet, crowd } = traffic;
const build = identify();
console.log(JSON.stringify({ ...build, seed, roads: map.roads.length, vehicleCount, network, destinations, parking, ...(occupants && { occupants }), seconds, revision: world.revision }));

// Once per simulated second, check active detour points against the actual
// oriented bodies. A point inside a body is impossible even for a walker
// with zero radius. The diagnostic never changes a guide or an actor.
function buriedTargets() {
  const parked = fleet.drivers.filter(d => !d.speed).map(d => footprint(d.pose, d.plan.profile));
  let count = 0;
  for (let id = 1; id <= crowd.x.length; id++) {
    const p = crowd.route(id)[0];
    if (p.detour && !clearTiles(parked, p.x, p.z, p.x, p.z, 0)) count++;
  }
  return count;
}

const worst = new Uint32Array(vehicleCount);
const sec = (ticks: number) => +(ticks / HZ).toFixed(2);
let stopped = 0, longestStop = 0, maxBuried = 0, maxStalled = 0;
const end = seconds * HZ;
for (let tick = 1; tick <= end; tick++) {
  run.step();
  stopped = fleet.moving ? 0 : stopped + 1;
  longestStop = Math.max(longestStop, stopped);
  for (let i = 0; i < vehicleCount; i++) worst[i] = Math.max(worst[i], fleet.waitTicks[i]);

  const report = tick % (60 * HZ) === 0 || tick === source?.stopTick || tick === end;
  if (!report && tick % HZ) continue;
  if (parking) {
    const p = fleet.stats().parking!;
    const inUse = new Set<string>();
    for (let id = 1; id <= vehicleCount; id++) {
      const visit = fleet.status(id).parking;
      if (visit?.space === undefined) continue;
      const bay = visit.lot + '/' + visit.space;
      assert.ok(!inUse.has(bay), 'Two vehicles occupy bay ' + bay + ' at tick ' + tick);
      inUse.add(bay);
    }
    assert.equal(p.occupied, inUse.size);
    assert.equal(p.occupied, p.arrivals + p.parking - p.departures);
    assert.ok(p.occupied <= p.spaces);
  }
  if (traffic.occupants) {
    const roster = traffic.occupants.capture(), people = new Set<number>();
    const stats = crowd.pedestrianStats()!;
    assert.equal(stats.walking + stats.visiting + stats.riding!, crowd.x.length);
    assert.equal(stats.riding, traffic.occupants.stats().aboard);
    for (const [i, v] of roster.vehicles.entries()) {
      assert.ok(v.party.includes(v.owner) && v.party.length <= v.capacity);
      assert.ok(v.occupants.length <= v.capacity);
      if (fleet.drivers[i].speed || fleet.drivers[i].plan.manoeuvre === 'reversing') assert.deepEqual(v.occupants, v.party);
      const seats = new Set<number>();
      for (const id of v.party) {
        assert.ok(!people.has(id)); people.add(id);
        const assignment: RiderStatus = traffic.occupants.person(id)!;
        assert.equal(assignment.vehicle, i + 1);
        assert.ok(assignment.seat >= 1 && assignment.seat <= v.capacity && !seats.has(assignment.seat));
        seats.add(assignment.seat);
        assert.equal(crowd.aboard(id - fleet.x.length - 1), v.occupants.includes(id));
      }
    }
  }
  const buried = buriedTargets(), progress = crowd.progress?.summary();
  maxBuried = Math.max(maxBuried, buried);
  maxStalled = Math.max(maxStalled, progress?.stalled ?? 0);
  if (!report) continue;
  console.log(JSON.stringify({ tick, seconds: sec(tick), moving: fleet.moving, ...(destinations ? { vehicleArrivals: fleet.completed } : { checkpoints: fleet.completed }),
    ...(parking && { parking: fleet.stats().parking }),
    ...(occupants && { ownership: traffic.occupants!.stats() }),
    junctions: fleet.stats().junctions?.passed, arrivals: crowd.completed, stalled: progress?.stalled,
    longestStallS: progress && sec(progress.longestStallTicks), buried, maxBuried, maxStalled,
    worstDriverWaitS: sec(Math.max(...worst)), allStoppedS: sec(stopped), longestAllStoppedS: sec(longestStop) }));
}

const stats = traffic.stats();
console.log(JSON.stringify({ traffic: stats, vehicles: fleet.stats(), pedestrians: crowd.pedestrianStats(),
  digest: run.checkpoint().digest, drivers: fleet.drivers.map((d, i) => ({ id: i + 1,
    metres: Math.round(d.odometer), ...(destinations ? { arrivals: fleet.trips[i] } : { checkpoints: fleet.trips[i] }), maxWaitS: sec(worst[i]),
    waitS: sec(fleet.waitTicks[i]), blocker: fleet.blockedBy[i] })) }));
if (MIXED_OUTPUT) {
  writeFileSync(MIXED_OUTPUT, JSON.stringify({ ...run.capture(), ...build }), { flag: 'wx' });
}
assert.equal(maxBuried, 0, 'An active detour ended inside a stopped vehicle');
assert.equal(stats.impacts, 0);
assert.equal(stats.overlaps, 0);
assert.equal(fleet.stats().safetyStops, 0);
// The original incident ended with more than five minutes of total standstill.
assert.ok(longestStop < 300 * HZ, 'The entire fleet stopped for at least five simulated minutes');
