import assert from 'node:assert/strict';
import test from 'node:test';
import { validateMap, type IslandMap } from '../src/map.js';
import { compileNetwork } from '../src/network.js';
import { snapRadius, streetPlacement, streetSpan, streetTarget } from '../src/streetDraft.js';
import { bendConflicts, directedLanes, movements, sweep, vehicles } from '../src/turns.js';
import { walkDistrict } from './walking.js';

// Reproduce the seven-piece loop drawn on a blank island in Chromium.
// Use deliberately imprecise clicks, including two end-to-end joins.
test('editor loop • five junctions • 1,000 walkers • ten-minute replay', t => {
  let map: IslandMap = { version: 1, roads: [], lots: [] };
  const radius = snapRadius(.55);
  function add(x: number, z: number, endX: number, endZ: number, bend?: number) {
    const net = compileNetwork(map.roads);
    const anchor = streetTarget(net, { x, z }, radius);
    const span = streetSpan(net, anchor, { x: endX, z: endZ }, radius);
    const proposal = streetPlacement(map, span, bend);
    assert.equal(proposal.warning, undefined);
    map = validateMap(proposal.map);
  }
  add(-300, -100, -100, -100);
  add(-90, -87, 100, -94, 19);
  add(108, -109, 300, -93, -18);
  add(-310, -90, -306, 100);
  add(-285, 112, 300, 109);
  add(311, 90, 290, -85, -18);
  add(0, 292, 8, 114);
  const saved = validateMap(JSON.parse(JSON.stringify(map)));
  const network = compileNetwork(saved.roads);
  assert.equal(network.continuations.length, 2);
  assert.equal(network.junctions.length, 5);
  for (const road of saved.roads) assert.deepEqual(bendConflicts(road), []);
  const lanes = directedLanes(network);
  const routes = network.junctions.flatMap(j => movements(lanes, j));
  assert.equal(routes.length, 14);
  for (const v of vehicles) for (const route of routes) assert.deepEqual(sweep(network, route, v).issues, []);
  const { totals } = walkDistrict(t, saved, 36000,
    'v2-island-42-1000-8e3c02ca136dc843a6f38c42fcd21abcc884851e8ad60babd378fb52daebcc55');
  assert.equal(totals.length, 17);
  assert.ok(totals.every(c => c.back && c.forward));
});
