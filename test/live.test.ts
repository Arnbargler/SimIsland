import assert from 'node:assert/strict';
import { on } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { editableMap, engineeringMap, networkMap, starterMap, twoLotMap } from '../src/map.js';
import { decodePose, VISITING } from '../src/poses.js';
import type { Request, ServerMessage } from '../src/protocol.js';
import { verify } from '../src/replay.js';
import { startServer } from '../src/supervisor.js';

type Message = ServerMessage | ({ type: 'pose' } & ReturnType<typeof decodePose>);

function connect(port: number, signal: AbortSignal, browser = false) {
  const host = `colossus.local:${port}`;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/live`, browser ? {
    headers: { Host: host }, origin: `http://${host}`,
  } : {});
  // Buffer from connection time so simultaneous acknowledgements and poses survive.
  let driving = 0;
  const incoming = on(socket, 'message', { signal, close: ['close'] });
  return {
    close: () => socket.terminate(),
    send: (body: Request) => socket.send(JSON.stringify(body)),
    async next<T extends Message['type']>(type: T, minTick = 0): Promise<Extract<Message, { type: T }>> {
      for (;;) {
        const frame = await incoming.next();
        assert.ok(!frame.done, `Connection closed while waiting for ${type}`);
        const [raw, binary] = frame.value;
        if (binary && type !== 'pose') continue;
        const body = binary ? { type: 'pose', ...decodePose(new Uint8Array(raw).buffer, driving) }
          : JSON.parse(raw.toString());
        if (body.type === 'init') driving = body.world.vehicles?.length ?? 0;
        if (body.type === 'error' && type !== 'error') assert.fail(body.message);
        if (body.type === type && (body.tick ?? 0) >= minTick) return body;
      }
    },
  };
}

test('two browsers share 1,000 poses, pause, step, export and switch scenarios', {
  timeout: 12_000,
}, async t => {
  const scenario = { version: 2 as const, layout: 'open' as const, seed: 42, count: 1000 };
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 60, scenario });
  const driver = connect(app.port, t.signal, true);
  const observer = connect(app.port, t.signal);
  t.after(async () => {
    driver.close();
    observer.close();
    await app.close();
  });

  const page = await fetch(`http://127.0.0.1:${app.port}/`, { signal: t.signal });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /SimIsland/i);
  const init = await driver.next('init');
  const { runId } = init;
  assert.deepEqual(init.scenario, scenario);
  assert.equal((await observer.next('init')).runId, runId);
  const first = await driver.next('pose');
  assert.equal(first.positions.length, 2000);
  assert.equal(first.blocked.length, 1000);
  driver.send({ type: 'select', runId, entity: 1000 });
  let focus = await driver.next('focus');
  while (focus.entity !== 1000) focus = await driver.next('focus');
  assert.ok(focus.route.length > 0);
  driver.send({ type: 'move', runId, entity: 1000, point: { x: 1000, z: 0 } });
  assert.ok((await driver.next('error')).message);

  driver.send({ type: 'pause', runId });
  const paused = await driver.next('state');
  assert.ok(paused.paused);
  const tick = paused.tick + 1;
  const point = { x: 50, z: 10 };
  driver.send({ type: 'move', runId, entity: 1000, point });
  driver.send({ type: 'step', runId });
  const accepted = await driver.next('accepted');
  assert.equal(accepted.tick, tick);
  assert.equal(accepted.entity, 1000);
  assert.equal((await observer.next('pose', tick)).tick, tick);

  driver.send({ type: 'step', runId });
  const next = await driver.next('pose', tick + 1);
  assert.equal(next.tick, tick + 1);
  assert.deepEqual(await observer.next('pose', tick + 1), next);
  assert.notDeepEqual(next.positions, first.positions);

  driver.send({ type: 'export', runId });
  const { recording } = await driver.next('recording');
  assert.equal(recording.version, 2);
  assert.equal(recording.focus, 1000);
  assert.equal(recording.inspection.selected.entity, 1000);
  assert.equal(Math.fround(recording.inspection.selected.position.x), next.positions[1998]);
  assert.equal(recording.performance.server.partial.tick, next.tick);
  assert.equal(recording.stopTick, next.tick);
  assert.equal(recording.commands.length, 1);
  assert.equal(recording.commands[0].tick, tick);
  assert.equal(recording.commands[0].entity, 1000);
  assert.deepEqual(recording.commands[0].point, point);
  const { latest, samples } = recording.performance.server;
  assert.ok(latest.lastWaitMs >= 40);
  assert.equal(latest.clients, 2);
  assert.ok(Array.isArray(samples));
  const verified = verify(recording);
  latest.meanMs = 999; // Diagnostic readings must not affect replay.
  assert.deepEqual(verify(recording), verified);
  recording.commands[0].point.z = -10;
  assert.throws(() => verify(recording), new RegExp(`diverged at checkpoint tick ${tick}\\b`));

  driver.send({ type: 'resume', runId });
  assert.ok((await driver.next('pose', tick + 2)).tick > next.tick);
  const passage = { ...scenario, layout: 'passage' as const };
  driver.send({ type: 'reset', runId, scenario: passage });
  const reset = await driver.next('init');
  assert.notEqual(reset.runId, runId);
  assert.deepEqual(reset.scenario, passage);
  assert.ok(reset.world.walls.length > 0);
  assert.equal((await observer.next('init')).runId, reset.runId);
  assert.equal((await observer.next('pose')).runId, reset.runId);
  driver.send({ type: 'move', runId, entity: 1, point });
  assert.match((await driver.next('error')).message, /run changed/i);
  let sample = await observer.next('stats');
  while (!sample.stats.hz) sample = await observer.next('stats');
  driver.send({ type: 'export', runId: reset.runId });
  const restarted = await driver.next('recording');
  assert.equal(restarted.recording.commands.length, 0);
  assert.ok(restarted.recording.performance.server.samples.some(s => s.hz > 0 && s.sentHz > 0));
  verify(restarted.recording);
});

