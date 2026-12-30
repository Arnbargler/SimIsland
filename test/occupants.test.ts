import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { Session, verifyIncident } from '../src/session.js';
import { Traffic } from '../src/traffic.js';
import { twoLotMap } from '../src/map.js';
import { sample } from '../src/sample.js';
import { vehicles } from '../src/turns.js';
import { HZ } from '../src/protocol.js';
import { footprint } from '../src/drive.js';
import { clearTiles } from '../src/navigation.js';
import { encodePose, decodePose, RIDING } from '../src/poses.js';
import { visitStatus } from '../src/monitor.js';

const drive = { profile: 0, speed: 40, network: true, direction: 0, destinations: true, parking: true, occupants: true } as const;
const base: Scenario = { version: 2, layout: 'island', travel: 'mixed', count: 4, vehicleCount: 1, seed: 42, map: twoLotMap(), drive };
const fullSeed = Array.from({ length: 100 }, (_, i) => i).find(seed => sample(seed, 1, 0, 41) < .12)!;

function invariants(a: Traffic) {
  const { crowd, fleet, occupants } = a;
  const roster = occupants!.capture(), ids = new Set<number>();
  for (const [i, v] of roster.vehicles.entries()) {
    assert.ok(v.party.includes(v.owner));
    assert.ok(v.party.length <= v.capacity);
    assert.ok(v.occupants.length <= v.capacity);
    if (fleet.drivers[i].speed || fleet.drivers[i].plan.manoeuvre === 'reversing') assert.deepEqual(v.occupants, v.party);
    const seats = new Set<number>();
    for (const person of v.party) {
      assert.ok(!ids.has(person)); ids.add(person);
      const assignment = occupants!.person(person)!;
      assert.equal(assignment.vehicle, i + 1);
      assert.ok(assignment.seat >= 1 && assignment.seat <= v.capacity && !seats.has(assignment.seat));
      seats.add(assignment.seat);
      const j = person - 1 - fleet.x.length;
      assert.equal(crowd.aboard(j), v.occupants.includes(person));
      if (crowd.aboard(j)) {
        const b = footprint(fleet.drivers[i].pose, fleet.drivers[i].plan.profile);
        assert.equal(clearTiles([b], crowd.x[j], crowd.z[j], crowd.x[j], crowd.z[j], 0), false);
        assert.equal(a.x[person - 1], crowd.x[j]);
      }
    }
  }
  const stats = crowd.pedestrianStats()!;
  assert.equal(stats.walking + stats.visiting + stats.riding!, crowd.x.length);
  assert.equal(occupants!.stats().aboard, stats.riding);
}

for (const profile of [0, 3]) test(vehicles[profile].name + ' full party unloads and boards the same vehicle', () => {
  const count = profile === 0 ? 4 : 9;
  const run = new Session(generateArena({ ...base, count, seed: fullSeed, drive: { ...drive, profile } }));
  const a = run.actors as Traffic, o = a.occupants!;
  const initial = o.vehicle(1);
  assert.equal(initial.occupants.length, count);
  const initialFrame = decodePose(encodePose(1, 0, a.x, a.z, a.blockedBy, a.visitingTicks, a.fleet, o.riding), 1);
  assert.ok(initialFrame.blocked.slice(1).every(status => status === RIDING));
  const seen = new Set<string>();
  while (a.fleet.stats().parking!.departures < 1 && run.tick < 240 * HZ) {
    run.step();
    if (run.tick % 30 === 0) {
      invariants(a);
      for (const r of o.capture().residents) seen.add(r.state.phase);
    }
  }
  const stats = o.stats();
  assert.equal(stats.alightings, count);
  assert.equal(stats.boardings, count);
  assert.equal(stats.passengerBoardings, count - 1);
  assert.equal(a.fleet.stats().parking!.departures, 1);
  assert.deepEqual(o.vehicle(1), initial);
  assert.ok(seen.has('walking to lot') && seen.has('visiting') && seen.has('returning'));
  assert.equal(a.stats().impacts + a.stats().overlaps + a.fleet.stats().safetyStops, 0);
  assert.equal(verifyIncident(run.capture()).digest, run.checkpoint().digest);
  assert.equal(visitStatus(a, initial.owner).rider!.owner, true);
});

test('blocked doors prevent unloading and driving away until the opening clears', () => {
  const seed = Array.from({ length: 100 }, (_, i) => i).find(s => sample(s, 1, 0, 41) > .45)!;
  const run = new Session(generateArena({ ...base, count: 3, seed }));
  const a = run.actors as Traffic, d = a.fleet.drivers[0], c = a.crowd, o = a.occupants!;
  c.visits!.remaining.fill(10000, 1);
  while (d.plan.manoeuvre !== 'parked' && run.tick < 120 * HZ) run.step();
  assert.equal(d.plan.manoeuvre, 'parked');
  const v = vehicles[0], cos = Math.cos(d.pose.heading), sin = Math.sin(d.pose.heading);
  for (let j = 1; j <= 2; j++) {
    const x = v.wheelbase * .65, z = (j === 1 ? -1 : 1) * (v.width / 2 + c.arena.radius + .35);
    c.x[j] = d.pose.x + cos * x - sin * z;
    c.z[j] = d.pose.z + sin * x + cos * z;
  }
  for (let k = 0; k < 20 * HZ; k++) run.step();
  assert.equal(d.plan.manoeuvre, 'parked');
  assert.equal(o.stats().alightings, 0);
  assert.ok(o.stats().blockedDoors > 0);
  assert.ok(c.aboard(0));
  c.x[1] = -100; c.z[1] = 100; c.x[2] = -101; c.z[2] = 100;
  const end = run.tick + 100 * HZ;
  while (!a.fleet.stats().parking!.departures && run.tick < end) run.step();
  assert.equal(o.stats().boardings, 1);
  assert.equal(a.fleet.stats().parking!.departures, 1);
  assert.equal(a.stats().impacts + a.stats().overlaps, 0);
});

test('ownership validates mixed parking and resident count', () => {
  assert.throws(() => generateArena({ ...base, count: 1, vehicleCount: 2 }), /one resident/);
  assert.throws(() => generateArena({ ...base, drive: { ...drive, parking: false } }), /require/);
  assert.throws(() => generateArena({ ...base, travel: 'vehicles', vehicleCount: undefined }), /require/);
});

test('excess residents remain pedestrians and no seat receives two people', () => {
  const a = new Session(generateArena({ ...base, count: 20, seed: fullSeed })).actors as Traffic;
  const roster = a.occupants!.vehicle(1);
  assert.equal(roster.occupants.length, 4);
  assert.equal(a.crowd.pedestrianStats()!.walking, 16);
  invariants(a);
});
