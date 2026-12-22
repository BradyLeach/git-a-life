import { gridOffsets, SpatialIndex } from './spatial-grid.mjs';

/**
 * @typedef {import('./spatial-grid.mjs').Point} Point
 * @typedef {import('./spatial-grid.mjs').Bounds} Bounds
 * @typedef {{id: string, type: string, parentId: string | null, diameter?: number}} SpatialEntity
 * @typedef {{id: string, parentId: string | null, position: Point, scale: number}} Placement
 * @typedef {SpatialEntity & {children: LayoutNode[], scale: number}} LayoutNode
 * @typedef {{entity: SpatialEntity, parent: Placement, spacing: number,
 *   scale: number, bounds?: Bounds}} PlacementContext
 * @typedef {(context: PlacementContext) => Iterable<Point>} PlacementStrategy
 * @typedef {{directorySpacing?: number, entitySpacing?: number, minimumSeparation?: number,
 *   minimumEntitySize?: number, maximumEntitySize?: number, scales?: Record<string, number>,
 *   growthPerChild?: Record<string, number>, bounds?: Bounds, origin?: Point,
 *   placement?: Record<string, string>, avoidCollisions?: boolean,
 *   maxPlacementAttempts?: number}} SpatialOptions
 */

const defaultScales = { repository: 1.4, directory: 0.8, file: 0.4, contributor: 0.6 };

/** @param {Point} point @param {string} name @returns {Point} */
function copyPoint(point, name) {
  if (!Array.isArray(point) || point.length !== 3 || ![...point].every(Number.isFinite)) {
    throw new TypeError(`${name} must contain three finite coordinates`);
  }
  return [...point];
}

/** @param {number} value @param {string} name @param {boolean} [allowZero] */
function validateNumber(value, name, allowZero = false) {
  if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw new RangeError(`${name} must be a finite ${allowZero ? 'nonnegative' : 'positive'} number`);
  }
}

/** @param {SpatialOptions} options */
function spatialOptions(options) {
  const {
    directorySpacing = 4, entitySpacing = 1, minimumSeparation = 0.2,
    minimumEntitySize = 0.2, maximumEntitySize = 5, avoidCollisions = true,
    maxPlacementAttempts = 100_000,
  } = options;

  validateNumber(directorySpacing, 'directorySpacing');
  validateNumber(entitySpacing, 'entitySpacing');
  validateNumber(minimumSeparation, 'minimumSeparation', true);
  validateNumber(minimumEntitySize, 'minimumEntitySize');
  validateNumber(maximumEntitySize, 'maximumEntitySize');
  if (minimumEntitySize > maximumEntitySize) throw new RangeError('Entity size limits are reversed');
  if (typeof avoidCollisions !== 'boolean') throw new TypeError('avoidCollisions must be a boolean');
  if (!Number.isSafeInteger(maxPlacementAttempts) || maxPlacementAttempts < 1) {
    throw new RangeError('maxPlacementAttempts must be a positive integer');
  }

  const scales = new Map(Object.entries({ ...defaultScales, ...options.scales }));
  for (const [type, scale] of scales) validateNumber(scale, `scales.${type}`);
  const growth = new Map(Object.entries(options.growthPerChild ?? {}));
  for (const [type, amount] of growth) validateNumber(amount, `growthPerChild.${type}`, true);

  const bounds = options.bounds && {
    min: copyPoint(options.bounds.min, 'bounds.min'), max: copyPoint(options.bounds.max, 'bounds.max'),
  };
  if (bounds?.min.some((value, axis) => value >= bounds.max[axis])) {
    throw new RangeError('Each lower bound must be below its upper bound');
  }
  /** @type {Point} */
  const origin = options.origin === undefined ? [0, 0, 0] : copyPoint(options.origin, 'origin');
  if (bounds && options.origin === undefined) {
    for (let axis = 0; axis < 3; axis++) origin[axis] = bounds.min[axis] / 2 + bounds.max[axis] / 2;
  }

  return {
    directorySpacing, entitySpacing, minimumSeparation, minimumEntitySize, maximumEntitySize,
    avoidCollisions, maxPlacementAttempts, scales, growth, bounds, origin,
    placement: new Map(Object.entries(options.placement ?? {})),
  };
}

