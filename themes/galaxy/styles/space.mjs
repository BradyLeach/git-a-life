import {
  AdditiveBlending, BackSide, BufferGeometry, Color, DataTexture, DirectionalLight,
  Float32BufferAttribute, Group, HemisphereLight, LinearFilter, Mesh, MeshBasicMaterial,
  Points, PointsMaterial, RepeatWrapping, SphereGeometry, SRGBColorSpace,
} from 'three';
import { seededRandom } from '../random.mjs';
import { createNoise } from './noise.mjs';

export function glowTexture(falloff = 2.4) {
  const size = 64;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const radius = Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1);
      const index = (y * size + x) * 4;
      pixels.fill(255, index, index + 3);
      pixels[index + 3] = Math.round(255 * Math.max(0, 1 - radius) ** falloff);
    }
  }
  const texture = new DataTexture(pixels, size, size);
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function nebulaTexture(seed, background, { cloudColors, intensity }) {
  const width = 512;
  const height = 256;
  const pixels = new Uint8Array(width * height * 4);
  const noise = createNoise(seed + ':nebula');
  const displayColor = (hex) => new Color(hex).getRGB(new Color(), SRGBColorSpace);
  const base = displayColor(background);
  const [cool, warm] = cloudColors.map(displayColor);
  const cloudColor = new Color();
  const longitude = Array.from({ length: width }, (_, column) => {
    const angle = column / width * 2 * Math.PI;
    return [Math.cos(angle), Math.sin(angle)];
  });

  for (let row = 0; row < height; row++) {
    const latitude = (row + 0.5) / height * Math.PI - Math.PI / 2;
    const y = Math.sin(latitude);
    const horizontal = Math.cos(latitude);
    for (let column = 0; column < width; column++) {
      const [cosine, sine] = longitude[column];
      const x = cosine * horizontal;
      const z = sine * horizontal;
      const sweep = x * 0.32 + y * 0.69 - z * 0.58 + 0.35 * (noise(2 * x, 2 * y, 2 * z) - 0.5);
      const band = Math.exp(-8 * sweep * sweep);
      const billows = noise(4 * x, 4 * y, 4 * z);
      const wisps = noise(11 * x + 3 * billows, 16 * sweep, 11 * z);
      const filaments = noise(28 * x, 34 * sweep, 28 * z);
      const clouds = Math.min(1, intensity * band * (0.12 + 0.88 * (billows * 0.58 + wisps * 0.42) ** 2)
        * (0.5 + 0.5 * filaments));
      const hue = Math.min(1, Math.max(0, 2.2 * (noise(2 * x + 5, 2 * y, 2 * z) - 0.27)));
      cloudColor.copy(cool).lerp(warm, hue);
      const index = (row * width + column) * 4;
      pixels[index] = 255 * (base.r + clouds * (cloudColor.r - base.r));
      pixels[index + 1] = 255 * (base.g + clouds * (cloudColor.g - base.g));
      pixels[index + 2] = 255 * (base.b + clouds * (cloudColor.b - base.b));
      pixels[index + 3] = 255;
    }
  }

  const texture = new DataTexture(pixels, width, height);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** @param {string} seed @param {DataTexture} glow */
export function createSpace(seed, glow, { background, lighting: look, sky: { starColors, starLayers, ...clouds } }) {
  const backdrop = new Group();
  const nebula = nebulaTexture(seed, background, clouds);
  const sky = new Mesh(new SphereGeometry(650, 48, 32), new MeshBasicMaterial({
    map: nebula, side: BackSide, depthWrite: false,
  }));
  sky.renderOrder = -10;
  backdrop.add(sky);

  const random = seededRandom(`${seed}:starfield`);
  const color = new Color();
  const fields = [];
  for (const { count, size, opacity } of starLayers) {
    const positions = [];
    const colors = [];
    for (let index = 0; index < count; index++) {
      const y = random() * 2 - 1;
      const angle = random() * 2 * Math.PI;
      const width = Math.sqrt(1 - y * y);
      positions.push(Math.cos(angle) * width * 560, y * 560, Math.sin(angle) * width * 560);
      const brightness = 0.38 + random() * 0.62;
      color.set(starColors[Math.floor(random() * starColors.length)]).multiplyScalar(brightness);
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
  lighting.add(new HemisphereLight(look.sky, look.ground, look.fill));
  const key = new DirectionalLight(look.keyColor, look.keyIntensity);
  key.position.fromArray(look.keyDirection);
  lighting.add(key);

  return {
    backdrop,
    lighting,
    skyTexture: nebula,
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
