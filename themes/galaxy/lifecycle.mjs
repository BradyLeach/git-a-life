import {
  AdditiveBlending, BufferGeometry, Color, DynamicDrawUsage, Float32BufferAttribute,
  Group, Points, PointsMaterial, Vector3,
} from 'three';
import { seededRandom } from './random.mjs';

const particlesPerEffect = 16;
const effectLimit = 36;

/** @param {number} t */
function smooth(t) {
  return t * t * (3 - 2 * t);
}

export function movementLift(effect, from, to) {
  return effect === 'migrate' ? Math.min(4, from.distanceTo(to) * 0.27) : 0;
}

export function sampleMovement(from, to, t, lift, result) {
  result.lerpVectors(from, to, smooth(t));
  result.y += lift * Math.sin(Math.PI * t);
  return result;
}

export function createLifecycle(seed, glow, { colors }) {
  const group = new Group();
  const exiting = new Group();
  exiting.name = 'Departing entities';
  const geometry = new BufferGeometry();
  const positions = new Float32BufferAttribute(new Float32Array(effectLimit * particlesPerEffect * 3), 3)
    .setUsage(DynamicDrawUsage);
  const tints = positions.clone().setUsage(DynamicDrawUsage);
  geometry.setAttribute('position', positions);
  geometry.setAttribute('color', tints);
  const material = new PointsMaterial({
    map: glow, size: 11, sizeAttenuation: false, vertexColors: true, transparent: true,
    blending: AdditiveBlending, depthWrite: false,
  });
  const particles = new Points(geometry, material);
  particles.name = 'Lifecycle particles';
  particles.frustumCulled = false;
  particles.visible = false;
  group.add(exiting, particles);

  const tracks = [];
  const bursts = [];
  const colorByEffect = new Map(Object.entries(colors).map(([effect, color]) => [effect, new Color(color)]));
  const progressAt = (now, { start, duration }) => now - start + 1e-9 >= duration
    ? 1 : Math.max(0, (now - start) / duration);

  function track(timing, pose, finish) {
    const progress = progressAt(timing.now, timing);
    if (progress >= 1) finish();
    else {
      tracks.push({ timing, pose, finish });
      pose(progress);
    }
  }

  function burst(effect, id, commitId, position, scale, timing) {
    if (bursts.length >= effectLimit || progressAt(timing.now, timing) >= 1) return;
    const random = seededRandom(`${seed}:${commitId}:${id}:${effect}`);
    const motes = Array.from({ length: particlesPerEffect }, () => ({
      azimuth: random() * 2 * Math.PI,
      height: random() * 2 - 1,
      radius: scale * (0.42 + random() * 0.76),
      brightness: 0.45 + random() * 0.55,
    }));
    bursts.push({ timing, effect, position: [...position], color: colorByEffect.get(effect), motes });
  }

  function finish() {
    for (const animation of tracks) animation.finish();
    tracks.length = 0;
    bursts.length = 0;
    particles.visible = false;
  }

  return {
    group,
    finish,
    burst,
    get active() { return tracks.length > 0 || bursts.length > 0; },
    enter(effect, object, scale, timing, moved) {
      track(timing, (t) => {
        const fadeIn = effect === 'ignite' ? 1 - (1 - t) ** 4 : smooth(t);
        const flare = effect === 'ignite' ? Math.sin(Math.PI * t) * 0.23 : 0;
        object.scale.setScalar(scale * (0.035 + fadeIn * 0.965 + flare));
        moved();
      }, () => {
        object.scale.setScalar(scale);
        moved();
      });
    },
    exit(effect, object, timing, moved, remove) {
      const scale = object.scale.x;
      const yaw = object.rotation.y;
      exiting.add(object);
      track(timing, (t) => {
        const contraction = (1 - t) ** (effect === 'collapse' ? 2.6 : 1.65);
        object.scale.setScalar(scale * contraction);
        object.rotation.y = yaw + t * 1.25;
        moved();
      }, remove);
    },
    transition(effect, object, { position, scale }, yaw, timing, moved) {
      const from = object.position.clone();
      const to = new Vector3().fromArray(position);
      const fromScale = object.scale.x;
      const fromYaw = object.rotation.y;
      const deltaYaw = yaw === undefined ? 0 : Math.atan2(Math.sin(yaw - fromYaw), Math.cos(yaw - fromYaw));
      const lift = movementLift(effect, from, to);
      const pulse = effect === 'visit' ? 0.16 : effect ? 0.09 : 0;
      track(timing, (t) => {
        const progress = smooth(t);
        const flourish = Math.sin(Math.PI * t);
        sampleMovement(from, to, t, lift, object.position);
        object.rotation.y = fromYaw + deltaYaw * progress + (effect === 'rename' ? 1.4 * flourish : 0);
        object.scale.setScalar((fromScale + (scale - fromScale) * progress) * (1 + flourish * pulse));
        moved();
      }, () => {
        object.position.copy(to);
        object.rotation.y = yaw ?? fromYaw;
        object.scale.setScalar(scale);
        moved();
      });
    },
    tick(now) {
      let active = 0;
      for (const animation of tracks) {
        const t = progressAt(now, animation.timing);
        if (t >= 1) animation.finish();
        else {
          if (now !== animation.timing.now) animation.pose(t);
          tracks[active++] = animation;
        }
      }
      tracks.length = active;

      let index = 0;
      let pending = 0;
      for (const burst of bursts) {
        const { timing, effect, position, color, motes } = burst;
        const t = progressAt(now, timing);
        if (t >= 1) continue;
        bursts[pending++] = burst;
        const inward = effect === 'form' || effect === 'collapse';
        const distance = inward ? (1 - t) ** 1.5 : 0.18 + smooth(t) * 1.72;
        const brightness = burst.effect === 'disintegrate' ? Math.sin(Math.PI * t ** 0.53) * 1.55
          : Math.sin(Math.PI * t) * (inward ? 0.83 : 1);
        for (const mote of motes) {
          const angle = mote.azimuth + (effect === 'form' ? t * 2.6 : t * 0.32);
          const radius = mote.radius * distance;
          positions.setXYZ(index, position[0] + Math.cos(angle) * radius,
            position[1] + mote.height * radius * 0.58, position[2] + Math.sin(angle) * radius);
          const light = mote.brightness * brightness;
          tints.setXYZ(index++, color.r * light, color.g * light, color.b * light);
        }
      }
      bursts.length = pending;
      geometry.setDrawRange(0, index);
      if (index) {
        positions.needsUpdate = true;
        tints.needsUpdate = true;
      }
      particles.visible = index > 0;
      return tracks.length > 0 || index > 0;
    },
    dispose() {
      finish();
      geometry.dispose();
      material.dispose();
    },
  };
}
