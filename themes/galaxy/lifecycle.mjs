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

export function createLifecycle(seed, glow, { seconds, colors }) {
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

  function track(pose, finish) {
    tracks.push({ pose, finish });
    pose(0);
  }

  function burst(effect, id, commitId, position, scale) {
    if (bursts.length >= effectLimit) return;
    const random = seededRandom(`${seed}:${commitId}:${id}:${effect}`);
    const motes = Array.from({ length: particlesPerEffect }, () => ({
      azimuth: random() * 2 * Math.PI,
      height: random() * 2 - 1,
      radius: scale * (0.42 + random() * 0.76),
      brightness: 0.45 + random() * 0.55,
    }));
    bursts.push({ effect, position: [...position], color: colorByEffect.get(effect), motes });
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
    enter(effect, object, scale) {
      track((t) => {
        const fadeIn = effect === 'ignite' ? 1 - (1 - t) ** 4 : smooth(t);
        const flare = effect === 'ignite' ? Math.sin(Math.PI * t) * 0.23 : 0;
        object.scale.setScalar(scale * (0.035 + fadeIn * 0.965 + flare));
      }, () => object.scale.setScalar(scale));
    },
    exit(effect, object) {
      const scale = object.scale.x;
      const yaw = object.rotation.y;
      exiting.add(object);
      track((t) => {
        const contraction = effect === 'collapse' ? (1 - t) ** 2.6 : 1 - smooth(t);
        object.scale.setScalar(scale * contraction);
        object.rotation.y = yaw + t * 1.25;
      }, () => object.removeFromParent());
    },
    planet(effect, object, before, after, fromYaw, toYaw, scale) {
      const from = new Vector3().fromArray(before);
      const to = new Vector3().fromArray(after);
      const moving = effect === 'migrate';
      const lift = moving ? Math.min(4, from.distanceTo(to) * 0.27) : 0;
      track((t) => {
        const progress = smooth(t);
        const flourish = Math.sin(Math.PI * t);
        if (moving) {
          object.position.lerpVectors(from, to, progress);
          object.position.y += lift * flourish;
        }
        object.rotation.y = fromYaw + (toYaw - fromYaw) * progress + (effect === 'rename' ? 1.4 * flourish : 0);
        object.scale.setScalar(scale * (1 + flourish * (effect === 'visit' ? 0.16 : 0.09)));
      }, () => {
        object.position.copy(to);
        object.rotation.y = toYaw;
        object.scale.setScalar(scale);
      });
    },
    ship(object, ship, planet) {
      const from = new Vector3().fromArray(ship.position);
      const destination = new Vector3().fromArray(planet.position);
      const bearing = from.clone().sub(destination);
      const distance = bearing.length();
      const clearance = (ship.scale + planet.scale) * 0.5 + 0.35;
      if (distance <= clearance) return;
      const waypoint = destination.addScaledVector(bearing, clearance / distance);
      waypoint.y += 0.24;
      track((t) => {
        const approach = Math.min(t / 0.43, 1);
        const departure = Math.max((t - 0.6) / 0.4, 0);
        object.position.lerpVectors(from, waypoint, smooth(approach) * (1 - smooth(departure)));
      }, () => object.position.copy(from));
    },
    tick(secondsElapsed) {
      if (secondsElapsed >= seconds) {
        finish();
        return false;
      }
      const t = secondsElapsed / seconds;
      for (const { pose } of tracks) pose(t);

      let index = 0;
      for (const { effect, position, color, motes } of bursts) {
        const inward = effect === 'form' || effect === 'collapse';
        const distance = inward ? (1 - t) ** 1.5 : 0.18 + smooth(t) * 1.72;
        const brightness = Math.sin(Math.PI * t) * (inward ? 0.83 : 1);
        for (const mote of motes) {
          const angle = mote.azimuth + (effect === 'form' ? t * 2.6 : t * 0.32);
          const radius = mote.radius * distance;
          positions.setXYZ(index, position[0] + Math.cos(angle) * radius,
            position[1] + mote.height * radius * 0.58, position[2] + Math.sin(angle) * radius);
          const light = mote.brightness * brightness;
          tints.setXYZ(index++, color.r * light, color.g * light, color.b * light);
        }
      }
      geometry.setDrawRange(0, index);
      positions.needsUpdate = true;
      tints.needsUpdate = true;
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
