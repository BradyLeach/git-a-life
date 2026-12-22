import {
  Box3, BufferGeometry, Color, LineBasicMaterial, LineLoop, PerspectiveCamera, Raycaster,
  Scene, Sphere, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/**
 * @typedef {import('three').Object3D} Object3D
 * @typedef {{content: Object3D, focus?: Object3D, backdrop?: Object3D, lighting?: Object3D,
 *   background?: string, cameraOptions?: {direction?: number[], fov?: number, far?: number,
 *   fitPadding?: number}, selectable?: {objects: () => Object3D[], get: (id: string) => Object3D | undefined}}} Presentation
 */

/** @param {HTMLCanvasElement} canvas @param {Presentation} presentation */
export function createRenderer(canvas, presentation) {
  const { content, focus = content, backdrop, lighting, selectable,
    background = '#10161e', cameraOptions = {} } = presentation;
  const { direction = [8, 6, 11], fov = 42, far = 1000, fitPadding = 1.3 } = cameraOptions;
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  const scene = new Scene();
  scene.background = new Color(background);
  scene.add(content);
  if (backdrop) scene.add(backdrop);
  if (lighting) scene.add(lighting);

  const camera = new PerspectiveCamera(fov, 1, 0.05, far);
  camera.position.fromArray(direction).setLength(15);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 0.2;
  controls.listenToKeyEvents(canvas);
  let frame;
  let selection;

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

  function boundsFor(object) {
    object.getWorldPosition(sphere.center);
    sphere.radius = Math.abs(object.scale.x) / 2;
    return sphere;
  }

  const draw = () => {
    if (backdrop) backdrop.position.copy(camera.position);
    const object = selection && selectable?.get(selection);
    marker.visible = Boolean(object);
    if (object) {
      const { center, radius } = boundsFor(object);
      marker.position.copy(center);
      marker.quaternion.copy(camera.quaternion);
      marker.scale.setScalar(radius * 1.28);
    }
    renderer.render(scene, camera);
  };
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    draw();
  };
  controls.addEventListener('change', draw);
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  function frameBounds({ center, radius }, padding = fitPadding) {
    const vertical = camera.fov * Math.PI / 360;
    const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
    const distance = Math.max(1, radius) * padding / Math.sin(Math.min(vertical, horizontal));
    const direction = new Vector3().subVectors(camera.position, controls.target).normalize();
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(direction, distance);
    camera.far = Math.max(far, distance + radius * 8);
    camera.updateProjectionMatrix();
    controls.update();
    draw();
  }

  return {
    /** @param {(seconds: number) => boolean} [tick] */
    present(tick) {
      cancelAnimationFrame(frame);
      draw();
      if (!tick) return;

      const start = performance.now();
      function advance(now) {
        const more = tick(Math.max(0, now - start) / 1000);
        draw();
        if (more) frame = requestAnimationFrame(advance);
      }
      frame = requestAnimationFrame(advance);
    },
    fit() {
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
      if (object) frameBounds(boundsFor(object), 1.65);
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.removeEventListener('change', draw);
      controls.dispose();
      marker.geometry.dispose();
      marker.material.dispose();
      renderer.dispose();
    },
  };
}
