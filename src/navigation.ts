import { planes } from './geometry.js';
import type { Point, Rect } from './world.js';

// A guide may narrow the distance from which a walker can round a turn.
// Final destinations always require exact arrival.
export interface Waypoint extends Point { passRadius?: number; detour?: true }

const tile = 16;
export const turnMargin = 2.5;
interface Geometry { bounds: Rect; radius: number; walls: Rect[]; index?: ReturnType<typeof indexWalls> }

// Keep long look-ahead checks local even when a bend is made of many tiles.
interface Branch extends Rect { left?: Branch; right?: Branch; leaves?: Rect[] }
function tree(boxes: Rect[]): Branch {
  const node: Branch = {
    minX: Math.min(...boxes.map(b => b.minX)), maxX: Math.max(...boxes.map(b => b.maxX)),
    minZ: Math.min(...boxes.map(b => b.minZ)), maxZ: Math.max(...boxes.map(b => b.maxZ)),
  };
  if (boxes.length <= 6) node.leaves = boxes;
  else {
    const splitX = node.maxX - node.minX >= node.maxZ - node.minZ;
    const middle = (b: Rect) => splitX ? b.minX + b.maxX : b.minZ + b.maxZ;
    boxes.sort((a, b) => middle(a) - middle(b));
    const mid = boxes.length >> 1;
    node.left = tree(boxes.slice(0, mid));
    node.right = tree(boxes.slice(mid));
  }
  return node;
}

export function indexWalls(bounds: Rect, walls: Rect[], radius: number) {
  const stride = Math.ceil((bounds.maxX - bounds.minX) / tile);
  const rows = Math.ceil((bounds.maxZ - bounds.minZ) / tile);
  const bins = Array.from({ length: stride * rows }, (): Rect[] => []);
  const pad = radius + 3;
  for (const wall of walls) {
    const x0 = Math.max(0, Math.floor((wall.minX - pad - bounds.minX) / tile));
    const x1 = Math.min(stride - 1, Math.floor((wall.maxX + pad - bounds.minX) / tile));
    const z0 = Math.max(0, Math.floor((wall.minZ - pad - bounds.minZ) / tile));
    const z1 = Math.min(rows - 1, Math.floor((wall.maxZ + pad - bounds.minZ) / tile));
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) bins[x + z * stride].push(wall);
    }
  }
  return { bins, stride, root: tree(walls.slice()) };
}

// Sweep a disc conservatively against each expanded convex tile. The bounds
// are convex so an in-bounds start and end imply a contained segment.
export function clearSegment(arena: Geometry, x: number, z: number, tx: number, tz: number) {
  const { bounds: b, radius: r, walls } = arena;
  if (tx < b.minX + r || tx > b.maxX - r || tz < b.minZ + r || tz > b.maxZ - r) return false;
  // Most checks span a single movement step. Each cell includes the
  // clearance of nearby solids. Long rays traverse a bounding box tree.
  const index = arena.index;
  if (!index) return clearTiles(walls, x, z, tx, tz, r);
  if (Math.abs(tx - x) > 3 || Math.abs(tz - z) > 3) return clearBranch(index.root, x, z, tx, tz, r);
  const bin = Math.floor((tx - b.minX) / tile) + index.stride * Math.floor((tz - b.minZ) / tile);
  return clearTiles(index.bins[bin], x, z, tx, tz, r);
}

function clearBranch(node: Branch, x: number, z: number, tx: number, tz: number, r: number): boolean {
  if (Math.max(x, tx) <= node.minX - r || Math.min(x, tx) >= node.maxX + r ||
      Math.max(z, tz) <= node.minZ - r || Math.min(z, tz) >= node.maxZ + r) return true;
  if (node.leaves) return clearTiles(node.leaves, x, z, tx, tz, r);
  return clearBranch(node.left!, x, z, tx, tz, r) && clearBranch(node.right!, x, z, tx, tz, r);
}

