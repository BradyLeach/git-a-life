import { planStreets } from './street-plan.mjs';
import config from './theme.json' with { type: 'json' };

/** @typedef {'highway' | 'arterial' | 'street' | 'footpath'} RoadType */
/** @typedef {{x: number, z: number}} Point */
/** @typedef {{id: string, a: Point, b: Point, type: RoadType, secondary?: boolean, parentRoad?: string}} RoadSegment */
/** @typedef {{from: number, to: number, type: RoadType, width: number, length: number, drivable: boolean, secondary?: boolean}} RoadEdge */
/** @typedef {{nodes: Point[], edges: RoadEdge[], segments: RoadSegment[], blocks: ReturnType<typeof planStreets>['blocks'],
 *   territoryAccess: Map<string, number>,
 *   buildingAccess: Map<string, {entrance: number, dropOff: number}>,
 *   directoryLinks: Map<string, {parentId: string, from: number, to: number, type: RoadType}>}} RoadNetwork */

const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Build an undirected graph from the layout's centerlines. Edge lengths use world units.
 * @param {import('./layout.mjs').Placement[]} placements @returns {RoadNetwork} */
export function createRoadNetwork(placements) {
  /** @type {Point[]} */
  const nodes = [];
  /** @type {RoadEdge[]} */
  const edges = [];
  const nodeIds = new Map();
  const territoryAccess = new Map();
  const buildingAccess = new Map();
  const directoryLinks = new Map();
  const stops = new Map();
  const ordered = [...placements].sort(byId);
  const primary = ordered.find(({ roadSegments }) => roadSegments)?.roadSegments ?? [];
  const { segments, blocks } = planStreets(primary, ordered);

  function node({ x, z }) {
    const key = `${x},${z}`;
    if (nodeIds.has(key)) return nodeIds.get(key);
    const index = nodes.length;
    nodes.push({ x, z });
    nodeIds.set(key, index);
    return index;
  }

  function connect(from, to, type, secondary = false) {
    const a = nodes[from], b = nodes[to];
    if (a.x > b.x || a.z > b.z) [from, to] = [to, from];
    const length = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
    if (length) edges.push({ from, to, type, length, width: config.roads[type].width, drivable: type !== 'footpath', secondary });
  }

  for (const { id, position: [x, , z], extent, access } of ordered) {
    if (extent) territoryAccess.set(id, node({ x, z }));
    if (!access) continue;
    const { roadId, stop, entrance } = access;
    const dropOff = node(stop);
    const door = node(entrance);
    if (!stops.has(roadId)) stops.set(roadId, new Set());
    stops.get(roadId).add(dropOff);
    buildingAccess.set(id, { entrance: door, dropOff });
    connect(dropOff, door, 'footpath');
  }

  // Split the centerline at drop-offs so the world mesh and routing graph share the same junctions.
  for (const { id, parentRoad, a, b, type, secondary } of segments) {
    const axis = a.x === b.x ? 'z' : 'x';
    const dropOffs = [...(stops.get(parentRoad ?? id) ?? [])].filter((stop) => a[axis] < nodes[stop][axis] && nodes[stop][axis] < b[axis]);
    const junctions = [node(a), ...dropOffs, node(b)].sort((left, right) => nodes[left][axis] - nodes[right][axis]);
    for (let index = 1; index < junctions.length; index++) connect(junctions[index - 1], junctions[index], type, secondary);
  }

  for (const { id, parentId, roadType } of ordered) {
    if (!roadType) continue;
    directoryLinks.set(id, { parentId, from: territoryAccess.get(parentId), to: territoryAccess.get(id), type: roadType });
  }
  return { nodes, edges, segments, blocks, territoryAccess, buildingAccess, directoryLinks };
}
