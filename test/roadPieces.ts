import assert from 'node:assert/strict';
import { validateMap, type IslandMap } from '../src/map.js';
import { compileNetwork } from '../src/network.js';
import { roadProposal, crosswalkChange, type Piece } from '../src/roadTools.js';
import { snapRadius, streetTarget } from '../src/streetDraft.js';
import type { Point } from '../src/world.js';

// Follow the same click order as the editor, including the off-centre apex.
export function add(map: IslandMap, piece: Piece, x: number, z: number, endX: number, endZ: number, apex?: Point) {
  const net = compileNetwork(map.roads), radius = snapRadius(.55);
  const anchor = streetTarget(net, { x, z }, radius);
  const proposal = roadProposal(map, net, piece, anchor, { x: endX, z: endZ }, radius, apex);
  assert.equal(proposal.warning, undefined);
  return validateMap(proposal.map);
}

export function toggle(map: IslandMap, id: number, x: number, z: number) {
  const road = map.roads.find(r => r.id === id)!;
  return validateMap(crosswalkChange(map, compileNetwork(map.roads), road, { x, z }).map);
}

export function pieces() {
  let map = add({ version: 1, roads: [], lots: [] }, 'straight', -340, -190, -140, -190);
  map = add(map, 'right', -140, -190, -60, -110);
  map = add(map, 'straight', -60, -110, -60, 40);
  map = add(map, 'curve', -60, 40, 80, 160, { x: -20, z: 120 });
  map = add(map, 'angled', 80, 160, 250, 100);
  map = add(map, 'diagonal', 250, 100, 400, 250);
  map = add(map, 'straight', -400, 100, -160, 100);
  map = add(map, 'straight', -260, -30, -260, 240);
  map = add(map, 'left', -260, 240, -180, 320);
  return add(map, 'angled', 150, -200, 360, -66);
}

export function striped(map: IslandMap) {
  map = toggle(map, 1, -300, -190);
  map = toggle(map, 4, -19.75, 120.25);
  map = toggle(map, 8, -260, 120);
  return toggle(map, 10, 255, -133);
}