test('island edits preserve a rejected run and publish a replayable replacement to both browsers', {
  timeout: 20_000,
}, async t => {
  const scenario = { version: 2 as const, layout: 'island' as const, seed: 42, count: 1000, map: starterMap() };
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0, scenario });
  const editor = connect(app.port, t.signal, true);
  const observer = connect(app.port, t.signal);
  t.after(async () => {
    editor.close();
    observer.close();
    await app.close();
  });

  for (const file of ['map.js', 'network.js', 'geometry.js', 'lots.js', 'turns.js', 'turnaround.js', 'parkingLayout.js', 'streetDraft.js', 'roadTools.js', 'roadPath.js', 'pathJoins.js', 'editor.js', 'editor.css']) {
    const asset = await fetch(`http://127.0.0.1:${app.port}/${file}`, { signal: t.signal });
    assert.equal(asset.status, 200, file);
    assert.match(asset.headers.get('content-type') ?? '', file.endsWith('.css') ? /css/ : /javascript/);
    assert.ok((await asset.text()).length > 0);
  }
  const initial = await editor.next('init');
  assert.deepEqual(initial.world.map, scenario.map);
  assert.deepEqual((await observer.next('init')).world, initial.world);
  editor.send({ type: 'pause', runId: initial.runId });
  const paused = await editor.next('state');
  assert.deepEqual(await observer.next('state'), paused);

  const edited = structuredClone(scenario);
  edited.map.roads[0].crossing = 9999;
  editor.send({ type: 'reset', runId: initial.runId, scenario: edited });
  assert.ok((await editor.next('error')).message);
  observer.send({ type: 'export', runId: initial.runId });
  const original = (await observer.next('recording')).recording;
  assert.equal(original.stopTick, paused.tick);
  assert.equal(original.revision, initial.world.revision);
  assert.deepEqual(original.scenario, scenario);

  edited.map.roads[0].crossing = 24;
  editor.send({ type: 'reset', runId: initial.runId, scenario: edited });
  const installed = await editor.next('init');
  const { runId, world } = installed;
  assert.notEqual(runId, initial.runId);
  assert.notEqual(world.revision, initial.world.revision);
  assert.notDeepEqual(world.walls, initial.world.walls);
  assert.deepEqual(world.map, edited.map);
  assert.deepEqual(installed.scenario, edited);
  assert.deepEqual(await observer.next('init'), installed);
  observer.send({ type: 'reset', runId: initial.runId, scenario });
  assert.match((await observer.next('error')).message, /run changed/i);

  editor.send({ type: 'pause', runId });
  const state = await editor.next('state');
  assert.ok(state.paused);
  assert.deepEqual(await observer.next('state'), state);
  // The former crossing is now asphalt. Only the sidewalk move should commit.
  editor.send({ type: 'move', runId, entity: 1, point: { x: 0, z: 0 } });
  assert.ok((await editor.next('error')).message);
  const point = { x: -20, z: -7 };
  editor.send({ type: 'move', runId, entity: 1, point });
  editor.send({ type: 'step', runId });
  const tick = state.tick + 1;
  assert.equal((await editor.next('accepted')).tick, tick);
  const pose = await editor.next('pose', tick);
  assert.equal(pose.positions.length, 2000);
  assert.deepEqual(await observer.next('pose', tick), pose);

  observer.send({ type: 'export', runId });
  const { recording } = await observer.next('recording');
  assert.equal(recording.revision, world.revision);
  assert.deepEqual(recording.scenario, edited);
  assert.deepEqual(recording.commands, [{ seq: 1, tick, entity: 1, point }]);
  assert.equal(verify(recording).tick, tick);
  recording.scenario = scenario;
  assert.throws(() => verify(recording), /revision mismatch|diverged/i);
});

