import { SpatialEngine } from '../../src/spatial-engine.mjs';
import { createGalaxyStrategies } from './layout.mjs';
import { seededRandom } from './random.mjs';
import { createSpiralPreview } from './spiral-preview.mjs';

/**
 * @typedef {import('../../src/spatial-engine.mjs').SpatialEntity & {
 *   directoryClass?: string, directoryMagnitude?: string, domainId?: string}} Entity
 * @typedef {[number, number, number]} Point
 * @typedef {import('../../src/spatial-engine.mjs').Placement & {
 *   regionId?: string, clusterId?: string, orbitNormal?: Point}} Placement
 * @typedef {{id: string, radius: number, parentId?: string | null, anchor?: Point}} Envelope
 * @typedef {{id: string, anchorId: string, parentId: string | null, parentSystemId: string | null,
 *   systemIds: string[]}} Cluster
 * @typedef {{roles: Record<string, string>, orbitSpacing: number, systemGap: number, clusterGap: number,
 *   regionGap: number, armCount: number, armPitch: number, armWidth: number, armStep: number,
 *   coreRadius: number, verticalSpread: number, systemThickness?: number, maxOrbitInclination?: number,
 *   clusterAspect: number, regionAspect: number, preview?: {armWidth?: number, clusterAspect?: number}}} CompositionOptions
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
  /** @type {Map<string, Map<string, Cluster>>} */
  const regions = new Map();
  const children = new Map();
  let directoryCount = 0;
  for (const entity of entities) {
    if (entity.type !== 'directory') continue;
    if (!children.has(entity.parentId)) children.set(entity.parentId, []);
    children.get(entity.parentId).push(entity);
    directoryCount++;
  }
  for (const siblings of children.values()) siblings.sort(byId);
  const directories = [...(children.get(root.id) ?? [])];

  for (const directory of directories) {
    if (directory.id === root.id || groups.has(directory.id)) {
      throw new Error(`Invalid or duplicate Galaxy directory ID ${JSON.stringify(directory.id)}`);
    }
    const parent = groups.get(directory.parentId);
    const role = roles[directory.directoryClass] ?? 'system';
    const domainId = directory.domainId ?? parent?.domainId;
    const startsRegion = !parent || (role === 'region' && parent.role !== 'region');
    const regionId = domainId ? JSON.stringify(['domain', domainId])
      : startsRegion ? JSON.stringify(['region', directory.id]) : parent.regionId;
    const sameRegion = parent?.regionId === regionId;
    const startsCluster = role === 'cluster' && (!sameRegion || !domainId || parent.role !== 'cluster');
    const clusterId = startsCluster || !sameRegion ? JSON.stringify([startsCluster ? 'cluster' : 'default', directory.id])
      : parent.clusterId;
    // Domain IDs classify a branch. Its top-level ancestor chooses the spiral region.
    const familyId = parent?.familyId ?? regionId;
    groups.set(directory.id, { regionId, familyId, clusterId, domainId, role });
    systems.set(directory.id, [directory]);

    if (!regions.has(familyId)) regions.set(familyId, new Map());
    const clusters = regions.get(familyId);
    if (!clusters.has(clusterId)) {
      clusters.set(clusterId, {
        id: clusterId, anchorId: directory.id,
        parentId: parent?.clusterId ?? null, parentSystemId: parent ? directory.parentId : null,
        systemIds: [],
      });
    }
    clusters.get(clusterId).systemIds.push(directory.id);
    for (const child of children.get(directory.id) ?? []) directories.push(child);
  }
  if (directories.length !== directoryCount) throw new Error('Galaxy directories must descend from the repository root');

  for (const entity of entities) {
    if (entity.type === 'directory' || entity.id === root.id) continue;
    const members = systems.get(entity.parentId);
    if (!members) throw new Error(`Galaxy entity ${entity.id} has no owning system`);
    members.push(entity);
  }
  return { systems, regions, groups };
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
  return envelopes.map(({ id, radius, parentId }) => ({
    id, diameter: radius * 2, type: 'envelope', parentId: id === centerId ? null : parentId ?? centerId,
  }));
}

