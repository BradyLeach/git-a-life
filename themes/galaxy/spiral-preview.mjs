import { SpatialIndex } from '../../src/spatial-grid.mjs';
import { seededRandom } from './random.mjs';

const turn = 2 * Math.PI;
const lanes = [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1];

function* inBranchOrder(clusters) {
  const children = new Map();
  for (const cluster of clusters) {
    if (!children.has(cluster.parentId)) children.set(cluster.parentId, []);
    children.get(cluster.parentId).push(cluster);
  }
  const pending = [...children.get(null)].reverse();
  while (pending.length) {
    const cluster = pending.pop();
    yield cluster;
    const descendants = children.get(cluster.id) ?? [];
    for (let index = descendants.length - 1; index >= 0; index--) pending.push(descendants[index]);
  }
}

function emptyBounds() {
  return { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
}

function include(bounds, x, z, scale) {
  const radius = scale / 2;
  bounds.minX = Math.min(bounds.minX, x - radius);
  bounds.maxX = Math.max(bounds.maxX, x + radius);
  bounds.minZ = Math.min(bounds.minZ, z - radius);
  bounds.maxZ = Math.max(bounds.maxZ, z + radius);
}

function intersects(occupied, candidate, x, z, gap) {
  return occupied.minX <= x + candidate.maxX + gap && occupied.maxX >= x + candidate.minX - gap
    && occupied.minZ <= z + candidate.maxZ + gap && occupied.maxZ >= z + candidate.minZ - gap;
}

function rotateSystems(systems, heading, bounds) {
  const sine = Math.sin(heading);
  const cosine = Math.cos(heading);
  return systems.map(({ position: [x, , z], scale }) => {
    const disk = { x: x * cosine - z * sine, z: x * sine + z * cosine, scale };
    include(bounds, disk.x, disk.z, scale);
    return disk;
  });
}

function matchesFootprints(regions, previous) {
  if (regions.size !== previous.size) return false;
  for (const [id, clusters] of regions) {
    const old = previous.get(id);
    if (clusters.length !== old?.length) return false;
    for (const [index, cluster] of clusters.entries()) {
      const { id, radius, parentId, systems } = old[index];
      if (cluster.id !== id || cluster.radius !== radius || cluster.parentId !== parentId
          || cluster.systems.length !== systems.length) return false;
      if (!cluster.systems.every(({ position, scale }, i) =>
        position[0] === systems[i].position[0] && position[2] === systems[i].position[2] && scale === systems[i].scale)) {
        return false;
      }
    }
  }
  return true;
}

/** Lay contiguous directory subtrees across the width of a spiral arm. */
export function createSpiralPreview(seed, options) {
  const { armCount, armPitch, armWidth, armStep, coreRadius, regionGap, clusterGap, verticalSpread } = options;
  const { armWidth: previewWidth, clusterAspect } = options.preview;
  if (!Number.isFinite(previewWidth) || previewWidth < 0 || !Number.isFinite(clusterAspect) || clusterAspect <= 0) {
    throw new RangeError('Spiral preview requires a nonnegative arm width and a positive cluster aspect');
  }
  const phase = seededRandom(seed + ':arms')() * turn;
  const twist = turn / armPitch;
  const assignments = new Map();
  let previousLayout;

  return (core, regions) => {
    if (core.radius === previousLayout?.coreRadius && matchesFootprints(regions, previousLayout.regions)) {
      return previousLayout.placements;
    }
    for (const id of assignments.keys()) {
      if (!regions.has(id)) assignments.delete(id);
    }
    const arms = Array.from({ length: armCount }, (_, index) => ({
      index, count: 0, nextSlot: 0, clusters: [], cursor: 0, radius: coreRadius,
    }));
    for (const { arm, slot } of assignments.values()) {
      arms[arm].count++;
      arms[arm].nextSlot = Math.max(arms[arm].nextSlot, slot + 1);
    }
    for (const family of [...regions.keys()].sort()) {
      if (assignments.has(family)) continue;
      const next = arms.reduce((best, arm) => arm.count < best.count ? arm : best);
      assignments.set(family, { arm: next.index, slot: next.nextSlot++ });
      next.count++;
    }

    let maxDiameter = core.radius * 2;
    for (const [family, { arm, slot }] of [...assignments].sort((a, b) => a[1].slot - b[1].slot)) {
      const lateral = (seededRandom(seed + ':arm:' + family)() - 0.5) * armWidth;
      const height = (seededRandom(seed + ':region-height:' + family)() - 0.5) * verticalSpread * (2 / 3);
      for (const cluster of inBranchOrder(regions.get(family))) {
        arms[arm].clusters.push({ ...cluster, family, lateral, height });
        for (const { scale } of cluster.systems) maxDiameter = Math.max(maxDiameter, scale);
      }
    }

    const occupied = new Map();
    const coreBounds = emptyBounds();
    include(coreBounds, 0, 0, core.radius * 2);
    const lateralByCluster = new Map();
    const placements = [];
    for (;;) {
      const arm = arms.reduce((best, arm) => arm.cursor < arm.clusters.length
        && (!best || arm.radius < best.radius) ? arm : best, undefined);
      if (!arm) {
        previousLayout = { coreRadius: core.radius, regions, placements };
        return placements;
      }

      const current = arm.clusters[arm.cursor++];
      const previous = arm.clusters[arm.cursor - 2];
      const adjacent = previous?.family === current.family;
      const separation = previous ? (adjacent ? 3 + Math.min(8, (previous.radius + current.radius) / 12)
        : regionGap + (previous.radius + current.radius) / 4) : 0;
      let radius = arm.radius + separation / Math.hypot(1, (arm.radius + separation) * twist);
      const angleOffset = phase + arm.index * turn / armCount;
      const random = seededRandom(seed + ':preview-width:' + current.id);
      const parentLateral = lateralByCluster.get(current.parentId) ?? 0;
      const preferred = parentLateral * 0.3 + (random() * 2 - 1) * 0.7;
      const candidates = previewWidth ? [
        preferred, ...lanes.map((offset) => Math.max(-1, Math.min(1, offset + (random() - 0.5) * 0.2))),
      ].sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred)) : [0];
      let family = occupied.get(current.family);
      if (!family) {
        family = { inner: new SpatialIndex(maxDiameter, clusterGap, true),
          outer: new SpatialIndex(maxDiameter, regionGap, true), bounds: emptyBounds() };
        occupied.set(current.family, family);
      }
      const neighbors = [...occupied.values()].filter((item) => item !== family);

      for (let attempt = 0; ; attempt++) {
        if (!Number.isFinite(radius) || attempt === 100_000) {
          throw new Error('Spiral preview cannot fit cluster ' + current.id);
        }
        const angle = angleOffset + radius * twist;
        const distance = radius + current.lateral;
        const heading = angle + Math.atan(radius * twist);
        const centerX = Math.cos(angle) * distance;
        const centerZ = Math.sin(angle) * distance;
        const sideX = -Math.sin(heading);
        const sideZ = Math.cos(heading);
        const width = Math.min(previewWidth / 2, radius * 0.65);
        const bounds = emptyBounds();
        const systems = rotateSystems(current.systems, heading, bounds);
        const fraction = candidates.find((candidate) => {
          const x = centerX + sideX * width * candidate;
          const z = centerZ + sideZ * width * candidate;
          const local = intersects(family.bounds, bounds, x, z, clusterGap);
          const central = intersects(coreBounds, bounds, x, z, regionGap);
          const nearby = neighbors.filter((other) => intersects(other.bounds, bounds, x, z, regionGap));
          if (!local && !central && !nearby.length) return true;
          return systems.every((system) => {
            const position = [x + system.x, 0, z + system.z];
            const coreClearance = core.radius + regionGap + system.scale / 2;
            return (!local || !family.inner.overlaps(position, system.scale))
              && (!central || Math.hypot(position[0], position[2]) >= coreClearance * (1 - 4 * Number.EPSILON))
              && !nearby.some(({ outer }) => outer.overlaps(position, system.scale));
          });
        });
        if (fraction !== undefined) {
          const x = centerX + sideX * width * fraction;
          const z = centerZ + sideZ * width * fraction;
          for (const system of systems) {
            const position = [x + system.x, 0, z + system.z];
            family.inner.add(position, system.scale);
            family.outer.add(position, system.scale);
            include(family.bounds, position[0], position[2], system.scale);
          }
          const height = current.height
            + (seededRandom(seed + ':cluster-height:' + current.id)() - 0.5) * verticalSpread / 3;
          placements.push({ id: current.id, position: [x, height, z], heading });
          lateralByCluster.set(current.id, fraction);
          arm.radius = radius;
          break;
        }
        radius += Math.min(armStep, Math.max(2, clusterGap / 5) / Math.hypot(1, radius * twist));
      }
    }
  };
}
