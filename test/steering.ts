import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, plan, speed } from '../src/arena.js';
import { sweptContact } from '../src/crowd.js';
import { starterMap } from '../src/map.js';
import { defaultScenario, HZ } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';

// Match the two Stage 1 LAN recordings without shipping private exports.
// These longer checks run separately from the quick npm test suite.
for (const [layout, ticks] of [['open', 18544], ['passage', 14854]] as const) {
  test(`seed 42 • ${layout} • ${ticks} ticks`, t => {
    const arena = generateArena({ ...defaultScenario, layout, count: 1000, seed: 42 });
    const run = new Session(arena);
    const c = run.crowd;
    const metrics = arena.starts.map(({ x, z }, i) => ({
      x, z, dx: 0, dz: 0, step: speed(42, i + 1) / HZ,
      target: c.route(i + 1)[0], best: Infinity, travel: 0, consecutive: 0,
    }));
    let reversals = 0, longest = 0, maxWait = 0, maxTravel = 0;
    while (run.tick < ticks) {
      run.step();
      for (let i = 0; i < metrics.length; i++) {
        const m = metrics[i], x = c.x[i], z = c.z[i];
        const dx = x - m.x, dz = z - m.z;
        const distance = Math.sqrt(dx * dx + dz * dz);
        if (distance > m.step + 1e-10 || !clearSegment(arena, m.x, m.z, x, z)) {
          assert.fail(`Illegal step by #${i + 1} at tick ${run.tick}`);
        }
        const target = c.route(i + 1)[0];
        // A new leg or trip can legitimately reverse direction.
        if (target !== m.target) {
          m.target = target;
          m.best = Infinity;
          m.dx = m.dz = 0;
        }
        const previous = Math.sqrt(m.dx * m.dx + m.dz * m.dz);
        if (distance >= .02 && previous >= .02 &&
            dx * m.dx + dz * m.dz <= Math.cos(150 * Math.PI / 180) * distance * previous) {
          reversals++;
          longest = Math.max(longest, ++m.consecutive);
        } else m.consecutive = 0;
        // Measure wasted travel independently of the engine's wait counter.
        const ax = target.x - x, az = target.z - z;
        const left = Math.sqrt(ax * ax + az * az);
        if (left <= m.best - .02) {
          m.best = left;
          m.travel = 0;
        } else m.travel += distance;
        maxTravel = Math.max(maxTravel, m.travel);
        maxWait = Math.max(maxWait, c.waitTicks[i]);
        m.x = x;
        m.z = z;
        m.dx = dx;
        m.dz = dz;
      }
    }
    t.diagnostic(`${c.completed} trips, ${reversals} sharp reversals, longest streak ${longest}, ` +
      `max wait ${(maxWait / HZ).toFixed(2)} s, max travel without progress ${maxTravel.toFixed(2)} m`);
    // Regression limits apply only to these fixtures. They never drive movement.
    assert.ok(c.trips.every(Boolean), 'every shape should reach at least one goal');
    assert.ok(c.completed >= (layout === 'open' ? 38000 : 5400), 'crowd throughput fell');
    assert.ok(longest < 10 && reversals < 10000, 'repeated heading reversals');
    assert.ok(maxTravel < 60 && maxWait < 30 * HZ, 'sustained loss of progress');
    const capture = run.capture();
    const replay = verifyIncident(capture);
    assert.equal(replay.checkpoints, capture.checks.length);
    assert.equal(replay.completed, c.completed);
  });
}

