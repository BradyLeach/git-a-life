import {
  Color, DataTexture, DoubleSide, Float32BufferAttribute, Group, IcosahedronGeometry, LinearFilter,
  LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, MeshStandardMaterial, RingGeometry,
} from 'three';
import { createNoise } from './noise.mjs';

const surfaceRadius = 0.41;
const tileWidth = 256;
const mapHeight = 128;
const surfaceKinds = ['ocean', 'gas', 'ice', 'volcanic', 'rock'];
const clamp = (value) => Math.min(1, Math.max(0, value));

function surfaceAtlas(seed, { oceanColor, landColor, iceColor, lavaColor }) {
  const width = tileWidth * surfaceKinds.length;
  const pixels = new Uint8Array(width * mapHeight * 4);
  const noise = createNoise(seed + ':surface-atlas');
  const ocean = new Color(oceanColor);
  const land = new Color(landColor);
  const ice = new Color(iceColor);
  const lava = new Color(lavaColor);
  const stone = new Color('#938d94');
  const cloud = new Color('#fff5df');
  const color = new Color();
  const directions = Array.from({ length: tileWidth }, (_, column) => {
    const longitude = column / (tileWidth - 1) * 2 * Math.PI;
    return [Math.cos(longitude), Math.sin(longitude)];
  });
  for (const [variant, kind] of surfaceKinds.entries()) {
    for (let row = 0; row < mapHeight; row++) {
      const latitude = (row + 0.5) / mapHeight * Math.PI - Math.PI / 2;
      const y = Math.sin(latitude);
      const widthAtLatitude = Math.cos(latitude);
      for (const [column, [cosine, sine]] of directions.entries()) {
        const x = widthAtLatitude * cosine;
        const z = widthAtLatitude * sine;
        const offset = variant * 7;
        const broad = noise(2.6 * x + offset, 2.6 * y, 2.6 * z);
        const ridges = noise(7 * x + 2 * broad + offset, 7 * y, 7 * z);
        const grain = noise(26 * x + offset, 26 * y, 26 * z);
        const winds = noise(9 * x + 1.5 * broad, 14 * y, 9 * z);
        const elevation = 0.72 * broad + 0.28 * ridges;
        let clouds = 0;
        if (kind === 'ocean') {
          const continents = clamp((elevation + 0.037 * grain - 0.49) * 43);
          const shallow = clamp((elevation - 0.41) * 8);
          const frost = clamp((Math.abs(y) + 0.19 * ridges - 0.85) * 10);
          color.copy(ocean).lerp(ice, shallow * 0.24).lerp(land, continents * (0.65 + 0.35 * ridges)).lerp(ice, frost);
          clouds = clamp((0.61 * winds + 0.33 * ridges + 0.06 * grain - 0.52) * 4.2) * (0.51 + 0.49 * grain);
        } else if (kind === 'gas') {
          const belt = 0.5 + 0.5 * Math.sin(29 * y + 4 * broad + 1.65 * ridges);
          const stripes = 0.5 + 0.5 * Math.sin(95 * y + 6 * winds);
          color.copy(land).lerp(cloud, 0.72 * belt).lerp(ocean, (1 - belt) * winds * 0.43)
            .multiplyScalar(0.63 + 0.26 * belt + 0.11 * stripes);
          clouds = clamp((stripes * 0.39 + winds * 0.61 - 0.56) * 2.2) * 0.48;
        } else if (kind === 'ice') {
          const fracture = 1 - clamp(Math.abs(ridges - 0.49) * 31);
          color.copy(ice).lerp(ocean, fracture * 0.68 + 0.27 * (1 - broad));
          clouds = clamp((winds - 0.55) * 2.4) * 0.4;
        } else if (kind === 'volcanic') {
          const fissure = 1 - clamp(Math.abs(0.7 * ridges + 0.3 * grain - 0.52) * 15);
          color.copy(stone).multiplyScalar(0.27 + 0.4 * broad).lerp(lava, fissure * (0.24 + 0.61 * broad));
          clouds = clamp((winds - 0.6) * 3.2) * 0.3;
        } else {
          const bowls = clamp((ridges - 0.33) * 4.6);
          const rims = Math.exp(-(((ridges - 0.39) * 19) ** 2));
          color.copy(stone).multiplyScalar(0.26 + 0.39 * bowls + 0.27 * rims + 0.2 * grain);
        }
        color.multiplyScalar(0.85 + 0.15 * grain);
        const index = (row * width + tileWidth * variant + column) * 4;
        pixels[index] = 255 * clamp(color.r);
        pixels[index + 1] = 255 * clamp(color.g);
        pixels[index + 2] = 255 * clamp(color.b);
        pixels[index + 3] = 255 * clouds;
      }
    }
  }
  const texture = new DataTexture(pixels, width, mapHeight);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function surfaceGeometry(noise, variant, detail, contrast, rocky = false) {
  const geometry = new IcosahedronGeometry(surfaceRadius, detail);
  const positions = geometry.getAttribute('position');
  const colors = [];
  for (let index = 0; index < positions.count; index++) {
    const x = positions.getX(index) / surfaceRadius;
    const y = positions.getY(index) / surfaceRadius;
    const z = positions.getZ(index) / surfaceRadius;
    const relief = noise(4 * x + variant * 7, 4 * y, 4 * z);
    if (rocky) {
      const radius = surfaceRadius * (0.86 + 0.15 * relief);
      positions.setXYZ(index, x * radius, y * radius, z * radius);
    }
    const shade = 1 - contrast * (0.25 - 0.27 * relief);
    colors.push(shade, shade * 0.97, shade);
  }
  if (rocky) geometry.computeVertexNormals();
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setAttribute('variant', new Float32BufferAttribute(new Float32Array(positions.count).fill(variant), 1));
  return geometry;
}

function createRings(bands, own) {
  if (!bands.length) return undefined;
  const inner = Math.min(...bands.map(([start]) => start));
  const outer = Math.max(...bands.map(([, end]) => end));
  const geometry = own(new RingGeometry(inner, outer, 48));
  const uv = geometry.getAttribute('uv');
  const position = geometry.getAttribute('position');
  for (let index = 0; index < uv.count; index++) {
    const radius = Math.hypot(position.getX(index), position.getY(index));
    uv.setXY(index, (radius - inner) / (outer - inner), 0.5);
  }

  const width = 512;
  const pixels = new Uint8Array(width * 4);
  for (let index = 0; index < width; index++) {
    const radius = inner + (outer - inner) * (index + 0.5) / width;
    const band = bands.find(([start, end]) => radius >= start && radius <= end);
    if (!band) continue;
    const [start, end, brightness] = band;
    const t = (radius - start) / (end - start);
    const ridges = 0.5 + 0.5 * Math.sin(index * 0.54 + 1.4 * Math.cos(index * 0.083));
    const dust = 0.5 + 0.5 * Math.sin(index * 1.77);
    const tint = Math.min(1, 0.37 + brightness * (0.38 + 0.34 * ridges + 0.13 * dust));
    const edge = clamp(Math.min(t, 1 - t) * 14);
    pixels.set([255 * tint, 255 * tint * (0.82 + 0.18 * ridges),
      255 * tint * (0.77 + 0.23 * dust), 255 * edge * (0.55 + 0.45 * ridges)], index * 4);
  }
  const map = own(new DataTexture(pixels, width, 1));
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return { geometry, map };
}

function planetMaterial(color, map, options, moon = false) {
  const { atmosphereColor, atmosphereStrength, atmosphereFade, surfaceFade, cloudStrength, moonFade } = options;
  const material = new MeshStandardMaterial({ color, vertexColors: true, roughness: moon ? 1 : 0.86 });
  const tint = new Color(color).lerp(new Color(atmosphereColor), 0.7).multiplyScalar(atmosphereStrength);
  material.customProgramCacheKey = () => moon ? 'galaxy-moon' : 'galaxy-world';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.atmosphereTint = { value: tint };
    shader.uniforms.atmosphereFade = { value: atmosphereFade };
    shader.uniforms.surfaceFade = { value: surfaceFade };
    shader.uniforms.cloudStrength = { value: cloudStrength };
    shader.uniforms.worldMap = { value: map };
    shader.uniforms.moonFade = { value: moonFade };
    shader.vertexShader = `
      attribute float variant;
      uniform vec2 atmosphereFade;
      uniform vec2 surfaceFade;
      uniform vec2 moonFade;
      varying vec2 surfaceUv;
      varying vec3 limbNormal;
      varying float limbStrength;
      varying float surfaceStrength;
      varying float textureKind;
      ${shader.vertexShader}
    `.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      vec4 center = modelViewMatrix * instanceMatrix[3];
      float height = ${surfaceRadius} * length(instanceMatrix[0].xyz) * projectionMatrix[1][1]
        / max(-center.z, 0.001);
      ${moon ? 'transformed *= smoothstep(moonFade.x, moonFade.y, height);' : ''}
      limbStrength = step(variant, 3.5) * smoothstep(atmosphereFade.x, atmosphereFade.y, height);
      limbNormal = normalize(mat3(modelViewMatrix) * mat3(instanceMatrix) * normal);
      surfaceStrength = smoothstep(surfaceFade.x, surfaceFade.y, height);
      surfaceUv = uv;
      textureKind = variant;
    `);
    shader.fragmentShader = `
      uniform vec3 atmosphereTint;
      uniform sampler2D worldMap;
      uniform float cloudStrength;
      varying vec2 surfaceUv;
      varying vec3 limbNormal;
      varying float limbStrength;
      varying float surfaceStrength;
      varying float textureKind;
      ${shader.fragmentShader}
    `.replace('#include <color_fragment>', `
      #include <color_fragment>
      if (surfaceStrength > 0.0) {
        float atlasX = (textureKind + (fract(surfaceUv.x) * ${(tileWidth - 1).toFixed(1)} + 0.5) / ${tileWidth.toFixed(1)})
          / ${surfaceKinds.length.toFixed(1)};
        vec4 terrain = texture2D(worldMap, vec2(atlasX, surfaceUv.y));
        vec3 palette = diffuseColor.rgb;
        vec3 ground = mix(terrain.rgb * (0.57 + palette * 0.7), palette * (0.64 + 0.53 * terrain.rgb), 0.36);
        ground = mix(ground, vec3(0.78, 0.86, 0.94), terrain.a * cloudStrength);
        diffuseColor.rgb = mix(palette, ground, surfaceStrength);
      }
    `).replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      float limb = 1.0 - max(dot(normalize(limbNormal), normalize(vViewPosition)), 0.0);
      totalEmissiveRadiance += atmosphereTint * limbStrength * limb * limb * (0.35 + 0.65 * limb);
    `);
  };
  return material;
}

