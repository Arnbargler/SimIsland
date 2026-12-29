import { corners } from './geometry.js';
import type { IslandMap } from './map.js';
import { junctionReach, laneWidth, sidewalkWidth, stopDistance, type compileNetwork } from './network.js';
import { biasLimit, directedLanes, movements, sweep, vehicles, type Junction } from './turns.js';
import type { Point } from './world.js';

type Network = ReturnType<typeof compileNetwork>;
const clear = '#72ffcf', conflict = '#ff927c';

export function createTurnPanel(host: HTMLElement, redraw: () => void) {
  host.innerHTML = `
    <label>Vehicle <select id="turn-vehicle" aria-describedby="turn-scale"></select></label>
    <label>Route <select id="turn-route"></select></label>
    <label title="Negative moves toward the centre line. Positive moves toward the kerb.">
      Lane offset <input id="turn-bias" type="range" min="-1" max="1" step="0.05" value="0">
      <span></span>
    </label>
    <strong id="turn-result" role="status"></strong>
    <div id="turn-scale">
      <span id="turn-size"></span>
      <span>${laneWidth} m lane · ${sidewalkWidth} m sidewalk</span>
    </div>`;
  const vehicle = host.querySelector<HTMLSelectElement>('#turn-vehicle')!;
  for (const v of vehicles) vehicle.add(new Option(v.name));
  vehicle.selectedIndex = 1;
  const route = host.querySelector<HTMLSelectElement>('#turn-route')!;
  const bias = host.querySelector<HTMLInputElement>('#turn-bias')!;
  const reading = host.querySelector('label span')!;
  const size = host.querySelector<HTMLElement>('#turn-size')!;
  const result = host.querySelector<HTMLElement>('#turn-result')!;
  let network: Network, junction: Junction | undefined;
  let lanes: ReturnType<typeof directedLanes> = [];
  let check: ReturnType<typeof sweep> | undefined;

  function inspect() {
    const profile = vehicles[vehicle.selectedIndex];
    const limit = biasLimit(profile);
    bias.min = String(-limit);
    bias.max = String(limit);
    const shift = bias.valueAsNumber;
    reading.textContent = (shift > 0 ? '+' : '') + shift.toFixed(2) + ' m';
    const length = Number((profile.wheelbase + profile.front + profile.rear).toFixed(2));
    size.textContent = `${length} m × ${profile.width} m` +
      (profile.passengers ? ` · ${profile.passengers} passengers` : '');
    lanes = directedLanes(network, shift);
    route.disabled = !junction;
    if (!junction) {
      check = undefined;
      route.replaceChildren();
      result.style.color = '';
      result.textContent = 'Select a perpendicular junction to inspect turns.';
      return;
    }
    const choices = movements(lanes, junction);
    const choice = choices.find(m => m.label === route.value) ?? choices.find(m => m.sign > 0)!;
    route.replaceChildren(...choices.map(m => new Option(m.label)));
    route.value = choice.label;
    check = sweep(network, choice, profile);
    const { radius, exitRadius, minimum, issues } = check;
    result.style.color = issues.length ? conflict : clear;
    result.textContent = (issues.join(' · ') || 'Clear') + (isFinite(radius)
      ? ' · R ' + radius.toFixed(2) + (exitRadius ? ' → ' + exitRadius : '') + ' m · min ' + minimum.toFixed(2) + ' m' : ' · Straight');
  }

  vehicle.onchange = route.onchange = bias.oninput = () => { inspect(); redraw(); };

  function update(_map: IslandMap, next: Network) {
    network = next;
    junction = next.junctions.find(j => j.id === junction?.id) ??
      next.junctions.find(j => j.kind === 'four-way') ?? next.junctions[0];
    inspect();
  }

  function select(p: Point): Point | undefined {
    const match = network.junctions.find(j => Math.hypot(p.x - j.x, p.z - j.z) <= stopDistance);
    if (match) {
      junction = match;
      inspect();
      return { x: match.x, z: match.z };
    }
  }

  function paint(ctx: CanvasRenderingContext2D, zoom: number) {
    function trace(points: Point[]) {
      ctx.moveTo(points[0].x, points[0].z);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].z);
    }

    function arrow(p: Point, d: Point) {
      ctx.save();
      ctx.translate(p.x, p.z);
      ctx.rotate(Math.atan2(d.z, d.x));
      const size = Math.max(1.1, 2.5 / zoom);
      ctx.beginPath();
      ctx.moveTo(-size, -.72 * size);
      ctx.lineTo(.35 * size, 0);
      ctx.lineTo(-size, .72 * size);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#97dcf4aa';
    ctx.lineWidth = 1 / zoom;
    ctx.beginPath();
    for (const l of lanes) trace(l.points);
    ctx.stroke();
    ctx.lineWidth = Math.max(.3, 1.6 / zoom);
    for (const { points } of lanes) {
      const step = Math.max(10, Math.ceil(18 / zoom));
      for (let i = Math.min(3, points.length - 1); i < points.length; i += step) {
        arrow(points[i], { x: points[i].x - points[i - 1].x, z: points[i].z - points[i - 1].z });
      }
    }
    for (const j of network.junctions) {
      ctx.strokeStyle = j === junction ? '#ffe0ad' : '#97dcf499';
      ctx.lineWidth = (j === junction ? 2 : 1) / zoom;
      ctx.beginPath();
      ctx.arc(j.x, j.z, junctionReach, 0, 2 * Math.PI);
      ctx.stroke();
    }
    if (check) {
      // One fill per colour keeps the swept area translucent even where boxes overlap.
      const { samples } = check;
      for (const failed of [false, true]) {
        ctx.fillStyle = failed ? '#ff493fc4' : '#00c981a8';
        ctx.beginPath();
        for (const s of samples) if (!!s.issues.length === failed) {
          trace(corners(s.body));
          ctx.closePath();
        }
        ctx.fill();
      }
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.6 / zoom;
      ctx.beginPath();
      trace(samples.map(s => s.p));
      ctx.stroke();
      for (let i = 10; i < samples.length; i += 42) arrow(samples[i].p, samples[i].heading);
      const failures = samples.filter(s => s.issues.length);
      const poses = failures.length ? failures : samples;
      const pose = poses[Math.floor(poses.length / 2)];
      ctx.beginPath();
      trace(corners(pose.body));
      ctx.closePath();
      ctx.fillStyle = '#0f2232cc';
      ctx.fill();
      ctx.strokeStyle = failures.length ? conflict : clear;
      ctx.stroke();
      arrow(pose.p, pose.heading);
    }
    ctx.restore();
  }
  return { update, select, paint };
}
