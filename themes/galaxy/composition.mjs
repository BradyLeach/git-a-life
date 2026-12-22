import { SpatialEngine } from '../../src/spatial-engine.mjs';
import { createGalaxyStrategies } from './layout.mjs';
import { seededRandom } from './random.mjs';

/**
 * @typedef {import('../../src/spatial-engine.mjs').SpatialEntity & {
 *   path?: string, depth?: number, directoryClass?: string, domainId?: string}} Entity
 * @typedef {[number, number, number]} Point
 * @typedef {import('../../src/spatial-engine.mjs').Placement & {
 *   regionId?: string, clusterId?: string, orbitNormal?: Point}} Placement
 * @typedef {{id: string, radius: number}} Envelope
 * @typedef {{roles: Record<string, string>, orbitSpacing: number, systemGap: number, clusterGap: number,
 *   regionGap: number, armCount: number, armPitch: number, armWidth: number, armStep: number,
 *   coreRadius: number, verticalSpread: number, systemThickness?: number, maxOrbitInclination?: number,
 *   clusterAspect: number, regionAspect: number}} CompositionOptions
 */

const turn = 2 * Math.PI;
const goldenAngle = Math.PI * (3 - Math.sqrt(5));
const minimumRadius = 0.01;
const regionThicknessShare = 2 / 3;

