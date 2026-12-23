import { createRoadTree } from './road-tree.mjs';
import config from './theme.json' with { type: 'json' };

/** @typedef {import('./index.mjs').Entity} Entity */
/** @typedef {{x: number, z: number}} Point */
/** @typedef {{minX: number, minZ: number, maxX: number, maxZ: number}} Extent */
/** @typedef {import('../../src/spatial-engine.mjs').Placement & {
 *   extent?: Extent, roadType?: import('./roads.mjs').RoadType,
 *   roadSegments?: import('./roads.mjs').RoadSegment[],
 *   building?: {width: number, height: number, depth: number},
 *   lot?: {center: Point, size: number},
 *   access?: {roadId: string, stop: Point, entrance: Point}}} Placement */

const { plotPitch, lotGap, anchorScale, buildings, vehicleScale } = config.layout;
const [vehicleWidth, vehicleHeight, vehicleDepth] = config.models.vehicle.dimensions.map((size) => size * vehicleScale);
const sizeRange = Math.log1p(buildings.maxBytes / buildings.sizeUnitBytes);
const lerp = ([min, max], fraction) => min + (max - min) * fraction;
const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function buildingSize(sizeBytes) {
  const bytes = Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 ? sizeBytes : buildings.unknownBytes;
  const fraction = Math.log1p(Math.min(bytes, buildings.maxBytes) / buildings.sizeUnitBytes) / sizeRange;
  const width = plotPitch * lerp(buildings.footprint, fraction);
  return { width, height: lerp(buildings.height, fraction ** buildings.heightExponent),
    depth: width * buildings.footprintAspect };
}

function directoryAt(tree, id, vertex, heading, incoming) {
  tree.anchor(vertex, id);
  return { vertex, heading, incoming, streets: [], frontage: new Map() };
}

function include(extent, { x, z }, radius = 0) {
  extent.minX = Math.min(extent.minX, x - radius);
  extent.minZ = Math.min(extent.minZ, z - radius);
  extent.maxX = Math.max(extent.maxX, x + radius);
  extent.maxZ = Math.max(extent.maxZ, z + radius);
}

function includeRoad(extent, a, b, type) {
  const radius = config.roads[type].width / 2;
  include(extent, a, radius);
  include(extent, b, radius);
}

function placeOccupant(entity, { lot, footprint }, dimensions) {
  const { center, road, stop, alongX, side } = lot;
  const height = dimensions?.height ?? vehicleHeight;
  const building = dimensions && { ...footprint, height };
  const frontageDepth = alongX ? building?.depth : building?.width;
  const access = building && {
    roadId: road.id, stop,
    entrance: { x: center.x - (alongX ? 0 : side * frontageDepth / 2),
      z: center.z - (alongX ? side * frontageDepth / 2 : 0) },
  };
  return {
    id: entity.id, parentId: entity.parentId,
    position: [center.x, height / 2, center.z],
    scale: building ? Math.hypot(building.width, building.height, building.depth) : vehicleScale,
    building, lot: { center, size: lot.size - lotGap }, access,
  };
}

export function createMetropolisLayout() {
  let tree;
  const directories = new Map();
  const occupants = new Map();

  return {
    /** @param {Entity[]} entities @returns {Placement[]} */
    update(entities) {
      if (!entities.length) {
        tree = undefined;
        directories.clear();
        occupants.clear();
        return [];
      }

      const nodes = new Map();
      const active = new Map(entities.map((entity) => [entity.id, entity]));
      const root = entities.find(({ parentId }) => parentId === null);
      if (root?.type !== 'repository') throw new Error('Metropolis layout requires a repository root');
      tree ??= createRoadTree();

      for (const entity of entities) {
        if (entity.type === 'repository' || entity.type === 'directory') {
          nodes.set(entity.id, { entity, children: [], occupants: [], depth: 0 });
        }
      }
      for (const entity of entities) {
        if (entity === root) continue;
        const parent = nodes.get(entity.parentId);
        if (!parent) throw new Error(`Metropolis entity ${entity.id} has no parent territory`);
        const child = nodes.get(entity.id);
        if (child) parent.children.push(child);
        else parent.occupants.push(entity);
      }

      const ordered = [nodes.get(root.id)];
      for (let index = 0; index < ordered.length; index++) {
        const { children, depth } = ordered[index];
        children.sort((a, b) => byId(a.entity, b.entity));
        for (const child of children) {
          child.depth = depth + 1;
          ordered.push(child);
        }
      }
      if (ordered.length !== nodes.size) throw new Error('Metropolis territories must descend from the repository');

      // Release vacated lots before assigning new ones, including files that moved to a new directory.
      for (const [id, { parentId, lot }] of occupants) {
        if (active.get(id)?.parentId === parentId) continue;
        tree.releaseLot(lot);
        occupants.delete(id);
      }
      for (const [id, directory] of directories) {
        if (nodes.has(id)) continue;
        tree.release(directory);
        directories.delete(id);
      }

      if (!directories.has(root.id)) directories.set(root.id, directoryAt(tree, root.id, tree.root, 3));
      for (const { entity, depth } of ordered) {
        if (directories.has(entity.id)) continue;
        const type = ['highway', 'arterial'][depth - 1] ?? 'street';
        const { road, end, heading } = tree.extend(directories.get(entity.parentId), type);
        directories.set(entity.id, directoryAt(tree, entity.id, end, heading, road));
      }

      const placedDirectories = new Map();
      /** @type {Placement[]} */
      const placements = [];
      for (const { entity, occupants: members } of ordered) {
        const { id, parentId } = entity;
        const directory = directories.get(id);
        const { x, z } = directory.vertex.point;
        const extent = { minX: x, minZ: z, maxX: x, maxZ: z };
        const placement = { id, parentId, position: [x, 0, z], scale: anchorScale, extent,
          roadType: directory.incoming?.type };
        placedDirectories.set(id, placement);
        placements.push(placement);
        if (directory.incoming) {
          const { a, b, type } = directory.incoming;
          includeRoad(extent, a.point, b.point, type);
        }

        for (const member of members.sort(byId)) {
          const dimensions = member.type === 'file' ? buildingSize(member.sizeBytes) : undefined;
          let site = occupants.get(member.id);
          if (!site) {
            const { width, depth } = dimensions ?? { width: vehicleWidth, depth: vehicleDepth };
            const lot = tree.takeLot(directory, Math.max(width, depth));
            // An established building grows in height while its footprint stays on the assigned plot.
            site = { parentId: id, lot, footprint: { width, depth } };
            occupants.set(member.id, site);
          }
          const building = placeOccupant(member, site, dimensions);
          include(extent, building.lot.center, building.lot.size / 2);
          placements.push(building);
        }
        for (const { a, b, type } of directory.streets) includeRoad(extent, a.point, b.point, type);
      }

      for (let index = ordered.length - 1; index > 0; index--) {
        const { id, parentId } = ordered[index].entity;
        const child = placedDirectories.get(id).extent;
        const parent = placedDirectories.get(parentId).extent;
        include(parent, { x: child.minX, z: child.minZ });
        include(parent, { x: child.maxX, z: child.maxZ });
      }
      const region = placedDirectories.get(root.id);
      region.roadSegments = tree.snapshot();
      for (const { a, b, type } of region.roadSegments) includeRoad(region.extent, a, b, type);
      return placements;
    },
  };
}
