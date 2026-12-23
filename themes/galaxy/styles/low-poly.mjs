import {
  AdditiveBlending, DataTexture, Group, IcosahedronGeometry, LinearFilter, LOD, Mesh, MeshBasicMaterial, Sprite, SpriteMaterial,
} from 'three';
import { seededRandom } from '../random.mjs';
import { createBlackHole } from './black-hole.mjs';
import { createNoise } from './noise.mjs';
import { createShips } from './ships.mjs';
import { glowTexture } from './space.mjs';
import { createWorldStyle } from './worlds.mjs';

function starTexture(seed) {
  const width = 128;
  const height = 64;
  const pixels = new Uint8Array(width * height * 4);
  const noise = createNoise(seed + ':stellar-photosphere');
  for (let y = 0; y < height; y++) {
    const latitude = (y + 0.5) / height * Math.PI - Math.PI / 2;
    const z = Math.sin(latitude);
    for (let x = 0; x < width; x++) {
      const longitude = x / width * Math.PI * 2;
      const a = Math.cos(latitude) * Math.sin(longitude);
      const b = Math.cos(latitude) * Math.cos(longitude);
      const flow = noise(5 * a, 5 * b, 5 * z);
      const cells = noise(16 * a + flow * 2.4, 16 * b + flow * 2.4, 16 * z);
      const grain = noise(31 * a, 31 * b, 31 * z);
      const index = (y * width + x) * 4;
      pixels[index] = 255 * (0.27 * flow + 0.57 * cells + 0.16 * grain);
      pixels[index + 3] = 255;
    }
  }
  const texture = new DataTexture(pixels, width, height);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function starMaterial(color, map, { granulation, detailFade }) {
  const material = new MeshBasicMaterial({ color });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.starMap = { value: map };
    shader.uniforms.granulation = { value: granulation };
    shader.uniforms.detailFade = { value: detailFade };
    shader.vertexShader = `
      varying vec3 starNormal;
      varying vec3 starView;
      varying vec2 starUv;
      varying float projectedSize;
      ${shader.vertexShader}
    `.replace('#include <project_vertex>', `
      #include <project_vertex>
      starNormal = normalize(normalMatrix * normal);
      starView = -mvPosition.xyz;
      starUv = uv;
      projectedSize = 0.35 * length(modelViewMatrix[0].xyz) * projectionMatrix[1][1] / max(0.01, -modelViewMatrix[3].z);
    `);
    shader.fragmentShader = `
      uniform sampler2D starMap;
      uniform float granulation;
      uniform vec2 detailFade;
      varying vec3 starNormal;
      varying vec3 starView;
      varying vec2 starUv;
      varying float projectedSize;
      ${shader.fragmentShader}
    `.replace('#include <opaque_fragment>', `
      float mu = max(dot(normalize(starNormal), normalize(starView)), 0.0);
      float detail = smoothstep(detailFade.x, detailFade.y, projectedSize);
      float temperature = 0.61;
      if (detail > 0.0) {
        float cells = texture2D(starMap, vec2(fract(starUv.x), starUv.y)).r;
        temperature += detail * granulation * (cells - 0.51) * 2.2;
      }
      outgoingLight = mix(outgoingLight * (0.53 + 0.54 * mu), vec3(1.0), clamp(temperature * mu, 0.0, 1.0));
      #include <opaque_fragment>
    `);
  };
  return material;
}

