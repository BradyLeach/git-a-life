import { DynamicDrawUsage, Group, InstancedMesh, Matrix4 } from 'three';

export function createPlanetSurfaces() {
  const group = new Group();
  const batches = new Map();
  const entries = new WeakMap();
  const dirty = new Set();
  const local = new Matrix4();
  const worldToGroup = new Matrix4();

  function mark(batch, index) {
    batch.changed.add(index);
    dirty.add(batch);
  }

  function release(batch) {
    batch.mesh?.removeFromParent();
    batch.mesh?.dispose();
  }

  function write(batch, index) {
    const surface = batch.parts[index];
    surface.updateWorldMatrix(true, false);
    batch.mesh.setMatrixAt(index, local.multiplyMatrices(worldToGroup, surface.matrixWorld));
  }

  return {
    group,
    add(parts) {
      for (const part of parts) {
        const key = `${part.geometry.id}:${part.material.id}`;
        let batch = batches.get(key);
        if (!batch) {
          batch = { key, parts: [], changed: new Set(), mesh: undefined };
          batches.set(key, batch);
        }
        const index = batch.parts.length;
        batch.parts.push(part);
        entries.set(part, { batch, index });
        mark(batch, index);
      }
    },
    move(parts) {
      for (const part of parts) {
        const { batch, index } = entries.get(part);
        mark(batch, index);
      }
    },
    remove(parts) {
      for (const part of parts) {
        const { batch, index } = entries.get(part);
        const last = batch.parts.pop();
        if (last !== part) {
          batch.parts[index] = last;
          entries.get(last).index = index;
        }
        entries.delete(part);
        mark(batch, index);
      }
    },
    flush() {
      if (!dirty.size) return;
      group.updateWorldMatrix(true, false);
      worldToGroup.copy(group.matrixWorld).invert();
      for (const batch of dirty) {
        const count = batch.parts.length;
        if (!count) {
          release(batch);
          batches.delete(batch.key);
          continue;
        }
        if (!batch.mesh || batch.mesh.instanceMatrix.count < count) {
          release(batch);
          const { geometry, material } = batch.parts[0];
          batch.mesh = new InstancedMesh(geometry, material, 2 ** Math.ceil(Math.log2(count)));
          batch.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
          batch.mesh.frustumCulled = false;
          group.add(batch.mesh);
          for (let index = 0; index < count; index++) write(batch, index);
          batch.mesh.instanceMatrix.needsUpdate = true;
        } else {
          const matrices = batch.mesh.instanceMatrix;
          let first = count, last = -1;
          for (const index of batch.changed) {
            if (index >= count) continue;
            write(batch, index);
            first = Math.min(first, index);
            last = Math.max(last, index);
          }
          if (last >= first) {
            matrices.addUpdateRange(first * 16, (last - first + 1) * 16);
            matrices.needsUpdate = true;
          }
        }
        batch.mesh.count = count;
        batch.changed.clear();
      }
      dirty.clear();
    },
    dispose() {
      for (const batch of batches.values()) release(batch);
      batches.clear();
      dirty.clear();
    },
  };
}
