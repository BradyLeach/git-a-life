import { DynamicDrawUsage, Group, InstancedMesh, Matrix4 } from 'three';

export function createPlanetSurfaces() {
  const group = new Group();
  const batches = new Map();
  const local = new Matrix4();
  const worldToGroup = new Matrix4();

  function remove(key, mesh) {
    mesh.removeFromParent();
    mesh.dispose();
    batches.delete(key);
  }

  function refresh() {
    group.updateWorldMatrix(true, false);
    worldToGroup.copy(group.matrixWorld).invert();
    for (const [key, { mesh, surfaces }] of batches) {
      let count = 0;
      for (const surface of surfaces) {
        // Departing planets detach from the scene when their animation ends.
        if (!surface.parent?.parent) continue;
        surface.updateWorldMatrix(true, false);
        mesh.setMatrixAt(count, local.multiplyMatrices(worldToGroup, surface.matrixWorld));
        surfaces[count++] = surface;
      }
      surfaces.length = count;
      if (!count) {
        remove(key, mesh);
        continue;
      }
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  return {
    group,
    /** @param {import('three').Mesh[]} surfaces */
    update(surfaces) {
      const groups = new Map();
      for (const surface of surfaces) {
        const key = `${surface.geometry.id}:${surface.material.id}`;
        const matching = groups.get(key);
        if (matching) matching.push(surface);
        else groups.set(key, [surface]);
      }
      for (const [key, { mesh }] of batches) {
        if (!groups.has(key)) remove(key, mesh);
      }

      for (const [key, matching] of groups) {
        let batch = batches.get(key);
        if (batch && batch.mesh.instanceMatrix.count < matching.length) {
          remove(key, batch.mesh);
          batch = undefined;
        }
        if (!batch) {
          const { geometry, material } = matching[0];
          const capacity = 2 ** Math.ceil(Math.log2(matching.length));
          const mesh = new InstancedMesh(geometry, material, capacity);
          mesh.instanceMatrix.setUsage(DynamicDrawUsage);
          mesh.frustumCulled = false;
          group.add(mesh);
          batch = { mesh, surfaces: matching };
          batches.set(key, batch);
        } else {
          batch.surfaces = matching;
        }
      }
      refresh();
    },
    refresh,
    dispose() {
      for (const [key, { mesh }] of batches) remove(key, mesh);
    },
  };
}