/** @param {Iterable<SpatialEntity>} entities */
function orderEntities(entities) {
  /** @type {Map<string, LayoutNode>} */
  const nodes = new Map();
  /** @type {LayoutNode[]} */
  const ordered = [];
  for (const { id, parentId, type, diameter } of entities) {
    if (!id || nodes.has(id)) throw new Error(`Invalid or duplicate spatial entity ID ${JSON.stringify(id)}`);
    const node = { id, parentId, type, diameter, children: [], scale: 0 };
    nodes.set(id, node);
    if (parentId === null) ordered.push(node);
  }
  if (!nodes.size) return ordered;
  if (ordered.length !== 1) throw new Error('Spatial entities must have one root');

  for (const node of nodes.values()) {
    if (node.parentId === null) continue;
    const parent = nodes.get(node.parentId);
    if (!parent) throw new Error(`Missing spatial parent ${JSON.stringify(node.parentId)} for ${JSON.stringify(node.id)}`);
    parent.children.push(node);
  }

  for (let index = 0; index < ordered.length; index++) {
    const { children } = ordered[index];
    children.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const child of children) ordered.push(child);
  }
  if (ordered.length !== nodes.size) throw new Error('Spatial entities contain a parent cycle');
  return ordered;
}

export class SpatialEngine {
  #options;
  #strategies;
  /** @type {Map<string, Placement>} */
  #previous = new Map();

  /** @param {SpatialOptions} [options] @param {Record<string, PlacementStrategy>} [strategies] */
  constructor(options = {}, strategies = {}) {
    this.#options = spatialOptions(options);
    this.#strategies = new Map(Object.entries(strategies));
    for (const [type, name] of this.#options.placement) {
      if (name !== 'grid' && typeof this.#strategies.get(name) !== 'function') {
        throw new Error(`Unknown placement strategy ${JSON.stringify(name)} for ${type}`);
      }
    }
  }

