import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, speed } from '../src/arena.js';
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
