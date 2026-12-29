import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena } from '../src/arena.js';
import { footprint } from '../src/drive.js';
import { Fleet, type FleetTraffic } from '../src/fleet.js';
import { overlaps } from '../src/geometry.js';
import { fourWayMap } from '../src/map.js';
import { MAX_VEHICLES } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';
import { vehicles } from '../src/turns.js';

const drive = { network: true, profile: 0, speed: 40, direction: 0 } as const;
const scenario = { version: 2, layout: 'island', travel: 'vehicles', count: 6, drive, seed: 42 } as const;
const routes = generateArena(scenario).fleet!;
const top = 'join-1-4';
const nose = vehicles[0].wheelbase + vehicles[0].front;

// Select actual Road lab movements, retaining only conflicts between
// the participants. Distances are measured from the front bumper.
function approach(...starts: [id: number, gap: number][]) {
  return new Fleet(starts.map(([id, gap]) => {
    const plan = routes[id - 1], j = plan.course.junctions!.find(j => j.id === top)!;
    const conflicts = plan.conflicts.flatMap(c => {
      const other = starts.findIndex(([id]) => id === c.other + 1);
      return other < 0 ? [] : [{ ...c, other }];
    });
    return { ...plan, conflicts, start: j.start - nose - gap };
  }));
}

test('simultaneous through traffic beats a left turn, including when the turning car has the lower ID', () => {
  for (const first of [true, false]) {
    const fleet = first ? approach([1, 0], [4, 0]) : approach([4, 0], [1, 0]);
    const through = first ? 1 : 2, left = 3 - through;
    fleet.step();
    assert.equal(fleet.status(through).junction?.state, 'committed');
    assert.equal(fleet.blockedBy[left - 1], through);
    assert.deepEqual(fleet.status(left).junction, { id: top, turn: 'left', state: 'yielding', blocker: through });
    while (fleet.stats().junctions!.committed && fleet.tick < 900) {
      assert.equal(fleet.drivers[left - 1].odometer, 0);
      fleet.step();
    }
    assert.equal(fleet.stats().junctions!.passed, 1);
    fleet.step();
    assert.equal(fleet.status(left).junction?.state, 'committed');
    assert.equal(fleet.stats().safetyStops, 0);
  }
});

test('a turn already underway keeps priority, and independent opposing through lanes can enter together', () => {
  const early = approach([1, 5], [4, 0]);
  for (let tick = 0; tick < 180; tick++) early.step();
  assert.equal(early.status(1).junction?.blocker, 2);
  assert.equal(early.status(2).junction?.state, 'committed');
  assert.ok(early.drivers[0].odometer <= 5 + 1e-6);
  const both = approach([1, 0], [2, 0]);
  both.step();
  assert.equal(both.stats().junctions!.committed, 2);
  for (let tick = 0; tick < 500; tick++) both.step();
  assert.equal(both.stats().junctions!.passed, 2);
  assert.equal(both.stats().safetyStops, 0);
});

test('a walker holding the approach gives conflicting traffic a chance to enter', () => {
  const fleet = approach([1, 0], [4, 0]);
  fleet.step({ obstacle: i => !i ? { gap: 0, entity: 3 } : undefined, sweep: () => 0 });
  assert.equal(fleet.blockedBy[0], 3);
  assert.equal(fleet.status(2).junction?.state, 'committed');
  fleet.step();
  assert.equal(fleet.status(1).junction?.blocker, 2);
});

test('a blocked exit holds the vehicle before the crosswalk for as long as the queue exists', () => {
  const j = routes[0].course.junctions!.find(j => j.id === top)!;
  // Car 5 is a right turn into the same lane as car 1.
  const other = routes[4].course.junctions!.find(j => j.id === top)!;
  assert.equal(other.to, j.to);
  const fleet = approach([1, 0], [5, -(other.end - other.start) - nose - 2]);
  const hold: FleetTraffic = { obstacle: i => i ? { gap: 0, entity: 3 } : undefined, sweep: () => 0 };
  for (let tick = 0; tick < 3600; tick++) fleet.step(hold);
  assert.equal(fleet.stats().junctions!.blockedExits, 1);
  assert.equal(fleet.status(1).junction?.state, 'exit blocked');
  assert.equal(fleet.blockedBy[0], 2);
  assert.equal(fleet.waitTicks[0], 3600);
  assert.equal(fleet.drivers[0].odometer, 0);
  for (let tick = 0; tick < 300; tick++) fleet.step();
  assert.ok(fleet.drivers[0].odometer > 0);
  assert.equal(fleet.stats().safetyStops, 0);
});

test('four-way traffic uses all approaches and manoeuvres, starts off the stripes and replays', () => {
  const world = generateArena({ ...scenario, map: fourWayMap(), count: 24, drive: { ...drive, profile: -1 } });
  const run = new Session(world);
  const fleet = run.actors;
  assert.ok(fleet instanceof Fleet);
  const entries = new Set<string>(), turns = new Set<string>();
  for (const d of fleet.drivers) {
    const rect = footprint(d.pose, d.plan.profile);
    assert.ok(!d.plan.crossings!.some(c => c.tiles.some(t => overlaps(rect, t))));
  }
  for (let tick = 0; tick < 5400; tick++) {
    run.step();
    for (const d of fleet.drivers) {
      const m = d.plan.course.junctions!.find(j => j.id === 'join-2-5');
      if (m && d.pose.distance >= m.start + 13 && d.pose.distance <= m.end - 13) {
        entries.add(m.from);
        turns.add(m.turn);
      }
    }
  }
  assert.equal(entries.size, 4);
  assert.deepEqual(turns, new Set(['straight', 'left', 'right']));
  assert.equal(fleet.stats().safetyStops, 0);
  assert.ok(fleet.trips.every(n => n > 0));
  const capture = JSON.parse(JSON.stringify(run.capture()));
  assert.equal(verifyIncident(capture).digest, run.checkpoint().digest);
  capture.scenario.drive.network = false;
  assert.throws(() => verifyIncident(capture), /revision/);
});

test('Road lab shares lanes across routes and enforces physical starting space', () => {
  const run = new Session(generateArena({ ...scenario, count: 48, drive: { ...drive, profile: -1 } }));
  assert.ok(run.actors instanceof Fleet);
  for (let i = 0; i < 1800; i++) run.step();
  assert.ok(run.actors.stats().junctions!.passed > 0);
  assert.equal(run.actors.stats().safetyStops, 0);
  assert.equal(MAX_VEHICLES, 500);
  assert.throws(() => generateArena({ ...scenario, count: MAX_VEHICLES, drive: { ...drive, network: false } }), /loop is too short/);
  assert.throws(() => generateArena({ ...scenario, drive: { ...drive, network: 1 as unknown as boolean } }));
});
