import { createOccupancy } from './occupancy.mjs';
import config from './theme.json' with { type: 'json' };

const { plotPitch, buildingSetback, lotGap, anchorScale, spacing } = config.layout;
const step = 1 / 16;
const snap = (length) => Math.ceil(length / step) * step;
const anchorRadius = (anchorScale + lotGap) / 2;
const roadRadius = (type) => config.roads[type].width / 2;
const junctionClearance = snap(Math.max(anchorRadius, ...Object.values(config.roads).map(({ width }) => width / 2)) + lotGap);
const smallestPlot = snap(plotPitch * config.layout.buildings.footprint[0] + lotGap);
const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const keyFor = ({ x, z }) => `${x},${z}`;

function bounds(a, b, radius = 0) {
  return { minX: Math.min(a.x, b.x) - radius, minZ: Math.min(a.z, b.z) - radius,
    maxX: Math.max(a.x, b.x) + radius, maxZ: Math.max(a.z, b.z) + radius };
}

function distance(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
}

function updateFrontage(road) {
  const { frontage } = road.owner;
  const available = Math.max(0, ...road.free.flatMap((side) => side.map(([start, end]) => end - start)));
  if (available === road.available) return;
  const previous = frontage.get(road.available);
  if (previous) {
    previous.splice(previous.indexOf(road), 1);
    if (!previous.length) frontage.delete(road.available);
  }
  road.available = available;
  if (available < smallestPlot) return;
  if (!frontage.has(available)) frontage.set(available, []);
  const eligible = frontage.get(available);
  let low = 0, high = eligible.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (eligible[middle].distance <= road.distance) low = middle + 1;
    else high = middle;
  }
  eligible.splice(low, 0, road);
}

function createExitQueue() {
  const entries = [];
  const earlier = (a, b) => a.score < b.score || (a.score === b.score && a.order < b.order);
  return {
    add(entry) {
      let index = entries.push(entry) - 1;
      for (; index > 0;) {
        const parent = (index - 1) >> 1;
        if (!earlier(entry, entries[parent])) break;
        entries[index] = entries[parent];
        index = parent;
      }
      entries[index] = entry;
    },
    take() {
      const first = entries[0];
      const tail = entries.pop();
      if (!entries.length) return first;
      let index = 0;
      for (let child = 1; child < entries.length; child = index * 2 + 1) {
        if (child + 1 < entries.length && earlier(entries[child + 1], entries[child])) child++;
        if (!earlier(entries[child], tail)) break;
        entries[index] = entries[child];
        index = child;
      }
      entries[index] = tail;
      return first;
    },
  };
}

