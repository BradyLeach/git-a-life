import { AdditiveBlending, BufferGeometry, DynamicDrawUsage, Float32BufferAttribute, Points, PointsMaterial } from 'three';
import { seededRandom } from './random.mjs';

export function createActivity(seed, glow, color, duration) {
  const count = 28;
  const positions = new Float32BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', positions);
  const material = new PointsMaterial({
    color, map: glow, size: 8, sizeAttenuation: false, transparent: true,
    blending: AdditiveBlending, depthWrite: false,
  });
  const particles = new Points(geometry, material);
  particles.frustumCulled = false;
  particles.visible = false;
  let current;

  return {
    particles,
    start(id, from, destination) {
      const random = seededRandom(`${seed}:activity:${id}`);
      const offsets = Array.from({ length: count }, () => [random() - 0.5, random() - 0.5, random() - 0.5]);
      const to = destination ?? [from[0], from[1] + 0.85, from[2]];
      const height = destination ? Math.min(2, Math.hypot(to[0] - from[0], to[2] - from[2]) * 0.24) : 0.2;
      current = { from, to, height, offsets };
      particles.visible = false;
    },
    clear() {
      current = undefined;
      particles.visible = false;
    },
    tick(seconds) {
      if (!current || seconds >= duration) {
        particles.visible = false;
        return false;
      }

      const { from, to, height, offsets } = current;
      const progress = seconds / duration;
      for (let index = 0; index < count; index++) {
        const t = Math.max(0, Math.min(1, progress * 1.4 - index / count * 0.44));
        const lift = Math.sin(Math.PI * t) * height;
        const spread = 0.14 + 0.47 * t;
        const [x, y, z] = offsets[index];
        positions.setXYZ(index,
          from[0] + (to[0] - from[0]) * t + x * spread,
          from[1] + (to[1] - from[1]) * t + y * spread + lift,
          from[2] + (to[2] - from[2]) * t + z * spread);
      }
      positions.needsUpdate = true;
      material.opacity = 0.95 * (1 - progress ** 2);
      particles.visible = true;
      return true;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