function starHalo(map, color, { minimumHaloHeight, haloOpacity }) {
  const material = new SpriteMaterial({
    map, color, opacity: haloOpacity, depthWrite: false, blending: AdditiveBlending,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.minimumHaloHeight = { value: minimumHaloHeight };
    shader.vertexShader = 'uniform float minimumHaloHeight;\n' + shader.vertexShader
      .replace('vec2 alignedPosition', `
        // Keep distant systems distinguishable from the background star field.
        float minimumScale = minimumHaloHeight * max(0.0, -mvPosition.z) * 2.0 / projectionMatrix[1][1];
        scale = max(scale, vec2(minimumScale * clamp(sqrt(scale.x / 2.3), 0.72, 1.2)));
        vec2 alignedPosition
      `);
  };
  return material;
}

export function createLowPolyStyle(style, seed, glow, sky) {
  const resources = new Set();
  const own = (resource) => {
    resources.add(resource);
    return resource;
  };
  const extensions = new Map(Object.entries(style.planets).flatMap(([kind, { extensions }]) =>
    extensions.map((extension) => [extension, kind])));
  const fileTiers = new Map(Object.entries(style.fileTiers));
  const directoryClasses = new Map(Object.entries(style.directoryClasses));

  const worlds = createWorldStyle(style, seed, own);
  const blackHole = createBlackHole(sky, style.blackHole, own);
  const ships = createShips(style, glow, own);
  const starGeometry = own(new IcosahedronGeometry(0.35, 1));
  const closeStar = own(new IcosahedronGeometry(0.35, 4));
  const photosphere = own(starTexture(seed));
  const corona = own(glowTexture(style.stars.haloFalloff));
  const starLooks = style.stars.palette.map((color) => {
    const glows = new Map(Object.entries(style.stars.magnitudeBrightness ?? {}).map(([id, brightness]) => [
      id, own(starHalo(corona, color, { ...style.stars, haloOpacity: style.stars.haloOpacity * brightness })),
    ]));
    return {
      surface: own(starMaterial(color, photosphere, style.stars)), glows,
      defaultGlow: glows.get('small') ?? own(starHalo(corona, color, style.stars)),
    };
  });
  const generators = {
    galaxy() {
      const group = new Group();
      group.add(blackHole.object());
      return group;
    },
    starSystem(random, { palette, role, directoryMagnitude }) {
      const look = starLooks[palette];
      const group = new Group();
      const variation = 1 + (2 * random() - 1) * style.stars.sizeVariation;
      const star = new LOD();
      star.addLevel(new Mesh(closeStar, look.surface), 0);
      star.addLevel(new Mesh(starGeometry, look.surface), style.stars.detailDistance, 0.1);
      star.scale.setScalar(role.coreSize * variation);
      star.rotation.set(random() * Math.PI, random() * Math.PI, 0);
      const glow = new Sprite(look.glows.get(directoryMagnitude) ?? look.defaultGlow);
      glow.scale.setScalar(role.haloSize * variation);
      group.add(star, glow);
      return group;
    },
    planet: worlds.planet,
    spaceship: ships,
  };

  return {
    appearance(kind, { path = '', fileTier, directoryClass, directoryMagnitude, domainId, regionId }) {
      if (kind === 'planet') {
        const name = path.slice(path.lastIndexOf('/') + 1);
        const dot = name.lastIndexOf('.');
        const category = (dot > 0 && extensions.get(name.slice(dot + 1).toLowerCase())) || 'other';
        const tier = fileTiers.get(fileTier) ?? fileTiers.get('medium');
        return { key: JSON.stringify([kind, category, fileTier]), label: tier.label, category, tier };
      }
      if (kind === 'starSystem') {
        const role = directoryClasses.get(directoryClass) ?? directoryClasses.get('deep');
        const group = domainId ?? regionId ?? directoryClass;
        const palette = Math.floor(seededRandom(`${seed}:domain:${group}`)() * starLooks.length);
        return { key: JSON.stringify([kind, directoryClass, directoryMagnitude, group]), label: role.label,
          palette, role, directoryMagnitude };
      }
      return { key: kind };
    },
    create(kind, id, appearance) {
      const random = seededRandom(`${seed}:${kind}:${id}`);
      return generators[kind](random, appearance);
    },
    tick: blackHole.tick,
    planetParts: worlds.parts,
    dispose() {
      for (const resource of resources) resource.dispose();
    },
  };
}
