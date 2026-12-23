import { BoxGeometry, Color, ConeGeometry, CylinderGeometry, DataTexture, Euler, ExtrudeGeometry, Group,
  IcosahedronGeometry, InstancedMesh, Matrix4, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry,
  Quaternion, Shape, Vector3 } from 'three';

export function seedFor(value) {
  let seed = 2166136261;
  for (let index = 0; index < value.length; index++) seed = Math.imul(seed ^ value.charCodeAt(index), 16777619);
  return seed >>> 0;
}

function roofGeometry() {
  const profile = new Shape();
  profile.moveTo(-0.5, -0.5);
  profile.lineTo(0.5, -0.5);
  profile.lineTo(0, 0.5);
  profile.closePath();
  return new ExtrudeGeometry(profile, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5);
}

function contactTexture() {
  const size = 32;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = (y * size + x) * 4;
      const radius = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5) * 2;
      pixels.set([255, 255, 255, Math.round(255 * Math.max(0, 1 - radius ** 2) ** 2)], index);
    }
  }
  const texture = new DataTexture(pixels, size, size);
  texture.needsUpdate = true;
  return texture;
}

export function createBatches() {
  const group = new Group();
  group.name = 'Metropolis detail batches';
  const texture = contactTexture();
  const geometries = {
    box: new BoxGeometry(), roof: roofGeometry(), hip: new ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4),
    crown: new IcosahedronGeometry(0.5, 1), cone: new ConeGeometry(0.5, 1, 7),
    cylinder: new CylinderGeometry(0.5, 0.5, 1, 10), disc: new PlaneGeometry().rotateX(-Math.PI / 2),
  };
  const materials = {
    matte: new MeshStandardMaterial({ roughness: 0.9, flatShading: true }),
    glass: new MeshStandardMaterial({ roughness: 0.4, metalness: 0.08 }),
    contact: new MeshBasicMaterial({ map: texture, opacity: 0.38, transparent: true, depthWrite: false }),
  };
  const groups = new Map();
  const pending = new Set();
  const matrix = new Matrix4(), translation = new Vector3(), scale = new Vector3();
  const rotation = new Euler(), orientation = new Quaternion(), color = new Color();
  const enoughDetail = (detail, pixelsPerUnit) => pixelsPerUnit >= (detail === 2 ? 45 : 20);

  function clear() {
    for (const mesh of group.children) mesh.dispose();
    group.clear();
    groups.clear();
    pending.clear();
  }

  function createMesh({ shape, material, detail, parts }) {
    const mesh = new InstancedMesh(geometries[shape], materials[material], parts.length);
    mesh.name = `${shape} ${material} detail ${detail}`;
    mesh.userData.detail = detail;
    mesh.castShadow = material !== 'contact' && detail === 0;
    mesh.receiveShadow = material !== 'contact';
    for (const [index, { tint, position, dimensions, angles }] of parts.entries()) {
      rotation.set(...(angles ?? [0, 0, 0]));
      orientation.setFromEuler(rotation);
      matrix.compose(translation.fromArray(position), orientation, scale.fromArray(dimensions));
      mesh.setMatrixAt(index, matrix);
      mesh.setColorAt(index, color.set(tint));
    }
    mesh.computeBoundingSphere();
    group.add(mesh);
  }

  return {
    group, clear,
    add(shape, material, tint, position, dimensions, detail = 0, angles) {
      const cellX = Math.floor(position[0] / 12), cellZ = Math.floor(position[2] / 12);
      const key = `${shape}/${material}/${detail}/${cellX}/${cellZ}`;
      if (!groups.has(key)) groups.set(key, { shape, material, detail, parts: [],
        center: new Vector3((cellX + 0.5) * 12, 2, (cellZ + 0.5) * 12) });
      groups.get(key).parts.push({ tint, position, dimensions, angles });
    },
    commit() {
      for (const entry of groups.values()) {
        if (entry.detail) pending.add(entry);
        else createMesh(entry);
      }
      groups.clear();
    },
    prepareFrame(camera, projection) {
      for (const entry of pending) {
        // Use the chunk's conservative radius before allocating instance buffers for its details.
        const distance = Math.max(1, camera.position.distanceTo(entry.center) - 10);
        if (!enoughDetail(entry.detail, projection / distance)) continue;
        createMesh(entry);
        pending.delete(entry);
      }
      for (const mesh of group.children) {
        const { detail } = mesh.userData;
        if (!detail) continue;
        const { center, radius } = mesh.boundingSphere;
        const distance = Math.max(1, camera.position.distanceTo(center) - radius);
        mesh.visible = enoughDetail(detail, projection / distance);
      }
    },
    dispose() {
      clear();
      texture.dispose();
      for (const geometry of Object.values(geometries)) geometry.dispose();
      for (const material of Object.values(materials)) material.dispose();
    },
  };
}
