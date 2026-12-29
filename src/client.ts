import { createEditor, mapSummary } from './editor.js';
import { engineeringMap, networkMap } from './map.js';
import { vehicles } from './turns.js';
import type { DriveOptions } from './drive.js';
import { createScene } from './scene.js';
import { decodePose } from './poses.js';
import { BrowserMeter } from './telemetry.js';
import { HZ, PROGRESS_METRES, STALL_TICKS, type ServerMessage, type Stats, type VehicleStatus } from './protocol.js';
import type { Point } from './world.js';

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const input = (id: string) => el(id) as HTMLInputElement;
const dialog = el('options') as HTMLDialogElement;
const layout = el('layout') as HTMLSelectElement;
const travel = el('travel') as HTMLSelectElement;
const course = el('course') as HTMLSelectElement;
const profile = el('profile') as HTMLSelectElement;
const direction = el('direction') as HTMLSelectElement;
const driveSettings = el('drive-settings') as HTMLFieldSetElement;
vehicles.forEach(({ name }, id) => profile.add(new Option(name, String(id))));
const fmt = new Intl.NumberFormat('en-US');
function show(id: string, value: string | number) {
  const element = el(id);
  if (element.textContent !== String(value)) element.textContent = String(value);
}
const coords = (x: number, z: number) => `${x.toFixed(1)}, ${z.toFixed(1)}`;
const wait = (ticks: number) => (ticks / HZ).toFixed(2) + ' s';
let prompt = '';

let scene: ReturnType<typeof createScene> | undefined;
let socket: WebSocket;
let runId = 0, selected = 1, arrival = 0, hintTimer = 0;
let paused = false;
let lotTrips = false, waiting = 0, visiting = 0, stalled = 0;
let drive: DriveOptions | undefined;
let vehicle: VehicleStatus | undefined;
let current: ReturnType<typeof decodePose> | undefined;
let previous: typeof current;
let display: Float32Array = new Float32Array(0);
let angles: Float32Array | undefined;
let route: Point[] = [];
let meter = new BrowserMeter();
let islandMap = engineeringMap();
let activeLayout = 'island';
let seed = 42, walkerCount = 1000, fleetCount = 6;
const editor = createEditor(map => {
  if (socket.readyState !== WebSocket.OPEN) return editor.setConnected(false);
  socket.send(JSON.stringify({ type: 'applyMap', map }));
});

function hint(message: string, error = false) {
  window.clearTimeout(hintTimer);
  show('hint', message);
  el('hint').classList.toggle('error', error);
  if (socket.readyState === WebSocket.OPEN && message !== prompt) {
    hintTimer = window.setTimeout(() => hint(prompt), 3500);
  }
}

function send(type: string, data = {}) {
  if (socket.readyState === WebSocket.OPEN && runId) {
    socket.send(JSON.stringify({ type, runId, ...data }));
  }
}

function select(entity: number, zoom = false) {
  if (!current || entity < 1 || entity > current.blocked.length) return;
  input('entity').value = String(entity);
  if (selected !== entity) {
    selected = entity;
    route = [];
    waiting = visiting = stalled = 0;
    if (drive) clearInstruments();
    el('goal').title = '';
    show('goal', '—');
    show('trips', '—');
    status();
    updateInspector(current);
    send('select', { entity });
  }
  if (zoom && drive) scene?.follow(true);
  else if (zoom) scene?.focus({ x: current.positions[entity * 2 - 2], z: current.positions[entity * 2 - 1] });
}

function move(point: Point | null) {
  if (!point) return hint('Choose open ground inside the boundary.', true);
  send('move', { entity: selected, point });
  if (paused) hint('Destination queued. Step or resume to apply it.');
}

function overlays() {
  scene?.overlays(input('path').checked, input('collision').checked);
}

function status() {
  el('status').classList.toggle('visiting', visiting > 0);
  el('status').classList.toggle('stalled', stalled > 0);
  el('status').classList.toggle('braking', !!vehicle?.braking);
  show('status', visiting ? 'Visiting ' + wait(visiting) :
    stalled ? 'Stalled ' + wait(stalled) :
    paused ? 'Paused' : waiting ? 'Waiting ' + wait(waiting) :
    vehicle?.dwellTicks ? 'Stopped ' + wait(vehicle.dwellTicks) : vehicle?.braking ? 'Braking' :
    drive ? 'Driving' : lotTrips ? 'Walking' : 'Moving');
}

