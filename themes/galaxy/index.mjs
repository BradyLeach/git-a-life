import { Group } from 'three';
import { createTransitionQueue } from '../../src/playback.mjs';
import config from './theme.json' with { type: 'json' };
import { createActivity } from './activity.mjs';
import { createAttacks } from './attacks.mjs';
import { createGalaxyLayout } from './composition.mjs';
import { createGalaxyStrategies } from './layout.mjs';
import { createLifecycle } from './lifecycle.mjs';
import { seededRandom } from './random.mjs';
import { createGuides, guideGeometry } from './styles/guides.mjs';
import { createLowPolyStyle } from './styles/low-poly.mjs';
import { createPlanetSurfaces } from './styles/planet-surfaces.mjs';
import { createSpace, glowTexture } from './styles/space.mjs';

/** @typedef {import('../../src/spatial-engine.mjs').Placement & {type: string, path?: string,
 *   fileTier?: string, directoryClass?: string, directoryMagnitude?: string, domainId?: string, regionId?: string, clusterId?: string,
 *   orbitNormal?: [number, number, number]}} Entity */
/** @typedef {{id: string, contributorId?: string, changes: import('../../src/git-history.mjs').CommitEvent['changes']}} Activity */
/** @typedef {{appearance: string, entity: Entity, object: import('three').Object3D, yaw: number, parts: import('three').Mesh[]}} Model */