/** @param {{id: string}} left @param {{id: string}} right */
function byId(left, right) {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/** @param {Point} origin @param {Point} offset @param {number} [angle] @returns {Point} */
function translate(origin, offset, angle = 0) {
  const sine = Math.sin(angle);
  const cosine = Math.cos(angle);
  const [x, y, z] = offset;
  return [origin[0] + x * cosine - z * sine, origin[1] + y, origin[2] + x * sine + z * cosine];
}

/** @param {CompositionOptions} options */
function validate(options) {
  if (!options.roles || Array.isArray(options.roles) || typeof options.roles !== 'object'
    || Object.values(options.roles).some((role) => !['region', 'cluster', 'system'].includes(role))) {
    throw new Error('Galaxy roles must map directory classes to region, cluster, or system');
  }
  if (!Number.isSafeInteger(options.armCount) || options.armCount < 1) {
    throw new RangeError('Galaxy armCount must be a positive integer');
  }
  for (const name of ['orbitSpacing', 'armPitch', 'armStep', 'clusterAspect', 'regionAspect']) {
    if (!Number.isFinite(options[name]) || options[name] <= 0) {
      throw new RangeError(`Galaxy ${name} must be positive`);
    }
  }
  for (const name of ['systemGap', 'clusterGap', 'regionGap', 'armWidth', 'coreRadius', 'verticalSpread']) {
    if (!Number.isFinite(options[name]) || options[name] < 0) {
      throw new RangeError(`Galaxy ${name} must be nonnegative`);
    }
  }
  if (!Number.isFinite(options.systemThickness) || options.systemThickness < 0) {
    throw new RangeError('Galaxy systemThickness must be nonnegative');
  }
  if (!Number.isFinite(options.maxOrbitInclination) || options.maxOrbitInclination < 0 || options.maxOrbitInclination > 90) {
    throw new RangeError('Galaxy maxOrbitInclination must be between 0 and 90 degrees');
  }
}

/** @param {Placement} placement @param {string} seed @param {number} thickness */
function lift(placement, seed, thickness) {
  if (!thickness) return placement;
  const [x, y, z] = placement.position;
  const offset = (seededRandom(`${seed}:${placement.id}`)() - 0.5) * thickness;
  /** @type {Point} */
  const position = [x, y + offset, z];
  return { ...placement, position };
}

/** @param {string} seed @param {string} id @param {number} maximumDegrees */
function orbitalPlane(seed, id, maximumDegrees) {
  if (!maximumDegrees) return undefined;
  const random = seededRandom(`${seed}:orbit-plane:${id}`);
  const azimuth = random() * turn;
  const inclination = Math.sqrt(random()) * maximumDegrees * Math.PI / 180;
  const slopeX = Math.cos(azimuth);
  const slopeZ = Math.sin(azimuth);
  const sine = Math.sin(inclination);
  const cosine = Math.cos(inclination);
  /** @type {Point} */
  const normal = [slopeX * sine, cosine, slopeZ * sine];
  return {
    normal,
    /** @param {Point} point @returns {Point} */
    tilt([x, y, z]) {
      // Rotate the vertical axis and the horizontal slope direction as an orthonormal pair.
      const alongSlope = x * slopeX + z * slopeZ;
      const horizontalChange = alongSlope * (cosine - 1) + y * sine;
      return [x + slopeX * horizontalChange, y * cosine - alongSlope * sine, z + slopeZ * horizontalChange];
    },
  };
}

/** @param {Map<string, unknown>} pool @param {Map<string, unknown>} active */
function forgetRemoved(pool, active) {
  for (const id of pool.keys()) if (!active.has(id)) pool.delete(id);
}

/** @param {Entity[]} entities @param {Entity} root @param {Record<string, string>} roles */
function groupSystems(entities, root, roles) {
  const systems = new Map([[root.id, [root]]]);
  const groups = new Map();
  const regions = new Map();
  const directories = entities.filter(({ type }) => type === 'directory')
    .sort((a, b) => directoryDepth(a) - directoryDepth(b) || byId(a, b));

  for (const directory of directories) {
    const parent = groups.get(directory.parentId);
    const role = roles[directory.directoryClass] ?? 'system';
    const domainId = directory.domainId ?? parent?.domainId;
    const startsRegion = !parent || (role === 'region' && parent.role !== 'region');
    const regionId = domainId ? JSON.stringify(['domain', domainId])
      : startsRegion ? JSON.stringify(['region', directory.id]) : parent.regionId;
    const sameRegion = parent?.regionId === regionId;
    const startsCluster = role === 'cluster' && (!sameRegion || !domainId || parent.role !== 'cluster');
    const clusterId = startsCluster ? JSON.stringify(['cluster', directory.id])
      : sameRegion ? parent.clusterId : JSON.stringify(['default', regionId]);
    groups.set(directory.id, { regionId, clusterId, domainId, role });
    systems.set(directory.id, [directory]);

    if (!regions.has(regionId)) regions.set(regionId, new Map());
    const clusters = regions.get(regionId);
    if (!clusters.has(clusterId)) clusters.set(clusterId, []);
    clusters.get(clusterId).push(directory.id);
  }

  for (const entity of entities) {
    if (entity.type === 'directory' || entity.id === root.id) continue;
    const members = systems.get(entity.parentId);
    if (!members) throw new Error(`Galaxy entity ${entity.id} has no owning system`);
    members.push(entity);
  }
  return { systems, regions };
}

/** @param {Entity} entity */
function directoryDepth(entity) {
  return entity.depth ?? entity.path?.split('/').length ?? 1;
}

/** @param {number} gap @param {import('../../src/spatial-engine.mjs').PlacementStrategy} offsets */
function packingEngine(gap, offsets) {
  return new SpatialEngine({
    minimumSeparation: gap,
    minimumEntitySize: minimumRadius,
    maximumEntitySize: Number.MAX_VALUE,
    placement: { envelope: 'compose' },
  }, { compose: offsets });
}

/** @param {Envelope[]} envelopes @param {string} centerId */
function packingInput(envelopes, centerId) {
  return envelopes.map(({ id, radius }) => ({
    id, diameter: radius * 2, type: 'envelope', parentId: id === centerId ? null : centerId,
  }));
}

/** @param {Placement[]} positions @param {(position: Placement) => number} radiusOf */
function enclosingRadius(positions, radiusOf) {
  return positions.reduce((radius, placement) =>
    Math.max(radius, Math.hypot(...placement.position) + radiusOf(placement)), minimumRadius);
}

/** @param {string} seed @param {number} gap @param {number} aspect
 * @param {string} heightSeed @param {number} thickness */
function createPacking(seed, gap, aspect, heightSeed, thickness) {
  const axis = Math.sqrt(aspect);
  const engine = packingEngine(gap, function* ({ entity, parent, scale }) {
    const phase = seededRandom(`${seed}:${entity.id}`)() * turn;
    const clearance = (parent.scale + scale) / 2 + gap;
    const step = Math.max(gap / 2, scale / 4, 0.5);
    for (let index = 0; ; index++) {
      const radius = clearance + step * Math.sqrt(index);
      const angle = phase + index * goldenAngle;
      yield [Math.cos(angle) * radius * axis, 0, Math.sin(angle) * radius / axis];
    }
  });
  let centerId;
  /** @param {Envelope[]} envelopes */
  return (envelopes) => {
    const sorted = [...envelopes].sort(byId);
    if (!sorted.some(({ id }) => id === centerId)) centerId = sorted[0].id;
    const positions = engine.update(packingInput(sorted, centerId));
    // Reserve the overhead footprint before adding height. Lifting cannot reduce a reserved gap.
    return {
      positions: positions.map((position) => lift(position, heightSeed, thickness)),
      radius: enclosingRadius(positions, ({ scale }) => scale / 2),
    };
  };
}

/** @param {string} seed @param {CompositionOptions} options */
function createArmPacking(seed, options) {
  const { armCount, armPitch, armWidth, armStep, coreRadius, regionGap, verticalSpread } = options;
  const phase = seededRandom(`${seed}:arms`)() * turn;
  const assignments = new Map();
  const engine = packingEngine(regionGap, function* ({ entity, parent, scale }) {
    const { arm, slot } = assignments.get(entity.id);
    const random = seededRandom(`${seed}:arm:${entity.id}`);
    const lateral = (random() - 0.5) * armWidth;
    const minimum = Math.max(coreRadius, (parent.scale + scale) / 2 + regionGap) + armWidth / 2;
    for (let index = 0; ; index++) {
      const radius = minimum + (slot + index) * armStep;
      const angle = phase + arm / armCount * turn + radius / armPitch * turn;
      yield [Math.cos(angle) * (radius + lateral), 0, Math.sin(angle) * (radius + lateral)];
    }
  });

  /** @param {Envelope} core @param {Envelope[]} regions */
  return (core, regions) => {
    const active = new Map(regions.map((region) => [region.id, region]));
    forgetRemoved(assignments, active);
    const counts = new Map(Array.from({ length: armCount }, (_, arm) => [arm, { count: 0, nextSlot: 0 }]));
    for (const { arm, slot } of assignments.values()) {
      const entry = counts.get(arm);
      entry.count++;
      entry.nextSlot = Math.max(entry.nextSlot, slot + 1);
    }
    const sorted = [...regions].sort(byId);
    for (const { id } of sorted) {
      if (assignments.has(id)) continue;
      let arm = 0;
      for (const [candidate, { count }] of counts) {
        if (count < counts.get(arm).count) arm = candidate;
      }
      const entry = counts.get(arm);
      assignments.set(id, { arm, slot: entry.nextSlot++ });
      entry.count++;
    }
    return engine.update(packingInput([core, ...sorted], core.id)).map((position) =>
      position.id === core.id ? position : lift(position, `${seed}:region-height`, verticalSpread * regionThicknessShare));
  };
}

/** @param {string} seed @param {import('../../src/spatial-engine.mjs').SpatialOptions} spatial
 * @param {CompositionOptions} config */
export function createGalaxyLayout(seed, spatial, config) {
  const options = { systemThickness: 0, maxOrbitInclination: 0, ...config };
  validate(options);
  const strategies = createGalaxyStrategies(seed);
  const systemOptions = { ...spatial, entitySpacing: options.orbitSpacing };
  const systemLayouts = new Map();
  const clusterLayouts = new Map();
  const regionLayouts = new Map();
  const placeOnArms = createArmPacking(seed, options);

  return {
    /** @param {Entity[]} entities @returns {Placement[]} */
    update(entities) {
      const root = entities.find(({ parentId }) => parentId === null);
      if (!root) {
        if (entities.length) throw new Error('Galaxy placement requires a repository root');
        systemLayouts.clear();
        clusterLayouts.clear();
        regionLayouts.clear();
        placeOnArms({ id: 'core', radius: minimumRadius }, []);
        return [];
      }
      const { systems, regions } = groupSystems(entities, root, options.roles);
      forgetRemoved(systemLayouts, systems);
      forgetRemoved(regionLayouts, regions);
      const envelopes = new Map();
      for (const [id, [center, ...children]] of systems) {
        if (!systemLayouts.has(id)) {
          systemLayouts.set(id, {
            layout: new SpatialEngine(systemOptions, strategies),
            plane: center.type === 'directory' ? orbitalPlane(seed, id, options.maxOrbitInclination) : undefined,
          });
        }
        const { layout, plane } = systemLayouts.get(id);
        const positions = layout.update([{ ...center, parentId: null }, ...children]);
        envelopes.set(id, { id, positions, plane, radius: enclosingRadius(positions, ({ scale }) => scale / 2) });
      }

      const packedClusters = new Map();
      const packedRegions = new Map();
      for (const [regionId, clusters] of regions) {
        const clusterEnvelopes = [];
        for (const [clusterId, systemIds] of clusters) {
          if (!clusterLayouts.has(clusterId)) {
            clusterLayouts.set(clusterId, createPacking(seed, options.systemGap, options.clusterAspect,
              `${seed}:system-height`, options.systemThickness));
          }
          const cluster = clusterLayouts.get(clusterId)(systemIds.map((id) => envelopes.get(id)));
          packedClusters.set(clusterId, cluster);
          clusterEnvelopes.push({ id: clusterId, radius: cluster.radius });
        }
        if (!regionLayouts.has(regionId)) {
          regionLayouts.set(regionId, createPacking(seed, options.clusterGap, options.regionAspect,
            `${seed}:cluster-height`, options.verticalSpread * (1 - regionThicknessShare)));
        }
        packedRegions.set(regionId, regionLayouts.get(regionId)(clusterEnvelopes));
      }
      forgetRemoved(clusterLayouts, packedClusters);

      const core = envelopes.get(root.id);
      const regionCenters = placeOnArms(core, Array.from(packedRegions, ([id, { radius }]) => ({ id, radius })));
      const logicalParents = new Map(entities.map(({ id, parentId }) => [id, parentId]));
      const placements = [...core.positions];
      for (const { id: regionId, position: regionCenter } of regionCenters) {
        if (regionId === core.id) continue;
        const [x, , z] = regionCenter;
        const heading = Math.atan2(z, x) + Math.atan(Math.hypot(x, z) / options.armPitch * turn);
        for (const { id: clusterId, position: clusterOffset } of packedRegions.get(regionId).positions) {
          const clusterCenter = translate(regionCenter, clusterOffset, heading);
          for (const { id: systemId, position: systemOffset } of packedClusters.get(clusterId).positions) {
            const systemCenter = translate(clusterCenter, systemOffset, heading);
            const { plane, positions } = envelopes.get(systemId);
            const orbitNormal = plane && translate([0, 0, 0], plane.normal, heading);
            for (const placement of positions) {
              const local = plane ? plane.tilt(placement.position) : placement.position;
              placements.push({ ...placement, parentId: logicalParents.get(placement.id),
                position: translate(systemCenter, local, heading), regionId, clusterId,
                ...(orbitNormal && placement.id === systemId ? { orbitNormal } : {}),
              });
            }
          }
        }
      }
      return placements;
    },
  };
}
