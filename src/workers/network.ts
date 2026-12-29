import { readFile } from 'node:fs';
import { createServer } from 'node:http';
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { WebSocket, WebSocketServer } from 'ws';
import type { ServerMessage } from '../protocol.js';

type NetworkOptions = { host: string; port: number; sim: MessagePort };
const { host, port, sim } = workerData as NetworkOptions;

// Paths are relative to the emitted dist/src/workers/network.js.
const root = new URL('../../../', import.meta.url);
const files = new Map([
  ['/', 'public/index.html'],
  ['/style.css', 'public/style.css'],
  ['/client.js', 'dist/src/client.js'],
  ['/scene.js', 'dist/src/scene.js'],
  ['/protocol.js', 'dist/src/protocol.js'],
  ['/world.js', 'dist/src/world.js'],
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

const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const clients = new Map<number, WebSocket>();
const initialized = new Set<number>();
let nextId = 1;

function send(socket: WebSocket, json: string, snapshot = false) {
  if (socket.readyState !== WebSocket.OPEN) return;
  // Only snapshots can be superseded. Disconnect a stalled reader before
  // its reliable queue can grow without bound.
  if (socket.bufferedAmount > 4 * 1024 * 1024) return socket.terminate();
  if (snapshot && socket.bufferedAmount > 64 * 1024) return;
  socket.send(json);
}

sim.on('message', ({ id, body }: { id: number | null; body: ServerMessage }) => {
  const json = JSON.stringify(body);
  const snapshot = body.type === 'snapshot';
  if (id === null) {
    for (const [key, client] of clients) {
      if (initialized.has(key)) send(client, json, snapshot);
    }
  } else {
    const client = clients.get(id);
    if (client && body.type === 'init') initialized.add(id);
    if (client) send(client, json, snapshot);
  }
});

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
    let command;
    try {
      if (!binary) command = JSON.parse(data.toString());
    } catch {
      // Malformed JSON gets the same response as an invalid command.
    }
    if (command?.type === 'export') {
      budget -= 9;
      sim.postMessage({ type: 'export', id });
    } else if (command?.type === 'move' && Number.isFinite(command.point?.x) && Number.isFinite(command.point?.z)) {
      const { x, z } = command.point;
      sim.postMessage({ type: 'move', id, point: { x, z } });
    } else {
      send(socket, JSON.stringify({ type: 'error', message: 'Expected a destination or an export request.' }));
    }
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