export function clearTiles(candidates: Rect[], x: number, z: number, tx: number, tz: number, r: number) {
  for (let k = 0; k < candidates.length; k++) {
    const box = candidates[k];
    const x0 = box.minX - r, x1 = box.maxX + r;
    const z0 = box.minZ - r, z1 = box.maxZ + r;
    if ((x <= x0 && tx <= x0) || (x >= x1 && tx >= x1) ||
        (z <= z0 && tz <= z0) || (z >= z1 && tz >= z1)) continue;
    let enter = 0, exit = 1;
    if (tx !== x) {
      const a = (x0 - x) / (tx - x), b = (x1 - x) / (tx - x);
      enter = Math.max(enter, Math.min(a, b));
      exit = Math.min(exit, Math.max(a, b));
    }
    if (tz !== z) {
      const a = (z0 - z) / (tz - z), b = (z1 - z) / (tz - z);
      enter = Math.max(enter, Math.min(a, b));
      exit = Math.min(exit, Math.max(a, b));
    }
    if (enter >= exit) continue;
    if (!box.outline) return false;
    for (const p of planes(box)) {
      const delta = (tx - x) * p.x + (tz - z) * p.z;
      const remaining = p.d + r - x * p.x - z * p.z;
      if (delta > 0) exit = Math.min(exit, remaining / delta);
      else if (delta < 0) enter = Math.max(enter, remaining / delta);
      else if (remaining <= 0) exit = enter;
      if (enter >= exit) break;
    }
    if (enter < exit) return false;
  }
  return true;
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

const isolated = 'A road or lot isolates a walkable area. Add a crosswalk to the enclosed block or open a path.';

// Keep the existing preset routes and their replay tie breaks. For larger
// layouts switch to local visibility edges and search only requested trips.
export function visibilityGraph(area: Geometry, guides: Point[] = []) {
  const nodes: Point[] = [];
  for (const wall of area.walls) {
    // Curved walls have their own sparse guides, independent of tile count.
    if (wall.outline) continue;
    for (const x of [wall.minX - turnMargin, wall.maxX + turnMargin]) {
      for (const z of [wall.minZ - turnMargin, wall.maxZ + turnMargin]) {
        if (clearSegment(area, x, z, x, z)) nodes.push({ x, z });
      }
    }
  }
  for (const p of guides) if (clearSegment(area, p.x, p.z, p.x, p.z)) nodes.push(p);
  const n = nodes.length;
  if (n > 384) return { nodes, links: localLinks(area, nodes) };
  const cost = new Float64Array(n * n).fill(Infinity);
  const next = new Int32Array(n * n).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = nodes[i];
    cost[i * n + i] = 0;
    for (let j = 0; j < i; j++) {
      const b = nodes[j];
      if (!clearSegment(area, a.x, a.z, b.x, b.z)) continue;
      cost[i * n + j] = cost[j * n + i] = distance(a, b);
      next[i * n + j] = j;
      next[j * n + i] = i;
    }
  }
  // Floyd–Warshall. Strict improvement keeps equal paths in stable map order.
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < n; i++) {
      const start = cost[i * n + k];
      if (!Number.isFinite(start)) continue;
      for (let j = 0; j < n; j++) {
        const via = start + cost[k * n + j];
        if (via < cost[i * n + j]) {
          cost[i * n + j] = via;
          next[i * n + j] = next[i * n + k];
        }
      }
    }
  }
  if (cost.includes(Infinity)) throw new Error(isolated);
  return { nodes, cost, next };
}

export function routeAcross(area: Geometry, graph: ReturnType<typeof visibilityGraph>, from: Point, to: Point) {
  if (graph.links) return search(area, graph.nodes, graph.links, from, to);
  const { nodes, cost, next } = graph, n = nodes.length;
  const ends = new Float64Array(n).fill(Infinity);
  for (let j = 0; j < n; j++) {
    const b = nodes[j];
    if (clearSegment(area, b.x, b.z, to.x, to.z)) ends[j] = distance(b, to);
  }
  let first = -1, last = -1, shortest = Infinity;
  for (let i = 0; i < n; i++) {
    const a = nodes[i];
    if (!clearSegment(area, from.x, from.z, a.x, a.z)) continue;
    const start = distance(from, a);
    if (start >= shortest) continue;
    for (let j = 0; j < n; j++) {
      const d = start + cost[i * n + j] + ends[j];
      if (d < shortest) {
        shortest = d;
        first = i;
        last = j;
      }
    }
  }
  if (first < 0) return null;
  const route = [nodes[first]];
  while (first !== last) {
    first = next[first * n + last];
    route.push(nodes[first]);
  }
  route.push(to);
  return route;
}

const neighbourhood = 96;

