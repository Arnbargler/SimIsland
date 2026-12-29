import * as THREE from 'three';
import { vehicles } from './turns.js';
import type { Point } from './world.js';

// Draw each livery once in metres, nose to the right. The margin only holds
// the shadow and lamp glow. The same profile sizes the mesh and the hit box.
const margin = .32;
export const liveries = ['#59e1be', '#ffc06b', '#80bafb', '#f4f7f4', '#ed5349'];
function paintVehicle(profile: number, braking: boolean) {
  const v = vehicles[profile], length = v.rear + v.wheelbase + v.front, w = v.width;
  const image = document.createElement('canvas');
  image.width = Math.ceil((length + 2 * margin) * 96);
  image.height = Math.ceil((w + 2 * margin) * 96);
  const ctx = image.getContext('2d')!;
  ctx.scale(image.width / (length + 2 * margin), image.height / (w + 2 * margin));
  ctx.translate(margin, margin);
  function panel(x: number, y: number, width: number, height: number, color: string, radius = 0) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fill();
  }
  const paint = liveries[profile];
  const steel = '#aac2cb', glass = '#173548', trim = '#071725';
  const radius = profile < 2 ? .42 : .16;
  ctx.shadowColor = '#000b';
  ctx.shadowBlur = 16;
  panel(0, 0, length, w, trim, radius);
  ctx.shadowBlur = 0;
  panel(.05, .07, length - .10, w - .14, paint, radius);
  for (const y of [0, w - .1]) {
    for (const axle of [v.rear, v.rear + v.wheelbase]) panel(axle - .33, y, .66, .1, trim, .04);
  }
  if (profile < 3) {
    const back = profile === 2 ? length * .44 : length * .13;
    const roof = length * .77 - back;
    if (profile === 2) {
      panel(.2, .2, back - .32, w - .4, glass, .09);
      for (let y = .34; y < w - .28; y += .20) panel(.28, y, back - .5, .06, '#40576c');
    }
    panel(back, .16, roof, w - .32, glass, .34);
    panel(back + roof * .7, .26, roof * .26, w - .52, '#40637b', .22);
    panel(back + roof * .18, .28, roof * .53, w - .56, paint, .19);
    panel(back + roof * .22, .32, roof * .43, .07, '#ffffff80', .04);
    panel(length - .20, w * .35, .18, w * .3, trim, .05);
  } else {
    const cab = profile === 4 ? 2.15 : 1.25;
    panel(length - .92, .15, .74, w - .3, glass, .18);
    panel(length - .81, .28, .20, w - .56, '#40637b', .08);
    for (const y of [.12, w - .29]) {
      panel(.26, y, length - cab - .42, .17, profile === 4 ? '#fee8a9' : '#12a498');
      panel(length - cab, y, cab - .68, .17, glass);
    }
    if (profile === 3) {
      for (const x of [.88, 3.25]) {
        panel(x, .48, 1.04, w - .96, steel, .16);
        for (let i = 0; i < 5; i++) panel(x + .17 + i * .16, .62, .07, w - 1.24, '#628095');
      }
    } else {
      panel(.3, .42, length - cab - .47, w - .84, '#862f30', .08);
      for (const y of [.62, w - .74]) panel(.37, y, length - cab - .58, .12, '#fff8ea');
      for (let x = .48; x < length - cab - .3; x += .44) panel(x, .74, .09, w - 1.48, steel);
      panel(length - 1.36, .34, .34, w - .68, '#ffe7c4', .09);
    }
  }
  for (const y of [.20, w - .56]) {
    panel(length - .25, y, .18, .36, '#fffde0', .06);
    ctx.shadowColor = '#ff1805';
    ctx.shadowBlur = braking ? 24 : 0;
    panel(.015, y, .24, .36, braking ? '#ff3022' : '#9a2632', .06);
    if (braking) panel(.05, y + .04, .1, .28, '#ffdac2', .03);
    ctx.shadowBlur = 0;
  }
  if (braking) panel(0, w * .32, .17, w * .36, '#ff2c21', .04);
  const map = new THREE.CanvasTexture(image);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
}

