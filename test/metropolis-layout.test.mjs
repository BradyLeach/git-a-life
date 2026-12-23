import assert from 'node:assert/strict';
import test from 'node:test';
import { PerspectiveCamera } from 'three';
import { createEntityClassifier } from '../src/classification.mjs';
import { createMetropolisTheme } from '../themes/metropolis/index.mjs';
import { createMetropolisLayout } from '../themes/metropolis/layout.mjs';
import { createRoadNetwork } from '../themes/metropolis/roads.mjs';
import config from '../themes/metropolis/theme.json' with { type: 'json' };

const { classify } = createEntityClassifier();
const root = { id: 'repository', type: 'repository', parentId: null };
const directory = (path) => ({
  id: path, path, type: 'directory', parentId: path.slice(0, Math.max(0, path.lastIndexOf('/'))) || root.id,
});
const file = (id, parentId, sizeBytes = 2048) => ({ id, path: id, type: 'file', parentId, sizeBytes });
const files = (parentId, count) => Array.from({ length: count }, (_, index) =>
  file(`${parentId}/file-${String(index + 1).padStart(3, '0')}`, parentId, 2 ** (index % 19)));
const snapshot = (layout, entities) => layout.update(entities.map(classify));
const byId = (placements) => new Map(placements.map((placement) => [placement.id, placement]));

function connected(network, drivable = false) {
  const neighbours = network.nodes.map(() => []);
  for (const edge of network.edges) {
    const { from, to, length, type } = edge;
    const a = network.nodes[from], b = network.nodes[to];
    assert.ok(a.x === b.x || a.z === b.z);
    assert.ok(length > 0);
    assert.equal(edge.width, config.roads[type].width);
    if (drivable && !edge.drivable) continue;
    neighbours[from].push(to);
    neighbours[to].push(from);
  }
  const visited = new Set([network.territoryAccess.get(root.id)]);
  for (const node of visited) for (const next of neighbours[node]) visited.add(next);
  return visited;
}

function footprint({ position: [x, , z], building: { width, depth } }) {
  return { minX: x - width / 2, maxX: x + width / 2, minZ: z - depth / 2, maxZ: z + depth / 2 };
}

const clearance = 1e-8;
const disjoint = (a, b) => a.maxX <= b.minX + clearance || b.maxX <= a.minX + clearance
  || a.maxZ <= b.minZ + clearance || b.maxZ <= a.minZ + clearance;

function assertFootprintsClear(placements, network) {
  const bounds = placements.filter(({ building }) => building).map(footprint);
  for (const [index, box] of bounds.entries()) {
    for (let next = index + 1; next < bounds.length; next++) assert.ok(disjoint(box, bounds[next]), 'Building footprints overlap');
    for (const { from, to, width } of network.edges) {
      const a = network.nodes[from], b = network.nodes[to];
      const radius = width / 2;
      const vertical = a.x === b.x;
      const spreadX = vertical ? radius : 0;
      const spreadZ = vertical ? 0 : radius;
      const strip = {
        minX: Math.min(a.x, b.x) - spreadX, maxX: Math.max(a.x, b.x) + spreadX,
        minZ: Math.min(a.z, b.z) - spreadZ, maxZ: Math.max(a.z, b.z) + spreadZ,
      };
      assert.ok(disjoint(box, strip), 'A road enters a building footprint');
    }
  }
}

test('sibling directory anchors branch close to their parent and connect by hierarchy', () => {
  const entities = [root, ...['app', 'docs', 'app/core', 'app/extensions', 'app/core/api', 'app/core/db'].map(directory),
    ...files('app/core', 8), ...files('app/extensions', 7), ...files('app/core/api', 12), ...files('docs', 4)];
  const placements = snapshot(createMetropolisLayout(), entities);
  const placed = byId(placements);
  const network = createRoadNetwork(placements);
  const { spacing } = config.layout;
  const { position: [ax, , az], extent } = placed.get('app');
  for (const id of ['app/core', 'app/extensions']) {
    const { position: [x, , z] } = placed.get(id);
    assert.ok(Math.abs(x - ax) + Math.abs(z - az) <= spacing.arterial + clearance);
  }
  for (const placement of placements.filter(({ id }) => id.startsWith('app/'))) {
    const [x, , z] = placement.position;
    assert.ok(x >= extent.minX && x <= extent.maxX && z >= extent.minZ && z <= extent.maxZ);
  }
  assert.equal(network.directoryLinks.get('app').type, 'highway');
  assert.equal(network.directoryLinks.get('app/core').type, 'arterial');
  assert.equal(network.directoryLinks.get('app/core/api').type, 'street');
  const incomingLength = (id) => {
    const { from, to } = network.directoryLinks.get(id);
    const a = network.nodes[from], b = network.nodes[to];
    return Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
  };
  assert.ok(incomingLength('app') > incomingLength('app/core'));
  assert.ok(incomingLength('app/core') > incomingLength('app/core/api'));
  assert.equal(connected(network).size, network.nodes.length);
  const drivable = connected(network, true);
  for (const anchor of network.territoryAccess.values()) assert.ok(drivable.has(anchor));
  for (const { entrance, dropOff } of network.buildingAccess.values()) {
    assert.ok(drivable.has(dropOff));
    assert.ok(!drivable.has(entrance));
  }
  assert.equal(network.buildingAccess.size, entities.filter(({ type }) => type === 'file').length);
  assertFootprintsClear(placements, network);
});