test('live network rejects a clipped junction, then applies a new arm and replays a crossing', {
  timeout: 20_000,
}, async t => {
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
    scenario: { version: 2, layout: 'island', seed: 42, count: 1000, map: networkMap() } });
  const driver = connect(app.port, t.signal);
  const observer = connect(app.port, t.signal);
  t.after(async () => { driver.close(); observer.close(); await app.close(); });
  const initial = await driver.next('init');
  assert.deepEqual(initial.scenario.map, networkMap());
  assert.deepEqual(await observer.next('init'), initial);
  const scenario = structuredClone(initial.scenario);
  const road = { id: 6, axis: 'z' as const, x: -200, z: 19, length: 160, crossing: 0 };
  scenario.map!.roads.push(road);
  driver.send({ type: 'reset', runId: initial.runId, scenario });
  assert.ok((await driver.next('error')).message);
  driver.send({ type: 'export', runId: initial.runId });
  assert.equal((await driver.next('recording')).recording.revision, initial.world.revision);
  road.z = 20;
  driver.send({ type: 'reset', runId: initial.runId, scenario });
  const next = await driver.next('init');
  const { runId } = next;
  assert.deepEqual(await observer.next('init'), next);
  assert.deepEqual(next.scenario, scenario);
  assert.notEqual(next.world.revision, initial.world.revision);
  driver.send({ type: 'pause', runId });
  await driver.next('state');
  driver.send({ type: 'move', runId, entity: 50, point: { x: -200, z: -60 } });
  assert.ok((await driver.next('error')).message);
  const point = { x: -200, z: -44 };
  driver.send({ type: 'move', runId, entity: 50, point });
  driver.send({ type: 'step', runId });
  await driver.next('accepted');
  await driver.next('pose');
  observer.send({ type: 'export', runId });
  const { recording } = await observer.next('recording');
  assert.equal(recording.commands.length, 1);
  assert.deepEqual(recording.commands[0].point, point);
  assert.equal(verify(recording).tick, recording.stopTick);
});

