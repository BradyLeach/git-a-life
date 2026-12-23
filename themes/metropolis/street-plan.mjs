import { createOccupancy } from './occupancy.mjs';
import config from './theme.json' with { type: 'json' };

const { roads, streetLinks } = config;
const keyOf = ({ x, z }) => `${x},${z}`;
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
const same = (a, b) => a.x === b.x && a.z === b.z;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const axisOf = (a, b) => a.x === b.x ? 'z' : 'x';

export function spanBounds(a, b, radius) {
  return { minX: Math.min(a.x, b.x) - radius, minZ: Math.min(a.z, b.z) - radius,
    maxX: Math.max(a.x, b.x) + radius, maxZ: Math.max(a.z, b.z) + radius };
}

/** Occupancy for derived streets and scenery. The primary allocator owns its own index. */
export function streetOccupancy(placements, segments, margin = 0.025) {
  const space = createOccupancy();
  for (const { position: [x, , z], lot, extent, access } of placements) {
    const center = { x, z };
    if (lot) space.add({ bounds: spanBounds(center, center, lot.size / 2 + margin) });
    if (extent) space.add({ anchor: center, bounds: spanBounds(center, center, 0.24 + margin) });
    if (access) space.add({ bounds: spanBounds(access.stop, access.entrance, 0.04 + margin / 2) });
  }
  for (const segment of segments) {
    space.add({ segment, bounds: spanBounds(segment.a, segment.b, roads[segment.type].width / 2) });
  }
  return space;
}

function onSegment(point, { a, b }) {
  return distance(a, point) + distance(point, b) === distance(a, b);
}

function canJoin(entry, from, to, junctions) {
  if (entry.anchor) return junctions.some((point) => same(point, entry.anchor) && (same(point, from) || same(point, to)));
  if (!entry.segment || entry.segment.secondary) return false;
  const { a, b } = entry.segment;
  for (const point of junctions) {
    if (!(same(point, from) || same(point, to)) || !onSegment(point, entry.segment)) continue;
    if (axisOf(from, to) !== axisOf(a, b)) return true;
    const axis = axisOf(a, b);
    if (Math.min(from[axis], to[axis]) >= Math.max(a[axis], b[axis])
      || Math.max(from[axis], to[axis]) <= Math.min(a[axis], b[axis])) return true;
  }
  return false;
}

function clearPath(space, points) {
  const junctions = [points[0], points.at(-1)];
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1], to = points[index];
    if (space.blocked(spanBounds(from, to, roads.street.width / 2 + 0.012),
      (entry) => canJoin(entry, from, to, junctions))) return false;
  }
  return true;
}

function adjacency(segments) {
  const graph = new Map();
  for (const segment of segments) {
    for (const [point, other] of [[segment.a, segment.b], [segment.b, segment.a]]) {
      const key = keyOf(point);
      if (!graph.has(key)) graph.set(key, { point, exits: [] });
      graph.get(key).exits.push({ other, segment });
    }
  }
  return graph;
}

function localDistances(graph, start, limit) {
  const distances = new Map([[keyOf(start), 0]]);
  const frontier = [{ point: start, length: 0 }];
  for (let index = 0; index < frontier.length; index++) {
    const { point, length } = frontier[index];
    for (const { other } of graph.get(keyOf(point)).exits) {
      const nextLength = length + distance(point, other);
      const key = keyOf(other);
      if (nextLength > limit || distances.has(key)) continue;
      distances.set(key, nextLength);
      frontier.push({ point: other, length: nextLength });
    }
  }
  return distances;
}

function targetPoints(source, segment) {
  const { a, b } = segment;
  const axis = axisOf(a, b);
  const along = source[axis];
  const min = Math.min(a[axis], b[axis]), max = Math.max(a[axis], b[axis]);
  return along > min + 0.31 && along < max - 0.31 ? [{ ...a, [axis]: along }, a, b] : [a, b];
}

function routes(from, to) {
  if (from.x === to.x || from.z === to.z) return [[from, to]];
  if (Math.min(Math.abs(from.x - to.x), Math.abs(from.z - to.z)) < 0.28) return [];
  return [[from, { x: from.x, z: to.z }, to], [from, { x: to.x, z: from.z }, to]];
}

function splitSegments(segments, junctions) {
  return segments.flatMap((segment) => {
    const { a, b, id } = segment;
    const points = junctions.get(id);
    if (!points?.length) return [segment];
    const axis = axisOf(a, b);
    const ordered = [a, ...points, b].sort((left, right) => left[axis] - right[axis]);
    return ordered.slice(1).map((end, index) => ({ ...segment,
      id: `${id}:split:${index}`, parentRoad: id, a: ordered[index], b: end }));
  });
}

