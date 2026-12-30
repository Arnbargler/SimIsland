import { controlLabMap, controlNames } from './controls.js';
import { avenueLabMap, busLabMap } from './busLayout.js';
import { createEditor, mapSummary } from './editor.js';
import { deadEndMap, district500, engineeringMap, fourWayMap, networkMap } from './map.js';
import { parkingLabMap } from './parkingLayout.js';
import { vehicles } from './turns.js';
import type { DriveOptions } from './drive.js';
import { createScene } from './scene.js';
import { RIDING, decodePose } from './poses.js';
import { BrowserMeter } from './telemetry.js';
import { CONTROL_WAIT, HZ, MAX_VEHICLES, PROGRESS_METRES, STALL_TICKS, type ServerMessage, type Stats, type VehicleStatus, type RiderStatus, type TransitRider } from './protocol.js';
import type { Point } from './world.js';

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const input = (id: string) => el(id) as HTMLInputElement;
const dialog = el('options') as HTMLDialogElement;
const layout = el('layout') as HTMLSelectElement;
const travel = el('travel') as HTMLSelectElement;
const course = el('course') as HTMLSelectElement;
const destinations = input('destinations');
const parking = input('parking');
const occupants = input('occupants');
const transit=input('transit');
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
let mixed = false, activeVehicles = 0, lastVehicle = 1, lastWalker = 1;
let yieldingTo = 0;
const selectedVehicle = () => selected <= activeVehicles;
let vehicle: VehicleStatus | undefined;
let rider: RiderStatus | undefined;
let transitRider:TransitRider|undefined;
let current: ReturnType<typeof decodePose> | undefined;
let previous: typeof current;
let display: Float32Array = new Float32Array(0);
let angles: Float32Array | undefined;
let route: Point[] = [];
let meter = new BrowserMeter();
let islandMap = engineeringMap();
let activeLayout = 'island';
let seed = 42, walkerCount = 1000, fleetCount = 24;
const fleetLabel = `Vehicles · 1 to ${MAX_VEHICLES}`;
show('vehicle-count-label', fleetLabel);
input('vehicle-count').max = String(MAX_VEHICLES);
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
    resetInspector();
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
  if (drive?.destinations && !selectedVehicle()) return hint('Select a vehicle first. Press V to follow the last driver.', true);
  if (!point) return hint(drive?.destinations ? 'Choose a road or lot on the island.' : 'Choose open ground inside the boundary.', true);
  send('move', { entity: selected, point });
  if (paused) hint('Destination queued. Step or resume to apply it.');
}

function overlays() {
  scene?.overlays(input('path').checked, input('collision').checked);
}

const phases = { approach: 'Approaching', entering: 'Pulling in', parked: 'Parked', reversing: 'Reversing', searching: 'Searching' };

