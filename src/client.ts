import { createScene } from './scene.js';
import { advance, type World, type Point } from './world.js';
import { HZ, type Snapshot, type ServerMessage } from './protocol.js';

const el = (id: string) => document.getElementById(id)!;
const cross = el('cross') as HTMLButtonElement;
const download = el('export') as HTMLButtonElement;
const coords = ({ x, z }: Point) => `${x.toFixed(1)}, ${z.toFixed(1)}`;
function distance(points: Point[]) {
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    sum += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
  }
  return sum;
}

let scene: ReturnType<typeof createScene> | undefined;
let world: World;
let preview: Point[];
let socket: WebSocket;
let current: Snapshot | undefined;
let previous: Snapshot | undefined;
let lastArrival = 0;
let frames = 0;
let receipts = 0;
let windowStart = performance.now();
let hintTimer: number;
const prompt = 'Click the grid to set a destination';

function hint(message: string, error = false) {
  window.clearTimeout(hintTimer);
  el('hint').textContent = message;
  el('hint').classList.toggle('error', error);
  if (socket.readyState === WebSocket.OPEN) {
    hintTimer = window.setTimeout(() => hintDefault(), 3200);
  }
}
function hintDefault() {
  el('hint').textContent = prompt;
  el('hint').classList.remove('error');
}

function move(point: Point | null) {
  if (!current || socket.readyState !== WebSocket.OPEN) return;
  if (!point) return hint('Choose open ground inside the boundary.', true);
  socket.send(JSON.stringify({ type: 'move', point }));
}

function crossingGoal(snapshot: Snapshot) {
  const dest = snapshot.path.at(-1);
  return dest && dest.x > 0 ? world.start : world.goal;
}
cross.onclick = () => { if (current) move(crossingGoal(current)); };
download.onclick = () => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'export' }));
};

function show(snapshot: Snapshot) {
  if (!scene) return;
  receipts++;
  lastArrival = performance.now();
  previous = current;
  current = snapshot;
  const { tick, seq, path, route, position, stats } = snapshot;
  const points = seq ? path : [world.start, ...preview];
  if (seq !== previous?.seq) {
    scene.drawPath(points);
    el('goal').textContent = coords(points.at(-1)!);
  }
  const total = distance(points);
  const left = seq ? distance([position, ...route]) : total;
  el('progress').style.width = `${total ? (1 - left / total) * 100 : 100}%`;
  el('distance').textContent = `${left.toFixed(2)} m left`;
  el('speed').textContent = `${route.length ? world.speed : 0} m/s`;
  el('status').textContent = !seq ? 'Ready' : route.length ? 'Moving' : 'Arrived';
  el('action').textContent = !seq ? 'Run crossing' :
    crossingGoal(snapshot) === world.start ? 'Return to start' : 'Cross to goal';
  el('position').textContent = coords(position);
  el('tick').textContent = tick.toLocaleString('en-US');
  el('hz').textContent = stats.hz ? stats.hz.toFixed(1) : '—';
  el('published').textContent = stats.sentHz ? stats.sentHz.toFixed(1) : '—';
  el('mean').textContent = stats.hz ? stats.meanMs.toFixed(3) + ' ms' : '—';
  el('p99').textContent = stats.hz ? stats.p99Ms.toFixed(3) + ' ms' : '—';
  el('wait').textContent = stats.jobs ? stats.lastWaitMs.toFixed(2) + ' ms' : '—';
  el('late').textContent = String(stats.late);
  el('navigation').title = `${stats.jobs} move requests, ${stats.totalWaitMs.toFixed(2)} ms total wait`;
  el('network').title = `${stats.clients} connected`;
  el('simulation').title = `${tick} fixed steps`;
  el('generation').title = `Compiled in ${stats.generationMs.toFixed(2)} ms`;
  cross.disabled = false;
  download.disabled = !seq;
}

function frame(now: number) {
  if (scene && current) {
    let position = current.position;
    if (previous && previous.seq === current.seq && previous.route.length) {
      // Interpolate along the polyline so a frame never cuts through a corner.
      const elapsed = Math.max(0, now - lastArrival) / 1000;
      const span = (current.tick - previous.tick) / HZ;
      position = advance(previous.position, previous.route, world.speed * Math.min(span, elapsed)).position;
    }
    scene.render(position);
    frames++;
    const ms = now - windowStart;
    if (ms >= 1000) {
      el('fps').textContent = String(Math.round(frames * 1000 / ms));
      el('received').textContent = (receipts * 1000 / ms).toFixed(1);
      frames = receipts = 0;
      windowStart = now;
    }
  }
  requestAnimationFrame(frame);
}

function receive(message: ServerMessage) {
  if (message.type === 'init') {
    world = message.world;
    preview = message.preview;
    scene?.dispose();
    try {
      scene = createScene(el('board'), world, move);
    } catch (error) {
      scene = undefined;
      console.error(error);
      el('hint').textContent = 'Could not start WebGL 2. Check browser hardware acceleration.';
      return;
    }
    el('title').textContent = message.scenario.name;
    const { minX, maxX, minZ, maxZ } = world.bounds;
    el('scenario').textContent = `${maxX - minX} × ${maxZ - minZ} m  ·  Seed ${message.scenario.seed}`;
    el('build').textContent = `${message.build}  ·  Node ${message.runtime}`;
    el('connection').textContent = 'Live';
    document.body.classList.add('live');
    hintDefault();
    windowStart = performance.now();
    frames = receipts = 0;
  } else if (message.type === 'snapshot') {
    show(message);
  } else if (message.type === 'error') {
    hint(message.message, true);
  } else if (message.type === 'accepted') {
    hint(`Destination accepted at tick ${message.tick.toLocaleString('en-US')}`);
  } else if (message.type === 'recording') {
    const { recording } = message;
    const link = document.createElement('a');
    link.download = `simisland-${recording.scenario.seed}-tick-${recording.stopTick}.json`;
    link.href = URL.createObjectURL(new Blob([JSON.stringify(recording, null, 2)], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 15000);
    hint(`Replay exported through tick ${recording.stopTick.toLocaleString('en-US')}`);
  }
}

function connect() {
  socket = new WebSocket(`ws://${location.host}/live`);
  socket.onmessage = event => receive(JSON.parse(event.data));
  socket.onclose = () => {
    current = previous = undefined;
    cross.disabled = download.disabled = true;
    document.body.classList.remove('live');
    el('connection').textContent = 'Offline';
    el('status').textContent = 'Offline';
    hint('Connection lost. Retrying…', true);
    window.setTimeout(connect, 1500);
  };
}

connect();
requestAnimationFrame(frame);
