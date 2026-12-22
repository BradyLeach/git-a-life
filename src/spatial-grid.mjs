/** @typedef {[number, number, number]} Point */
/** @typedef {{min: Point, max: Point}} Bounds */

/**
 * Visit successive cube shells around a parent, clipped to the available space.
 * @param {Point} parent
 * @param {number} spacing
 * @param {number} radius
 * @param {Bounds | undefined} bounds
 * @returns {Generator<Point>}
 */
export function* gridOffsets(parent, spacing, radius, bounds) {
  const limit = Number.MAX_SAFE_INTEGER;
  // Round outwards so the exact bounds check can consider cells at a fractional edge.
  const min = bounds?.min.map((value, axis) => Math.max(-limit, Math.floor((value + radius - parent[axis]) / spacing)));
  const max = bounds?.max.map((value, axis) => Math.min(limit, Math.ceil((value - radius - parent[axis]) / spacing)));
  if (min?.some((value, axis) => value > max[axis])) return;

  const firstShell = min ? Math.max(1, ...min, ...max.map((value) => -value)) : 1;
  const lastShell = min ? Math.max(...min.map(Math.abs), ...max.map(Math.abs)) : Infinity;

  for (let shell = firstShell; shell <= lastShell; shell++) {
    const from = min?.map((value) => Math.max(-shell, value)) ?? [-shell, -shell, -shell];
    const to = max?.map((value) => Math.min(shell, value)) ?? [shell, shell, shell];
    for (let x = from[0]; x <= to[0]; x++) {
      for (let y = from[1]; y <= to[1]; y++) {
        if (Math.abs(x) === shell || Math.abs(y) === shell) {
          for (let z = from[2]; z <= to[2]; z++) yield [x * spacing, y * spacing, z * spacing];
        } else {
          if (from[2] === -shell) yield [x * spacing, y * spacing, -shell * spacing];
          if (to[2] === shell) yield [x * spacing, y * spacing, shell * spacing];
        }
      }
    }
  }
}

export class SpatialIndex {
  /** @type {Map<number, Map<number, Map<number, {position: Point, radius: number}[]>>>} */
  #cells = new Map();
  #size;
  #minimumSeparation;
  #avoidCollisions;

  /** @param {number} maximumScale @param {number} minimumSeparation @param {boolean} avoidCollisions */
  constructor(maximumScale, minimumSeparation, avoidCollisions) {
    this.#size = minimumSeparation + (avoidCollisions ? maximumScale : 0);
    this.#minimumSeparation = minimumSeparation;
    this.#avoidCollisions = avoidCollisions;
  }

  /** @param {Point} position @param {number} scale */
  add(position, scale) {
    if (!this.#size) return;
    const [x, y, z] = this.#cell(position);
    let columns = this.#cells.get(x);
    if (!columns) {
      columns = new Map();
      this.#cells.set(x, columns);
    }
    let rows = columns.get(y);
    if (!rows) {
      rows = new Map();
      columns.set(y, rows);
    }
    let cell = rows.get(z);
    if (!cell) {
      cell = [];
      rows.set(z, cell);
    }
    cell.push({ position, radius: this.#avoidCollisions ? scale / 2 : 0 });
  }

  /** @param {Point} position @param {number} scale */
  overlaps(position, scale) {
    if (!this.#size) return false;
    const [x, y, z] = this.#cell(position);
    const clearance = this.#minimumSeparation + (this.#avoidCollisions ? scale / 2 : 0);

    // Cell width covers the greatest possible separation, so one cell of padding is enough.
    for (let dx = -1; dx <= 1; dx++) {
      const columns = this.#cells.get(x + dx);
      if (!columns) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const rows = columns.get(y + dy);
        if (!rows) continue;
        for (let dz = -1; dz <= 1; dz++) {
          const cell = rows.get(z + dz);
          if (!cell) continue;
          for (const { position: other, radius } of cell) {
            const minimum = (clearance + radius) * (1 - 4 * Number.EPSILON);
            const deltaX = position[0] - other[0];
            const deltaY = position[1] - other[1];
            const deltaZ = position[2] - other[2];
            if (Math.abs(deltaX) < minimum && Math.abs(deltaY) < minimum && Math.abs(deltaZ) < minimum
              && Math.hypot(deltaX, deltaY, deltaZ) < minimum) return true;
          }
        }
      }
    }
    return false;
  }

  /** @param {Point} position */
  #cell(position) {
    return position.map((value) => Math.floor(value / this.#size));
  }
}