function status() {
  const crossing = vehicle?.crossing;
  const waitingFor = crossing && crossing.passed < crossing.target
    ? ` · ${crossing.passed}/${crossing.target}` : '';
  el('status').title = crossing ? `${crossing.passed} of ${crossing.target} walkers cleared since stopping. The driver still checks for a safe gap.` : '';
  const phase = vehicle?.parking?.phase;
  el('status').classList.toggle('visiting', visiting > 0 || phase === 'parked');
  el('status').classList.toggle('stalled', stalled > 0);
  el('status').classList.toggle('braking', !!vehicle?.braking);
  show('status', transitRider ? transitRider.phase : vehicle?.transit ? vehicle.transit.phase === 'parked' ? 'At bus stop' : vehicle.transit.phase : rider ? rider.phase[0].toUpperCase() + rider.phase.slice(1) : visiting ? 'Visiting ' + wait(visiting) :
    stalled ? 'Stalled ' + wait(stalled) :
    paused ? 'Paused' : waiting ? 'Waiting ' + wait(waiting) + waitingFor :
    crossing?.creeping && vehicle?.speed ? 'Inching' :
    phase === 'parked' && vehicle?.ownership?.waitingFor?.length ? 'Waiting for riders' :
    phase === 'parked' ? 'Parked' + (!vehicle?.ownership && vehicle?.dwellTicks ? ' ' + wait(vehicle.dwellTicks) : '') :
    phase && phase !== 'approach' ? phases[phase] :
    vehicle?.dwellTicks ? 'Stopped ' + wait(vehicle.dwellTicks) :
    yieldingTo || vehicle?.junction?.state === 'yielding' ? 'Yielding' : vehicle?.braking ? 'Braking' :
    selectedVehicle() ? 'Driving' : mixed || lotTrips ? 'Walking' : 'Moving');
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
button('pick-vehicle').onclick = () => select(lastVehicle, true);
button('pick-walker').onclick = () => select(lastWalker, true);
button('pause').onclick = () => send(paused ? 'resume' : 'pause');
button('step').onclick = () => send('step');
button('export').onclick = () => send('export');
button('watch-junction').onclick = () => {
  const point = scene?.watchJunction();
  if (point) hint(`Watching ${point.kind === 'four-way' ? 'four-way' : 'T'} junction at ${coords(point.x, point.z)} · V to follow a vehicle`);
};
button('fit').onclick = () => scene?.reset();
button('island').onclick = () => scene?.island();
button('edit').onclick = () => editor.open(islandMap, !!drive?.parking);
input('follow').onchange = () => scene?.follow(input('follow').checked);
input('path').onchange = input('collision').onchange = overlays;

function courseHelp() {
  const routes = parking.checked
    ? 'Pick a lot to park. Drivers choose a bay on arrival and look elsewhere if full. Click a road for a brief stop.'
    : destinations.checked
    ? (course.value === 'dead-ends' ? 'Dead ends require point-to-point driving.' : 'Drivers pick a new trip on arrival.') +
      ' Click a vehicle, then a road or lot to redirect it.'
    : input('network-routes').checked
    ? 'Drivers use different loops where possible and give way at junctions.'
    : 'Everyone follows one closed loop for comparison.';
  show('course-help', (!transit.disabled&&transit.checked ? 'Public buses follow authored loops. Full buses leave riders waiting. ' : '') + routes + (course.value === 'current' ? '' :
    ' This preset replaces the current map. Save custom maps first.'));
}

function travelOptions() {
  const island = layout.value === 'island';
  el('travel-setting').hidden = !island;
  const together = island && travel.value === 'mixed';
  const carsOnly = island && travel.value === 'vehicles';
  // In a vehicle-only run the main count is the fleet. Preserve the
  // separate walker and vehicle inputs when switching between modes.
  if ((input('population').max === String(MAX_VEHICLES)) !== carsOnly) {
    if (carsOnly) {
      input('population').dataset.walkers = input('population').value;
      input('population').value = input('vehicle-count').value;
    } else {
      input('vehicle-count').value = input('population').value;
      input('population').value = input('population').dataset.walkers ?? String(walkerCount);
    }
  }
  driveSettings.hidden = driveSettings.disabled = !(carsOnly || together);
  // The parking lab always exercises parking. All parking trips need
  // point-to-point travel. Preserve the last circuit settings underneath.
  transit.disabled=!together || (course.value!=='bus-lab' && course.value!=='avenue-lab' && course.value!=='control-lab' && (course.value!=='current'||!islandMap.busRoutes?.length));
  el('transit-field').hidden=transit.disabled;
  if((course.value==='bus-lab'||course.value==='avenue-lab'||course.value==='control-lab')&&together) transit.checked=true;
  parking.disabled = course.value === 'parking';
  if (parking.disabled) parking.checked = true;
  el('occupants-field').hidden = occupants.disabled = !together || !parking.checked;
  destinations.disabled = (course.value==='current' && (islandMap.roads.some(r=>r.lanes===4)||!!islandMap.controls?.length)) || course.value==='control-lab' || course.value === 'avenue-lab' || course.value === 'dead-ends' || parking.checked || (!transit.disabled && transit.checked);
  if (destinations.disabled) destinations.checked = true;
  el('direction-field').hidden = direction.disabled = destinations.checked;
  el('network-routes-field').hidden = input('network-routes').disabled = destinations.checked;
  el('run-settings').classList.toggle('together', together);
  el('vehicle-count-field').hidden = input('vehicle-count').disabled = !together;
  el('test-stops-field').hidden = input('test-stops').disabled = !carsOnly || destinations.checked;
  show('population-label', carsOnly ? fleetLabel : together ? (!occupants.disabled && occupants.checked ? 'Residents · 1 to 1,000' : 'Walkers · 1 to 1,000') : 'Population · 1 to 1,000');
  input('population').max = carsOnly ? String(MAX_VEHICLES) : '1000';
  courseHelp();
}
layout.onchange = travel.onchange = course.onchange = destinations.onchange = parking.onchange = occupants.onchange = transit.onchange = travelOptions;
input('network-routes').onchange = courseHelp;
function starting(pending: boolean) {
  button('restart').disabled = button('cancel').disabled = pending;
  show('restart', pending ? 'Starting…' : 'Start new run');
}

function settings() {
  layout.value = activeLayout;
  const canVisit = islandMap.lots.length >= 2;
  (el('lots-option') as HTMLOptionElement).disabled = !canVisit;
  travel.value = (mixed ? 'mixed' : drive ? 'vehicles' : canVisit && (lotTrips || activeLayout !== 'island') ? 'lots' : 'free');
  course.value = 'current';
  destinations.checked = !!drive?.destinations;
  parking.checked = !!drive?.parking;
  occupants.checked = !!drive?.occupants;
  transit.checked=!!drive?.transit;
  profile.value = String(drive?.profile ?? -1);
  direction.value = String(drive?.direction ?? 0);
  input('cruise').value = String(drive?.speed ?? 40);
  input('network-routes').checked = drive?.network ?? true;
  input('test-stops').checked = !!drive?.stops;
  input('population').max = '1000';
  input('population').value = String(walkerCount);
  input('vehicle-count').value = String(fleetCount);
  travelOptions();
  input('seed').value = String(seed);
  el('settings-error').hidden = true;
  starting(false);
  dialog.showModal();
}
button('settings').onclick = () => settings();
button('cancel').onclick = () => dialog.close();
dialog.oncancel = event => { if (button('restart').disabled) event.preventDefault(); };
el('configure').oninput = () => { el('settings-error').hidden = true; };
el('configure').onsubmit = event => {
  event.preventDefault();
  const driving = !driveSettings.disabled;
  const routing = destinations.checked
    ? { destinations: true, direction: 0, network: true, stops: false, ...(parking.checked && { parking: true }), ...(!occupants.disabled && occupants.checked && { occupants: true }), ...(!transit.disabled && transit.checked && {transit:true}) }
    : { direction: Number(direction.value), network: input('network-routes').checked,
      stops: travel.value === 'vehicles' && input('test-stops').checked };
  const map = !driving || course.value === 'current' ? islandMap :
    course.value === 'lab' ? engineeringMap() : course.value === 'four-way' ? fourWayMap() :
    course.value==='control-lab'?controlLabMap():course.value === 'avenue-lab' ? avenueLabMap() : course.value === 'bus-lab' ? busLabMap() : course.value === 'dead-ends' ? deadEndMap() : course.value === 'parking' ? parkingLabMap() :
    course.value === 'district-500' ? district500() : networkMap();
  starting(true);
  el('settings-error').hidden = true;
  send('reset', { scenario: { version: 2, layout: layout.value,
    map: layout.value === 'island' ? map : undefined,
    travel: layout.value === 'island' ? travel.value : undefined,
    vehicleCount: !input('vehicle-count').disabled ? input('vehicle-count').valueAsNumber : undefined,
    drive: driving ? { profile: Number(profile.value), speed: input('cruise').valueAsNumber, ...routing } : undefined,
    seed: input('seed').valueAsNumber, count: input('population').valueAsNumber } });
};
button('expand-stats').onclick = () => {
  const control = button('expand-stats');
  const expand = control.getAttribute('aria-expanded') !== 'true';
  control.setAttribute('aria-expanded', String(expand));
  control.textContent = expand ? 'Fewer traffic stats' : 'More traffic stats';
};
button('toggle').onclick = () => {
  const panel = el('performance');
  panel.hidden = !panel.hidden;
  el('stall-stats').hidden = panel.hidden;
  el('junction-stats').hidden = panel.hidden || !drive?.network;
  button('toggle').setAttribute('aria-pressed', String(!panel.hidden));
};
window.addEventListener('keydown', e => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || dialog.open || editor.isOpen() ||
      (e.target instanceof HTMLInputElement && e.target.type !== 'checkbox')) return;
  if (e.key.toLowerCase() === 'b') button('toggle').click();
  if (e.key.toLowerCase() === 'e') button('edit').click();
  if (e.key.toLowerCase() === 'g') button('settings').click();
  if (e.key.toLowerCase() === 'j' && activeVehicles) button('watch-junction').click();
  if (e.key.toLowerCase() === 'v' && activeVehicles && current) {
    select(lastVehicle, true);
    el('inspector').scrollIntoView({ block: 'nearest' });
  }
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

function resetInspector() {
  const driving = selectedVehicle();
  if (driving) lastVehicle = selected;
  else lastWalker = selected;
  vehicle = undefined;
  yieldingTo = 0;
  button('pick-vehicle').setAttribute('aria-pressed', String(driving));
  button('pick-walker').setAttribute('aria-pressed', String(!driving));
  el('inspector').title = '';
  show('inspector', driving ? 'Vehicle' : drive?.occupants ? 'Resident' : mixed || lotTrips ? 'Pedestrian' : 'Shape inspector');
  show('entity-label', mixed ? 'Traffic ID' : driving ? 'Vehicle ID' : lotTrips ? 'Walker ID' : 'Shape ID');
  show('goal-label', driving && !drive?.destinations ? (drive?.stops ? 'Distance to stop' : 'Next checkpoint') : 'Destination');
  show('trips-label', driving && !drive?.stops && !drive?.destinations ? 'Checkpoints' : 'Trips completed');
  el('remaining-row').hidden = !driving || !drive?.destinations;
  el('instruments').hidden = el('vehicle-details').hidden = !driving;
  junctionStatus();
  controlStatus();
  parkingStatus();
  rider = undefined;transitRider=undefined;
  ownershipInfo();transitInfo();
  el('last-stop-row').hidden = !drive?.stops;
  for (const id of ['speed', 'steering', 'offset', 'heading', 'remaining', 'clearance', 'stop-distance', 'last-stop']) show(id, '—');
}

function junctionStatus(junction?: VehicleStatus['junction']) {
  el('junction-row').hidden = !selectedVehicle() || !drive?.network || (!!drive.parking && !junction);
  const turningBack = junction?.turn === 'turnaround';
  show('junction-id', turningBack ? 'Dead end' : junction?.id.replace(/^join-(\d+)-(\d+)$/, 'Roads $1 & $2') ?? 'Junction');
  el('junction-id').title = junction ? 'Junction ' + junction.id : '';
  show('junction-state', junction ? `${turningBack ? 'U-turn' : junction.turn} · ${junction.state}` : '—');
  el('junction-row').classList.toggle('waiting', junction?.state === 'yielding' || junction?.state === 'exit blocked');
}

function controlStatus(control?:VehicleStatus['control']){
  el('control-row').hidden=!control;
  if(control){show('control-label',controlNames[control.kind]);show('control-reason',control.reason);}
}
function parkingStatus(p?: VehicleStatus['parking']) {
  const offRoad = p && p.phase !== 'approach' && p.phase !== 'searching';
  el('parking-row').hidden = !p;
  el('parking-reason').hidden = !p?.reason;
  el('offset-field').hidden = el('clearance-row').hidden = !!offRoad;
  if (!p) return;
  show('parking-phase', phases[p.phase]);
  show('parking-space', p.space === undefined ? 'Bay chosen on arrival' : `Lot ${p.lot} · P${p.space}`);
  show('parking-reason', p.reason ?? '');
}

function ownershipInfo() {
  const owned = vehicle?.ownership;
  el('ownership-info').hidden = !owned && !rider;
  const links = el('occupant-links');
  if (!owned && !rider) { links.replaceChildren(); links.dataset.key = ''; return; }
  const target = owned?.owner ?? rider!.vehicle;
  show('ownership-label', owned ? 'Owner' : rider!.owner ? 'Owned vehicle' : 'Riding with');
  show('owner-link', '#' + target);
  button('owner-link').onclick = () => select(target, true);
  show('seat-label', owned ? 'Seats occupied' : 'Assigned seat');
  show('seat-value', owned ? owned.occupants.length + ' / ' + owned.capacity : String(rider!.seat));
  const note = owned?.waitingFor?.length ? 'Waiting for ' + owned.waitingFor.map(id => '#' + id).join(', ') : '';
  show('rider-note', note);
  const ids = owned?.party ?? [];
  const key = ids.map(id => id + ':' + Number(owned!.occupants.includes(id))).join(',');
  if (links.dataset.key === key) return;
  links.dataset.key = key;
  links.replaceChildren(...ids.map(id => {
    const b = document.createElement('button');
    b.className = 'locate';
    b.textContent = '#' + id + (owned!.occupants.includes(id) ? ' aboard' : ' out');
    b.onclick = () => select(id, true);
    return b;
  }));
}

function transitInfo(){
  const bus=vehicle?.transit,r=transitRider;
  el('transit-info').hidden=!bus&&!r;
  const links=el('bus-links');
  if(!bus&&!r){links.replaceChildren();links.dataset.key='';return;}
  show('bus-route','#'+(bus?.route??r!.route));
  show('bus-phase',bus ? 'Stop '+bus.stop+' · '+bus.passengers.length+'/'+bus.capacity+' riders · '+bus.waiting+' waiting' :
    r!.phase+(r!.to?' · Stop '+r!.to:''));
  const ids=bus?[bus.driver,...bus.passengers]:r?.vehicle?[r.vehicle]:[];
  const key=ids.join(',');if(key===links.dataset.key)return;links.dataset.key=key;
  links.replaceChildren(...ids.map(id=>{const b=document.createElement('button');b.className='locate';b.textContent='#'+id;b.onclick=()=>select(id,true);return b;}));
}
function instruments(v: VehicleStatus) {
  const model = vehicles[v.profile];
  const length = model.rear + model.wheelbase + model.front;
  show('inspector', v.transit ? 'Route '+v.transit.route+' minibus' : model.name);
  el('inspector').title = `${length.toFixed(2)} × ${model.width.toFixed(2)} m · ${model.wheelbase.toFixed(2)} m wheelbase`;
  show('speed', v.speed.toFixed(1) + ' km/h');
  show('steering', v.steering.toFixed(1) + '°');
  show('offset', v.offset.toFixed(2) + ' m');
  junctionStatus(v.junction);
  controlStatus(v.control);
  parkingStatus(v.parking);
  // Convert angles clockwise from +X into conventional bearings clockwise from north.
  const bearing = (Math.round(v.heading + 90) + 360) % 360;
  show('heading', v.destination ? `${bearing}°` : `${bearing}° · ${v.direction === 1 ? 'Clockwise' : 'Counterclockwise'}`);
  show('clearance', v.clearance.toFixed(2) + ' m');
  const remaining = v.remaining.toFixed(1) + ' m';
  if (v.destination) {
    show('goal-label', v.destination.manual ? 'Manual destination' : 'Destination');
    show('goal', v.destination.label);
    show('remaining', remaining);
  } else show('goal', remaining);
  show('stop-distance', v.stoppingDistance.toFixed(1) + ' m');
  el('last-stop-row').hidden = !drive?.stops && !v.lastStop;
  show('last-stop', v.lastStop ? `${v.lastStop.distance.toFixed(1)} m at ${v.lastStop.speed.toFixed(1)} km/h` : '—');
}

function stats(s: Stats) {
  show('hz', s.hz.toFixed(1));
  show('published', s.sentHz.toFixed(1));
  show('cost', `${s.meanMs.toFixed(2)} / ${s.p99Ms.toFixed(2)} ms`);
  show('late', fmt.format(s.late));
  const p = s.pedestrians, traffic = s.traffic;
  // On a circuit without two lots walkers roam freely. Global counters
  // include the vehicles as well, so separate their progress here.
  show('moving', fmt.format(p?.walking ?? (s.moving - (traffic?.vehiclesMoving ?? 0))));
  show('blocked', fmt.format(s.blocked));
  show('completed', fmt.format(p?.arrivals ?? (s.completed - (traffic?.vehicleTrips ?? 0))));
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
  const t=traffic?.transit;
  el('transit-summary').hidden=!t;
  if(t){
    show('bus-waiting',t.buses+' / '+t.waiting);show('bus-aboard',t.aboard);
    show('bus-boardings',t.boardings+' / '+t.alightings);show('bus-arrivals',t.arrivals+' / '+t.departures);
    show('bus-full',t.fullDepartures+' / '+t.transfers);show('bus-completed',t.completed);show('bus-doors',t.blockedDoors);
  }
  const o = s.traffic?.ownership;
  if (o) {
    show('aboard-count', fmt.format(o.aboard));
    show('waiting-riders', fmt.format(o.waitingVehicles));
    show('boardings', fmt.format(o.boardings) + ' / ' + fmt.format(o.alightings));
    show('passenger-boardings', fmt.format(o.passengerBoardings));
    show('blocked-doors', fmt.format(o.blockedDoors));
  }
  const v = s.vehicles;
  const controls=v?.controls;
  el('control-stats').hidden=!controls;
  if(controls){
    show('control-stops',fmt.format(controls.stops));
    show('control-phases',fmt.format(controls.signalPhases));
    show('control-requests',controls.requests+' / '+controls.walkPhases);
    show('control-waiters',controls.waitingDrivers+' / '+controls.waitingWalkers);
    scene?.setSignals(controls.heads);
  }
  if (v) {
    if (!mixed) {
      const target = v.destinations ? 'destination' : drive?.stops ? 'stop' : 'checkpoint';
      el('completed').title = `${s.distinctArrivals} of ${fleetCount} vehicles have reached a ${target}`;
      show('visiting', v.stopped);
    }
    if (v.parking) {
      const p = v.parking;
      show('parking-usage', fmt.format(p.occupied) + ' / ' + fmt.format(p.spaces));
      show('alternatives', fmt.format(p.alternatives));
      show('entering', fmt.format(p.parking));
      show('reversing', fmt.format(p.reversing));
      show('parking-arrivals', fmt.format(p.arrivals));
      show('departures', fmt.format(p.departures));
    }
    if (v.destinations) {
      show('redirects', fmt.format(v.destinations.redirects));
      show('excluded-ends', fmt.format(v.destinations.excludedEnds));
    }
    show('braking', v.braking);
    if (v.junctions) {
      show('junction-passed', fmt.format(v.junctions.passed));
      show('lane-changes',v.junctions.laneChanges===undefined?'—':fmt.format(v.junctions.laneChanges));
      show('lane-replans',v.laneReplans===undefined?'—':fmt.format(v.laneReplans));
      show('junction-committed', v.junctions.committed);
      show('junction-yielding', v.junctions.yielding);
      show('junction-blocked', v.junctions.blockedExits);
      el('junction-blocked').classList.toggle('active', v.junctions.blockedExits > 0);
    }
    show('max-speed', v.maxSpeed.toFixed(1) + ' km/h');
    show('min-clearance', v.minClearance.toFixed(2) + ' m');
    show('swept', fmt.format(v.sweptChecks));
    show('safety', fmt.format(v.safetyStops));
    el('safety').classList.toggle('active', v.safetyStops > 0);
  }
  if (traffic) {
    show('driving', traffic.vehiclesMoving);
    show('vehicle-trips', fmt.format(v?.destinations?.arrivals ?? traffic.vehicleTrips));
    show('yielding', traffic.yieldingVehicles);
    show('waiting-walkers', fmt.format(traffic.waitingWalkers));
    show('yields', fmt.format(traffic.yields));
    show('resumes', fmt.format(traffic.resumes));
    show('creeps', fmt.format(traffic.creeps ?? 0));
    show('closest', traffic.closest === null ? '—' : traffic.closest.toFixed(3) + ' m');
    show('impacts', fmt.format(traffic.impacts) + ' / ' + fmt.format(traffic.overlaps));
    el('impacts').classList.toggle('active', traffic.impacts + traffic.overlaps > 0);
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
  const frame = decodePose(data, activeVehicles || false);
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
  show('position', coords(frame.positions[i * 2], frame.positions[i * 2 + 1]));
  updateBlocker(frame.blocked[i]);
}

function updateBlocker(blocked: number) {
  const junction = vehicle?.junction;
  const id = yieldingTo || blocked || junction?.blocker || 0;
  const link = button('blocker');
  const kind = mixed ? id <= activeVehicles ? 'Vehicle ' : 'Walker ' : '';
  const atJunction = id === junction?.blocker;
  show('blocker-label', yieldingTo ? 'Yielding to' :
    atJunction && junction.state === 'exit blocked' ? 'Exit blocked by' :
    atJunction && junction.state === 'yielding' ? 'Yielding to' : 'Blocked by');
  show('blocker', id === CONTROL_WAIT ? 'Traffic control' : id === -1 ? 'Wall' : id > 0 ? kind + '#' + id : '—');
  link.disabled = id <= 0;
  link.onclick = id > 0 ? () => select(id, true) : null;
}

function frame(now: number) {
  if (scene && current) {
    if (previous && current.tick > previous.tick) {
      const t = Math.min(1, Math.max(0, now - arrival) * HZ / (1000 * (current.tick - previous.tick)));
      for (let i = 0; i < display.length; i++) {
        if ((current.blocked[i >> 1] === RIDING) !== (previous.blocked[i >> 1] === RIDING)) { display[i] = current.positions[i]; continue; }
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
      const { map } = message.scenario;
      mixed = message.scenario.travel === 'mixed';
      activeVehicles = message.world.vehicles?.length ?? 0;
      const count = message.scenario.count + (mixed ? activeVehicles : 0);
      drive = message.scenario.drive;
      const driving = !!drive;
      lotTrips = (mixed || message.scenario.travel === 'lots') && !!map && map.lots.length >= 2;
      prompt = drive?.parking ? 'Select a vehicle, then a lot to park · Shift-click through traffic' :
        drive?.destinations ? 'Select a vehicle, then a road or lot · Shift-click through traffic' :
        driving ? 'Click to follow · Drag to detach · Scroll to zoom' :
        lotTrips ? 'Click a dot to see its route · Double-click to zoom · Drag to pan' :
        'Click a shape, then its destination · Scroll to zoom · Drag to pan';
      seed = message.scenario.seed;
      if (driving) fleetCount = activeVehicles;
      if (mixed || !driving) walkerCount = message.scenario.count;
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
      angles = driving ? new Float32Array(activeVehicles) : undefined;
      input('entity').value = '1';
      input('entity').max = String(count);
      lastVehicle = 1;
      lastWalker = activeVehicles + 1;
      el('groups').hidden = !mixed;
      if (mixed) {
        show('pick-vehicle', 'Vehicles ' + (activeVehicles === 1 ? '1' : '1–' + activeVehicles));
        show('pick-walker', (drive?.occupants ? 'Residents ' : 'Walkers ') + (walkerCount === 1 ? lastWalker : lastWalker + '–' + count));
      }
      input('seed').value = String(seed);
      layout.value = activeLayout = message.scenario.layout;
      dialog.close();
      document.body.classList.toggle('driving', driving);
      document.body.classList.toggle('mixed', mixed);
      document.body.classList.toggle('destinations', !!drive?.destinations);
      document.body.classList.toggle('parking', !!drive?.parking);
      input('follow').checked = driving;
      el('follow-setting').hidden = !driving;
      scene?.dispose();
      try {
        scene = createScene(el('board'), message.world, count, select, drive?.destinations || (!lotTrips && !driving) ? move : undefined,
          following => { input('follow').checked = following; }, !!drive?.parking);
      } catch (error) {
        scene = undefined;
        console.error(error);
        show('hint', 'Could not start WebGL 2. Check browser hardware acceleration.');
        return;
      }
      el('watch-junction').hidden = !driving || !scene.junctionCount;
      overlays();
      resetInspector();
      el('completed').title = '';
      show('title', mixed ? 'Mixed traffic' : driving ? 'Vehicle movement' : lotTrips ? 'Pedestrian traffic' : map ? 'Island district' : layout.selectedOptions[0].text);
      show('group', mixed ? 'Traffic' : driving ? 'Fleet' : 'Population');
      el('activity').classList.toggle('lot-trips', lotTrips || !!drive?.stops || (!mixed && !!drive?.destinations));
      show('visiting-label', driving && !mixed ? 'At stop' : 'Visiting');
      el('vehicle-stats').hidden = !driving;
      el('control-stats').hidden=true;
      el('destination-stats').hidden = !drive?.destinations;
      el('ownership-stats').hidden = el('rider-stats').hidden = !drive?.occupants;
      el('parking-summary').hidden = el('parking-stats').hidden = !drive?.parking;
      el('junction-stats').hidden = el('performance').hidden || !drive?.network;
      el('junction-blocked').classList.remove('active');
      el('vehicle-trips-row').hidden = el('traffic-stats').hidden = !mixed;
      show('vehicle-trips-label', drive?.destinations ? 'Vehicle trips' : 'Checkpoints');
      el('vehicle-trips-row').title = drive?.destinations ? 'Destinations reached by all vehicles' : 'Checkpoints passed by all vehicles';
      show('stop-label', drive?.parking ? 'To stop' : 'Stopping distance');
      show('clearance-label', mixed ? 'Min kerb' : 'Minimum clearance');
      show('marked-label', mixed ? 'Marked' : 'Marked crossings');
      show('unmarked-label', mixed ? 'Unmarked' : 'Unmarked crossings');
      el('pedestrian-stats').hidden = !lotTrips;
      el('unreachable-row').hidden = true;
      show('moving-label', mixed || lotTrips ? 'Walking' : 'Moving');
      show('arrivals-label', lotTrips ? (drive?.occupants ? 'Residents with arrivals' : 'Walkers with arrivals') : 'Shapes with arrivals');
      show('completed-label', lotTrips ? 'Lot arrivals' : mixed ? 'Walker trips' :
        drive?.destinations ? 'Vehicle trips' : driving && !drive?.stops ? 'Checkpoints passed' : 'All completed trips');
      const size = map ? mapSummary(map) : `${maxX - minX} × ${maxZ - minZ} m`;
      if (drive) direction.value = String(activeVehicles === 1 && drive.direction === 0 ? 1 : drive.direction);
      const detail = drive?.destinations ? `${drive.occupants ? 'Residents & cars' : drive.parking ? 'Parking' : 'Point-to-point'} · ${drive.speed} km/h` :
        drive ? `${drive.speed} km/h · ${direction.selectedOptions[0].text} · ${drive.network ? 'Network' : 'Single loop'}` : size;
      show('scenario', `${detail} · Seed ${seed}`);
      el('scenario').title = size;
      const population = (n: number, unit: string) => fmt.format(n) + ' ' + unit + (n === 1 ? '' : 's');
      show('count', mixed ? population(activeVehicles, 'vehicle') + ' · ' + population(walkerCount, drive?.occupants ? 'resident' : 'walker') :
        population(count, driving ? 'vehicle' : lotTrips ? 'walker' : 'shape'));
      show('build', `${message.build} · Node ${message.runtime}`);
      for (const id of ['pause', 'export', 'settings', 'edit', 'pick-vehicle', 'pick-walker']) button(id).disabled = false;
      el('delays').classList.remove('tracking');
      for (const id of ['longest', 'current-stall', 'peak-stall']) delay(id, 0, 0);
      el('goal').title = '';
      for (const id of ['fps', 'received', 'gap', 'moving', 'visiting', 'off-pavement', 'crossings', 'unmarked', 'arrivals', 'completed',
        'blocked', 'goal', 'trips', 'position', 'blocker', 'braking', 'max-speed', 'min-clearance', 'swept', 'safety',
        'parking-usage', 'alternatives', 'entering', 'reversing', 'parking-arrivals', 'departures',
        'lane-changes', 'lane-replans', 'junction-passed', 'junction-committed', 'junction-yielding', 'junction-blocked', 'redirects', 'excluded-ends',
        'driving', 'vehicle-trips', 'yielding', 'waiting-walkers', 'yields', 'resumes', 'creeps', 'closest', 'impacts']) show(id, '—');
      updateBlocker(0);
      el('impacts').classList.remove('active');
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
      yieldingTo = message.yieldingTo ?? 0;
      vehicle = message.vehicle;
      rider = message.rider;transitRider=message.transitRider;
      ownershipInfo();transitInfo();
      if (current) updateBlocker(current.blocked[selected - 1]);
      if (vehicle) instruments(vehicle);
      else show('goal', transitRider ? transitRider.lot ? 'Lot '+transitRider.lot : transitRider.vehicle ? 'Bus #'+transitRider.vehicle : 'Stop '+transitRider.from+' → '+transitRider.to : rider ? (rider.phase === 'riding' || rider.phase === 'exiting' ? 'Vehicle #' + rider.vehicle : rider.phase === 'returning' || rider.phase === 'boarding' ? 'Vehicle door' : 'Lot ' + rider.lot) : message.destinationLot ? 'Lot ' + String(message.destinationLot).padStart(2, '0') : point);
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
      hint(`${drive?.destinations ? 'Vehicle' : 'Shape'} #${message.entity} redirected at tick ${fmt.format(message.tick)}`);
      break;
    case 'recording': {
      const { recording } = message;
      recording.performance.client = meter.report(recording.stopTick, paused);
      const link = document.createElement('a');
      const mode = recording.scenario.drive ? recording.scenario.travel : recording.scenario.layout;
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
    for (const id of ['settings', 'edit', 'step', 'pause', 'export', 'focus', 'longest', 'current-stall', 'peak-stall', 'blocker', 'pick-vehicle', 'pick-walker']) button(id).disabled = true;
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