function setPaused(value: boolean) {
  if (paused !== value) meter.pauseChanged();
  paused = value;
  previous = undefined;
  show('pause', paused ? 'Resume' : 'Pause');
  button('step').disabled = !paused;
  show('connection', paused ? 'Paused' : 'Live');
  status();
}

el('find').onsubmit = event => {
  event.preventDefault();
  input('entity').blur();
  select(input('entity').valueAsNumber, true);
};
show('stall-label', `Stalled ≥${STALL_TICKS / HZ} s`);
el('stall-label').title = `Less than ${PROGRESS_METRES} m of forward progress in ${STALL_TICKS / HZ} seconds. Visits excluded.`;
button('pause').onclick = () => send(paused ? 'resume' : 'pause');
button('step').onclick = () => send('step');
button('export').onclick = () => send('export');
button('fit').onclick = () => scene?.reset();
button('island').onclick = () => scene?.island();
button('edit').onclick = () => editor.open(islandMap);
input('follow').onchange = () => scene?.follow(input('follow').checked);
input('path').onchange = input('collision').onchange = overlays;

function courseHelp() {
  show('course-help', course.value === 'current' ? 'Vehicles need a closed road loop with room for every turn.' :
    'This preset replaces the current map. Save custom maps in the editor first.');
}

function travelOptions() {
  const island = layout.value === 'island';
  el('travel-setting').hidden = !island;
  const driving = island && travel.value === 'vehicles';
  const wasDriving = !driveSettings.hidden;
  if (wasDriving !== driving) {
    input('population').value = String(driving ? fleetCount : walkerCount);
  }
  driveSettings.hidden = driveSettings.disabled = !driving;
  show('population-label', driving ? 'Vehicles · 1 to 12' : 'Population · 1 to 1,000');
  input('population').max = driving ? '12' : '1000';
  courseHelp();
}
layout.onchange = travel.onchange = travelOptions;
course.onchange = courseHelp;
function starting(pending: boolean) {
  button('restart').disabled = button('cancel').disabled = pending;
  show('restart', pending ? 'Starting…' : 'Start new run');
}

function settings(quickDrive: boolean) {
  layout.value = quickDrive ? 'island' : activeLayout;
  const canVisit = islandMap.lots.length >= 2;
  (el('lots-option') as HTMLOptionElement).disabled = !canVisit;
  travel.value = quickDrive || drive ? 'vehicles' : canVisit && (lotTrips || activeLayout !== 'island') ? 'lots' : 'free';
  course.value = quickDrive && !drive ? 'lab' : 'current';
  profile.value = String(drive?.profile ?? -1);
  direction.value = String(drive?.direction ?? 0);
  input('cruise').value = String(drive?.speed ?? 40);
  input('population').value = String(quickDrive || drive ? fleetCount : walkerCount);
  travelOptions();
  input('seed').value = String(seed);
  el('settings-error').hidden = true;
  starting(false);
  dialog.showModal();
}
button('settings').onclick = () => settings(false);
button('vehicles').onclick = () => settings(true);
button('cancel').onclick = () => dialog.close();
dialog.oncancel = event => { if (button('restart').disabled) event.preventDefault(); };
el('configure').oninput = () => { el('settings-error').hidden = true; };
el('configure').onsubmit = event => {
  event.preventDefault();
  const driving = !driveSettings.disabled;
  const map = !driving || course.value === 'current' ? islandMap :
    course.value === 'lab' ? engineeringMap() : networkMap();
  starting(true);
  el('settings-error').hidden = true;
  send('reset', { scenario: { version: 2, layout: layout.value,
    map: layout.value === 'island' ? map : undefined,
    travel: layout.value === 'island' ? travel.value : undefined,
    drive: driving ? { profile: Number(profile.value), speed: input('cruise').valueAsNumber,
      direction: Number(direction.value) } : undefined,
    seed: input('seed').valueAsNumber, count: input('population').valueAsNumber } });
};
button('toggle').onclick = () => {
  const panel = el('performance');
  panel.hidden = !panel.hidden;
  el('stall-stats').hidden = panel.hidden;
  button('toggle').setAttribute('aria-pressed', String(!panel.hidden));
};
window.addEventListener('keydown', e => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || dialog.open || editor.isOpen() ||
      (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox')) return;
  if (e.key.toLowerCase() === 'b') button('toggle').click();
  if (e.key.toLowerCase() === 'e') button('edit').click();
  if (e.key.toLowerCase() === 'g') button('settings').click();
  if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    button('pause').click();
  }
  if (e.key === '.') button('step').click();
});