export function createRoadTree() {
  const vertices = new Map();
  const segments = new Map();
  const occupancy = createOccupancy();
  const localExits = new WeakMap();
  let clearanceRevision = 0;

  function vertex(point) {
    const id = keyFor(point);
    const value = { id, point, roads: new Map(), anchor: undefined, failures: new Set(), revision: clearanceRevision };
    vertices.set(id, value);
    return value;
  }

  const root = vertex({ x: 0, z: 0 });

  function anchor(at, id) {
    const entry = { id, bounds: bounds(at.point, at.point, anchorRadius) };
    occupancy.add(entry);
    at.anchor = entry;
  }

  function findLot(road, size) {
    const alongX = road.a.point.z === road.b.point.z;
    const offset = roadRadius('street') + buildingSetback + size / 2;
    for (const [sideIndex, intervals] of road.free.entries()) {
      const side = sideIndex ? 1 : -1;
      for (const [min, max] of intervals) {
        for (let start = min; start + size <= max; start += step) {
          const along = start + size / 2;
          const stop = { x: alongX ? along : road.a.point.x, z: alongX ? road.a.point.z : along };
          const center = { x: stop.x + (alongX ? 0 : side * offset), z: stop.z + (alongX ? side * offset : 0) };
          const footprint = bounds(center, center, size / 2);
          // Reserve the path to the street together with the lot.
          const access = { ...footprint };
          if (alongX && side < 0) access.maxZ = stop.z;
          else if (alongX) access.minZ = stop.z;
          else if (side < 0) access.maxX = stop.x;
          else access.minX = stop.x;
          if (occupancy.blocked(access, (entry) => entry === road)) continue;
          return { road, stop, center, alongX, side, sideIndex, start, size, bounds: access };
        }
      }
    }
  }

  function occupyLot(lot) {
    const { road, sideIndex, start, size } = lot;
    const intervals = road.free[sideIndex];
    const index = intervals.findIndex(([min, max]) => min <= start && start + size <= max);
    const [min, max] = intervals[index];
    intervals.splice(index, 1, ...[[min, start], [start + size, max]].filter(([a, b]) => a < b));
    occupancy.add(lot);
    updateFrontage(road);
    return lot;
  }

  function releaseLot(lot) {
    const { road, sideIndex, start, size } = lot;
    occupancy.remove(lot);
    clearanceRevision++;
    const spans = [...road.free[sideIndex], [start, start + size]].sort(([a], [b]) => a - b);
    const merged = [];
    for (const span of spans) {
      const previous = merged.at(-1);
      if (previous && span[0] <= previous[1]) previous[1] = Math.max(previous[1], span[1]);
      else merged.push([...span]);
    }
    road.free[sideIndex] = merged;
    updateFrontage(road);
  }

  function uncachedCandidate(start, heading, type, owner, size) {
    const [dx, dz] = directions[heading];
    const exits = [...start.roads].find(([other]) => {
      const { x, z } = other.point;
      return dx ? z === start.point.z && Math.sign(x - start.point.x) === dx
        : x === start.point.x && Math.sign(z - start.point.z) === dz;
    });
    if (exits) return;
    const incident = new Set(start.roads.values());
    const minimum = owner ? size + 2 * junctionClearance : snap(spacing[type]);
    for (let length = minimum; length <= minimum + 0.75; length += step) {
      const end = { x: start.point.x + dx * length, z: start.point.z + dz * length };
      const border = bounds(start.point, end, roadRadius(type));
      if (occupancy.blocked(border, (entry) => entry === start.anchor || incident.has(entry))) break;
      if (vertices.has(keyFor(end))) continue;
      if (!owner && occupancy.blocked(bounds(end, end, anchorRadius))) continue;
      const [a, b] = dx + dz > 0 ? [start.point, end] : [end, start.point];
      const axis = dx ? 'x' : 'z';
      const span = [a[axis] + junctionClearance, b[axis] - junctionClearance];
      const road = { id: `${keyFor(a)}/${keyFor(b)}`, a: { point: a }, b: { point: b }, type, owner,
        bounds: border, free: owner ? [[span], [span]] : undefined };
      const lot = owner && findLot(road, size);
      if (!owner || lot) return { start, end, heading, road, lot, length };
    }
  }

  function candidate(start, heading, type, owner, size) {
    if (start.revision !== clearanceRevision) {
      start.failures.clear();
      start.revision = clearanceRevision;
    }
    const key = `${heading}/${type}/${size ?? ''}`;
    if (start.failures.has(key)) return;
    const result = uncachedCandidate(start, heading, type, owner, size);
    if (!result) start.failures.add(key);
    return result;
  }

  function findLocalExit(directory, size, headings) {
    if (!localExits.has(directory)) localExits.set(directory, new Map());
    const bySize = localExits.get(directory);
    let cache = bySize.get(size);
    if (cache?.revision !== clearanceRevision) {
      cache = { revision: clearanceRevision, cursor: 0, seen: new Set(), queue: createExitQueue(), order: 0 };
      bySize.set(size, cache);
    }

    function enqueue(start) {
      if (cache.seen.has(start)) return;
      cache.seen.add(start);
      const length = size + 2 * junctionClearance;
      for (const heading of headings) {
        const [dx, dz] = directions[heading];
        const end = { x: start.point.x + dx * length, z: start.point.z + dz * length };
        const continuation = [...start.roads].find(([neighbour, road]) => road.owner === directory
          && (dx ? neighbour.point.z === start.point.z && Math.sign(start.point.x - neighbour.point.x) === dx
            : neighbour.point.x === start.point.x && Math.sign(start.point.z - neighbour.point.z) === dz));
        const reuse = continuation ? distance(start.point, continuation[0].point) : 0;
        const score = distance(directory.vertex.point, end) - reuse;
        cache.queue.add({ start, heading, score, order: cache.order++ });
      }
    }

    enqueue(directory.vertex);
    while (cache.cursor < directory.streets.length) {
      const { a, b } = directory.streets[cache.cursor++];
      enqueue(a);
      enqueue(b);
    }
    // Each exit is checked once for this lot size until a deletion opens space again.
    for (let exit; (exit = cache.queue.take());) {
      const result = candidate(exit.start, exit.heading, 'street', directory, size);
      if (result) return result;
    }
  }

  function findConnectedExit(directory, type, size, headings) {
    const owner = size === undefined ? undefined : directory;
    const queue = [{ vertex: directory.vertex, hops: 0 }];
    const seen = new Set([directory.vertex]);
    let best;
    let bestScore = Infinity;
    let firstHops;
    for (let index = 0; index < queue.length; index++) {
      const { vertex: start, hops } = queue[index];
      if (firstHops !== undefined && hops > firstHops + 1) break;
      for (const heading of headings) {
        const next = candidate(start, heading, type, owner, size);
        if (!next) continue;
        const [dx, dz] = directions[heading];
        const continuation = owner && [...start.roads].find(([neighbour, road]) =>
          road.owner === owner && (dx ? neighbour.point.z === start.point.z : neighbour.point.x === start.point.x));
        const reuse = continuation ? distance(start.point, continuation[0].point) : 0;
        const score = distance(directory.vertex.point, next.end) + next.length / 2 - reuse;
        if (score > bestScore || (score === bestScore && (!reuse || best.reuse))) continue;
        next.reuse = reuse;
        best = next;
        bestScore = score;
        firstHops ??= hops;
      }
      for (const neighbour of start.roads.keys()) {
        if (seen.has(neighbour)) continue;
        seen.add(neighbour);
        queue.push({ vertex: neighbour, hops: hops + 1 });
      }
    }
    return best;
  }

  function extend(directory, type, size) {
    const headings = [1, 3, 0, 2].map((turn) => (directory.heading + turn) % directions.length);
    const local = size === undefined ? undefined : findLocalExit(directory, size, headings);
    const best = local ?? findConnectedExit(directory, type, size, headings);
    if (!best) throw new Error(`No road can extend from ${directory.vertex.id}`);

    const { road, start, heading } = best;
    const end = vertex(best.end);
    [road.a, road.b] = road.a.point === start.point ? [start, end] : [end, start];
    segments.set(road.id, road);
    start.roads.set(end, road);
    end.roads.set(start, road);
    occupancy.add(road);
    return { road, end, heading, lot: best.lot };
  }

  function takeLot(directory, footprint) {
    const size = snap(footprint + lotGap);
    const point = directory.vertex.point;
    let closest;
    let distanceToLot = Infinity;
    for (const [available, streets] of directory.frontage) {
      if (available < size) continue;
      for (const road of streets) {
        if (road.distance >= distanceToLot) break;
        if (road.blockedLots?.get(size) === clearanceRevision) continue;
        const lot = findLot(road, size);
        if (!lot) {
          road.blockedLots ??= new Map();
          road.blockedLots.set(size, clearanceRevision);
          continue;
        }
        const cost = distance(point, lot.stop);
        if (cost >= distanceToLot) continue;
        closest = lot;
        distanceToLot = cost;
      }
    }
    if (closest) return occupyLot(closest);
    const { road, lot } = extend(directory, 'street', size);
    const { minX, minZ, maxX, maxZ } = bounds(road.a.point, road.b.point);
    road.distance = Math.max(0, minX - point.x, point.x - maxX) + Math.max(0, minZ - point.z, point.z - maxZ);
    directory.streets.push(road);
    return occupyLot(lot);
  }

  function release(directory) {
    occupancy.remove(directory.vertex.anchor);
    clearanceRevision++;
    directory.vertex.anchor = undefined;
    const leaves = [directory.vertex];
    for (const road of directory.streets) {
      road.owner = undefined;
      leaves.push(road.a, road.b);
    }
    for (let index = 0; index < leaves.length; index++) {
      const end = leaves[index];
      if (end === root || end.anchor || end.roads.size !== 1) continue;
      const [neighbour, road] = end.roads.entries().next().value;
      if (road.owner) continue;
      segments.delete(road.id);
      occupancy.remove(road);
      end.roads.clear();
      neighbour.roads.delete(end);
      vertices.delete(end.id);
      leaves.push(neighbour);
    }
  }

  return {
    root, anchor, extend, release, takeLot, releaseLot,
    snapshot: () => Array.from(segments.values(), ({ id, a, b, type }) => ({ id, a: a.point, b: b.point, type })),
  };
}