export function createWorldStyle(style, seed, own) {
  const { fileTiers, worlds, planets } = style;
  const parts = new WeakMap();
  const noise = createNoise(seed + ':relief');
  const atlas = own(surfaceAtlas(seed, worlds));
  const details = new Set(Object.values(fileTiers).filter(({ form }) => form !== 'asteroid').map(({ detail }) => detail));
  const geometries = new Map(Array.from(details, (detail) => [detail,
    surfaceKinds.slice(0, -1).map((_, variant) => own(surfaceGeometry(noise, variant, detail, worlds.terrainContrast))),
  ]));
  const asteroid = own(surfaceGeometry(noise, 4, 0, 0.72, true));
  const rings = createRings(worlds.ringBands, own);
  const moonShape = own(surfaceGeometry(noise, 4, 1, 0.5, true));
  const moonSurface = own(planetMaterial(worlds.moonColor, atlas, worlds, true));
  const looks = new Map(Object.entries(planets).map(([kind, { color }]) => [kind, {
    surface: own(planetMaterial(color, atlas, worlds)),
    ring: rings && own(new MeshBasicMaterial({
      color: new Color(color).lerp(new Color('#e9ccac'), 0.43), map: rings.map,
      side: DoubleSide, alphaTest: 0.3, alphaToCoverage: true,
    })),
  }]));

  return {
    parts: (object) => parts.get(object),
    planet(random, { category, tier }) {
      const group = new Group();
      const look = looks.get(category);
      const ringed = random() < tier.ringChance && rings;
      const variants = geometries.get(tier.detail);
      const choice = Math.floor(random() * (variants?.length ?? 1));
      const surface = new Mesh(tier.form === 'asteroid' ? asteroid : variants[choice], look.surface);
      surface.rotation.set(random() * Math.PI, random() * Math.PI, random() * Math.PI);
      const meshes = [surface];
      group.userData.impactRadius = surfaceRadius;


      if (ringed) {
        surface.scale.setScalar(0.79);
        group.userData.impactRadius *= 0.79;
        const ring = new Mesh(rings.geometry, look.ring);
        ring.rotation.set(-Math.PI / 2 + 0.3, 0, random() * Math.PI);
        meshes.push(ring);
      } else if (tier.form === 'asteroid') {
        surface.scale.set(0.98, 0.64, 0.82);
        group.userData.impactRadius *= 0.78;
      }

      const [minMoons, maxMoons] = tier.moons;
      const moonCount = minMoons + Math.floor(random() * (maxMoons - minMoons + 1));
      const phase = random() * Math.PI * 2;
      for (let index = 0; index < moonCount; index++) {
        const angle = phase + index * Math.PI * 0.85;
        const moon = new Mesh(moonShape, moonSurface);
        moon.position.set(0.35 * Math.cos(angle), (index % 2 ? -1 : 1) * 0.25, 0.35 * Math.sin(angle));
        moon.rotation.set(angle, phase, 0);
        moon.scale.setScalar(0.075 + random() * 0.042);
        meshes.push(moon);
      }

      for (const mesh of meshes) {
        mesh.visible = false;
        group.add(mesh);
      }
      parts.set(group, meshes);
      return group;
    },
  };
}