export function createGalaxyTheme({ spiralPreview = false } = {}) {
  const { name, seed, defaultStyle, styles, spatial, composition, animation } = config;
  const style = styles[defaultStyle];
  const glow = glowTexture();
  const space = createSpace(seed, glow, style);
  const artwork = createLowPolyStyle(style, seed, glow, space.skyTexture);
  const activity = createActivity(glow, { ...animation.activity, attackStandoff: animation.attack.standoff });
  const queue = createTransitionQueue(animation.sequence);
  const attacks = createAttacks(animation.attack);
  const lifecycle = createLifecycle(seed, glow, animation);
  const surfaces = createPlanetSurfaces();
  const content = new Group();
  content.name = name;
  const focus = new Group();
  const trails = createGuides(style.guides);
  content.add(focus, surfaces.group, trails, activity.particles, lifecycle.group, attacks.mesh);
  /** @type {Map<string, Model>} */
  const models = new Map();
  let pendingGuides;

  function remove(model) {
    surfaces.remove(model.parts);
    model.object.removeFromParent();
  }

  function replaceGuides(geometry) {
    trails.geometry.dispose();
    trails.geometry = geometry;
  }

  function transitioning() {
    return queue.pending || lifecycle.active || attacks.active;
  }

  return {
    name,
    style: style.name,
    accent: style.accent,
    legend: style.legend,
    animationSeconds: animation.seconds,
    playbackTiming: animation.timing,
    spatial,
    strategies: createGalaxyStrategies(seed),
    createLayout: () => createGalaxyLayout(seed, spatial, composition, { spiralPreview }),
    scene: { content, focus, backdrop: space.backdrop, lighting: space.lighting,
      background: style.background, cameraOptions: style.camera,
      navigation: { activeIds: activity.activeIds },
      selectable: { objects: () => focus.children, get: (id) => models.get(id)?.object } },
    describe(entity) {
      return artwork.appearance(config.entities[entity.type], entity).label;
    },
    get transitioning() { return transitioning(); },
    /** @param {Entity[]} entities @param {Activity} [commit] */
    update(entities, commit, animate = true, time = 0, duration = animation.seconds) {
      const transition = animate && commit;
      if (!transition) {
        queue.clear();
        lifecycle.finish();
        activity.clear();
        attacks.clear();
        pendingGuides?.dispose();
        pendingGuides = undefined;
      }

      const changes = new Map(commit?.changes.filter(({ type }) => type !== 'delete')
        .map(({ path, type }) => [path, type]));
      const byId = new Map(entities.map((entity) => [entity.id, entity]));
      const steps = [];
      let guidesChanged = !transition;

      for (const [id, model] of models) {
        if (byId.has(id)) continue;
        const { entity, object } = model;
        const kind = config.entities[entity.type];
        const effect = kind === 'starSystem' ? 'collapse' : kind === 'planet' ? 'disintegrate' : undefined;
        guidesChanged ||= Boolean(effect);
        if (transition && effect) {
          steps.push({ id, path: entity.path, type: entity.type, removing: true,
            visit: { entity, previous: object, effect }, start(timing) {
              const impact = kind === 'planet' ? attacks.fire(models.get(commit.contributorId)?.object, object, timing) : timing;
              lifecycle.burst(effect, id, transition.id, object.position.toArray(), object.scale.x, impact);
              lifecycle.exit(effect, object, impact, () => surfaces.move(model.parts), () => remove(model));
              models.delete(id);
            } });
        } else {
          remove(model);
          models.delete(id);
        }
      }

      for (const entity of entities) {
        const { id, type, path, position, scale, parentId } = entity;
        const kind = config.entities[type];
        if (!kind) continue;
        const appearance = artwork.appearance(kind, entity);
        const previous = models.get(id);
        const change = kind === 'planet' ? changes.get(path) : undefined;
        const effect = transition ? appearanceEffect(kind, entity, previous?.entity, change) : undefined;
        const moved = !previous || placementChanged(entity, previous.entity);
        const replaced = previous?.appearance !== appearance.key;
        if (kind === 'planet' || kind === 'starSystem') {
          guidesChanged ||= moved || parentId !== previous?.entity.parentId
            || entity.clusterId !== previous?.entity.clusterId
            || positionDiffers(entity.orbitNormal, previous?.entity.orbitNormal);
        }

        // Ships keep their presentation pose between consecutive commits.
        if (transition && kind === 'spaceship' && previous) {
          previous.entity = entity;
          continue;
        }
        if (transition && !moved && !replaced && !effect) {
          previous.entity = entity;
          continue;
        }

        const apply = (timing) => {
          let object = previous?.object;
          let parts = previous?.parts ?? [];
          if (replaced) {
            object = artwork.create(kind, id, appearance);
            object.name = id;
            if (previous) {
              object.position.copy(previous.object.position);
              object.quaternion.copy(previous.object.quaternion);
              object.scale.copy(previous.object.scale);
              remove(previous);
            }
            parts = artwork.planetParts(object) ?? [];
            focus.add(object);
            surfaces.add(parts);
          }

          const yaw = kind === 'planet' ? planetYaw(seed, entity, previous) : previous?.yaw ?? object.rotation.y;
          const mark = () => surfaces.move(parts);
          models.set(id, { appearance: appearance.key, entity, object, yaw, parts });
          if (timing && previous && (moved || effect || replaced)) {
            if (effect) lifecycle.burst(effect, id, transition.id, object.position.toArray(), scale, timing);
            lifecycle.transition(effect, object, entity, kind === 'planet' ? yaw : undefined, timing, mark);
          } else {
            object.position.set(...position);
            object.scale.setScalar(scale);
            if (kind === 'planet') object.rotation.y = yaw;
            if (kind === 'spaceship') object.rotation.set(0, yaw, 0);
            mark();
            if (timing && effect) {
              lifecycle.burst(effect, id, transition.id, position, scale, timing);
              lifecycle.enter(effect, object, scale, timing, mark);
            }
          }
        };

        if (transition && kind !== 'spaceship' && kind !== 'galaxy') {
          const visit = change || effect === 'ignite' ? { entity, previous: previous?.object, effect } : undefined;
          steps.push({ id, path, type, visit, start: apply });
        } else if (moved || replaced || !transition) {
          apply();
        }
      }

      if (transition) {
        const ship = models.get(commit.contributorId)?.object;
        const approach = ship && steps.some(({ visit }) => visit) ? activity.approachWindow(duration) : 0;
        const schedule = queue.start(steps, time, duration, animation.seconds, approach);
        if (approach) activity.start(commit.contributorId, ship, schedule, time);
        queue.tick(time);
      }

      if (guidesChanged) {
        const geometry = guideGeometry(entities, byId, config.entities);
        if (transitioning()) pendingGuides = geometry;
        else replaceGuides(geometry);
      }
      attacks.tick(time);
      artwork.tick(time);
      surfaces.flush();
      return transitioning() || activity.active;
    },
    tick(time) {
      activity.tick(time);
      queue.tick(time);
      lifecycle.tick(time);
      if (pendingGuides && !transitioning()) {
        replaceGuides(pendingGuides);
        pendingGuides = undefined;
      }
      attacks.tick(time);
      artwork.tick(time);
      surfaces.flush();
      return transitioning() || activity.active;
    },
    dispose() {
      queue.clear();
      lifecycle.dispose();
      surfaces.dispose();
      models.clear();
      focus.clear();
      pendingGuides?.dispose();
      trails.geometry.dispose();
      trails.material.dispose();
      activity.dispose();
      attacks.dispose();
      space.dispose();
      artwork.dispose();
      glow.dispose();
    },
  };
}

function positionDiffers(a, b) {
  return Boolean(a && b ? a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2] : a !== b);
}

function placementChanged(entity, previous) {
  return entity.scale !== previous.scale || positionDiffers(entity.position, previous.position);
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
