import { readFile } from 'node:fs';
import { createServer } from 'node:http';
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { WebSocket, WebSocketServer } from 'ws';
import { validateMap } from '../map.js';
import type { Request, ServerMessage } from '../protocol.js';

type NetworkOptions = { host: string; port: number; sim: MessagePort };
const { host, port, sim } = workerData as NetworkOptions;

// Paths are relative to the emitted dist/src/workers/network.js.
const root = new URL('../../../', import.meta.url);
const files = new Map([
  ['/', 'public/index.html'],
  ['/style.css', 'public/style.css'],
  ['/controls.js','dist/src/controls.js'],
  ['/controlView.js','dist/src/controlView.js'],
  ['/network.js', 'dist/src/network.js'],
  ['/roadPath.js', 'dist/src/roadPath.js'],
  ['/pathJoins.js', 'dist/src/pathJoins.js'],
  ['/roadTools.js', 'dist/src/roadTools.js'],
  ['/geometry.js', 'dist/src/geometry.js'],
  ['/lots.js', 'dist/src/lots.js'],
  ['/turns.js', 'dist/src/turns.js'],
  ['/parkingLayout.js', 'dist/src/parkingLayout.js'],
  ['/busLayout.js', 'dist/src/busLayout.js'],
  ['/turnaround.js', 'dist/src/turnaround.js'],
  ['/map.js', 'dist/src/map.js'],
  ['/editor.js', 'dist/src/editor.js'],
  ['/streetDraft.js', 'dist/src/streetDraft.js'],
  ['/editor.css', 'public/editor.css'],
  ['/client.js', 'dist/src/client.js'],
  ['/vehicleView.js', 'dist/src/vehicleView.js'],
  ['/scene.js', 'dist/src/scene.js'],
  ['/protocol.js', 'dist/src/protocol.js'],
  ['/poses.js', 'dist/src/poses.js'],
  ['/telemetry.js', 'dist/src/telemetry.js'],
  ['/three.module.js', 'node_modules/three/build/three.module.js'],
  ['/three.core.js', 'node_modules/three/build/three.core.js'],
]);

const server = createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const path = files.get(request.url?.split('?')[0] ?? '');
  if (!path) {
    response.writeHead(404).end();
    return;
  }
  readFile(new URL(path, root), (error, data) => {
    if (error) {
      response.writeHead(500).end('Missing build asset');
      return;
    }
    const mime = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html';
    response.writeHead(200, {
      'Content-Type': mime + '; charset=utf-8',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : data);
  });
});

// A reset carries the entire map. Leave headroom for the request envelope
// and JSON serialisation while still bounding inbound message size.
const sockets = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
const clients = new Map<number, WebSocket>();
const initialized = new Set<number>();
let nextId = 1;

function send(socket: WebSocket, data: string | ArrayBuffer, snapshot = false) {
  if (socket.readyState !== WebSocket.OPEN) return;
  // Only snapshots can be superseded. Disconnect a stalled reader before
  // its reliable queue can grow without bound.
  if (socket.bufferedAmount > 4 * 1024 * 1024) return socket.terminate();
  if (snapshot && socket.bufferedAmount > 64 * 1024) return;
  socket.send(data);
}

type Delivery = { id: number | null; body: ServerMessage | ArrayBuffer; replaceable: boolean };
sim.on('message', ({ id, body, replaceable }: Delivery) => {
  const json = body instanceof ArrayBuffer ? body : JSON.stringify(body);
  if (id === null) {
    for (const [key, client] of clients) {
      if (initialized.has(key)) send(client, json, replaceable);
    }
  } else {
    const client = clients.get(id);
    if (client && !(body instanceof ArrayBuffer) && body.type === 'init') initialized.add(id);
    if (client) send(client, json, replaceable);
  }
});

