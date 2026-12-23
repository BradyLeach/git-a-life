import {
  AdditiveBlending, Color, DynamicDrawUsage, Float32BufferAttribute, InstancedBufferAttribute,
  InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3,
} from 'three';

const vertexShader = /* glsl */ `
  attribute vec3 origin;
  attribute vec3 target;
  attribute vec3 timing;
  attribute vec2 bodyScale;
  uniform float clock;
  uniform float boltLength;
  uniform float beamRange;
  uniform float boltWidth;
  uniform float impactRadius;
  varying vec2 shape;
  varying float age;
  varying float part;

  void main() {
    shape = position.xy;
    part = position.z;
    float elapsed = clock - timing.x;
    float flight = timing.y;
    vec4 start = modelViewMatrix * vec4(origin, 1.0);
    vec4 end = modelViewMatrix * vec4(target, 1.0);
    vec4 point;
    if (part < 0.5) {
      age = elapsed / flight;
      float lengthInWorld = max(0.001, distance(origin, target));
      float nearBeam = 1.0 - smoothstep(beamRange * 0.7, beamRange, lengthInWorld);
      float tail = max(0.0, age - mix(min(0.68, boltLength / lengthInWorld), 1.0, nearBeam));
      vec4 tip = mix(start, end, clamp(age, 0.0, 1.0));
      vec4 back = mix(start, end, tail);
      vec2 delta = tip.xy / max(0.04, -tip.z) - back.xy / max(0.04, -back.z);
      vec2 axis = normalize(delta + vec2(0.00001, 0.0));
      float width = boltWidth * bodyScale.x * (0.7 + nearBeam * 0.3);
      point = mix(back, tip, shape.y * 0.5 + 0.5);
      point.xy += (vec2(axis.y, -axis.x) * shape.x + axis * shape.y * 0.34) * width;
    } else if (part < 1.5) {
      age = elapsed / min(0.11, flight * 0.54);
      point = start + vec4(shape * boltWidth * bodyScale.x * (1.0 + 2.4 * age), 0.0, 0.0);
    } else {
      age = (elapsed - flight) / (timing.z - flight);
      float radius = bodyScale.y * impactRadius * (0.18 + 0.82 * sqrt(max(0.0, age)));
      point = end + vec4(shape * radius, 0.0, 0.0);
    }
    gl_Position = age < 0.0 || age > 1.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * point;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 color;
  uniform vec3 coreColor;
  uniform float intensity;
  varying vec2 shape;
  varying float age;
  varying float part;

  void main() {
    float edge;
    float core;
    if (part < 0.5) {
      float width = abs(shape.x) / mix(0.35, 1.0, shape.y * 0.5 + 0.5);
      float leading = smoothstep(-1.0, -0.54, shape.y) * (1.0 - smoothstep(0.83, 1.0, shape.y));
      edge = sqrt(max(0.0, 1.0 - width)) * leading;
      core = pow(edge, 5.0);
    } else {
      float radius = length(shape);
      float fade = pow(max(0.0, 1.0 - age), 1.65);
      if (part < 1.5) {
        core = pow(max(0.0, 1.0 - radius), 3.0);
        edge = (core * 2.5 + pow(max(0.0, 1.0 - radius), 1.3) * 0.45) * fade;
      } else {
        float ring = exp(-pow((radius - 0.73) / 0.10, 2.0)) * age * 1.8;
        core = pow(max(0.0, 1.0 - radius), 3.0) * exp(-age * 10.0);
        edge = (ring + core * 2.4 + max(0.0, 1.0 - radius) * 0.29) * fade;
      }
    }
    gl_FragColor = vec4(mix(color, coreColor, core), edge * intensity);
    #include <colorspace_fragment>
  }
`;

export function createAttacks(options) {
  const { maxShots, travelFraction, maxTravelSeconds, boltLength, beamRange, boltWidth, impactRadius,
    intensity, muzzle, color, coreColor } = options;
  if (!Number.isSafeInteger(maxShots) || maxShots < 0 || !(travelFraction > 0 && travelFraction < 1)
      || !Number.isFinite(maxTravelSeconds) || maxTravelSeconds < 0) {
    throw new RangeError('Galaxy attacks require a nonnegative shot capacity and travel limit, and a travel fraction between zero and one.');
  }
  const geometry = new InstancedBufferGeometry();
  const vertices = [];
  for (let part = 0; part < 3; part++) {
    vertices.push(-1, -1, part, 1, -1, part, 1, 1, part, -1, -1, part, 1, 1, part, -1, 1, part);
  }
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  const attribute = (name, size) => {
    const attribute = new InstancedBufferAttribute(new Float32Array(maxShots * size), size).setUsage(DynamicDrawUsage);
    geometry.setAttribute(name, attribute);
    return attribute;
  };
  const origins = attribute('origin', 3);
  const targets = attribute('target', 3);
  const phases = attribute('timing', 3);
  const scales = attribute('bodyScale', 2);
  const attributes = [origins, targets, phases, scales];
  geometry.instanceCount = 0;
  const material = new ShaderMaterial({
    uniforms: {
      clock: { value: 0 }, boltLength: { value: boltLength }, beamRange: { value: beamRange }, boltWidth: { value: boltWidth },
      impactRadius: { value: impactRadius }, intensity: { value: intensity },
      color: { value: new Color(color) }, coreColor: { value: new Color(coreColor) },
    },
    vertexShader, fragmentShader, transparent: true, depthWrite: false, blending: AdditiveBlending,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'Contributor attack volleys';
  mesh.frustumCulled = false;
  mesh.visible = false;
  const shots = [];
  let dirty = false;

  return {
    mesh,
    get active() { return shots.length > 0; },
    fire(ship, object, timing) {
      const { start, duration, now } = timing;
      if (!ship || !maxShots || duration <= 0 || now >= start + duration) return timing;
      const flight = Math.min(maxTravelSeconds, travelFraction * duration);
      if (flight <= 0) return timing;
      if (shots.length < maxShots) {
        const from = ship.localToWorld(new Vector3().fromArray(muzzle));
        const to = object.getWorldPosition(new Vector3());
        const scale = object.scale.x;
        const surface = scale * (object.userData.impactRadius ?? 0.4);
        to.lerp(from, Math.min(0.65, surface / Math.max(0.001, from.distanceTo(to))));
        shots.push({ from, to, start, flight, duration, scale, shipScale: ship.scale.x });
        dirty = true;
      }
      return { start: start + flight, duration: duration - flight, now };
    },
    tick(time) {
      material.uniforms.clock.value = time;
      let count = 0;
      for (const shot of shots) {
        if (time < shot.start + shot.duration) shots[count++] = shot;
      }
      if (count !== shots.length) dirty = true;
      shots.length = count;
      if (dirty) {
        for (let i = 0; i < count; i++) {
          const { from, to, start, flight, duration, scale, shipScale } = shots[i];
          origins.setXYZ(i, from.x, from.y, from.z);
          targets.setXYZ(i, to.x, to.y, to.z);
          phases.setXYZ(i, start, flight, duration);
          scales.setXY(i, shipScale, scale);
        }
        if (count) {
          for (const data of attributes) {
            data.clearUpdateRanges();
            data.addUpdateRange(0, count * data.itemSize);
            data.needsUpdate = true;
          }
        }
        geometry.instanceCount = count;
        mesh.visible = count > 0;
        dirty = false;
      }
    },
    clear() {
      shots.length = 0;
      geometry.instanceCount = 0;
      mesh.visible = false;
      dirty = false;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