test('a draft survives a queued restart and only its author gets the apply acknowledgement', {
  timeout: 15_000,
}, async t => {
  const scenario = { version: 2 as const, layout: 'open' as const, seed: 42, count: 10 };
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0, scenario });
  const author = connect(app.port, t.signal, true);
  const peer = connect(app.port, t.signal);
  t.after(async () => {
    author.close();
    peer.close();
    await app.close();
  });
  const { runId } = await author.next('init');
  assert.equal((await peer.next('init')).runId, runId);
  const map = starterMap();
  // Send both before reading either response. The draft contains no
  // run ID, population or seed captured when the editor opened.
  const settings = { ...scenario, seed: 128, count: 50 };
  author.send({ type: 'reset', runId, scenario: settings });
  author.send({ type: 'applyMap', map });
  const restarted = await author.next('init');
  assert.equal(restarted.mapApplied, undefined);
  assert.deepEqual(await peer.next('init'), restarted);
  const installed = await author.next('init');
  const observed = await peer.next('init');
  assert.equal(installed.mapApplied, true);
  assert.equal(observed.mapApplied, undefined);
  assert.equal(observed.runId, installed.runId);
  assert.notEqual(installed.runId, restarted.runId);
  assert.deepEqual(installed.scenario, { ...settings, layout: 'island', travel: 'lots', map: editableMap(map) });
  assert.deepEqual(observed.scenario, installed.scenario);

  // A bad draft must leave the shared world intact, and an identical
  // map from a different client must acknowledge only that client.
  peer.send({ type: 'applyMap', map: { ...map, roads: [] } });
  assert.ok((await peer.next('error')).message);
  peer.send({ type: 'export', runId: installed.runId });
  const { recording } = await peer.next('recording');
  assert.deepEqual(recording.scenario, installed.scenario);
  assert.equal(verify(recording).tick, recording.stopTick);
  peer.send({ type: 'applyMap', map });
  assert.equal((await peer.next('init')).mapApplied, true);
  assert.equal((await author.next('init')).mapApplied, undefined);
});

test('live lot visits keep all 1,000 poses, inspect a destination and replay the pedestrian run', {
  timeout: 30_000,
}, async t => {
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0 });
  const driver = connect(app.port, t.signal, true);
  t.after(async () => { driver.close(); await app.close(); });
  const { scenario, runId } = await driver.next('init');
  assert.equal(scenario.travel, 'lots');
  assert.equal(scenario.count, 1000);
  const first = await driver.next('pose');
  assert.equal(first.positions.length, 2000);
  assert.ok(first.positions.every(Number.isFinite));
  driver.send({ type: 'pause', runId });
  const paused = await driver.next('state');
  driver.send({ type: 'select', runId, entity: 1000 });
  const focus = await driver.next('focus');
  assert.equal(focus.entity, 1000);
  assert.ok(scenario.map!.lots.some(lot => lot.id === focus.destinationLot));
  assert.ok(Number.isInteger(focus.visitingTicks));
  driver.send({ type: 'move', runId, entity: 1000, point: focus.goal });
  assert.match((await driver.next('error')).message, /free roam/i);
  driver.send({ type: 'step', runId });
  const pose = await driver.next('pose', paused.tick + 1);
  const selected = await driver.next('focus');
  driver.send({ type: 'export', runId });
  const { recording } = await driver.next('recording');
  const { latest, partial } = recording.performance.server;
  const stats = latest.pedestrians!;
  assert.equal(stats.walking + stats.visiting, 1000);
  assert.equal(stats.visiting, pose.blocked.filter(b => b === VISITING).length);
  assert.equal(stats.arrivals, latest.completed);
  assert.equal(stats.unreachableLots, 0);
  assert.ok(stats.progress && Number.isInteger(stats.progress.stalled));
  assert.equal(recording.congestion?.filter(p => p.arrivals !== undefined).length, scenario.map!.lots.length);
  assert.equal(recording.congestion?.reduce((n, p) => n + (p.arrivals ?? 0), 0), stats.arrivals);
  assert.ok(Array.isArray(recording.inspection.longestStalls));
  assert.ok(Number.isInteger(selected.stallTicks));
  assert.equal(recording.inspection.selected.stallTicks, selected.stallTicks);
  for (const n of [stats.offPavement, stats.crossings, stats.unmarkedCrossings]) {
    assert.ok(Number.isSafeInteger(n) && n >= 0);
  }
  assert.deepEqual(partial.pedestrians, stats);
  assert.equal(recording.inspection.selected.destinationLot, selected.destinationLot);
  assert.equal(recording.inspection.selected.visitingTicks, selected.visitingTicks);
  assert.deepEqual(recording.inspection.selected.route, selected.route);
  assert.deepEqual(recording.commands, []);
  assert.equal(verify(recording).tick, pose.tick);
  delete recording.scenario.travel;
  assert.throws(() => verify(recording), /revision mismatch|diverged/i);

  driver.send({ type: 'reset', runId, scenario: { ...scenario, count: 10 } });
  const updated = await driver.next('init');
  assert.equal(updated.scenario.travel, 'lots');
  assert.equal(updated.scenario.count, 10);
});