// Rebuild the accepted message from known fields. The connection, never
// the caller, supplies its client ID.
function parse(text: string): Request | null {
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  if (value?.type === 'applyMap') {
    try { return { type: 'applyMap', map: validateMap(value.map) }; }
    catch { return null; }
  }
  if (!Number.isSafeInteger(value?.runId)) return null;
  const { type, runId, entity, point, scenario } = value;
  switch (type) {
    case 'pause': case 'resume': case 'export': case 'step':
      return { type, runId };
    case 'select':
      if (Number.isInteger(entity)) return { type, runId, entity };
      break;
    case 'move':
      if (Number.isInteger(entity) && Number.isFinite(point?.x) && Number.isFinite(point.z)) {
        return { type, runId, entity, point: { x: point.x, z: point.z } };
      }
      break;
    case 'reset':
      if (scenario?.version !== 2) break;
      const { count, layout, seed, travel } = scenario;
      if (travel !== undefined && (layout !== 'island' || (travel !== 'lots' && travel !== 'free' && travel !== 'vehicles' && travel !== 'mixed'))) break;
      if (scenario.drive !== undefined && travel !== 'vehicles' && travel !== 'mixed') break;
      if (travel === 'mixed' ? !Number.isInteger(scenario.vehicleCount) : scenario.vehicleCount !== undefined) break;
      if (Number.isInteger(count) && count > 0 && count <= 1000 &&
          Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff &&
          (layout === 'open' || layout === 'passage' || layout === 'island')) {
        if (layout === 'island') {
          try {
            const map = validateMap(scenario.map);
            const drive = scenario.drive;
            if (drive !== undefined && (!Number.isInteger(drive?.profile) || !Number.isInteger(drive?.speed) ||
                (drive.network !== undefined && typeof drive.network !== 'boolean') ||
                (drive.destinations !== undefined && typeof drive.destinations !== 'boolean') ||
                (drive.parking !== undefined && typeof drive.parking !== 'boolean') ||
                (drive.transit !== undefined && typeof drive.transit !== 'boolean') ||
                (drive.occupants !== undefined && typeof drive.occupants !== 'boolean') ||
                !Number.isInteger(drive?.direction) || (drive.stops !== undefined && typeof drive.stops !== 'boolean'))) break;
            return { type, runId, scenario: { version: 2, count, layout, seed, map, ...(travel && { travel }),
              ...(travel === 'mixed' && { vehicleCount: scenario.vehicleCount }),
              ...(drive && { drive: { profile: drive.profile, speed: drive.speed, direction: drive.direction,
                stops: drive.stops ?? false, ...(drive.network !== undefined && { network: drive.network }),
                ...(drive.destinations && { destinations: true }), ...(drive.parking && { parking: true }), ...(drive.occupants && { occupants: true }), ...(drive.transit && {transit:true}) } }) } };
          } catch { break; }
        }
        return { type, runId, scenario: { version: 2, count, layout, seed } };
      }
  }
  return null;
}

function connect(socket: WebSocket) {
  const id = nextId++;
  clients.set(id, socket);
  sim.postMessage({ type: 'connect', id });
  socket.on('error', () => socket.terminate());
  socket.on('close', () => {
    clients.delete(id);
    initialized.delete(id);
    sim.postMessage({ type: 'disconnect', id });
  });

  // Bound incoming work per client, charging more for a whole recording.
  let windowStart = performance.now();
  let budget = 40;
  socket.on('message', (data, binary) => {
    if (performance.now() - windowStart >= 1000) {
      windowStart = performance.now();
      budget = 40;
    }
    if (--budget < 0) return socket.close(1008, 'Too many requests');
    const command = binary ? null : parse(data.toString());
    if (!command) {
      send(socket, JSON.stringify({ type: 'error', message: 'Invalid command or scenario.' }));
      return;
    }
    if (command.type === 'export' || command.type === 'reset' || command.type === 'applyMap') budget -= 9;
    sim.postMessage({ ...command, id });
  });
}

server.on('upgrade', (request, socket, head) => {
  const { origin, host } = request.headers;
  if (request.url !== '/live' || (origin !== undefined && origin !== 'http://' + host)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  sockets.handleUpgrade(request, socket, head, connect);
});

server.listen(port, host, () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing TCP address');
  parentPort!.postMessage({ type: 'listening', port: address.port });
});