function blockFaces(segments) {
  const graph = adjacency(segments);
  const visited = new Set();
  const blocks = [];
  const linkKey = (from, to) => `${keyOf(from)}>${keyOf(to)}`;
  for (const { point, exits } of graph.values()) {
    exits.sort((a, b) => Math.atan2(a.other.z - point.z, a.other.x - point.x)
      - Math.atan2(b.other.z - point.z, b.other.x - point.x));
  }
  for (const { point, exits } of graph.values()) {
    for (const { other } of exits) {
      const boundary = [];
      let from = point, to = other, area = 0;
      while (!visited.has(linkKey(from, to))) {
        visited.add(linkKey(from, to));
        boundary.push(from);
        area += from.x * to.z - to.x * from.z;
        const next = graph.get(keyOf(to)).exits;
        const reverse = next.findIndex((exit) => same(exit.other, from));
        [from, to] = [to, next[(reverse + next.length - 1) % next.length].other];
      }
      if (area <= 1.25) continue;
      const bounds = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
      for (const { x, z } of boundary) {
        bounds.minX = Math.min(bounds.minX, x);
        bounds.minZ = Math.min(bounds.minZ, z);
        bounds.maxX = Math.max(bounds.maxX, x);
        bounds.maxZ = Math.max(bounds.maxZ, z);
      }
      blocks.push({ boundary, bounds, area: area / 2 });
    }
  }
  return blocks;
}

/** Add short local links to the visible snapshot. Layout never consumes this derived network. */
export function planStreets(primary, placements) {
  const graph = adjacency(primary);
  const space = streetOccupancy(placements, primary);
  const maximum = Math.floor(primary.filter(({ type }) => type === 'street').length / streetLinks.streetsPerLink);
  const candidates = [];
  const limit = streetLinks.maxLength * streetLinks.detourRatio + streetLinks.minSaving;
  if (maximum) for (const { point, exits } of graph.values()) {
    if (exits.length !== 1 || exits[0].segment.type !== 'street') continue;
    const distances = localDistances(graph, point, limit);
    for (const { segment } of space.nearby(spanBounds(point, point, streetLinks.maxLength))) {
      if (!segment || segment === exits[0].segment || segment.type === 'highway') continue;
      for (const target of targetPoints(point, segment)) {
        const length = distance(point, target);
        if (length < 0.42 || length > streetLinks.maxLength) continue;
        const targetNode = graph.get(keyOf(target));
        if (targetNode?.exits.some(({ segment }) => segment.type === 'highway') || targetNode?.exits.length > 2) continue;
        const detour = Math.min(...[segment.a, segment.b].map((end) => (distances.get(keyOf(end)) ?? Infinity) + distance(end, target)));
        if (detour < Math.max(length * streetLinks.detourRatio, length + streetLinks.minSaving)) continue;
        for (const path of routes(point, target)) {
          if (!clearPath(space, path)) continue;
          const score = length + (path.length - 2) * 0.26 - (targetNode?.exits.length === 1 ? 0.45 : 0);
          candidates.push({ path, segment, score, id: path.map(keyOf).join('/') });
        }
      }
    }
  }

  candidates.sort((a, b) => a.score - b.score || compare(a.id, b.id));
  const used = new Set();
  const added = [];
  const junctions = new Map();
  let count = 0;
  for (const { path, segment, id } of candidates) {
    if (count === maximum) break;
    const start = path[0], end = path.at(-1);
    if (used.has(keyOf(start)) || used.has(keyOf(end)) || !clearPath(space, path)) continue;
    used.add(keyOf(start));
    used.add(keyOf(end));
    if (!same(end, segment.a) && !same(end, segment.b)) {
      if (!junctions.has(segment.id)) junctions.set(segment.id, []);
      junctions.get(segment.id).push(end);
    }
    for (let index = 1; index < path.length; index++) {
      const from = path[index - 1], to = path[index];
      const [a, b] = from.x > to.x || from.z > to.z ? [to, from] : [from, to];
      const link = { id: `link:${id}:${index}`, a, b, type: 'street', secondary: true };
      added.push(link);
      space.add({ segment: link, bounds: spanBounds(a, b, roads.street.width / 2) });
    }
    count++;
  }
  const segments = [...splitSegments(primary, junctions), ...added];
  return { segments, blocks: added.length ? blockFaces(segments) : [] };
}