test('lots work without inventing a crosswalk and one-lot maps fall back to free roam', {
  timeout: 10_000,
}, async t => {
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
    scenario: { version: 2, layout: 'island', travel: 'lots', seed: 42, count: 10, map: twoLotMap() } });
  const driver = connect(app.port, t.signal, true);
  t.after(async () => { driver.close(); await app.close(); });
  const initial = await driver.next('init');
  const unmarked = twoLotMap();
  unmarked.roads[0].crossings = [];
  driver.send({ type: 'applyMap', map: unmarked });
  const installed = await driver.next('init');
  assert.notEqual(installed.runId, initial.runId);
  assert.equal(installed.scenario.travel, 'lots');
  assert.deepEqual(installed.world.map, unmarked);
  driver.send({ type: 'export', runId: installed.runId });
  const { recording } = await driver.next('recording');
  assert.deepEqual(recording.scenario.map, unmarked);
  assert.equal(recording.performance.server.latest.pedestrians!.crossings, 0);
  assert.equal(verify(recording).tick, recording.stopTick);
  const map = starterMap();
  map.lots.length = 1;
  driver.send({ type: 'applyMap', map });
  const fallback = await driver.next('init');
  assert.equal(fallback.scenario.travel, 'free');
  assert.equal((await driver.next('focus')).destinationLot, undefined);
});

test('explicit free roam accepts an asphalt destination and replays the redirect', {
  timeout: 10_000,
}, async t => {
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
    scenario: { version: 2, layout: 'island', travel: 'lots', seed: 42, count: 10, map: twoLotMap() } });
  const driver = connect(app.port, t.signal, true);
  t.after(async () => { driver.close(); await app.close(); });
  const initial = await driver.next('init');
  driver.send({ type: 'reset', runId: initial.runId, scenario: { ...initial.scenario, travel: 'free' } });
  const { scenario, runId } = await driver.next('init');
  assert.equal(scenario.travel, 'free');
  assert.deepEqual(scenario.map, initial.scenario.map);
  driver.send({ type: 'pause', runId });
  await driver.next('state');
  const point = { x: 50, z: 0 }; // on the road and outside the marked crossing
  driver.send({ type: 'move', runId, entity: 1, point });
  driver.send({ type: 'step', runId });
  await driver.next('accepted');
  driver.send({ type: 'export', runId });
  const { recording } = await driver.next('recording');
  assert.equal(recording.scenario.travel, 'free');
  assert.equal(recording.congestion, undefined);
  assert.equal(recording.inspection.selected.stallTicks, undefined);
  assert.deepEqual(recording.commands[0].point, point);
  assert.equal(verify(recording).tick, recording.stopTick);
  delete recording.scenario.travel;
  assert.throws(() => verify(recording), /revision mismatch|diverged|invalid move/i);
});

