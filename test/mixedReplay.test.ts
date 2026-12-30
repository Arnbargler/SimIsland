import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { engineeringMap } from '../src/map.js';
import { Session, verifyIncident } from '../src/session.js';

const scenario: Scenario = {
  version: 2, layout: 'island', seed: 42, count: 120, vehicleCount: 6, travel: 'mixed', map: engineeringMap(),
};

test('mixed3 replays retain the old single-loop and connected-road movement', () => {
  // Recorded on 735571cddfef. Pre-network recordings omitted the network option.
  for (const [network, digest] of [
    [undefined, 'e17a0baf875f72c6a7fb3ef5faa5725514977bf85163a463d28a527603dba529'],
    [true, 'd7d6d1a758b89e5fba2e9371813c00af13c62c1f0736ed6939450a861a9c6743'],
  ] as const) {
    const world = generateArena({ ...scenario, drive: { profile: -1, direction: 0, speed: 40, network } }, 'mixed3');
    assert.equal(world.vehicleDetours, false);
    assert.equal(world.creepAtCrossings, true);
    const run = new Session(world);
    while (run.tick < 1500) run.step();
    assert.equal(run.checkpoint().digest, digest);
    const replay = JSON.parse(JSON.stringify(run.capture()));
    assert.equal(verifyIncident(replay).digest, digest);

    // Reusing the scenario for a live run must opt into the current steering.
    const fresh = generateArena(replay.scenario);
    assert.equal(fresh.vehicleDetours, true);
    assert.throws(() => verifyIncident({ ...replay, revision: fresh.revision }), /diverged/);
  }
});

test('mixed4 enables vehicle detours and crossing crawls in both route modes', () => {
  for (const network of [false, true]) {
    const world = generateArena({ ...scenario, drive: { profile: -1, direction: 0, speed: 40, network } });
    assert.match(world.revision, /^v2-mixed4-/);
    assert.equal(world.vehicleDetours, true);
    assert.equal(world.creepAtCrossings, true);
    const run = new Session(world);
    while (run.tick < 121) run.step();
    assert.equal(verifyIncident(run.capture()).digest, run.checkpoint().digest);
  }
});

test('archived engine geometry verifies with the original digests without leaking into new sessions',()=>{
  const old=new Session(generateArena(scenario,undefined,true));
  const fresh=new Session(generateArena(scenario));
  assert.equal(old.world.archivedEngine,true);
  assert.equal(fresh.world.archivedEngine,undefined);
  assert.equal(fresh.world.revision,old.world.revision+'-engine9');
  for(let i=0;i<120;i++){old.step();fresh.step();}
  assert.equal(verifyIncident(old.capture()).digest,old.checkpoint().digest);
  assert.equal(verifyIncident(fresh.capture()).digest,fresh.checkpoint().digest);
});
