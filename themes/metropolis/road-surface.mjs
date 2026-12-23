import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshStandardMaterial } from 'three';
import config from './theme.json' with { type: 'json' };

const { art, roads } = config;
const asphalt = { highway: '#333f4b', arterial: '#4c575b', street: '#666460' };
const curb = { highway: 0.022, arterial: 0.059, street: 0.055 };
const keyOf = ({ x, z }) => `${x},${z}`;
const pavement = (type) => type === 'highway' ? '#8e928e' : art.paving;

function hull(points) {
  const ordered = [...points].sort((a, b) => a.x - b.x || a.z - b.z);
  const cross = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  function half(source) {
    const result = [];
    for (const point of source) {
      while (result.length > 1 && cross(result.at(-2), result.at(-1), point) <= 0) result.pop();
      result.push(point);
    }
    result.pop();
    return result;
  }
  return [...half(ordered), ...half(ordered.reverse())];
}

function junctionsFor(segments) {
  const nodes = new Map();
  for (const { a, b, type } of segments) {
    const dx = Math.sign(b.x - a.x), dz = Math.sign(b.z - a.z);
    const length = Math.abs(b.x - a.x) + Math.abs(b.z - a.z);
    for (const [point, sign] of [[a, 1], [b, -1]]) {
      const key = keyOf(point);
      if (!nodes.has(key)) nodes.set(key, { point, arms: [] });
      nodes.get(key).arms.push({ dx: dx * sign, dz: dz * sign, type, length });
    }
  }
  for (const junction of nodes.values()) {
    const { arms } = junction;
    const widest = arms.reduce((a, b) => roads[a.type].width >= roads[b.type].width ? a : b);
    junction.type = widest.type;
    const ordinary = arms.length === 2 && arms[0].dx === -arms[1].dx && arms[0].dz === -arms[1].dz
      && arms[0].type === arms[1].type;
    junction.trim = ordinary ? 0 : Math.min(roads[widest.type].width * 0.58, ...arms.map(({ length }) => length * 0.4));
  }
  return nodes;
}

function approachPolygon({ point, arms, trim, type }, paved) {
  const radius = roads[type].width / 2 - (paved ? 0 : curb[type]);
  const setback = Math.min(radius * 0.48, trim);
  // A small octagon joins the arm cross-sections without square corners across the pavement.
  const points = [];
  for (const xSign of [-1, 1]) for (const zSign of [-1, 1]) {
    points.push({ x: point.x + xSign * setback, z: point.z + zSign * radius },
      { x: point.x + xSign * radius, z: point.z + zSign * setback });
  }
  for (const arm of arms) {
    const halfWidth = roads[arm.type].width / 2 - (paved ? 0 : curb[arm.type]);
    for (const side of [-1, 1]) {
      points.push({ x: point.x + arm.dx * trim + side * arm.dz * halfWidth,
        z: point.z + arm.dz * trim + side * arm.dx * halfWidth });
    }
  }
  return hull(points);
}

function roadGeometry(network) {
  const { segments } = network;
  const positions = [];
  const colors = [];
  const shades = new Map();

  function triangle(a, b, c, tint, y) {
    if (!shades.has(tint)) shades.set(tint, new Color(tint));
    const { r, g, b: blue } = shades.get(tint);
    positions.push(a.x, y, a.z, b.x, y, b.z, c.x, y, c.z);
    colors.push(r, g, blue, r, g, blue, r, g, blue);
  }

  function polygon(points, tint, y) {
    for (let index = 1; index + 1 < points.length; index++) triangle(points[0], points[index + 1], points[index], tint, y);
  }

  function rectangle(left, top, right, bottom, tint, y) {
    if (left >= right || top >= bottom) return;
    polygon([{ x: left, z: top }, { x: right, z: top }, { x: right, z: bottom }, { x: left, z: bottom }], tint, y);
  }

  function strip(vertical, from, to, center, width, tint, y) {
    const radius = width / 2;
    if (vertical) rectangle(center - radius, from, center + radius, to, tint, y);
    else rectangle(from, center - radius, to, center + radius, tint, y);
  }

  const junctions = junctionsFor(segments);
  for (const junction of junctions.values()) {
    if (!junction.trim) continue;
    polygon(approachPolygon(junction, true), pavement(junction.type), 0.0034);
    polygon(approachPolygon(junction, false), asphalt[junction.type], 0.0044);
  }

  for (const { a, b, type, secondary } of segments) {
    const vertical = a.x === b.x;
    const axis = vertical ? 'z' : 'x';
    const center = vertical ? a.x : a.z;
    const start = junctions.get(keyOf(a)), end = junctions.get(keyOf(b));
    const from = a[axis] + start.trim, to = b[axis] - end.trim;
    const { width } = roads[type];
    const carriageway = width - 2 * curb[type];
    strip(vertical, from, to, center, width, pavement(type), 0.003);
    strip(vertical, from, to, center, carriageway, secondary ? '#686660' : asphalt[type], 0.004);

    const crosses = (join) => type !== 'highway' && join.arms.length > 2 && join.type !== 'highway';
    let laneStart = from, laneEnd = to;
    if (to - from > 0.25) {
      for (const [join, at, sign] of [[start, from, 1], [end, to, -1]]) {
        if (!crosses(join)) continue;
        const line = at + (sign > 0 ? 0.025 : -0.085);
        for (let stripe = -2; stripe <= 2; stripe++) {
          strip(vertical, line, line + 0.058, center + stripe * carriageway * 0.17,
            carriageway * 0.088, art.marking, 0.006);
        }
        if (sign > 0) laneStart += 0.12;
        else laneEnd -= 0.12;
      }
    }

    if (type === 'street') continue;
    if (start.trim) laneStart += 0.018;
    if (end.trim) laneEnd -= 0.018;
    if (type === 'highway') {
      for (const side of [-1, 1]) {
        strip(vertical, laneStart, laneEnd, center + side * 0.019, 0.011, '#f4ce78', 0.006);
        strip(vertical, laneStart, laneEnd, center + side * carriageway * 0.454, 0.012, art.marking, 0.006);
      }
    } else {
      const period = 0.34;
      for (let offset = Math.floor(laneStart / period) * period; offset < laneEnd; offset += period) {
        strip(vertical, Math.max(offset, laneStart), Math.min(offset + 0.16, laneEnd), center, 0.017, art.marking, 0.006);
      }
    }
  }

  const stops = new Set(Array.from(network.buildingAccess.values(), ({ dropOff }) => dropOff));
  for (const { from, to, type, width } of network.edges) {
    if (type !== 'footpath') continue;
    const a = network.nodes[from], b = network.nodes[to];
    const vertical = a.x === b.x;
    const axis = vertical ? 'z' : 'x';
    const inset = roads.street.width / 2 - curb.street / 2;
    strip(vertical, a[axis] + (stops.has(from) ? inset : 0), b[axis] - (stops.has(to) ? inset : 0),
      vertical ? a.x : a.z, width, art.paving, 0.0055);
  }

  const geometry = new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(positions, 3))
    .setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

export function createRoadSurface() {
  const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.98 });
  const mesh = new Mesh(new BufferGeometry(), material);
  mesh.name = 'Metropolis roads';
  mesh.visible = false;
  mesh.receiveShadow = true;
  return {
    mesh,
    update(network) {
      mesh.geometry.dispose();
      mesh.geometry = roadGeometry(network);
      mesh.visible = network.edges.length > 0;
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
