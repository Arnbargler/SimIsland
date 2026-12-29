// One full pose per publication. The stable entity ID is the array index + 1.
// Coordinates are metres. Only the wire representation loses precision.
const HEADER = 12;
// Wire status only. A visitor still has a pose and never counts as a blocker
// in its own inspection or wait statistics.
export const VISITING = -2;

export function encodePose(runId: number, tick: number, x: Float64Array, z: Float64Array,
                           blocked: Int32Array, visitingTicks?: Uint32Array) {
  const n = x.length;
  const data = new ArrayBuffer(HEADER + 10 * n);
  const header = new DataView(data);
  header.setUint32(0, runId, true);
  header.setFloat64(4, tick, true);
  for (let i = 0; i < n; i++) {
    header.setFloat32(HEADER + i * 8, x[i], true);
    header.setFloat32(HEADER + i * 8 + 4, z[i], true);
    header.setInt16(HEADER + n * 8 + i * 2, visitingTicks?.[i] ? VISITING : blocked[i], true);
  }
  return data;
}

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
export function decodePose(data: ArrayBuffer) {
  const n = (data.byteLength - HEADER) / 10;
  if (n < 1 || !Number.isInteger(n)) throw new Error('Malformed pose frame');
  const header = new DataView(data);
  const positions = new Float32Array(data, HEADER, n * 2);
  const blocked = new Int16Array(data, HEADER + 8 * n, n);
  if (!littleEndian) {
    for (let i = 0; i < positions.length; i++) positions[i] = header.getFloat32(HEADER + 4 * i, true);
    for (let i = 0; i < n; i++) blocked[i] = header.getInt16(HEADER + 8 * n + i * 2, true);
  }
  return { runId: header.getUint32(0, true), tick: header.getFloat64(4, true), positions, blocked };
}
