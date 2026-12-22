import {
  AdditiveBlending, BackSide, BufferGeometry, Color, DataTexture, DirectionalLight,
  Float32BufferAttribute, Group, HemisphereLight, LinearFilter, Mesh, MeshBasicMaterial,
  Points, PointsMaterial, SphereGeometry, SRGBColorSpace,
} from 'three';
import { seededRandom } from '../random.mjs';

export function glowTexture() {
  const size = 64;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const radius = Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1);
      const index = (y * size + x) * 4;
      pixels.fill(255, index, index + 3);
      pixels[index + 3] = Math.round(255 * Math.max(0, 1 - radius) ** 2.4);
    }
  }
  const texture = new DataTexture(pixels, size, size);
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** @param {string} seed */
function nebulaTexture(seed) {
  const width = 512;
  const height = 256;
  const pixels = new Uint8Array(width * height * 4);
  const phase = seededRandom(`${seed}:nebula`)() * 2 * Math.PI;

  for (let row = 0; row < height; row++) {
    const latitude = (row + 0.5) / height * Math.PI - Math.PI / 2;
    const y = Math.sin(latitude);
    const horizontal = Math.cos(latitude);
    for (let column = 0; column < width; column++) {
      const longitude = column / width * 2 * Math.PI;
      const x = Math.cos(longitude) * horizontal;
      const z = Math.sin(longitude) * horizontal;
      const dust = x * 0.23 + y * 0.83 - z * 0.51 + 0.2 * Math.sin(6 * z + phase);
      const band = Math.exp(-9 * dust * dust);
      const folds = 0.5 + 0.5 * Math.sin(10 * x + 7 * z + 3 * Math.sin(6 * y + phase));
      const threads = 0.5 + 0.5 * Math.sin(29 * x - 14 * y + 18 * z + 3 * Math.sin(13 * z));
      const clouds = band * (0.22 + 0.62 * folds ** 2 + 0.16 * threads ** 4);
      const mix = 0.5 + 0.5 * Math.sin(4 * x + 4 * z + phase);
      const index = (row * width + column) * 4;
      pixels[index] = 7 + clouds * (18 + 40 * mix);
      pixels[index + 1] = 11 + clouds * (13 + 20 * (1 - mix));
      pixels[index + 2] = 25 + clouds * (35 + 20 * mix);
      pixels[index + 3] = 255;
    }
  }

  const texture = new DataTexture(pixels, width, height);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** @param {string} seed @param {DataTexture} glow */
export function createSpace(seed, glow) {
  const backdrop = new Group();
  const nebula = nebulaTexture(seed);
  const sky = new Mesh(new SphereGeometry(650, 48, 32), new MeshBasicMaterial({
    map: nebula, side: BackSide, depthWrite: false,
  }));
  sky.renderOrder = -10;
  backdrop.add(sky);

  const random = seededRandom(`${seed}:starfield`);
  const color = new Color();
  const fields = [];
  for (const [count, size, opacity] of [[2300, 2.8, 0.48], [320, 4.8, 0.78]]) {
    const positions = [];
    const colors = [];
    for (let index = 0; index < count; index++) {
      const y = random() * 2 - 1;
      const angle = random() * 2 * Math.PI;
      const width = Math.sqrt(1 - y * y);
      positions.push(Math.cos(angle) * width * 560, y * 560, Math.sin(angle) * width * 560);
      const brightness = 0.38 + random() * 0.62;
      color.set(random() < 0.24 ? '#ffcbac' : '#b8d0ff').multiplyScalar(brightness);
      colors.push(color.r, color.g, color.b);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    const material = new PointsMaterial({
      map: glow, size, sizeAttenuation: false, opacity, vertexColors: true,
      transparent: true, depthWrite: false, blending: AdditiveBlending,
    });
    const points = new Points(geometry, material);
    points.renderOrder = -9;
    fields.push(points);
    backdrop.add(points);
  }

  const lighting = new Group();
  lighting.add(new HemisphereLight('#dbebff', '#66608d', 1.4));
  const key = new DirectionalLight('#fff1db', 2.1);
  key.position.set(3, 5, 4);
  lighting.add(key);

  return {
    backdrop,
    lighting,
    dispose() {
      sky.geometry.dispose();
      sky.material.dispose();
      nebula.dispose();
      for (const { geometry, material } of fields) {
        geometry.dispose();
        material.dispose();
      }
    },
  };
}
