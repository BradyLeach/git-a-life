import { DirectionalLight, Fog, Group, HemisphereLight, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { seedFor } from './batches.mjs';
import { createOccupancy } from './occupancy.mjs';
import config from './theme.json' with { type: 'json' };

const { art } = config;
const treeColors = ['#5d874c', '#70974d', '#3e795e', '#94a85b', '#658743'];

function square(x, z, radius) {
  return { minX: x - radius, minZ: z - radius, maxX: x + radius, maxZ: z + radius };
}

function addTree(batch, x, z, seed) {
  const tint = treeColors[seed % treeColors.length];
  const height = 0.34 + ((seed >>> 6) % 24) / 100;
  const width = height * (0.7 + ((seed >>> 13) % 15) / 100);
  batch.add('cylinder', 'matte', '#73543b', [x, height * 0.26, z], [0.047, height * 0.52, 0.047]);
  if (seed % 4 === 0) {
    batch.add('cone', 'matte', tint, [x, height * 0.66, z], [width, height * 0.76, width]);
  } else {
    batch.add('crown', 'matte', tint, [x, height * 0.72, z], [width, height * 0.76, width], 0, [0, seed % 6, 0]);
  }
  batch.add('disc', 'contact', '#405135', [x, 0.002, z], [width * 1.55, 1, width * 1.45]);
}

function landscape(entities, region, batch) {
  const space = createOccupancy();
  function occupy(bounds) { space.add({ bounds }); }
  for (const { position: [x, , z], lot, extent, access } of entities) {
    if (lot) occupy(square(x, z, lot.size / 2 + 0.07));
    if (extent) occupy(square(x, z, 0.28));
    if (access) {
      const { stop, entrance } = access;
      occupy({ minX: Math.min(stop.x, entrance.x) - 0.045, maxX: Math.max(stop.x, entrance.x) + 0.045,
        minZ: Math.min(stop.z, entrance.z) - 0.045, maxZ: Math.max(stop.z, entrance.z) + 0.045 });
    }
  }
  for (const { a, b, type } of region.roadSegments) {
    const radius = config.roads[type].width / 2 + 0.075;
    occupy({ minX: Math.min(a.x, b.x) - radius, maxX: Math.max(a.x, b.x) + radius,
      minZ: Math.min(a.z, b.z) - radius, maxZ: Math.max(a.z, b.z) + radius });
  }

  const { minX, minZ, maxX, maxZ } = region.extent;
  const stride = Math.max(1, 2 ** Math.ceil(Math.log2(Math.max(maxX - minX, maxZ - minZ) / 48)));
  for (let row = Math.floor(minZ / stride) - 1; row <= Math.ceil(maxZ / stride) + 1; row++) {
    for (let column = Math.floor(minX / stride) - 1; column <= Math.ceil(maxX / stride) + 1; column++) {
      const seed = seedFor(`${column * stride},${row * stride}`);
      if (seed % 11 >= 7) continue;
      const x = column * stride + (((seed >>> 9) % 57) - 28) / 100;
      const z = row * stride + (((seed >>> 17) % 57) - 28) / 100;
      const park = seed % 11 === 0 && !space.blocked(square(x, z, 0.52));
      const radius = park ? 0.52 : 0.22;
      const plot = square(x, z, radius);
      if (space.blocked(plot)) continue;
      occupy(plot);
      if (park) {
        batch.add('box', 'matte', art.park, [x, 0.001, z], [0.95, 0.013, 0.85]);
        batch.add('box', 'matte', art.paving, [x, 0.01, z], [0.13, 0.005, 0.81]);
        batch.add('box', 'matte', '#a77353', [x + 0.18, 0.072, z - 0.16], [0.07, 0.032, 0.22], 1);
        addTree(batch, x - 0.25, z + 0.1, seed);
        addTree(batch, x + 0.25, z + 0.24, seed >>> 4);
      } else {
        addTree(batch, x, z, seed);
      }
    }
  }
}

export function createEnvironment() {
  const geometry = new PlaneGeometry().rotateX(-Math.PI / 2);
  const material = new MeshStandardMaterial({ color: art.grass, roughness: 1 });
  const ground = new Mesh(geometry, material);
  ground.name = 'Metropolis terrain';
  ground.position.y = -0.009;
  ground.receiveShadow = true;
  ground.visible = false;
  const fog = new Fog(config.background, 12, 72);
  const lighting = new Group();
  const sun = new DirectionalLight(art.sun, 2.3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.normalBias = 0.014;
  sun.shadow.bias = -0.00015;
  sun.shadow.radius = 2.5;
  sun.shadow.autoUpdate = false;
  lighting.add(new HemisphereLight(art.sky, art.bounce, 1.65), sun, sun.target);

  return {
    ground, fog, lighting,
    update(entities, roadNetwork, batch) {
      const region = entities.find(({ roadSegments }) => roadSegments);
      ground.visible = Boolean(region);
      if (!region) return;
      const { minX, minZ, maxX, maxZ } = region.extent;
      const x = (minX + maxX) / 2, z = (minZ + maxZ) / 2;
      const span = Math.max(maxX - minX, maxZ - minZ, 4);
      const height = entities.reduce((tallest, { building }) => Math.max(tallest, building?.height ?? 0), 0);
      const range = span * 0.86 + height * 0.65 + 1;
      ground.position.set(x, -0.009, z);
      ground.scale.setScalar(span * 8 + 40);
      fog.near = span * 1.16 + 4;
      fog.far = span * 4.4 + 20;
      sun.target.position.set(x, 0, z);
      sun.position.set(x - range * 0.8, range * 1.25 + height, z + range * 0.65);
      const camera = sun.shadow.camera;
      camera.left = camera.bottom = -range;
      camera.right = camera.top = range;
      camera.far = range * 5 + height;
      camera.updateProjectionMatrix();
      sun.shadow.needsUpdate = true;
      landscape(entities, region, batch);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      sun.shadow.dispose();
    },
  };
}
