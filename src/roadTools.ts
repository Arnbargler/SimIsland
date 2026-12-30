import type { IslandMap, Road } from './map.js';
import { crossingWidth, junctionReach, pathRoad, roadStation, streetPoint, type compileNetwork } from './network.js';
import { quarterPath, type RoadPath } from './roadPath.js';
import { streetPlacement, streetSpan, streetTarget, type Span, type Target } from './streetDraft.js';
import type { Point } from './world.js';

type Network = ReturnType<typeof compileNetwork>;
export type Piece = 'straight' | 'angled' | 'diagonal' | 'curve' | 'left' | 'right';
export const distance = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.z - q.z);

// Lock a quarter bend to the outgoing tangent of a connected road.
// An isolated bend starts on the nearest compass axis. Its end rotates
// with the selected turn direction, keeping the radius under mouse control.
function constrain(piece: Piece, start: Target, cursor: Point) {
  const a = start.point, dx = cursor.x - a.x, dz = cursor.z - a.z;
  if (!['diagonal', 'left', 'right'].includes(piece)) return cursor;
  let ux = Math.sign(dx) || 1, uz = Math.sign(dz) || 1;
  if (piece !== 'diagonal' && start.end && start.road) {
    const r = start.road, h = r.length / 2;
    const sign = distance(streetPoint(r, h, 0), a) < 1e-5 ? 1 : -1;
    const p = streetPoint(r, sign * h, 0), q = streetPoint(r, sign * h, 1);
    const k = (r.axis === 'x' ? 1 : -1) * sign;
    const x = k * (q.z - p.z), z = k * (p.x - q.x);
    const turn = piece === 'right' ? 1 : -1;
    ux = x - turn * z;
    uz = z + turn * x;
  }
  const radius = Math.round((dx * ux + dz * uz) / 2);
  if (radius <= 0) throw new Error('Move outward from the end or choose the other bend direction.');
  return { x: a.x + radius * ux, z: a.z + radius * uz };
}

export function roadProposal(map: IslandMap, net: Network, piece: Piece, anchor: Target, p: Point,
                             radius: number, apex?: Point, lanes: 2|4=2) {
  if (piece === 'straight') {
    const span = streetSpan(net, anchor, p, radius);
    return { ...streetPlacement(map, span, undefined, lanes), span };
  }
  const start = anchor.point, aim = constrain(piece, anchor, streetTarget(net, p, 0).point);
  let hit = streetTarget(net, aim, radius);
  const fixed = piece === 'diagonal' || piece === 'left' || piece === 'right';
  const snapped = hit.road || hit.arms;
  if (fixed && (!snapped || distance(hit.point, aim) > 1e-6)) {
    // Only snap along the constrained bearing. Project a nearby endpoint
    // back onto that ray, never rotate a fixed piece towards a near miss.
    const d = distance(start, aim);
    const onRay = d > 0 && (hit.point.x - start.x) * (aim.x - start.x) +
      (hit.point.z - start.z) * (aim.z - start.z) > 0 && Math.abs(
      (hit.point.x - start.x) * (aim.z - start.z) - (hit.point.z - start.z) * (aim.x - start.x)) < d * 1e-6;
    if (!snapped || !onRay) hit = { point: aim };
  }
  const end = hit.point;
  let path: RoadPath;
  if (piece === 'curve') {
    if (!apex) throw new Error('Click the apex the road will pass through.');
    path = { kind: 'curve', start, apex, end };
  } else if (piece === 'left' || piece === 'right') path = quarterPath(start, end, piece === 'left');
  else path = { kind: 'line', start, end };
  const ids = new Set(map.roads.map(r => r.id));
  let id = 1;
  while (ids.has(id)) id++;
  const road = pathRoad(id, path);
  if(lanes===4) road.lanes=4;
  const span: Span = { axis: 'x', start: anchor, finish: hit, length: road.length, limit: 0 };
  const label = [anchor, hit].flatMap(t => t.arms ? ['junction'] : t.road ? ['road ' + t.road.id] : []);
  return { map: { ...map, roads: [...map.roads, road] }, road, span, warning: undefined,
    label: anchor.arms && hit.arms ? 'Connect junctions' :
      label.length ? 'Join ' + label.join(' and ') : 'Click to place the road' };
}

// Clicking an existing stripe toggles only that crossing. The exact same
// proposal is used for hover, click and the Erase tool.
export function crosswalkChange(map: IslandMap, net: Network, road: Road, point: Point) {
  const station = roadStation(road, point);
  const active = road.crossings ?? net.passages.find(p => p.road.id === road.id)!.offsets;
  const existing = active.find(x => Math.abs(x - station) <= crossingWidth / 2);
  const erase = existing !== undefined;
  let offset = existing ?? Math.round(station * 2) / 2;
  if (!erase) {
    for (const j of net.junctions) {
      if (j.horizontal !== road.id && j.vertical !== road.id) continue;
      const at = j[road.axis] - road[road.axis];
      const target = at + Math.sign(station - at) * (junctionReach + crossingWidth / 2);
      if (Math.abs(target - station) <= 8) offset = target;
    }
  }
  const crossings = erase ? active.filter(n => n !== offset) : [...active, offset].sort((a, b) => a - b);
  const roads = map.roads.map(r => r.id === road.id ? { ...r, crossing: 0, crossings } : r);
  return { map: { ...map, roads }, erase, offset, label: (erase ? 'Remove' : 'Add') + ' crosswalk · Road ' + road.id };
}
