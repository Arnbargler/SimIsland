// A separate deterministic sample for every (seed, entity, trip, purpose).
// Changing one entity's journey cannot consume another entity's random draws.
export function sample(seed: number, id: number, trip: number, key: number) {
  let value = seed ^ Math.imul(id, 0x9e3779b1) ^ Math.imul(trip, 0x85ebca77) ^ Math.imul(key, 0xc2b2ae3d);
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}