function delay(id: string, entity: number, ticks: number) {
  const link = button(id);
  link.disabled = !entity;
  link.onclick = entity ? () => select(entity, true) : null;
  show(id, entity ? `#${entity} · ${wait(ticks)}` : '—');
}

function clearInstruments() {
  vehicle = undefined;
  el('inspector').title = '';
  show('inspector', 'Vehicle');
  for (const id of ['speed', 'steering', 'offset', 'heading', 'clearance', 'stop-distance', 'last-stop']) show(id, '—');
}

function instruments(v: VehicleStatus) {
  const model = vehicles[v.profile];
  const length = model.rear + model.wheelbase + model.front;
  show('inspector', model.name);
  el('inspector').title = `${length.toFixed(2)} × ${model.width.toFixed(2)} m · ${model.wheelbase.toFixed(2)} m wheelbase`;
  show('speed', v.speed.toFixed(1) + ' km/h');
  show('steering', v.steering.toFixed(1) + '°');
  show('offset', v.offset.toFixed(2) + ' m');
  // Convert angles clockwise from +X into conventional bearings clockwise from north.
  const bearing = (Math.round(v.heading + 90) + 360) % 360;
  show('heading', `${bearing}° · ${v.direction === 1 ? 'Clockwise' : 'Counterclockwise'}`);
  show('clearance', v.clearance.toFixed(2) + ' m');
  show('goal', v.remaining.toFixed(1) + ' m');
  show('stop-distance', v.stoppingDistance.toFixed(1) + ' m');
  show('last-stop', v.lastStop ? `${v.lastStop.distance.toFixed(1)} m at ${v.lastStop.speed.toFixed(1)} km/h` : '—');
}

function stats(s: Stats) {
  show('hz', s.hz.toFixed(1));
  show('published', s.sentHz.toFixed(1));
  show('cost', `${s.meanMs.toFixed(2)} / ${s.p99Ms.toFixed(2)} ms`);
  show('late', fmt.format(s.late));
  const p = s.pedestrians;
  show('moving', fmt.format(p?.walking ?? s.moving));
  show('blocked', fmt.format(s.blocked));
  show('completed', fmt.format(p?.arrivals ?? s.completed));
  show('arrivals', fmt.format(s.distinctArrivals));
  el('pedestrian-stats').hidden = !p;
  el('unreachable-row').hidden = !p?.unreachableLots;
  if (p) {
    show('visiting', fmt.format(p.visiting));
    show('off-pavement', fmt.format(p.offPavement));
    show('crossings', fmt.format(p.crossings));
    show('unmarked', fmt.format(p.unmarkedCrossings));
    show('unreachable', fmt.format(p.unreachableLots));
  }
  const v = s.vehicles;
  if (v) {
    el('completed').title = `${s.distinctArrivals} of ${fleetCount} vehicles have reached a stop`;
    show('visiting', v.stopped);
    show('braking', v.braking);
    show('max-speed', v.maxSpeed.toFixed(1) + ' km/h');
    show('min-clearance', v.minClearance.toFixed(2) + ' m');
    show('swept', fmt.format(v.sweptChecks));
    show('safety', fmt.format(v.safetyStops));
    el('safety').classList.toggle('active', v.safetyStops > 0);
  }
  show('rss', Math.round(s.rssMiB) + ' MiB');
  show('clients', s.clients + (s.clients === 1 ? ' client' : ' clients'));
  delay('longest', s.longestWaitId, s.longestWaitTicks);
  const progress = p?.progress;
  el('delays').classList.toggle('tracking', !!progress);
  if (progress) {
    show('stalled', fmt.format(progress.stalled));
    el('stalled').classList.toggle('active', progress.stalled > 0);
    show('current-place', progress.longestStallLocation);
    show('peak-place', progress.peakStallLocation);
    delay('current-stall', progress.longestStallId, progress.longestStallTicks);
    delay('peak-stall', progress.peakStallId, progress.peakStallTicks);
  }
  el('navigation').title = `Initial routes ${s.initialRoutesMs} ms · ${s.jobs} redirects · last wait ${s.lastWaitMs} ms`;
  el('network').title = `${s.clients} connected`;
  el('simulation').title = `Step p95 ${s.p95Ms} ms · peak lag ${s.maxLagMs} ms`;
  el('generation').title = `Compiled in ${s.generationMs} ms`;
}

function pose(data: ArrayBuffer) {
  const frame = decodePose(data, !!drive);
  if (!scene || frame.runId !== runId) return;
  arrival = performance.now();
  meter.packet(data.byteLength, frame.tick, paused);
  previous = paused ? undefined : current;
  current = frame;
  updateInspector(frame);
  show('tick', fmt.format(frame.tick));
  button('focus').disabled = false;
}

