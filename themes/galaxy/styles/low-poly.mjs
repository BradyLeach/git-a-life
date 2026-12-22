import {
  AdditiveBlending, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group,
  IcosahedronGeometry, Mesh, MeshBasicMaterial, MeshStandardMaterial, Points, PointsMaterial,
  RingGeometry, Sprite, SpriteMaterial,
} from 'three';
import { seededRandom } from '../random.mjs';

/** @param {string} seed */
function spiralGeometry(seed) {
  const random = seededRandom(`${seed}:spiral`);
  const positions = [];
  const colors = [];
  const color = new Color();
  const palette = ['#b1bbff', '#b1b3ff', '#d3aaff', '#ffe2c1'];
  for (let index = 0; index < 780; index++) {
    const radius = 0.53 * random() ** 1.5;
    const arm = index % 4;
    const angle = arm * Math.PI / 2 + radius * 13 + (random() - 0.5) * (0.4 + radius);
    const height = (random() - 0.5) * (0.09 - radius * 0.12);
    positions.push(Math.cos(angle) * radius, height, Math.sin(angle) * radius);
    color.set(palette[arm]).multiplyScalar(0.32 + random() * (0.75 - radius * 0.63));
    colors.push(color.r, color.g, color.b);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geometry;
}

/** @param {string} seed @param {number} variant @param {number} detail */
function planetGeometry(seed, variant, detail) {
  const geometry = new IcosahedronGeometry(0.41, detail);
  const random = seededRandom(`${seed}:terrain:${variant}`);
  const positions = geometry.getAttribute('position');
  const tints = [];
  for (let face = 0; face < positions.count; face += 3) {
    const tint = 0.48 + random() * 0.52;
    for (let corner = 0; corner < 3; corner++) tints.push(tint, tint, tint);
  }
  geometry.setAttribute('color', new Float32BufferAttribute(tints, 3));
  return geometry;
}

function spaceshipGeometry() {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([
    0, 0, 0.54, -0.39, 0, -0.24, 0, 0, -0.38, 0.39, 0, -0.24,
    0, 0.17, -0.08, 0, -0.095, -0.12,
  ], 3));
  geometry.setIndex([0, 4, 1, 1, 4, 2, 2, 4, 3, 3, 4, 0, 0, 1, 5, 1, 2, 5, 2, 3, 5, 3, 0, 5]);
  geometry.computeVertexNormals();
  return geometry;
}

