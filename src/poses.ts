// One full pose per publication. The stable entity ID is the array index + 1.
// Coordinates are metres. Only the wire representation loses precision.
const HEADER = 12;
// Wire status only. A visitor still has a pose and never counts as a blocker
// in its own inspection or wait statistics.
export const VISITING = -2;

interface DriveFrame { headings: Float64Array; braking: Uint8Array }

export function encodePose(runId: number, tick: number, x: Float64Array, z: Float64Array,
                           blocked: Int32Array, visitingTicks?: Uint32Array, drive?: DriveFrame) {
  const n = x.length;
  const data = new ArrayBuffer(HEADER + (drive ? 15 : 10) * n);
  const header = new DataView(data);
  header.setUint32(0, runId, true);
  header.setFloat64(4, tick, true);
  // Layout is selected by init. Keep 32-bit values aligned even for odd fleets.
  const status = HEADER + n * (drive ? 12 : 8);
  for (let i = 0; i < n; i++) {
    header.setFloat32(HEADER + i * 8, x[i], true);
    header.setFloat32(HEADER + i * 8 + 4, z[i], true);
    header.setInt16(status + i * 2, visitingTicks?.[i] ? VISITING : blocked[i], true);
    if (drive) {
      header.setFloat32(HEADER + n * 8 + i * 4, drive.headings[i], true);
      header.setUint8(status + n * 2 + i, drive.braking[i]);
    }
  }
  return data;
}

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
export function decodePose(data: ArrayBuffer, vehicles = false) {
  const n = (data.byteLength - HEADER) / (vehicles ? 15 : 10);
  if (n < 1 || !Number.isInteger(n)) throw new Error('Malformed pose frame');
  const header = new DataView(data);
  const positions = new Float32Array(data, HEADER, n * 2);
  const status = HEADER + (vehicles ? 12 : 8) * n;
  const blocked = new Int16Array(data, status, n);
  const headings = vehicles ? new Float32Array(data, HEADER + 8 * n, n) : undefined;
  const braking = vehicles ? new Uint8Array(data, status + 2 * n, n) : undefined;
  if (!littleEndian) {
    for (let i = 0; i < positions.length; i++) positions[i] = header.getFloat32(HEADER + 4 * i, true);
    for (let i = 0; i < n; i++) {
      blocked[i] = header.getInt16(status + 2 * i, true);
      if (headings) headings[i] = header.getFloat32(HEADER + 8 * n + 4 * i, true);
    }
  }
  return { runId: header.getUint32(0, true), tick: header.getFloat64(4, true), positions, blocked, headings, braking };
}