test('vehicle run shares poses, survives an invalid map and exports the selected trip for playback', {
  timeout: 15_000,
}, async t => {
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
    scenario: { version: 2, layout: 'open', seed: 123, count: 10 } });
  const driver = connect(app.port, t.signal, true);
  const observer = connect(app.port, t.signal);
  t.after(async () => {
    driver.close();
    observer.close();
    await app.close();
  });
  const start = await driver.next('init');
  await observer.next('init');
  const drive = { profile: -1, speed: 40, direction: 0, stops: false, network: true } as const;
  driver.send({ type: 'reset', runId: start.runId, scenario: {
    version: 2, layout: 'island', travel: 'vehicles', seed: 42, count: 5, map: engineeringMap(), drive } });
  const { runId, world } = await driver.next('init');
  assert.deepEqual(world.vehicles, [0, 1, 2, 3, 4]);
  assert.deepEqual((await observer.next('init')).scenario.drive, drive);
  const first = await driver.next('pose', 2);
  assert.equal(first.headings?.length, 5);
  assert.equal(first.braking?.length, 5);
  assert.deepEqual((await observer.next('pose', first.tick)).positions, first.positions);
  driver.send({ type: 'select', runId, entity: 5 });
  let focus = await driver.next('focus');
  while (focus.entity !== 5) focus = await driver.next('focus');
  assert.equal(focus.vehicle?.profile, 4);
  assert.ok(focus.vehicle.speed > 0);
  assert.deepEqual(focus.route.at(-1), focus.goal);
  driver.send({ type: 'pause', runId });
  const paused = await driver.next('state');
  driver.send({ type: 'move', runId, entity: 5, point: { x: 0, z: 0 } });
  assert.match((await driver.next('error')).message, /circuit/);
  driver.send({ type: 'applyMap', map: starterMap() });
  assert.match((await driver.next('error')).message, /loop/);
  driver.send({ type: 'step', runId });
  assert.equal((await driver.next('state')).tick, paused.tick + 1);
  driver.send({ type: 'export', runId });
  const { recording } = await driver.next('recording');
  assert.equal(recording.stopTick, paused.tick + 1);
  assert.equal(recording.inspection.selected.vehicle?.profile, 4);
  assert.ok(recording.performance.server.latest.vehicles?.junctions);
  assert.equal(recording.performance.server.latest.vehicles?.sweptChecks, recording.stopTick * 5);
  assert.equal(recording.performance.server.latest.pedestrians, undefined);
  assert.equal(verify(recording).digest, recording.checks.at(-1)!.digest);
  // Use the second browser for the next two resets. One connection
  // cannot send five map/export requests inside a single rate window.
  observer.send({ type: 'applyMap', map: networkMap() });
  const updated = await observer.next('init');
  assert.ok(updated.mapApplied);
  assert.deepEqual(updated.scenario.drive, drive);
  const shared = await driver.next('init');
  assert.equal(shared.runId, updated.runId);
  assert.equal(shared.mapApplied, undefined);
  observer.send({ type: 'reset', runId: updated.runId, scenario: start.scenario });
  assert.equal((await driver.next('init')).world.vehicles, undefined);
  assert.equal((await driver.next('pose')).headings, undefined);
});

test('two observers share one mixed frame, select either population and replay a paused step', {
  timeout: 15_000,
}, async t => {
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
    scenario: { version: 2, layout: 'island', travel: 'mixed', count: 32, vehicleCount: 3, seed: 42 } });
  const first = connect(app.port, t.signal, true), other = connect(app.port, t.signal);
  t.after(async () => {
    first.close();
    other.close();
    await app.close();
  });
  const { runId, world } = await first.next('init');
  assert.deepEqual(world.vehicles, [0, 1, 2]);
  await other.next('init');
  first.send({ type: 'pause', runId });
  const paused = await first.next('state');
  await other.next('state');
  other.send({ type: 'select', runId, entity: 35 });
  const walker = await other.next('focus');
  assert.equal(walker.entity, 35);
  assert.ok(walker.destinationLot);
  first.send({ type: 'step', runId });
  const a = await first.next('pose', paused.tick + 1), b = await other.next('pose', paused.tick + 1);
  assert.equal(a.headings?.length, 3);
  assert.equal(a.positions.length, 70);
  assert.deepEqual(a, b);
  other.send({ type: 'export', runId });
  const { recording } = await other.next('recording');
  assert.equal(recording.focus, 35);
  assert.ok(recording.inspection.selected.destinationLot);
  assert.ok(recording.trafficEvents);
  const stats = recording.performance.server.latest;
  assert.ok(stats.traffic && stats.vehicles && stats.pedestrians);
  assert.equal(stats.vehicles.sweptChecks, 3 * a.tick);
  assert.equal(verify(recording).digest, recording.checks.at(-1)!.digest);
  first.send({ type: 'select', runId, entity: 36 });
  assert.match((await first.next('error')).message, /Unknown/);
  first.send({ type: 'applyMap', map: networkMap() });
  const updated = await first.next('init');
  assert.equal(updated.scenario.travel, 'mixed');
  assert.equal(updated.scenario.count, 32);
  assert.equal(updated.scenario.vehicleCount, 3);
});