export function createLowPolyStyle(style, seed, glow) {
  const resources = new Set();
  const planetSurfaces = new WeakMap();
  const own = (resource) => {
    resources.add(resource);
    return resource;
  };
  const extensions = new Map(Object.entries(style.planets).flatMap(([kind, { extensions }]) =>
    extensions.map((extension) => [extension, kind])));
  const fileTiers = new Map(Object.entries(style.fileTiers));
  const directoryClasses = new Map(Object.entries(style.directoryClasses));

  const spiral = own(spiralGeometry(seed));
  const spiralMaterial = own(new PointsMaterial({
    map: glow, size: 5, sizeAttenuation: false, vertexColors: true,
    transparent: true, depthWrite: false, blending: AdditiveBlending,
  }));
  const starGeometry = own(new IcosahedronGeometry(0.35, 1));
  const details = new Set(Array.from(fileTiers.values(), ({ detail }) => detail));
  const planetGeometries = new Map(Array.from(details, (detail) => [detail,
    Array.from({ length: 4 }, (_, index) => own(planetGeometry(seed, index, detail))),
  ]));
  const ringGeometry = own(new RingGeometry(0.36, 0.49, 48));
  const hullGeometry = own(spaceshipGeometry());
  const cockpitGeometry = own(new IcosahedronGeometry(0.13));

  const halo = (color, opacity) => own(new SpriteMaterial({
    map: glow, color, opacity, depthWrite: false, blending: AdditiveBlending,
  }));
  const galaxyHalo = halo('#a4a0ff', 0.9);
  const coreHalo = halo('#fff3ce', 0.95);
  const starLooks = style.stars.map((color) => ({
    surface: own(new MeshBasicMaterial({ color })), glow: halo(color, 0.82),
  }));
  const shipLooks = style.ships.map((color) => ({
    hull: own(new MeshStandardMaterial({ color, roughness: 0.55, flatShading: true })),
    glow: halo(color, 0.9),
  }));
  const cockpit = own(new MeshBasicMaterial({ color: '#e4eeff' }));
  const planetLooks = new Map(Object.entries(style.planets).map(([kind, { color }]) => [kind, {
    surface: own(new MeshStandardMaterial({
      color, vertexColors: true, flatShading: true, roughness: 0.92, emissive: color, emissiveIntensity: 0.08,
    })),
    ring: own(new MeshBasicMaterial({
      color, side: DoubleSide, transparent: true, opacity: 0.5, depthWrite: false, forceSinglePass: true,
    })),
  }]));

  const generators = {
    galaxy() {
      const group = new Group();
      const nucleus = new Sprite(galaxyHalo);
      nucleus.scale.setScalar(0.83);
      const core = new Sprite(coreHalo);
      core.scale.setScalar(0.23);
      group.add(nucleus, core, new Points(spiral, spiralMaterial));
      return group;
    },
    starSystem(random, appearance) {
      const look = starLooks[appearance.palette];
      const group = new Group();
      const star = new Mesh(starGeometry, look.surface);
      star.rotation.set(random() * Math.PI, random() * Math.PI, 0);
      const glow = new Sprite(look.glow);
      glow.scale.setScalar(1.62);
      group.add(star, glow);
      return group;
    },
    planet(random, { category, tier }) {
      const look = planetLooks.get(category);
      const group = new Group();
      const ringChance = random();
      const withRing = tier.rings === 'always' || (tier.rings === 'seeded' && ringChance < 0.32);
      const variants = planetGeometries.get(tier.detail);
      const geometry = variants[Math.floor(random() * variants.length)];
      const surface = new Mesh(geometry, look.surface);
      surface.rotation.set(random() * Math.PI, random() * Math.PI, random() * Math.PI);
      surface.visible = false;
      planetSurfaces.set(group, surface);
      if (withRing) {
        surface.scale.setScalar(0.79);
        const ring = new Mesh(ringGeometry, look.ring);
        ring.rotation.set(-Math.PI / 2 + 0.24, 0, random() * Math.PI);
        group.add(ring);
      } else if (tier.form === 'asteroid') {
        surface.scale.set(0.98, 0.64, 0.82);
      }
      group.add(surface);
      return group;
    },
    spaceship(random) {
      const look = shipLooks[Math.floor(random() * shipLooks.length)];
      const group = new Group();
      const window = new Mesh(cockpitGeometry, cockpit);
      window.position.set(0, 0.125, 0.045);
      window.scale.set(0.55, 0.56, 1.06);
      const exhaust = new Sprite(look.glow);
      exhaust.position.set(0, 0, -0.38);
      exhaust.scale.setScalar(0.7);
      group.add(new Mesh(hullGeometry, look.hull), window, exhaust);
      group.rotation.y = random() * 2 * Math.PI;
      return group;
    },
  };

  return {
    appearance(kind, { path = '', fileTier, directoryClass, domainId }) {
      if (kind === 'planet') {
        const name = path.slice(path.lastIndexOf('/') + 1);
        const dot = name.lastIndexOf('.');
        const category = (dot > 0 && extensions.get(name.slice(dot + 1).toLowerCase())) || 'other';
        const tier = fileTiers.get(fileTier) ?? fileTiers.get('medium');
        return { key: JSON.stringify([kind, category, fileTier]), label: tier.label, category, tier };
      }
      if (kind === 'starSystem') {
        const role = directoryClasses.get(directoryClass) ?? directoryClasses.get('deep');
        const palette = domainId ? Math.floor(seededRandom(`${seed}:domain:${domainId}`)() * starLooks.length) : role.palette;
        return { key: JSON.stringify([kind, directoryClass, domainId]), label: role.label, palette };
      }
      return { key: kind };
    },
    create(kind, id, appearance) {
      const random = seededRandom(`${seed}:${kind}:${id}`);
      return generators[kind](random, appearance);
    },
    planetSurface(object) {
      return planetSurfaces.get(object);
    },
    dispose() {
      for (const resource of resources) resource.dispose();
    },
  };
}
