import { seededRandom } from './random.mjs';

const turn = Math.PI * 2;
const goldenAngle = Math.PI * (3 - Math.sqrt(5));

/** @param {string} seed */
export function createGalaxyStrategies(seed) {
  /** @type {Record<string, import('../../src/spatial-engine.mjs').PlacementStrategy>} */
  const strategies = {
    *systems({ entity, spacing }) {
      const phase = seededRandom(`${seed}:system:${entity.id}`)() * turn;
      for (let index = 0; ; index++) {
        const radius = spacing * (1 + Math.floor(index / 10));
        const angle = phase + index * goldenAngle;
        yield [Math.cos(angle) * radius, Math.sin(angle * 2 + phase) * spacing * 0.27, Math.sin(angle) * radius];
      }
    },
    *orbits({ entity, parent, spacing, scale }) {
      const random = seededRandom(`${seed}:orbit:${entity.id}`);
      const phase = random() * turn;
      const innerRing = Math.floor(random() * 3);
      const base = Math.max(spacing, (parent.scale + scale) / 2 + spacing * 0.7);
      for (let index = 0; ; index++) {
        const ring = index < 3 ? (index + innerRing) % 3 : index;
        const radius = base + ring * spacing;
        const slots = 8 + ring * 5;
        for (let slot = 0; slot < slots; slot++) {
          const angle = phase + slot * goldenAngle;
          yield [Math.cos(angle) * radius, 0, Math.sin(angle) * radius];
        }
      }
    },
    *flightPaths({ entity, spacing }) {
      const random = seededRandom(`${seed}:ship:${entity.id}`);
      const phase = random() * turn;
      const height = spacing * (1.2 + random());
      for (let index = 0; ; index++) {
        const radius = spacing * (1.8 + Math.floor(index / 10));
        const angle = phase + index * goldenAngle;
        yield [Math.cos(angle) * radius, height, Math.sin(angle) * radius];
      }
    },
  };
  return strategies;
}
