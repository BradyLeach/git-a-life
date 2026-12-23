import { BoxGeometry, BufferGeometry, CircleGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial } from 'three';
import classificationDefaults from '../../config/classification.json' with { type: 'json' };
import { createBatches } from './batches.mjs';
import { addBuilding, addVehicle, createDistrictPalette } from './buildings.mjs';
import { createEnvironment } from './environment.mjs';
import { createMetropolisLayout } from './layout.mjs';
import { createRoadSurface } from './road-surface.mjs';
import { createRoadNetwork } from './roads.mjs';
import config from './theme.json' with { type: 'json' };

/** @typedef {import('../../src/spatial-engine.mjs').SpatialEntity & {
 *   depth?: number, directoryClass?: string, directoryMagnitude?: string, domainId?: string, fileTier?: string, sizeBytes?: number | null,
 *   descendantCount?: number, descendantFileCount?: number, descendantDirectoryCount?: number}} Entity */
/** @typedef {Entity & import('./layout.mjs').Placement} PositionedEntity */

const directoryClasses = new Map(Object.entries(config.directoryClasses));
const fileTiers = new Map(Object.entries(config.fileTiers));

/** @param {Entity} entity */
function modelKind(entity) {
  const { type, depth, directoryClass, fileTier, id } = entity;
  if (type === 'directory') {
    if (depth === 1) return directoryClasses.get('top-level');
    const kind = directoryClasses.get(directoryClass);
    if (kind === 'district' || kind === 'neighbourhood') return kind;
    const fallbackClass = classificationDefaults.directories.depths.findLast(({ minDepth }) => minDepth <= depth);
    return directoryClasses.get(fallbackClass?.id) ?? config.entities.directory;
  }
  if (type === 'file') {
    const kinds = fileTiers.get(fileTier);
    if (kinds?.length === 1) return kinds[0];
    if (kinds?.length > 1) {
      // Keep the silhouette stable across renames and moves within a tier.
      let hash = 0;
      for (let index = 0; index < id.length; index++) hash = (Math.imul(hash, 31) + id.charCodeAt(index)) >>> 0;
      return kinds[hash % kinds.length];
    }
  }
  return config.entities[type];
}

export function createMetropolisTheme() {
  const { name, accent, background, camera, models } = config;
  const content = new Group();
  content.name = name;
  const focus = new Group();
  const batch = createBatches();
  const environment = createEnvironment();
  const roads = createRoadSurface();
  focus.add(roads.mesh);
  const land = new Group();
  land.name = 'Occupied Metropolis lots';
  content.add(focus, environment.ground, land, batch.group);
  let roadNetwork = createRoadNetwork([]);

  const boxGeometry = new BoxGeometry();
  const anchorGeometry = new CircleGeometry(0.5, 16).rotateX(-Math.PI / 2).translate(0, 0.007, 0);
  const pavement = new MeshStandardMaterial({ color: config.art.paving, roughness: 0.96 });
  const artwork = new Map(Object.entries(models).map(([kind, { color, alternateColor, dimensions }]) => [kind, {
    geometry: dimensions ? new BoxGeometry(...dimensions) : boxGeometry,
    material: new MeshStandardMaterial({ color, roughness: 0.88 }),
    alternate: alternateColor && new MeshStandardMaterial({ color: alternateColor, roughness: 0.88 }),
  }]));
  /** @type {Map<string, Mesh>} */
  const objects = new Map();

  function clearLand() {
    for (const mesh of land.children) mesh.geometry.dispose();
    land.clear();
  }

  return {
    name,
    accent,
    legend: config.legend.map((kind) => models[kind]),
    createLayout: createMetropolisLayout,
    get roadNetwork() { return roadNetwork; },
    scene: {
      content, focus, lighting: environment.lighting, background, fog: environment.fog, shadows: true, cameraOptions: camera,
      prepareFrame(view, height) {
        const projection = height / (2 * Math.tan(view.fov * Math.PI / 360));
        batch.prepareFrame(view, projection);
      },
      selectable: { meshPicking: true, objects: () => [...objects.values()], get: (id) => objects.get(id) },
    },
    /** @param {Entity} entity */
    describe(entity) { return models[modelKind(entity)].label; },
    transitioning: false,
    /** @param {PositionedEntity[]} entities */
    update(entities) {
      roadNetwork = createRoadNetwork(entities);
      roads.update(roadNetwork);
      batch.clear();
      const districtPalette = createDistrictPalette(entities);
      const active = new Set(entities.map(({ id }) => id));
      for (const [id, object] of objects) {
        if (active.has(id)) continue;
        object.removeFromParent();
        objects.delete(id);
      }
      for (const entity of entities) {
        const { id, position, scale, extent, building, type, parentId } = entity;
        const kind = modelKind(entity);
        const { geometry, material, alternate } = artwork.get(kind);
        const surface = alternate && entity.depth % 2 ? alternate : material;
        let object = objects.get(id);
        if (!object) {
          object = new Mesh(extent ? anchorGeometry : geometry, surface);
          object.name = id;
          // The original transforms and bounds remain the picking and follow targets.
          object.visible = Boolean(extent);
          object.receiveShadow = Boolean(extent);
          objects.set(id, object);
          focus.add(object);
        } else {
          object.material = surface;
        }
        object.position.fromArray(position);
        if (building) object.scale.set(building.width, building.height, building.depth);
        else object.scale.setScalar(scale);
        if (building) addBuilding(batch, entity, kind, districtPalette(parentId));
        else if (type === 'contributor') addVehicle(batch, entity);
      }
      clearLand();
      const points = [];
      for (const { lot } of entities) {
        if (!lot) continue;
        const { center: { x, z }, size } = lot;
        const left = x - size / 2, right = x + size / 2;
        const top = z - size / 2, bottom = z + size / 2;
        points.push(left, 0, top, left, 0, bottom, right, 0, top,
          right, 0, top, left, 0, bottom, right, 0, bottom);
      }
      if (points.length) {
        const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points, 3));
        geometry.computeVertexNormals();
        const plots = new Mesh(geometry, pavement);
        plots.receiveShadow = true;
        land.add(plots);
      }
      environment.update(entities, roadNetwork, batch);
      batch.commit();
      return false;
    },
    tick() { return false; },
    dispose() {
      objects.clear();
      clearLand();
      content.clear();
      roads.dispose();
      batch.dispose();
      environment.dispose();
      pavement.dispose();
      roadNetwork = createRoadNetwork([]);
      boxGeometry.dispose();
      anchorGeometry.dispose();
      for (const { geometry, material, alternate } of artwork.values()) {
        if (geometry !== boxGeometry) geometry.dispose();
        material.dispose();
        alternate?.dispose();
      }
    },
  };
}