  /**
   * Update the layout from a complete set of active entities.
   * @param {Iterable<SpatialEntity>} entities
   * @returns {Placement[]}
   */
  update(entities) {
    const ordered = orderEntities(entities);
    const { scales, growth, minimumEntitySize, maximumEntitySize, minimumSeparation,
      avoidCollisions, bounds, origin } = this.#options;
    let maximumScale = 0;
    let changed = ordered.length !== this.#previous.size;
    let reuseWithoutCollisionChecks = true;
    for (const node of ordered) {
      if (node.diameter !== undefined) validateNumber(node.diameter, 'Entity diameter');
      const scale = (node.diameter ?? scales.get(node.type) ?? 1) + node.children.length * (growth.get(node.type) ?? 0);
      node.scale = Math.min(maximumEntitySize, Math.max(minimumEntitySize, scale));
      maximumScale = Math.max(maximumScale, node.scale);
      const previous = this.#previous.get(node.id);
      if (previous?.parentId !== node.parentId || previous?.scale !== node.scale) changed = true;
      if ((node.parentId === null && previous?.parentId !== null) || (previous && node.scale > previous.scale)) {
        reuseWithoutCollisionChecks = false;
      }
    }

    const copyPlacements = () => ordered.map(({ id }) => {
      const value = this.#previous.get(id);
      return { ...value, position: [...value.position] };
    });
    if (!changed) return copyPlacements();

    const index = new SpatialIndex(maximumScale, minimumSeparation, avoidCollisions);
    /** @type {Map<string, Placement>} */
    const placed = new Map();
    /** @param {Point} position @param {number} scale */
    const fits = (position, scale) => {
      if (!position.every(Number.isFinite)) return false;
      const radius = scale / 2;
      if (bounds && position.some((value, axis) => {
        const min = bounds.min[axis];
        const max = bounds.max[axis];
        const magnitude = Math.max(Math.abs(value), radius);
        const lowerTolerance = 4 * Number.EPSILON * Math.max(magnitude, Math.abs(min));
        const upperTolerance = 4 * Number.EPSILON * Math.max(magnitude, Math.abs(max));
        return min - value + radius > lowerTolerance || value - max + radius > upperTolerance;
      })) return false;
      return !index.overlaps(position, scale);
    };
    /** @param {LayoutNode} node @param {Point} position */
    const place = ({ id, parentId, scale }, position) => {
      placed.set(id, { id, parentId, position, scale });
      index.add(position, scale);
    };

    // Reserve existing positions before newly arrived entities can take them.
    for (const node of ordered) {
      if (node.parentId === null) {
        if (!fits(origin, node.scale)) throw new Error(`Spatial origin cannot fit root ${JSON.stringify(node.id)}`);
        place(node, origin);
        continue;
      }
      const previous = this.#previous.get(node.id);
      const parent = placed.get(node.parentId);
      const previousParent = this.#previous.get(node.parentId);
      // With the same root and no growth, a subset of the previous valid positions still fits.
      if (previous?.parentId === node.parentId && parent && parent.position === previousParent?.position
        && (reuseWithoutCollisionChecks || fits(previous.position, node.scale))) place(node, previous.position);
    }

    /** @type {Map<string, Iterator<Point>>} */
    const gridCursors = new Map();
    for (const node of ordered) {
      if (placed.has(node.id)) continue;
      const parent = placed.get(node.parentId);
      const previous = this.#previous.get(node.id);
      const previousParent = this.#previous.get(node.parentId);

      if (previous?.parentId === node.parentId && previousParent && parent.position !== previousParent.position) {
        // First try translating a child by the same amount as its parent.
        /** @type {Point} */
        const translated = [
          parent.position[0] + (previous.position[0] - previousParent.position[0]),
          parent.position[1] + (previous.position[1] - previousParent.position[1]),
          parent.position[2] + (previous.position[2] - previousParent.position[2]),
        ];
        if (fits(translated, node.scale)) {
          place(node, translated);
          continue;
        }
      }

      place(node, this.#findPosition(node, parent, gridCursors, fits));
    }

    this.#previous = placed;
    return copyPlacements();
  }

  /**
   * @param {LayoutNode} node
   * @param {Placement} parent
   * @param {Map<string, Iterator<Point>>} gridCursors
   * @param {(position: Point, scale: number) => boolean} fits
   * @returns {Point}
   */
  #findPosition({ id, parentId, type, scale }, parent, gridCursors, fits) {
    const { directorySpacing, entitySpacing, placement, bounds, maxPlacementAttempts } = this.#options;
    const spacing = type === 'directory' ? directorySpacing : entitySpacing;
    const name = placement.get(type) ?? 'grid';
    /** @type {Iterator<Point>} */
    let candidates;
    if (name === 'grid') {
      // Identically sized siblings can share a cursor because rejected slots stay occupied in this update.
      const key = JSON.stringify([parentId, spacing, scale]);
      candidates = gridCursors.get(key);
      if (!candidates) {
        candidates = gridOffsets(parent.position, spacing, scale / 2, bounds);
        gridCursors.set(key, candidates);
      }
    } else {
      candidates = this.#strategies.get(name)({
        entity: { id, parentId, type }, parent: { ...parent, position: [...parent.position] },
        spacing, scale, bounds: bounds && { min: [...bounds.min], max: [...bounds.max] },
      })[Symbol.iterator]();
    }

    try {
      for (let attempt = 0; attempt < maxPlacementAttempts; attempt++) {
        const { value, done } = candidates.next();
        if (done) break;
        const offset = name === 'grid' ? value : copyPoint(value, `Placement offset from ${name}`);
        /** @type {Point} */
        const position = [parent.position[0] + offset[0], parent.position[1] + offset[1], parent.position[2] + offset[2]];
        if (fits(position, scale)) return position;
      }
    } finally {
      if (name !== 'grid') candidates.return?.();
    }
    throw new Error(`No spatial position fits ${JSON.stringify(id)} using ${JSON.stringify(name)}`);
  }
}