test('growth fills both sides of the available frontage and preserves existing geometry', () => {
  const areas = [root, directory('app'), directory('app/core'), directory('app/extensions')];
  const history = [1, 2, 3, 70].map((count) => [...areas, ...files('app/core', count), ...files('app/extensions', 4)]);
  const layout = createMetropolisLayout();
  const first = byId(snapshot(layout, history[0]));
  const filled = byId(snapshot(layout, history[1]));
  assert.deepEqual(filled.get(root.id).roadSegments, first.get(root.id).roadSegments);
  const left = filled.get('app/core/file-001');
  const right = filled.get('app/core/file-002');
  assert.deepEqual(left.access.stop, right.access.stop);
  assert.equal(left.access.roadId, right.access.roadId);
  assert.notDeepEqual(left.lot.center, right.lot.center);

  const extended = byId(snapshot(layout, history[2]));
  const earlierStreet = filled.get(root.id).roadSegments.find(({ id }) => id === filled.get('app/core/file-001').access.roadId);
  const extension = extended.get(root.id).roadSegments.at(-1);
  assert.ok([earlierStreet.a, earlierStreet.b].some((point) => [extension.a, extension.b]
    .some((end) => point.x === end.x && point.z === end.z)));

  const grown = byId(snapshot(layout, history[3]));
  for (const [id, previous] of filled) {
    assert.deepEqual(grown.get(id).position, previous.position);
    assert.deepEqual(grown.get(id).building, previous.building);
  }
  const before = filled.get(root.id).roadSegments;
  const after = grown.get(root.id).roadSegments;
  assert.ok(after.length > before.length);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.deepEqual(grown.get('app/extensions').extent, filled.get('app/extensions').extent);
  assert.notDeepEqual(grown.get('app/core').extent, filled.get('app/core').extent);
  assert.deepEqual(layout.update([]), []);
  const replay = history.map((entities) => snapshot(layout, [...entities].reverse())).at(-1);
  assert.deepEqual(byId(replay), grown);
  assert.deepEqual(createRoadNetwork(replay), createRoadNetwork([...grown.values()]));
  assertFootprintsClear(replay, createRoadNetwork(replay));
});

test('new streets start only as long as the first building needs', () => {
  function roadFor(size) {
    const placed = snapshot(createMetropolisLayout(), [root, file('initial', root.id, size)]);
    const [street] = byId(placed).get(root.id).roadSegments;
    return Math.abs(street.a.x - street.b.x) + Math.abs(street.a.z - street.b.z);
  }
  assert.ok(roadFor(0) < roadFor(config.layout.buildings.maxBytes));
  assert.ok(roadFor(config.layout.buildings.maxBytes) < 2);
});

test('renames, growth, deletion, and moves keep or release the appropriate lots', () => {
  const areas = [root, directory('app'), directory('docs')];
  const layout = createMetropolisLayout();
  const start = [...areas, ...files('app', 2), ...files('docs', 2)];
  const before = byId(snapshot(layout, start));
  const edited = start.filter(({ id }) => id !== 'app/file-002').map((entity) => entity.id === 'app/file-001'
    ? { ...entity, path: 'app/renamed', sizeBytes: config.layout.buildings.maxBytes }
    : entity);
  edited.push(file('new-file', 'app', 2));
  const after = byId(snapshot(layout, edited));
  assert.deepEqual(after.get('new-file').lot, before.get('app/file-002').lot);
  assert.deepEqual(after.get('app/file-001').lot, before.get('app/file-001').lot);
  assert.equal(after.get('app/file-001').building.width, before.get('app/file-001').building.width);
  assert.equal(after.get('app/file-001').building.depth, before.get('app/file-001').building.depth);
  assert.deepEqual(after.get('app/file-001').access, before.get('app/file-001').access);
  assert.ok(after.get('app/file-001').building.height > before.get('app/file-001').building.height);
  const moved = edited.map((entity) => entity.id === 'new-file' ? { ...entity, parentId: 'docs', path: 'docs/new-file' } : entity);
  const placed = byId(snapshot(layout, moved));
  assert.equal(placed.get('new-file').parentId, 'docs');
  assert.notDeepEqual(placed.get('new-file').lot, after.get('new-file').lot);
  assertFootprintsClear([...placed.values()], createRoadNetwork([...placed.values()]));
});