// Recreate the Stage 1.1 gridlock from its inputs. Expected outcomes change
// with steering, so verify the new recording against its own checkpoints.
test('seed 42 • passage • three redirects • 6145 ticks', t => {
  const arena = generateArena({ ...defaultScenario, layout: 'passage', count: 1000, seed: 42 });
  const run = new Session(arena), c = run.crowd;
  const moves = [
    { tick: 178, seq: 1, entity: 1, point: { x: 11.44, z: -1.4 } },
    { tick: 372, seq: 2, entity: 1, point: { x: 52.03, z: 12.46 } },
    { tick: 555, seq: 3, entity: 1, point: { x: 2.73, z: -42 } },
  ];
  const stopTick = 6145, window = 10 * HZ;
  const x = c.x.slice(), z = c.z.slice();
  const limits = arena.starts.map((_, i) => speed(42, i + 1) / HZ);
  let arrival = 0, previous = 0;
  const lateTrips: number[] = [];
  while (run.tick < stopTick) {
    x.set(c.x);
    z.set(c.z);
    const command = moves[run.commands.length];
    if (command?.tick === run.tick + 1) {
      const route = plan(arena, { x: x[0], z: z[0] }, command.point);
      assert.ok(route);
      run.step({ command, route });
    } else run.step();
    for (let i = 0; i < x.length; i++) {
      const dx = c.x[i] - x[i], dz = c.z[i] - z[i];
      if (!(Math.sqrt(dx * dx + dz * dz) <= limits[i] + 1e-10) ||
          !clearSegment(arena, x[i], z[i], c.x[i], c.z[i])) {
        assert.fail(`Illegal step by #${i + 1} at tick ${run.tick}`);
      }
      if (i && sweptContact(x[0] - x[i], z[0] - z[i],
        c.x[0] - x[0] - dx, c.z[0] - z[0] - dz, 2 * arena.radius - 1e-10)) {
        assert.fail(`Shape #1 crossed #${i + 1} at tick ${run.tick}`);
      }
    }
    if (!arrival && c.trips[0]) {
      assert.deepEqual({ x: c.x[0], z: c.z[0] }, moves[2].point);
      arrival = run.tick;
    }
    const remaining = stopTick - run.tick;
    if (remaining <= 3 * window && remaining % window === 0) {
      if (remaining < 3 * window) lateTrips.push(c.completed - previous);
      previous = c.completed;
    }
  }
  t.diagnostic(`#1 arrival tick ${arrival}, ${c.completed} trips, final 10 s windows: ${lateTrips.join(', ')}`);
  assert.ok(arrival > moves[2].tick, 'shape #1 never reached its redirected goal');
  assert.ok(c.completed >= 1700, 'crowd throughput fell after the redirects');
  assert.ok(lateTrips.every(count => count >= 100), 'traffic failed to keep flowing');
  const capture = run.capture();
  assert.deepEqual(capture.commands, moves);
  const replay = verifyIncident(capture);
  assert.equal(replay.checkpoints, 107);
  assert.equal(replay.completed, c.completed);
});

// Audit the starter district against the full list of obstacles, independent
// of the short-step index. Count actual centre-line transits in both directions.
test('seed 42 • island • two blocks • 7200 ticks', t => {
  const arena = generateArena({ ...defaultScenario, map: starterMap() });
  const geometry = { bounds: arena.bounds, walls: arena.walls, radius: arena.radius };
  const run = new Session(arena), c = run.crowd;
  const x = c.x.slice(), z = c.z.slice();
  const limits = arena.starts.map((_, i) => speed(42, i + 1) / HZ);
  let north = 0, south = 0, peak = 0, previous = 0;
  const windows: number[] = [];
  while (run.tick < 7200) {
    run.step();
    for (let i = 0; i < x.length; i++) {
      const dx = c.x[i] - x[i], dz = c.z[i] - z[i];
      if (!(Math.sqrt(dx * dx + dz * dz) <= limits[i] + 1e-10) ||
          !clearSegment(geometry, x[i], z[i], c.x[i], c.z[i])) {
        assert.fail(`Illegal step by #${i + 1} at tick ${run.tick}`);
      }
      if (Math.abs(c.x[i]) < 120 && (c.z[i] < 0) !== (z[i] < 0)) {
        assert.ok(Math.abs(c.x[i]) <= 6 - arena.radius, 'crossing outside the marked gap');
        if (dz > 0) south++;
        else north++;
      }
      peak = Math.max(peak, c.waitTicks[i]);
    }
    x.set(c.x);
    z.set(c.z);
    if (run.tick % (20 * HZ) === 0) {
      windows.push(c.completed - previous);
      previous = c.completed;
    }
  }
  t.diagnostic(`${c.completed} trips, 20 s windows ${windows.join(', ')}, ${north} north, ${south} south, ` +
    `peak wait ${(peak / HZ).toFixed(2)} s`);
  assert.ok(c.trips.every(Boolean), 'every shape should reach a goal');
  assert.ok(windows.every(count => count > 500), 'traffic stopped flowing');
  assert.ok(north && south, 'crosswalk should carry traffic both ways');
  assert.ok(peak < 30 * HZ, 'sustained wait at a corner');
  const capture = run.capture();
  const replay = verifyIncident(capture);
  assert.equal(replay.checkpoints, capture.checks.length);
  assert.equal(replay.completed, c.completed);
});