// Each edge stores the neighbouring node index and distance. Most useful
// edges are short. Across a long street or open space a longer sight line
// may be the only connection, so join any remaining components explicitly.
function localLinks(area: Geometry, nodes: Point[]) {
  const links = nodes.map(() => [] as number[]);
  const parent = nodes.map((_, i) => i);
  const size = nodes.map(() => 1);
  let groups = nodes.length;
  function root(i: number) {
    while (i !== parent[i]) i = parent[i] = parent[parent[i]];
    return i;
  }
  function connect(i: number, j: number, squared: number) {
    const d = Math.sqrt(squared);
    links[i].push(j, d);
    links[j].push(i, d);
    const u = root(i), v = root(j);
    if (u === v) return;
    parent[u] = v;
    size[v] += size[u];
    size[u] = 0;
    groups--;
  }
  const order = parent.slice().sort((a, b) => nodes[a].x - nodes[b].x);
  for (let k = 0; k < order.length; k++) {
    const i = order[k], a = nodes[i];
    for (let l = k - 1; l >= 0; l--) {
      const j = order[l], b = nodes[j], dx = a.x - b.x, dz = a.z - b.z;
      if (dx > neighbourhood) break;
      const squared = dx * dx + dz * dz;
      if (squared <= neighbourhood ** 2 && clearSegment(area, a.x, a.z, b.x, b.z)) connect(i, j, squared);
    }
  }
  // Try the smallest component first. A sealed city block can be rejected
  // after checking just its exits instead of testing every distant pair.
  while (groups > 1) {
    let small = -1;
    for (let i = 0; i < nodes.length; i++) {
      if (size[i] && (small < 0 || size[i] < size[small])) small = i;
    }
    let start = -1, end = -1, best = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      if (root(i) !== small) continue;
      const a = nodes[i];
      for (let j = 0; j < nodes.length; j++) {
        const b = nodes[j], dx = a.x - b.x, dz = a.z - b.z;
        const squared = dx * dx + dz * dz;
        if (squared <= neighbourhood ** 2 || squared >= best || root(j) === small) continue;
        if (!clearSegment(area, a.x, a.z, b.x, b.z)) continue;
        start = i;
        end = j;
        best = squared;
      }
    }
    if (start < 0) throw new Error(isolated);
    connect(start, end, best);
  }
  return links;
}

// A* with straight-line lower bounds. A visible destination completes the
// route as soon as its predecessor is the cheapest item on the frontier.
function search(area: Geometry, nodes: Point[], links: number[][], from: Point, to: Point) {
  const costs = new Float64Array(nodes.length).fill(Infinity);
  const previous = new Int32Array(nodes.length).fill(-1);
  const visited = new Uint8Array(nodes.length);
  const heap: { id: number; priority: number }[] = [];
  function offer(id: number, parent: number, cost: number) {
    if (cost >= costs[id]) return;
    previous[id] = parent;
    costs[id] = cost;
    const priority = cost + distance(nodes[id], to);
    let k = heap.length;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p].priority <= priority) break;
      heap[k] = heap[p];
      k = p;
    }
    heap[k] = { id, priority };
  }
  function take() {
    const id = heap[0].id;
    const tail = heap.pop()!;
    if (!heap.length) return id;
    let k = 0;
    while (2 * k + 1 < heap.length) {
      let j = 2 * k + 1;
      if (j + 1 < heap.length && heap[j + 1].priority < heap[j].priority) j++;
      if (heap[j].priority >= tail.priority) break;
      heap[k] = heap[j];
      k = j;
    }
    heap[k] = tail;
    return id;
  }
  // A start in the open fringe may be far from the nearest corner.
  for (const range of [neighbourhood, Infinity]) {
    for (let i = 0; i < nodes.length; i++) {
      const p = nodes[i];
      if (Math.abs(p.x - from.x) > range || Math.abs(p.z - from.z) > range) continue;
      if (clearSegment(area, from.x, from.z, p.x, p.z)) offer(i, -1, distance(from, p));
    }
    if (heap.length) break;
  }
  while (heap.length) {
    const i = take();
    if (visited[i]) continue;
    visited[i] = 1;
    const p = nodes[i];
    if (clearSegment(area, p.x, p.z, to.x, to.z)) {
      // Pull the path taut across clear stretches to avoid artificial
      // turns at intermediate guides on a long, unobstructed sidewalk.
      const path = [to, p];
      for (let j = previous[i]; j !== -1; j = previous[j]) {
        const earlier = nodes[j], target = path[path.length - 2];
        if (clearSegment(area, earlier.x, earlier.z, target.x, target.z)) path.pop();
        path.push(earlier);
      }
      const target = path[path.length - 2];
      if (clearSegment(area, from.x, from.z, target.x, target.z)) path.pop();
      return path.reverse();
    }
    const neighbours = links[i];
    for (let k = 0; k < neighbours.length; k += 2) {
      offer(neighbours[k], i, costs[i] + neighbours[k + 1]);
    }
  }
  return null;
}