test('removed branches release their dead ends and keep shared access to surviving anchors', () => {
  const layout = createMetropolisLayout();
  const branches = Array.from({ length: 7 }, (_, index) => directory(`city-${index + 1}`));
  const before = byId(snapshot(layout, [root, ...branches, ...files('city-1', 12), ...files('city-7', 4)]));
  const remaining = branches.slice(-2);
  const after = byId(snapshot(layout, [root, ...remaining, ...files('city-7', 4)]));
  assert.ok(after.get(root.id).roadSegments.length < before.get(root.id).roadSegments.length);
  for (const entity of [...remaining, ...files('city-7', 4)]) {
    assert.deepEqual(after.get(entity.id).position, before.get(entity.id).position);
  }
  const network = createRoadNetwork([...after.values()]);
  assert.equal(connected(network).size, network.nodes.length);
  assert.equal(network.directoryLinks.size, remaining.length);
});

test('the theme draws roads and occupied land while keeping only logical entities selectable', () => {
  const entities = [root, directory('app'), directory('app/core'), ...files('app/core', 9)].map(classify);
  const records = byId(entities);
  const theme = createMetropolisTheme();
  try {
    const placements = theme.createLayout().update(entities).map((placement) => ({ ...records.get(placement.id), ...placement }));
    theme.update(placements);
    const mesh = theme.scene.content.getObjectByName('Metropolis roads');
    assert.ok(mesh.visible && mesh.geometry.getAttribute('position').count > 0);
    assert.ok(theme.scene.content.getObjectByName('Occupied Metropolis lots').children.length > 0);
    assert.equal(theme.scene.selectable.objects().length, entities.length);
    assert.equal(theme.roadNetwork.buildingAccess.size, 9);
    assert.deepEqual(theme.scene.selectable.get('app/core').position.toArray(), byId(placements).get('app/core').position);
    theme.update([]);
    assert.equal(mesh.visible, false);
    assert.equal(theme.roadNetwork.edges.length, 0);
    assert.equal(theme.scene.selectable.objects().length, 0);
  } finally {
    theme.dispose();
  }
});

test('architectural detail uses instances without mutating placements or routing', () => {
  const entities = [root, directory('city'), directory('city/market'),
    ...[0, 1050, 6120, 24500, 64000, 210000, 950000].map((size, index) => file(`market-${index}`, 'city/market', size)),
    { id: 'contributor', type: 'contributor', parentId: root.id }].map(classify);
  const records = byId(entities);
  const theme = createMetropolisTheme();
  try {
    const placements = theme.createLayout().update(entities).map((placement) => ({ ...records.get(placement.id), ...placement }));
    const original = structuredClone(placements);
    const network = createRoadNetwork(placements);
    theme.update(placements);
    assert.deepEqual(placements, original);
    assert.deepEqual(theme.roadNetwork, network);

    const batches = theme.scene.content.getObjectByName('Metropolis detail batches');
    assert.ok(batches.children.every((mesh) => mesh.isInstancedMesh));
    assert.ok(batches.children.some((mesh) => mesh.name.startsWith('roof ') || mesh.name.startsWith('hip ')));
    const camera = new PerspectiveCamera(45);
    camera.position.set(3, 4, 4);
    theme.scene.prepareFrame(camera, 900);
    assert.ok(batches.children.some((mesh) => mesh.visible && mesh.userData.detail));
    camera.position.set(150, 150, 150);
    theme.scene.prepareFrame(camera, 900);
    assert.ok(batches.children.every((mesh) => !mesh.userData.detail || !mesh.visible));
    for (const placement of placements) assert.deepEqual(theme.scene.selectable.get(placement.id).position.toArray(), placement.position);
  } finally {
    theme.dispose();
  }
});
