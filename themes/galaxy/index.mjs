import { BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments } from 'three';
import config from './theme.json' with { type: 'json' };
import { createActivity } from './activity.mjs';
import { createGalaxyLayout } from './composition.mjs';
import { createGalaxyStrategies } from './layout.mjs';
import { createLifecycle } from './lifecycle.mjs';
import { seededRandom } from './random.mjs';
import { createLowPolyStyle } from './styles/low-poly.mjs';
import { createPlanetSurfaces } from './styles/planet-surfaces.mjs';
import { createSpace, glowTexture } from './styles/space.mjs';

/** @typedef {import('../../src/spatial-engine.mjs').Placement & {type: string, path?: string,
 *   fileTier?: string, directoryClass?: string, domainId?: string, clusterId?: string,
 *   orbitNormal?: [number, number, number]}} Entity */
/** @typedef {{id: string, contributorId?: string, changes: import('../../src/git-history.mjs').CommitEvent['changes']}} Activity */
/** @typedef {{appearance: string, entity: Entity, object: import('three').Object3D, yaw: number}} Model */

/** @param {Entity[]} entities @param {Map<string, Entity>} byId */
function orbitGeometry(entities, byId) {
  const segments = [];
  const orbits = new Set();
  const samples = 56;
  for (const entity of entities) {
    const parent = byId.get(entity.parentId);
    if (!parent) continue;
    const kind = config.entities[entity.type];
    if (kind === 'starSystem') {
      if (entity.clusterId === parent.clusterId) segments.push(...entity.position, ...parent.position);
      continue;
    }
    if (kind !== 'planet') continue;
    const [x, starY, z] = parent.position;
    const normal = parent.orbitNormal;
    const y = normal ? starY : entity.position[1];
    const radius = Math.hypot(entity.position[0] - x, entity.position[1] - y, entity.position[2] - z);
    const key = `${parent.id}\0${Math.round(y * 1000)}\0${Math.round(radius * 1000)}`;
    if (!radius || orbits.has(key)) continue;
    orbits.add(key);
    const [radialX, radialY, radialZ] = normal
      ? [entity.position[0] - x, entity.position[1] - y, entity.position[2] - z] : [radius, 0, 0];
    const [nx, ny, nz] = normal ?? [0, 1, 0];
    const tangentX = radialY * nz - radialZ * ny;
    const tangentY = radialZ * nx - radialX * nz;
    const tangentZ = radialX * ny - radialY * nx;
    let previousX = x + radialX;
    let previousY = y + radialY;
    let previousZ = z + radialZ;
    for (let index = 1; index <= samples; index++) {
      const angle = index / samples * 2 * Math.PI;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const nextX = x + cosine * radialX + sine * tangentX;
      const nextY = y + cosine * radialY + sine * tangentY;
      const nextZ = z + cosine * radialZ + sine * tangentZ;
      segments.push(previousX, previousY, previousZ, nextX, nextY, nextZ);
      previousX = nextX;
      previousY = nextY;
      previousZ = nextZ;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(segments, 3));
  return geometry;
}

export function createGalaxyTheme() {
  const { name, seed, defaultStyle, styles, spatial, composition, animation } = config;
  const style = styles[defaultStyle];
  const glow = glowTexture();
  const artwork = createLowPolyStyle(style, seed, glow);
  const space = createSpace(seed, glow);
  const activity = createActivity(seed, glow, style.accent, animation.seconds);
  const lifecycle = createLifecycle(seed, glow, animation);
  const surfaces = createPlanetSurfaces();
  const content = new Group();
  content.name = name;
  const focus = new Group();
  const trails = new LineSegments(new BufferGeometry(), new LineBasicMaterial({
    color: style.orbitColor, opacity: 0.31, transparent: true, depthWrite: false,
  }));
  trails.name = 'Orbital paths';
  content.add(focus, surfaces.group, trails, activity.particles, lifecycle.group);
  /** @type {Map<string, Model>} */
  const models = new Map();
  let movingPlanets = false;

  return {
    name,
    style: style.name,
    accent: style.accent,
    legend: style.legend,
    animationSeconds: animation.seconds,
    spatial,
    strategies: createGalaxyStrategies(seed),
    createLayout: () => createGalaxyLayout(seed, spatial, composition),
    scene: { content, focus, backdrop: space.backdrop, lighting: space.lighting,
      background: style.background, cameraOptions: style.camera,
      selectable: { objects: () => focus.children, get: (id) => models.get(id)?.object } },
    describe(entity) {
      return artwork.appearance(config.entities[entity.type], entity).label;
    },
    /** @param {Entity[]} entities @param {Activity} [commit] @param {boolean} [animate] */
    update(entities, commit, animate = true) {
      lifecycle.finish();
      activity.clear();
      const transition = animate ? commit : undefined;
      const updates = new Map(commit?.changes.filter(({ type }) => type !== 'delete')
        .map(({ path, type }) => [path, type]));
      const byId = new Map(entities.map((entity) => [entity.id, entity]));
      const planetSurfaces = [];
      movingPlanets = false;
      let animated = false;
      for (const [id, { object, entity }] of models) {
        if (byId.has(id)) continue;
        const effect = entity.type === 'directory' ? 'collapse' : entity.type === 'file' ? 'disintegrate' : undefined;
        if (transition && effect) {
          lifecycle.burst(effect, id, transition.id, entity.position, object.scale.x);
          lifecycle.exit(effect, object);
          const surface = artwork.planetSurface(object);
          if (surface) {
            planetSurfaces.push(surface);
            movingPlanets = true;
          }
          animated = true;
        } else {
          object.removeFromParent();
        }
        models.delete(id);
      }

      /** @type {Entity | undefined} */
      let modified;
      /** @type {Entity | undefined} */
      let changed;
      for (const entity of entities) {
        const { id, type, path, position, scale } = entity;
        const kind = config.entities[type];
        if (!kind) continue;
        const appearance = artwork.appearance(kind, entity);
        const previous = models.get(id);
        let object = previous?.object;
        if (previous?.appearance !== appearance.key) {
          object?.removeFromParent();
          object = artwork.create(kind, id, appearance);
          object.name = id;
          focus.add(object);
        }

        const yaw = kind === 'planet' ? planetYaw(seed, entity, previous) : previous?.yaw ?? object.rotation.y;
        object.position.set(...position);
        object.scale.setScalar(scale);
        if (kind === 'planet') object.rotation.y = yaw;
        if (kind === 'spaceship') object.rotation.set(0, yaw, 0);
        models.set(id, { appearance: appearance.key, object, entity, yaw });
        if (kind === 'planet') planetSurfaces.push(artwork.planetSurface(object));

        const change = updates.get(path);
        if (kind === 'planet' && change) changed ??= entity;
        const effect = appearanceEffect(kind, entity, previous?.entity, change);
        if (kind === 'planet' && change === 'modify') modified ??= entity;
        if (!effect || !transition) continue;
        if (kind === 'planet') movingPlanets = true;
        const location = effect === 'migrate' ? previous.entity.position : position;
        lifecycle.burst(effect, id, transition.id, location, scale);
        if (!previous) {
          lifecycle.enter(effect, object, scale);
        } else {
          lifecycle.planet(effect, object, previous.entity.position, position, previous.yaw, yaw, scale);
        }
        animated = true;
      }

      trails.geometry.dispose();
      trails.geometry = orbitGeometry(entities, byId);
      surfaces.update(planetSurfaces);
      const ship = commit && byId.get(commit.contributorId);
      if (!ship) return animated;
      const target = modified ?? changed;
      const object = models.get(ship.id).object;
      if (target) object.lookAt(...target.position);
      if (!transition) return animated;
      if (modified) lifecycle.ship(object, ship, modified);
      activity.start(transition.id, ship.position, target?.position);
      return true;
    },
    tick(seconds) {
      const moving = lifecycle.tick(seconds);
      if (movingPlanets) {
        surfaces.refresh();
        movingPlanets = moving;
      }
      return activity.tick(seconds) || moving;
    },
    dispose() {
      lifecycle.dispose();
      surfaces.dispose();
      models.clear();
      focus.clear();
      trails.geometry.dispose();
      trails.material.dispose();
      activity.dispose();
      space.dispose();
      artwork.dispose();
      glow.dispose();
    },
  };
}

/** @param {string} seed @param {Entity} entity @param {Model} [previous] */
function planetYaw(seed, entity, previous) {
  if (previous && previous.entity.path === entity.path) return previous.yaw;
  const path = entity.path ?? '';
  const name = path.slice(path.lastIndexOf('/') + 1);
  return seededRandom(`${seed}:orientation:${entity.id}:${name}`)() * 2 * Math.PI;
}

/** @param {string} kind @param {Entity} entity @param {Entity} [previous] @param {string} [change] */
function appearanceEffect(kind, entity, previous, change) {
  if (!previous) {
    if (kind === 'starSystem') return 'ignite';
    if (kind === 'planet') return 'form';
  }
  if (!previous || kind !== 'planet') return undefined;
  if (previous.parentId !== entity.parentId || change === 'move') return 'migrate';
  if (previous.path !== entity.path || change === 'rename') return 'rename';
  if (change === 'modify') return 'visit';
  return undefined;
}
