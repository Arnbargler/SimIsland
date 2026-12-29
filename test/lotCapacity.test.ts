import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena } from '../src/arena.js';
import { district500, validateMap, type IslandMap } from '../src/map.js';
import { defaultScenario } from '../src/protocol.js';
import { walkRoute } from '../src/walking.js';

test('500 lots fit, survive map loading and provide destinations for 1,000 walkers', () => {
  const map = district500();
  assert.deepEqual(validateMap(JSON.parse(JSON.stringify(map))), map);
  const arena = generateArena({ ...defaultScenario, count: 1000, map });
  const { entrances, destinations, unreachableLots } = arena.walks!;
  assert.equal(entrances.length, 500);
  assert.equal(unreachableLots, 0);
  assert.equal(destinations.length, 1000);
  assert.ok(destinations.some(id => id > 255));
  const last = entrances.at(-1)!;
  assert.equal(last.id, 500);
  assert.ok(entrances.every(e => last.next[e.node] >= 0 && last.direct[e.node] >= 0));

  map.lots.push({ ...map.lots[0], id: 501, road: 11, side: 1, offset: -270 });
  assert.throws(() => validateMap(map), /up to 500 lots/);
});

test('large drafts still connect separated streets across grass and respect building walls', () => {
  const map: IslandMap = { version: 1, roads: [], lots: [] };
  for (let road = 1; road <= 4; road++) {
    map.roads.push({ id: road, axis: 'x', x: 0, z: (road - 2.5) * 100, length: 170, crossing: 0, crossings: [0] });
    for (const side of [-1, 1] as const) for (let i = -2; i <= 2; i++) {
      map.lots.push({ id: map.lots.length + 1, road, side, offset: i * 14, width: 12, depth: 18 });
    }
  }
  const arena = generateArena({ ...defaultScenario, count: 1, map });
  const walks = arena.walks!;
  const first = walks.entrances[0], last = walks.entrances.at(-1)!;
  assert.ok(walks.entrances.every(e => last.next[e.node] >= 0 && last.direct[e.node] >= 0));
  const origin = { node: first.node, lot: first.id };
  const route = walkRoute(walks, first.inside, origin, last.id, last.inside, arena.scenario.seed, 1);
  let previous = first.inside;
  for (const p of route) {
    assert.ok(clearSegment(arena, previous.x, previous.z, p.x, p.z));
    previous = p;
  }
  assert.deepEqual(previous, last.inside);
});
