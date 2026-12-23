const cellSize = 2;
const epsilon = 1e-8;

function* cells({ minX, minZ, maxX, maxZ }) {
  for (let x = Math.floor(minX / cellSize); x <= Math.floor(maxX / cellSize); x++) {
    for (let z = Math.floor(minZ / cellSize); z <= Math.floor(maxZ / cellSize); z++) yield `${x},${z}`;
  }
}

export function overlaps(a, b) {
  return a.minX < b.maxX - epsilon && a.maxX > b.minX + epsilon
    && a.minZ < b.maxZ - epsilon && a.maxZ > b.minZ + epsilon;
}

export function createOccupancy() {
  const buckets = new Map();
  return {
    nearby(bounds) {
      const nearby = new Set();
      for (const key of cells(bounds)) {
        for (const entry of buckets.get(key) ?? []) if (overlaps(bounds, entry.bounds)) nearby.add(entry);
      }
      return nearby;
    },
    add(entry) {
      for (const key of cells(entry.bounds)) {
        if (!buckets.has(key)) buckets.set(key, new Set());
        buckets.get(key).add(entry);
      }
    },
    remove(entry) {
      for (const key of cells(entry.bounds)) {
        const bucket = buckets.get(key);
        bucket.delete(entry);
        if (!bucket.size) buckets.delete(key);
      }
    },
    blocked(bounds, ignore) {
      for (const key of cells(bounds)) {
        for (const entry of buckets.get(key) ?? []) {
          if (overlaps(bounds, entry.bounds) && !ignore?.(entry)) return true;
        }
      }
      return false;
    },
  };
}