/** @param {Placement[]} positions @param {(position: Placement) => number} radiusOf */
function enclosingRadius(positions, radiusOf) {
  return positions.reduce((radius, placement) =>
    Math.max(radius, Math.hypot(...placement.position) + radiusOf(placement)), minimumRadius);
}

// Try both sides of the ancestor's bearing before spending clearance on a wider shell.
function* anchoredOffsets(phase, clearance, step, axis) {
  const spokes = 24;
  for (let shell = 0; ; shell++) {
    for (let spoke = 0; spoke < spokes; spoke++) {
      const direction = spoke % 2 ? 1 : -1;
      const angle = phase + direction * Math.ceil(spoke / 2) * turn / spokes;
      const x = Math.cos(angle) * axis;
      const z = Math.sin(angle) / axis;
      const radius = clearance / Math.hypot(x, z) + shell * step;
      yield [x * radius, 0, z * radius];
    }
  }
}

/** @param {string} seed @param {number} gap @param {number} aspect
 * @param {string} heightSeed @param {number} thickness */
function createPacking(seed, gap, aspect, heightSeed, thickness, bendRadius = 0) {
  const axis = Math.sqrt(aspect);
  const bend = (x) => Math.hypot(x, bendRadius) - bendRadius;
  let anchors;
  const engine = packingEngine(gap, function* ({ entity, parent, scale }) {
    const anchor = anchors.get(entity.id);
    const clearance = (parent.scale + scale) / 2 + gap;
    const step = Math.max(gap / 2, scale / 4, 0.5);
    if (anchor) {
      const bearing = anchor[0] || anchor[2] ? Math.atan2(anchor[2] * axis, anchor[0] / axis)
        : seededRandom(`${seed}:parent:${parent.id}`)() * turn;
      yield* anchoredOffsets(bearing, clearance, step, axis);
      return;
    }
    const random = seededRandom(`${seed}:${entity.id}`);
    const phase = random() * turn;
    for (let index = 0; ; index++) {
      const radius = clearance + step * (Math.sqrt(index) + (bendRadius ? random() * 0.7 : 0));
      const angle = phase + index * goldenAngle + (bendRadius ? (random() - 0.5) * 0.6 : 0);
      const x = Math.cos(angle) * radius * axis;
      const curve = bendRadius ? bend(parent.position[0] + x) - bend(parent.position[0]) : 0;
      yield [x, 0, Math.sin(angle) * radius / axis + curve];
    }
  });
  let centerId;
  /** @param {Envelope[]} envelopes @param {string} [anchorId] */
  return (envelopes, anchorId) => {
    const sorted = [...envelopes].sort(byId);
    anchors = new Map(envelopes.filter(({ anchor }) => anchor).map(({ id, anchor }) => [id, anchor]));
    if (anchorId !== undefined) centerId = anchorId;
    else if (!sorted.some(({ id, parentId }) => id === centerId && parentId == null)) {
      centerId = sorted.find(({ parentId }) => parentId == null).id;
    }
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

/** @param {string} seed @param {import('../../src/spatial-engine.mjs').SpatialOptions & {directoryDiameters?: Record<string, number>}} spatial
 * @param {CompositionOptions} config */
export function createGalaxyLayout(seed, spatial, config, { spiralPreview = false } = {}) {
  const options = { systemThickness: 0, maxOrbitInclination: 0, ...config,
    preview: { armWidth: 156, clusterAspect: 2.9, ...config.preview } };
  validate(options);
  const strategies = createGalaxyStrategies(seed);
  const systemOptions = { ...spatial, entitySpacing: options.orbitSpacing };
  const directoryDiameters = new Map(Object.entries(spatial.directoryDiameters ?? {}));
  for (const [id, diameter] of directoryDiameters) {
    if (!Number.isFinite(diameter) || diameter <= 0) throw new RangeError(`Directory tier ${id} requires a positive diameter`);
  }
  const systemLayouts = new Map();
  const clusterLayouts = new Map();
  const regionLayouts = new Map();
  const placeOnArms = createArmPacking(seed, options);
  const previewArms = spiralPreview ? createSpiralPreview(seed, options) : undefined;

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
        previewArms?.({ radius: minimumRadius }, new Map());
        return [];
      }
      const { systems, regions, groups } = groupSystems(entities, root, options.roles);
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
        const diameter = center.diameter ?? (center.type === 'directory' ? directoryDiameters.get(center.directoryMagnitude) : undefined);
        const positions = layout.update([{ ...center, diameter, parentId: null }, ...children]);
        envelopes.set(id, { id, parentId: center.parentId, positions, plane,
          radius: enclosingRadius(positions, ({ scale }) => scale / 2) });
      }

      const packedClusters = new Map();
      const packedRegions = new Map();
      const previewTracks = previewArms ? new Map() : undefined;
      for (const [familyId, clusters] of regions) {
        const offsets = previewArms ? undefined : new Map();
        for (const { id, anchorId, systemIds } of clusters.values()) {
          if (!clusterLayouts.has(id)) {
            const aspect = previewArms ? options.preview.clusterAspect
              * (0.85 + seededRandom(`${seed}:preview-aspect:${id}`)() * 0.3) : options.clusterAspect;
            const bendRadius = previewArms ? options.armPitch / turn : 0;
            clusterLayouts.set(id, createPacking(seed, options.systemGap, aspect,
              `${seed}:system-height`, options.systemThickness, bendRadius));
          }
          const cluster = clusterLayouts.get(id)(systemIds.map((systemId) => envelopes.get(systemId)), anchorId);
          packedClusters.set(id, cluster);
          if (offsets) {
            for (const { id: systemId, position } of cluster.positions) offsets.set(systemId, position);
          }
        }
        if (previewTracks) {
          previewTracks.set(familyId, Array.from(clusters.values(), ({ id, parentId }) => {
            const { positions: systems, radius } = packedClusters.get(id);
            return { id, parentId, systems, radius };
          }));
          continue;
        }
        const clusterEnvelopes = Array.from(clusters.values(), ({ id, parentId, parentSystemId }) => ({
          id, parentId, radius: packedClusters.get(id).radius, anchor: offsets.get(parentSystemId),
        }));
        if (!regionLayouts.has(familyId)) {
          regionLayouts.set(familyId, createPacking(seed, options.clusterGap, options.regionAspect,
            `${seed}:cluster-height`, options.verticalSpread * (1 - regionThicknessShare)));
        }
        packedRegions.set(familyId, regionLayouts.get(familyId)(clusterEnvelopes));
      }
      forgetRemoved(clusterLayouts, packedClusters);

      const core = envelopes.get(root.id);
      const logicalParents = new Map(entities.map(({ id, parentId }) => [id, parentId]));
      const placements = [...core.positions];
      function addCluster(clusterId, clusterCenter, heading) {
        for (const { id: systemId, position: systemOffset } of packedClusters.get(clusterId).positions) {
          const { regionId } = groups.get(systemId);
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

      if (previewArms) {
        for (const { id, position, heading } of previewArms(core, previewTracks)) addCluster(id, position, heading);
        return placements;
      }
      const regionCenters = placeOnArms(core, Array.from(packedRegions, ([id, { radius }]) => ({ id, radius })));
      for (const { id: familyId, position: regionCenter } of regionCenters) {
        if (familyId === core.id) continue;
        const [x, , z] = regionCenter;
        const heading = Math.atan2(z, x) + Math.atan(Math.hypot(x, z) / options.armPitch * turn);
        for (const { id: clusterId, position: clusterOffset } of packedRegions.get(familyId).positions) {
          addCluster(clusterId, translate(regionCenter, clusterOffset, heading), heading);
        }
      }
      return placements;
    },
  };
}
