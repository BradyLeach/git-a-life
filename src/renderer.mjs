import {
  Box3, BufferGeometry, Color, LineBasicMaterial, LineLoop, PerspectiveCamera, Quaternion, Raycaster,
  Scene, Sphere, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/**
 * @typedef {import('three').Object3D} Object3D
 * @typedef {{content: Object3D, focus?: Object3D, backdrop?: Object3D, lighting?: Object3D,
 *   background?: string, fog?: import('three').Fog, shadows?: boolean,
 *   prepareFrame?: (camera: PerspectiveCamera, height: number) => void,
 *   cameraOptions?: {direction?: number[], fov?: number, far?: number,
 *   fitPadding?: number, farPadding?: number, focusSeconds?: number,
 *   chase?: {tetherDistance?: number, offset?: [number, number], lookAhead?: number,
 *     stretch?: number, turnDegrees?: number, damping?: {offsetSeconds?: number, turnSeconds?: number}}},
 *   selectable?: {meshPicking?: boolean, objects: () => Object3D[], get: (id: string) => Object3D | undefined}}} Presentation
 */

/** @param {HTMLCanvasElement} canvas @param {Presentation} presentation */
export function createRenderer(canvas, presentation, { reducedMotion = () => false, bottomOverlay } = {}) {
  const { content, focus = content, backdrop, lighting, selectable, fog, shadows, prepareFrame,
    background = '#10161e', cameraOptions = {} } = presentation;
  const { direction = [8, 6, 11], fov = 42, far = 1000, fitPadding = 1.3,
    farPadding = 1.12, focusSeconds = 0.9, chase = {} } = cameraOptions;
  const { tetherDistance = 4.6, offset: [lateral, rise] = [0, 0.82], lookAhead = 1.4,
    stretch = 0, turnDegrees = 0, damping: { offsetSeconds = 0.2, turnSeconds = 0.14 } = {} } = chase;
  if (![tetherDistance, offsetSeconds, turnSeconds].every((value) => Number.isFinite(value) && value > 0)
      || ![lateral, rise].every(Number.isFinite)
      || ![lookAhead, stretch, turnDegrees].every((value) => Number.isFinite(value) && value >= 0)
      || turnDegrees >= 90) {
    throw new RangeError('Invalid chase camera tether, offset, or damping settings.');
  }
  const turnLimit = turnDegrees * Math.PI / 180;
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  if (shadows) renderer.shadowMap.enabled = true;
  const scene = new Scene();
  scene.background = new Color(background);
  if (fog) scene.fog = fog;
  scene.add(content);
  if (backdrop) scene.add(backdrop);
  if (lighting) scene.add(lighting);

  const camera = new PerspectiveCamera(fov, 1, 0.05, far);
  camera.position.fromArray(direction).setLength(15);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 0.2;
  controls.listenToKeyEvents(canvas);
  let frame;
  let worldTick;
  let worldStarted;
  let tween;
  let follow;
  let applyingPose = false;
  let selection;
  let lowestShipCenter = 1;
  const observers = new Set();
  const manualObservers = new Set();

  const marker = new LineLoop(new BufferGeometry().setFromPoints(Array.from({ length: 48 }, (_, index) => {
    const angle = index / 48 * 2 * Math.PI;
    return new Vector3(Math.cos(angle), Math.sin(angle), 0);
  })), new LineBasicMaterial({ color: '#d5e7ff', depthTest: false, transparent: true, opacity: 0.85 }));
  marker.renderOrder = 50;
  marker.visible = false;
  scene.add(marker);
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  const sphere = new Sphere();
  const hit = new Vector3();
  const worldBounds = new Box3();
  const visibleBounds = new Sphere();
  const incoming = new Box3();
  const objectBounds = new Box3();
  const corner = new Vector3();
  const destination = new Vector3();
  const aim = new Vector3();
  const eye = new Vector3();
  const shipOrientation = new Quaternion();
  const shipScale = new Vector3();
  // A followed object points along local +Z and a Three.js camera looks along local -Z.
  const faceForward = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);

  function boundsFor(object) {
    if (selectable?.meshPicking) return objectBounds.setFromObject(object).getBoundingSphere(sphere);
    object.getWorldPosition(sphere.center);
    sphere.radius = Math.abs(object.scale.x) / 2;
    return sphere;
  }

  const draw = () => {
    if (applyChase(performance.now())) requestFrame();
    const extent = visibleBounds.isEmpty() ? 0 : camera.position.distanceTo(visibleBounds.center) + visibleBounds.radius;
    const requiredFar = Math.max(far, extent * farPadding + 1);
    if (camera.far !== requiredFar) {
      camera.far = requiredFar;
      camera.updateProjectionMatrix();
    }
    if (backdrop) backdrop.position.copy(camera.position);
    const object = selection && selectable?.get(selection);
    marker.visible = Boolean(object);
    if (object) {
      const { center, radius } = boundsFor(object);
      marker.position.copy(center);
      marker.quaternion.copy(camera.quaternion);
      marker.scale.setScalar(radius * 1.28);
    }
    prepareFrame?.(camera, canvas.clientHeight);
    renderer.render(scene, camera);
    for (const observe of observers) observe(camera.position, controls.target);
  };

  function applyPose(target, position) {
    applyingPose = true;
    controls.target.copy(target);
    camera.position.copy(position);
    controls.update();
    applyingPose = false;
  }

  function requestFrame() {
    frame ??= requestAnimationFrame(advance);
  }

  function advance(now) {
    frame = undefined;
    const tick = worldTick;
    if (tick && !tick(Math.max(0, now - worldStarted) / 1000) && tick === worldTick) worldTick = undefined;
    const moving = advanceCamera(now);
    draw();
    if (worldTick || moving) requestFrame();
  }

  function advanceCamera(now) {
    if (!tween) return false;
    const progress = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - tween.started) / tween.duration));
    const blend = progress * progress * (3 - 2 * progress);
    aim.lerpVectors(tween.fromTarget, tween.target, blend);
    eye.lerpVectors(tween.fromEye, tween.eye, blend);
    eye.addScaledVector(tween.direction, Math.sin(Math.PI * progress) * tween.pullback);
    applyPose(aim, eye);
    if (progress === 1) tween = undefined;
    return Boolean(tween);
  }

  function applyChase(now) {
    if (!follow || follow.suspended) return false;
    const object = selectable?.get(follow.id);
    if (!object) return false;
    object.updateWorldMatrix(true, false);
    object.matrixWorld.decompose(destination, shipOrientation, shipScale);

    const diameter = Math.max(0.2, Math.abs(shipScale.x));
    const halfHeight = Math.tan(camera.fov * Math.PI / 360);
    const minimumTether = diameter / (halfHeight * camera.aspect);
    const restDistance = Math.max(diameter * tetherDistance, minimumTether);
    const elapsed = (now - (follow.sampleTime ?? now)) / 1000;
    const still = reducedMotion();
    const travel = elapsed > 0 ? follow.position?.distanceTo(destination) ?? 0 : 0;
    follow.position ??= new Vector3();
    follow.position.copy(destination);
    follow.sampleTime = now;

    // Movement can extend the boom by a bounded fraction of its resting distance.
    const extension = !still && stretch && travel
      ? restDistance * stretch * travel / (travel + restDistance * elapsed / offsetSeconds) : 0;
    const target = restDistance + extension;
    const previous = follow.distance ?? target;
    const distance = Math.max(minimumTether, target + (previous - target) * Math.exp(-elapsed / offsetSeconds));
    const settlingDistance = !still && Math.abs(distance - target) >= diameter * 0.001;
    follow.distance = settlingDistance ? distance : target;

    // Rotate the whole boom together so the ship keeps its screen position as the heading eases.
    const orientation = follow.orientation ??= shipOrientation.clone();
    const turn = orientation.angleTo(shipOrientation);
    const remaining = Math.min(turnLimit, turn * Math.exp(-elapsed / turnSeconds));
    const turning = !still && remaining > 0.001;
    if (turning) orientation.slerp(shipOrientation, 1 - remaining / turn);
    else orientation.copy(shipOrientation);

    const offsetScale = follow.distance / tetherDistance;
    const height = Math.min(rise * offsetScale, lowestShipCenter * halfHeight * follow.distance);
    camera.position.set(lateral * offsetScale, height, -follow.distance)
      .applyQuaternion(orientation).add(destination);
    camera.quaternion.copy(orientation).multiply(faceForward);
    controls.target.set(0, 0, follow.distance + diameter * lookAhead)
      .applyQuaternion(orientation).add(camera.position);
    return settlingDistance || turning || extension > 0;
  }

  function controlsChanged() {
    if (applyingPose) return;
    tween = undefined;
    follow = undefined;
    for (const observe of manualObservers) observe();
    draw();
  }
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (bottomOverlay) {
      const canvasTop = canvas.getBoundingClientRect().top;
      const overlayTop = bottomOverlay.getBoundingClientRect().top;
      // Leave room below the ship before the playback overlay begins.
      lowestShipCenter = 2 * ((overlayTop - canvasTop) / height - 0.08) - 1;
    }
    draw();
  };
  controls.addEventListener('change', controlsChanged);
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  if (bottomOverlay) observer.observe(bottomOverlay);
  resize();

  function framingOffset(radius, padding) {
    const vertical = camera.fov * Math.PI / 360;
    const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
    const distance = Math.max(1, radius) * padding / Math.sin(Math.min(vertical, horizontal));
    return new Vector3().subVectors(camera.position, controls.target).setLength(distance);
  }

  function frameBounds({ center, radius }) {
    follow = undefined;
    tween = undefined;
    applyPose(center, framingOffset(radius, fitPadding).add(center));
    draw();
  }

  function flyTo(target, offset, pullBack = false) {
    follow = undefined;
    const position = new Vector3().addVectors(target, offset);
    if (reducedMotion() || focusSeconds <= 0) {
      tween = undefined;
      applyPose(target, position);
      draw();
      return;
    }
    const travel = controls.target.distanceTo(target);
    tween = {
      started: performance.now(), duration: focusSeconds * 1000,
      fromTarget: controls.target.clone(), fromEye: camera.position.clone(),
      target: target.clone(), eye: position,
      direction: offset.clone().normalize(),
      pullback: pullBack ? Math.min(travel * 0.2, Math.max(offset.length(), camera.position.distanceTo(controls.target))) : 0,
    };
    requestFrame();
  }

  return {
    /** @param {{position: [number, number, number], scale: number}[]} placements */
    setBounds(placements, includePrevious = false) {
      incoming.makeEmpty();
      for (const { position, scale } of placements) {
        const radius = scale / 2;
        incoming.expandByPoint(corner.fromArray(position).addScalar(-radius));
        incoming.expandByPoint(corner.fromArray(position).addScalar(radius));
      }
      if (includePrevious) worldBounds.union(incoming).getBoundingSphere(visibleBounds);
      else incoming.getBoundingSphere(visibleBounds);
      worldBounds.copy(incoming);
    },
    /** @param {(seconds: number) => boolean} [tick] */
    present(tick) {
      worldTick = tick;
      worldStarted = performance.now();
      if (worldTick || tween || (follow && !follow.suspended)) requestFrame();
      else {
        cancelAnimationFrame(frame);
        frame = undefined;
      }
      draw();
    },
    fit({ world = false } = {}) {
      if (world && !visibleBounds.isEmpty()) {
        frameBounds(visibleBounds);
        return;
      }
      const bounds = new Box3().setFromObject(focus);
      if (bounds.isEmpty()) return;
      frameBounds(bounds.getBoundingSphere(sphere));
    },
    /** @param {number} x @param {number} y */
    pick(x, y) {
      if (!selectable) return undefined;
      const { left, top, width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return undefined;
      pointer.set((x - left) * 2 / width - 1, 1 - (y - top) * 2 / height);
      raycaster.setFromCamera(pointer, camera);
      if (selectable.meshPicking) {
        raycaster.near = camera.near;
        raycaster.far = camera.far;
        return raycaster.intersectObjects(selectable.objects(), false)[0]?.object.name;
      }
      let closest = camera.far;
      let id;
      for (const object of selectable.objects()) {
        if (!raycaster.ray.intersectSphere(boundsFor(object), hit)) continue;
        const distance = camera.position.distanceTo(hit);
        if (distance < camera.near || distance >= closest) continue;
        closest = distance;
        id = object.name;
      }
      return id;
    },
    /** @param {string | undefined} id */
    select(id) {
      if (id === selection) return;
      selection = id;
      draw();
    },
    focusSelection() {
      const object = selection && selectable?.get(selection);
      if (!object) return false;
      const { center, radius } = boundsFor(object);
      flyTo(center, framingOffset(radius, 1.65), true);
      return true;
    },
    recenter(position) {
      flyTo(new Vector3().fromArray(position), new Vector3().subVectors(camera.position, controls.target));
    },
    follow(id) {
      if (id === undefined) {
        follow = undefined;
        return;
      }
      tween = undefined;
      if (follow?.id !== id) follow = { id };
      if (follow.suspended) follow.sampleTime = undefined;
      follow.suspended = false;
      requestFrame();
    },
    suspendFollow() {
      if (follow) follow.suspended = true;
    },
    positionOf(id) {
      return selectable?.get(id)?.getWorldPosition(destination).toArray();
    },
    onViewChange(observe) {
      observers.add(observe);
      observe(camera.position, controls.target);
      return () => observers.delete(observe);
    },
    onManualNavigation(observe) {
      manualObservers.add(observe);
      return () => manualObservers.delete(observe);
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.removeEventListener('change', controlsChanged);
      observers.clear();
      manualObservers.clear();
      controls.dispose();
      marker.geometry.dispose();
      marker.material.dispose();
      renderer.dispose();
    },
  };
}