export function vehicleLayer(scene: THREE.Scene, profiles: number[]) {
  const materials = new Map<number, THREE.MeshBasicMaterial>();
  const cars = profiles.map(profile => {
    const v = vehicles[profile], length = v.rear + v.wheelbase + v.front;
    const geometry = new THREE.PlaneGeometry(length + 2 * margin, v.width + 2 * margin)
      .rotateX(-Math.PI / 2).translate(length / 2 - v.rear, 0, 0);
    const skins = [false, true].map(braking => {
      const key = profile * 2 + Number(braking);
      if (!materials.has(key)) materials.set(key, paintVehicle(profile, braking));
      return materials.get(key)!;
    });
    const mesh = new THREE.Mesh(geometry, skins[0]);
    mesh.renderOrder = 6;
    scene.add(mesh);
    return { v, length, mesh, skins };
  });

  // One dynamic line batch for the selected brackets, measured bodies, axles
  // and successive positions of all four corners on the selected vehicle.
  const history = 24;
  const capacity = (cars.length * 6 + 8 + 4 * history) * 2;
  const lines = new THREE.BufferGeometry();
  const points = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
  const colors = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
  lines.setAttribute('position', points);
  lines.setAttribute('color', colors);
  const ink = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, depthTest: false,
  }));
  ink.frustumCulled = false;
  ink.renderOrder = 7;
  scene.add(ink);
  const amber = new THREE.Color('#ffbf5e'), white = new THREE.Color('#e1fdff');
  const red = new THREE.Color('#ff6559'), trail = new THREE.Color('#52babb');
  let n = 0, previous = 0;
  let trace: Point[][] = [];
  function segment(a: Point, b: Point, color: THREE.Color) {
    for (const p of [a, b]) {
      points.setXYZ(n, p.x, .25, p.z);
      colors.setXYZ(n++, color.r, color.g, color.b);
    }
  }

  return {
    centre(id: number) {
      const { mesh, length, v } = cars[id - 1];
      const mid = length / 2 - v.rear, angle = -mesh.rotation.y;
      return { x: mesh.position.x + mid * Math.cos(angle), z: mesh.position.z + mid * Math.sin(angle) };
    },
    pick(point: Point, px: number, pins: boolean) {
      let best = Infinity, id = 0;
      cars.forEach(({ v, length, mesh }, i) => {
        const dx = point.x - mesh.position.x, dz = point.z - mesh.position.z;
        const c = Math.cos(-mesh.rotation.y), s = Math.sin(-mesh.rotation.y);
        const x = dx * c + dz * s + v.rear - length / 2, z = dz * c - dx * s;
        const box = Math.hypot(Math.max(0, Math.abs(x) - length / 2), Math.max(0, Math.abs(z) - v.width / 2));
        const distance = pins && Math.hypot(x, z) <= 3 * px ? 0 : box;
        if (distance <= px * 5 && distance < best) { id = i + 1; best = distance; }
      });
      return { id, distance: best };
    },
    render(positions: Float32Array, headings: Float32Array, braking: Uint8Array | undefined,
           blocked: Int16Array, selected: number, collision: boolean, px: number) {
      n = 0;
      if (previous !== selected || !collision) trace = [];
      previous = selected;
      cars.forEach(({ mesh, skins, v }, i) => {
        const x = positions[2 * i], z = positions[2 * i + 1], angle = headings[i];
        mesh.position.set(x, .12, z);
        mesh.rotation.y = -angle;
        mesh.material = skins[braking?.[i] ? 1 : 0];
        const active = selected === i + 1;
        if (!active && !collision) return;
        const c = Math.cos(angle), s = Math.sin(angle);
        const at = (u: number, v: number) => ({ x: x + c * u - s * v, z: z + s * u + c * v });
        const front = v.wheelbase + v.front, back = -v.rear, w = v.width / 2;
        const blocker = blocked[selected - 1] === i + 1;
        const brackets = collision ? blocker : active;
        if (brackets && px < .25) {
          const gap = Math.max(.16, px * 3), color = collision ? red : amber;
          for (const side of [-1, 1]) for (const end of [-1, 1]) {
            const u = (end < 0 ? back : front) + end * gap, v = side * (w + gap);
            segment(at(u, v), at(u - end * .65, v), color);
            segment(at(u, v), at(u, v - side * .55), color);
          }
        }
        if (!collision) return;
        const body = [at(back, -w), at(front, -w), at(front, w), at(back, w)];
        if (active) {
          // Use observed poses only. A gap in the stream breaks the trace.
          const prev = trace.at(-1);
          const gap = prev ? Math.max(...body.map((p, k) => Math.hypot(p.x - prev[k].x, p.z - prev[k].z))) : Infinity;
          if (gap > 3) trace = [];
          for (let j = 0; j < trace.length; j++) {
            for (let k = 0; k < 4; k++) segment(trace[j][k], (trace[j + 1] ?? body)[k], trail);
          }
          if (gap >= .65) trace.push(body);
          if (trace.length > history) trace.shift();
        }
        const color = blocker || blocked[i] > 0 ? red : active ? amber : white;
        for (let j = 0; j < 4; j++) segment(body[j], body[(j + 1) % 4], color);
        for (const u of [0, v.wheelbase]) segment(at(u, -w), at(u, w), color);
      });
      lines.setDrawRange(0, n);
      points.needsUpdate = colors.needsUpdate = true;
    },
    dispose() {
      for (const { mesh } of cars) {
        scene.remove(mesh);
        mesh.geometry.dispose();
      }
      scene.remove(ink);
      lines.dispose();
      ink.material.dispose();
      for (const material of materials.values()) {
        material.map!.dispose();
        material.dispose();
      }
    },
  };
}