function updateInspector(frame: ReturnType<typeof decodePose>) {
  const i = selected - 1;
  const blocker = frame.blocked[i];
  show('position', coords(frame.positions[i * 2], frame.positions[i * 2 + 1]));
  show('blocker', blocker === -1 ? 'Wall' : blocker > 0 ? '#' + blocker : '—');
}

function frame(now: number) {
  if (scene && current) {
    if (previous && current.tick > previous.tick) {
      const t = Math.min(1, Math.max(0, now - arrival) * HZ / (1000 * (current.tick - previous.tick)));
      for (let i = 0; i < display.length; i++) {
        display[i] = previous.positions[i] + (current.positions[i] - previous.positions[i]) * t;
      }
      // Use the short turn across the ±π seam.
      if (angles && current.headings && previous.headings) for (let i = 0; i < angles.length; i++) {
        const diff = current.headings[i] - previous.headings[i];
        angles[i] = previous.headings[i] + Math.atan2(Math.sin(diff), Math.cos(diff)) * t;
      }
    } else {
      display.set(current.positions);
      if (angles && current.headings) angles.set(current.headings);
    }
    scene.render(display, current.blocked, selected, route, angles, current.braking);
    meter.frame(now);
  }
  requestAnimationFrame(frame);
}

// Sample independently from render callbacks to retain slow or hidden frames.
setInterval(() => {
  if (!current) return;
  const s = meter.sample(current.tick, paused);
  if (!s) return;
  show('fps', Math.round(s.fps));
  show('received', s.receivedHz.toFixed(1));
  show('gap', s.maxGapMs.toFixed(1) + ' ms');
}, 100);

