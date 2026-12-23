import {
  AdditiveBlending, BufferGeometry, Color, DynamicDrawUsage, Float32BufferAttribute, Matrix4,
  Points, PointsMaterial, Quaternion, Vector3,
} from 'three';
import { movementLift, sampleMovement } from './lifecycle.mjs';

const unit = (value) => Math.max(0, Math.min(1, value));

function sampleFlight(leg, time, result) {
  const t = unit((time - leg.departure) / Math.max(0.000001, leg.arrival - leg.departure));
  result.lerpVectors(leg.from, leg.to, t * t * (3 - 2 * t));
  result.y += Math.sin(Math.PI * t) ** 2 * leg.lift;
}

function sample(legs, time, result) {
  const leg = legs.find(({ end }) => time <= end) ?? legs.at(-1);
  if (time < leg.arrival) sampleFlight(leg, time, result);
  else {
    const t = time < leg.changeAt ? 0 : leg.duration ? unit((time - leg.changeAt) / leg.duration) : 1;
    sampleMovement(leg.bodyFrom, leg.bodyTo, t, leg.bodyLift, result).add(leg.berth);
  }
  return leg;
}

export function createActivity(glow, options) {
  const { maxStops, approachSeconds = 0.38, flightSpeed, legSeconds, clearance,
    trailSeconds, sampleSeconds, trailCapacity, turnSpeed, attackStandoff = 0 } = options;
  const positive = (value) => Number.isFinite(value) && value > 0;
  if (!positive(approachSeconds) || !positive(flightSpeed) || !positive(trailSeconds) || !positive(sampleSeconds)
      || !Number.isFinite(attackStandoff) || attackStandoff < 0
      || !Number.isInteger(maxStops) || maxStops < 0
      || !Number.isInteger(trailCapacity) || trailCapacity < 1
      || !Array.isArray(legSeconds) || legSeconds.length !== 2 || !legSeconds.every(positive)
      || legSeconds[1] < legSeconds[0]) {
    throw new RangeError('Contributor activity requires positive flight and trail settings and an ordered leg duration range.');
  }
  const positions = new Float32BufferAttribute(new Float32Array(trailCapacity * 3), 3).setUsage(DynamicDrawUsage);
  const colors = positions.clone().setUsage(DynamicDrawUsage);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', positions);
  geometry.setAttribute('color', colors);
  const material = new PointsMaterial({
    map: glow, size: 7, sizeAttenuation: false, transparent: true, vertexColors: true,
    blending: AdditiveBlending, depthWrite: false,
  });
  const particles = new Points(geometry, material);
  particles.name = 'Contributor trails';
  particles.frustumCulled = false;
  particles.visible = false;
  const routes = new Map();
  const trail = [];
  const position = new Vector3();
  const heading = new Vector3();
  const rotation = new Matrix4();
  const facing = new Quaternion();
  const zero = new Vector3();

  function clear() {
    routes.clear();
    trail.length = 0;
    particles.visible = false;
  }

  return {
    particles,
    activeIds: () => routes.keys(),
    get active() { return routes.size > 0 || trail.length > 0; },
    approachWindow(duration) {
      return maxStops ? Math.min(approachSeconds, duration * 0.32) : 0;
    },
    start(id, object, schedule, time) {
      const legs = [];
      let from = object.position.clone();
      let departure = time;
      for (const { change, start, duration } of schedule) {
        if (legs.length >= maxStops) break;
        if (!change.visit || start <= departure) continue;
        const { entity, previous, effect } = change.visit;
        const bodyFrom = previous?.position.clone() ?? new Vector3().fromArray(entity.position);
        const bodyTo = change.removing ? bodyFrom : new Vector3().fromArray(entity.position);
        const berth = new Vector3().subVectors(from, bodyFrom);
        if (berth.lengthSq() < 0.000001) berth.set(0, 0, -1).applyQuaternion(object.quaternion);
        const standoff = effect === 'disintegrate' ? attackStandoff * object.scale.x : 0;
        berth.setLength((object.scale.x + Math.max(entity.scale, previous?.scale.x ?? 0)) / 2 + clearance + standoff);
        const to = bodyFrom.clone().add(berth);
        const length = from.distanceTo(to);
        const travel = Math.min(legSeconds[1], Math.max(legSeconds[0], length / flightSpeed));
        const arrival = start - Math.min(0.04, (start - departure) * 0.18);
        const available = arrival - departure;
        if (legs.length && length > 0.05 && available < travel * 0.32) continue;
        const end = start + duration;
        legs.push({
          from, to, departure: Math.max(departure, arrival - travel), arrival, changeAt: start, end, duration,
          bodyFrom, bodyTo, berth, bodyLift: movementLift(effect, bodyFrom, bodyTo), lift: Math.min(7, length * 0.17),
        });
        from = bodyTo.clone().add(berth);
        departure = end;
      }
      if (legs.length) {
        routes.set(id, { object, legs, last: time, nextSample: legs[0].departure, end: departure,
          lastPoint: undefined, color: new Color(object.userData.trailColor) });
      }
    },
    clear,
    tick(now) {
      for (const [id, route] of routes) {
        const { object, legs, end, color } = route;
        const leg = sample(legs, now, object.position);
        if (now >= leg.arrival) heading.copy(leg.berth).negate();
        else {
          sampleFlight(leg, now + 0.025, heading);
          sampleFlight(leg, now - 0.025, position);
          heading.sub(position);
        }
        if (heading.lengthSq() > 0.000001) {
          facing.setFromRotationMatrix(rotation.lookAt(heading, zero, object.up));
          object.quaternion.rotateTowards(facing, turnSpeed * (now - route.last));
        }
        route.last = now;

        const oldest = now - Math.min(trailSeconds, trailCapacity * sampleSeconds);
        const expired = Math.max(0, Math.ceil((oldest - route.nextSample) / sampleSeconds));
        route.nextSample += expired * sampleSeconds;
        while (route.nextSample <= Math.min(end, now)) {
          sample(legs, route.nextSample, position);
          if (!route.lastPoint || route.lastPoint.distanceToSquared(position) > 0.0001) {
            trail.push({ x: position.x, y: position.y, z: position.z, time: route.nextSample, color });
            route.lastPoint ??= new Vector3();
            route.lastPoint.copy(position);
          }
          route.nextSample += sampleSeconds;
        }
        if (now >= end) routes.delete(id);
      }

      // Route samples from different contributors can arrive during the same frame.
      let count = 0;
      for (const point of trail) {
        if (now - point.time < trailSeconds) trail[count++] = point;
      }
      trail.length = count;
      if (trail.length > trailCapacity) trail.splice(0, trail.length - trailCapacity);
      for (let index = 0; index < trail.length; index++) {
        const { x, y, z, time, color } = trail[index];
        const fade = 0.85 * (1 - (now - time) / trailSeconds) ** 1.7;
        positions.setXYZ(index, x, y, z);
        colors.setXYZ(index, color.r * fade, color.g * fade, color.b * fade);
      }
      if (trail.length) {
        positions.needsUpdate = true;
        colors.needsUpdate = true;
      }
      geometry.setDrawRange(0, trail.length);
      particles.visible = trail.length > 0;
    },
    dispose() {
      clear();
      geometry.dispose();
      material.dispose();
    },
  };
}