function receive(message: ServerMessage) {
  switch (message.type) {
    case 'init': {
      runId = message.runId;
      const { count, map } = message.scenario;
      drive = message.scenario.drive;
      const driving = !!drive;
      lotTrips = message.scenario.travel === 'lots' && !!map && map.lots.length >= 2;
      prompt = driving ? 'Click a vehicle to follow · Drag to detach · Scroll to zoom' :
        lotTrips ? 'Click a dot to see its route · Double-click to zoom · Drag to pan' :
        'Click a shape, then its destination · Scroll to zoom · Drag to pan';
      seed = message.scenario.seed;
      if (driving) fleetCount = count;
      else walkerCount = count;
      if (map) islandMap = map;
      // Reconnects and other clients' restarts refresh the live view only.
      // Only the submitting browser gets this acknowledgement.
      editor.setConnected(true);
      if (message.mapApplied) editor.close();
      button('island').hidden = !map;
      show('fit', map ? 'District' : 'Fit view');
      const { minX, maxX, minZ, maxZ } = message.world.bounds;
      meter = new BrowserMeter();
      current = previous = undefined;
      selected = 1;
      waiting = visiting = stalled = 0;
      route = [];
      display = new Float32Array(2 * count);
      angles = driving ? new Float32Array(count) : undefined;
      input('entity').value = '1';
      input('entity').max = String(count);
      input('population').value = String(count);
      input('seed').value = String(seed);
      layout.value = activeLayout = message.scenario.layout;
      dialog.close();
      document.body.classList.toggle('driving', driving);
      input('follow').checked = driving;
      el('follow-setting').hidden = !driving;
      scene?.dispose();
      try {
        scene = createScene(el('board'), message.world, count, select, lotTrips || driving ? undefined : move,
          following => { input('follow').checked = following; });
      } catch (error) {
        scene = undefined;
        console.error(error);
        show('hint', 'Could not start WebGL 2. Check browser hardware acceleration.');
        return;
      }
      overlays();
      clearInstruments();
      el('completed').title = '';
      show('title', driving ? 'Vehicle movement' : lotTrips ? 'Pedestrian traffic' : map ? 'Island district' : layout.selectedOptions[0].text);
      if (!driving) show('inspector', lotTrips ? 'Pedestrian' : 'Shape inspector');
      show('entity-label', driving ? 'Vehicle ID' : lotTrips ? 'Walker ID' : 'Shape ID');
      show('goal-label', driving ? 'Distance to stop' : 'Destination');
      show('group', driving ? 'Fleet' : 'Population');
      el('activity').classList.toggle('lot-trips', lotTrips || driving);
      show('visiting-label', driving ? 'At stop' : 'Visiting');
      for (const id of ['instruments', 'vehicle-details', 'vehicle-stats']) el(id).hidden = !driving;
      el('pedestrian-stats').hidden = !lotTrips;
      el('unreachable-row').hidden = true;
      show('moving-label', lotTrips ? 'Walking' : 'Moving');
      show('arrivals-label', lotTrips ? 'Walkers with arrivals' : 'Shapes with arrivals');
      show('completed-label', lotTrips ? 'Lot arrivals' : 'All completed trips');
      const size = map ? mapSummary(map) : `${maxX - minX} × ${maxZ - minZ} m`;
      if (drive) direction.value = String(count === 1 && drive.direction === 0 ? 1 : drive.direction);
      const detail = drive ? `${drive.speed} km/h cruise · ${direction.selectedOptions[0].text}` : size;
      show('scenario', `${detail} · Seed ${seed}`);
      el('scenario').title = size;
      show('count', fmt.format(count) + (driving ? ' vehicle' : lotTrips ? ' walker' : ' shape') + (count === 1 ? '' : 's'));
      show('build', `${message.build} · Node ${message.runtime}`);
      for (const id of ['pause', 'export', 'settings', 'edit', 'vehicles']) button(id).disabled = false;
      el('delays').classList.remove('tracking');
      for (const id of ['longest', 'current-stall', 'peak-stall']) delay(id, 0, 0);
      el('goal').title = '';
      for (const id of ['fps', 'received', 'gap', 'moving', 'visiting', 'off-pavement', 'crossings', 'unmarked', 'arrivals', 'completed',
        'blocked', 'goal', 'trips', 'position', 'blocker', 'braking', 'max-speed', 'min-clearance', 'swept', 'safety']) show(id, '—');
      setPaused(message.paused);
      document.body.classList.add('live');
      hint(prompt);
      break;
    }
    case 'state':
      setPaused(message.paused);
      show('tick', fmt.format(message.tick));
      break;
    case 'stats':
      stats(message.stats);
      break;
    case 'focus':
      if (message.entity !== selected) break;
      route = message.route;
      waiting = message.waitTicks;
      visiting = message.visitingTicks ?? 0;
      stalled = message.stallTicks ?? 0;
      const point = coords(message.goal.x, message.goal.z);
      vehicle = message.vehicle;
      if (vehicle) instruments(vehicle);
      else show('goal', message.destinationLot ? 'Lot ' + String(message.destinationLot).padStart(2, '0') : point);
      el('goal').title = vehicle || message.destinationLot ? point : '';
      show('trips', message.trips);
      status();
      break;
    case 'error':
      if (dialog.open) {
        starting(false);
        el('settings-error').hidden = false;
        show('settings-error', message.message);
        break;
      }
      if (editor.isOpen()) editor.error(message.message);
      hint(message.message, true);
      break;
    case 'accepted':
      hint(`Shape #${message.entity} redirected at tick ${fmt.format(message.tick)}`);
      break;
    case 'recording': {
      const { recording } = message;
      recording.performance.client = meter.report(recording.stopTick, paused);
      const link = document.createElement('a');
      const mode = recording.scenario.drive ? 'vehicles' : recording.scenario.layout;
      link.download = `simisland-${mode}-${recording.scenario.seed}-tick-${recording.stopTick}.json`;
      link.href = URL.createObjectURL(new Blob([JSON.stringify(recording, null, 2)], { type: 'application/json' }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 15000);
      hint(`Replay and performance exported through tick ${fmt.format(recording.stopTick)}`);
      break;
    }
  }
}

function connect() {
  socket = new WebSocket(`ws://${location.host}/live`);
  socket.binaryType = 'arraybuffer';
  socket.onmessage = event => {
    if (event.data instanceof ArrayBuffer) return pose(event.data);
    const message: ServerMessage = JSON.parse(event.data);
    if (message.type !== 'recording') meter.packet(event.data.length);
    receive(message);
  };
  socket.onclose = () => {
    runId = 0;
    editor.setConnected(false);
    current = previous = undefined;
    dialog.close();
    for (const id of ['settings', 'vehicles', 'edit', 'step', 'pause', 'export', 'focus', 'longest', 'current-stall', 'peak-stall']) button(id).disabled = true;
    document.body.classList.remove('live');
    show('connection', 'Offline');
    el('status').classList.remove('visiting', 'stalled', 'braking');
    show('status', 'Offline');
    hint('Connection lost. Retrying…', true);
    window.setTimeout(connect, 1500);
  };
}

connect();
requestAnimationFrame(frame);
