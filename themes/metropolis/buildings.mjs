import { seedFor } from './batches.mjs';
import config from './theme.json' with { type: 'json' };

const { art } = config;

export function createDistrictPalette(entities) {
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const districts = new Map();
  return (id) => {
    const ancestry = [];
    let entity = byId.get(id);
    while (entity && !districts.has(entity.id)) {
      ancestry.push(entity);
      if (entity.domainId || entity.depth === 1 || !entity.parentId) break;
      entity = byId.get(entity.parentId);
    }
    const palette = districts.get(entity?.id)
      ?? art.districts[seedFor(entity?.domainId ?? entity?.id ?? 'repository') % art.districts.length];
    for (const { id: ancestor } of ancestry) districts.set(ancestor, palette);
    return palette;
  };
}

export function addBuilding(batch, entity, kind, palette) {
  const { position: [x, , z], building: { width: worldWidth, height: h, depth: worldDepth }, access } = entity;
  const quarters = access && Math.abs(access.entrance.x - x) > Math.abs(access.entrance.z - z)
    ? (access.entrance.x > x ? 1 : 3) : (access && access.entrance.z < z ? 2 : 0);
  // Author assets with +Z as their front. Swap local dimensions on quarter turns to retain the world footprint.
  const [w, d] = quarters % 2 ? [worldDepth, worldWidth] : [worldWidth, worldDepth];
  const cosine = [1, 0, -1, 0][quarters], sine = [0, 1, 0, -1][quarters];
  const angles = [0, quarters * Math.PI / 2, 0];
  const seed = seedFor(entity.id);
  const variant = seed % 3;
  const wall = palette.walls[(seed >>> 6) % palette.walls.length];
  const shop = kind === 'stall';
  const shed = kind === 'shed';
  const house = kind === 'house';
  const tower = kind === 'skyscraper' || h > 1.95;
  const glazed = tower && variant !== 0;
  const balconies = (house && variant === 2) || (tower && variant === 0);
  const lights = ['#88a9a7', art.glass, '#67939b', art.glass, '#edcb8d'];
  const box = (color, dx, y, dz, width, height, depth, detail = 0, material = 'matte') =>
    batch.add('box', material, color, [x + dx * cosine + dz * sine, y, z + dz * cosine - dx * sine],
      [width, height, depth], detail, angles);

  function face(side, color, across, y, span, height, reach = 0.008, detail = 1, width = w * 0.88, depth = d * 0.88,
    material = 'matte') {
    const sign = side < 2 ? 1 : -1;
    reach = Math.min(reach, (side % 2 ? w - width : d - depth) / 2);
    if (side % 2 === 0) box(color, across, y, sign * (depth + reach) / 2, span, height, reach, detail, material);
    else box(color, sign * (width + reach) / 2, y, across, reach, height, span, detail, material);
  }

  batch.add('disc', 'contact', '#253829', [x + worldWidth * 0.09, 0.002, z - worldDepth * 0.08],
    [worldWidth * 1.65, 1, worldDepth * 1.65]);
  const wallRatio = balconies ? 0.82 : 0.88;
  const width = w * wallRatio, depth = d * wallRatio;
  const pitched = shed || (house && variant !== 2);
  const roofHeight = pitched ? Math.min(h * 0.27, w * 0.48) : h * (tower ? 0.065 : 0.12);
  const body = h - roofHeight;

  if (shop) {
    box(palette.accent, 0, body * 0.22, 0, width, body * 0.44, depth);
    box(art.trim, 0, h - roofHeight / 2, 0, w * 0.99, roofHeight, d * 0.99);
    for (let stripe = 0; stripe < 5; stripe++) {
      const offset = (stripe - 2) * w * 0.19;
      box(stripe % 2 ? art.trim : palette.roof, offset, body - roofHeight * 0.31, 0, w * 0.19, roofHeight * 0.3, d * 0.97, 1);
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      box(palette.accent, sx * width * 0.45, body / 2, sz * depth * 0.44, w * 0.05, body, d * 0.05, 1);
    }
    return;
  }

  const steps = tower ? (variant === 2 ? [0.35, 0.76] : [0.23]) : [];
  const levels = [0, ...steps, 1];
  for (let level = 1; level < levels.length; level++) {
    const bottom = body * levels[level - 1];
    const top = body * levels[level];
    const sideScale = 1 - (level - 1) * 0.14;
    const levelW = width * sideScale, levelD = depth * sideScale;
    box(glazed && level > 1 ? palette.accent : wall, 0, (bottom + top) / 2, 0, levelW, top - bottom, levelD);
    if (level > 1) box(art.trim, 0, bottom, 0, levelW * 1.08, Math.min(0.025, h * 0.035), levelD * 1.08);
    if (shed) continue;
    const floors = Math.min(tower ? 9 : 5, Math.max(1, Math.round((top - bottom) / (tower ? 0.27 : 0.25))));
    const pitch = (top - bottom) / floors;
    if (!house && !glazed && variant === 1 && floors > 2) {
      for (let floor = 1; floor < floors; floor++) {
        box(art.trim, 0, bottom + floor * pitch, 0, levelW * 1.023, Math.min(0.016, pitch * 0.08), levelD * 1.023, 2);
      }
    }
    for (let side = 0; side < 4; side++) {
      const facadeWidth = side % 2 ? levelD : levelW;
      const columns = glazed && facadeWidth > 0.28 ? 3 : facadeWidth > 0.22 ? 2 : 1;
      const bay = facadeWidth / (columns + 0.4);
      for (let floor = 0; floor < floors; floor++) {
        const y = bottom + (floor + 0.55) * pitch;
        for (let column = 0; column < columns; column++) {
          const across = (column - (columns - 1) / 2) * bay;
          if (level === 1 && floor === 0 && side === 0) continue;
          const tint = lights[(seed + floor * 7 + side * 3 + column) % lights.length];
          face(side, tint, across, y, bay * (glazed ? 0.9 : 0.67), pitch * (glazed ? 0.77 : 0.57),
            0.008, 1, levelW, levelD, 'glass');
          if (side === 0 && balconies && floor % 2 === 1) {
            face(side, art.trim, across, y - pitch * 0.3, bay * 0.94, 0.016, 0.05, 2, levelW, levelD);
            face(side, palette.accent, across, y - pitch * 0.22, bay * 0.92, 0.014, 0.047, 2, levelW, levelD);
          }
        }
      }
    }
  }

  const entryHeight = Math.min(body * 0.62, house || shed ? 0.19 : 0.22);
  const entrySpan = width * (shed ? 0.65 : house ? 0.41 : 0.72);
  face(0, shed ? palette.roof : art.glass, 0, entryHeight / 2, entrySpan, entryHeight, 0.008, 1, width, depth);
  if (!shed) {
    face(0, palette.accent, 0, entryHeight + 0.016, entrySpan * 1.2, 0.022, 0.031, 1, width, depth);
    face(0, art.trim, entrySpan * 0.53, entryHeight / 2, w * 0.035, entryHeight, 0.012, 2, width, depth);
    face(0, art.trim, -entrySpan * 0.53, entryHeight / 2, w * 0.035, entryHeight, 0.012, 2, width, depth);
  }

  if (pitched) {
    const roof = shed || variant === 0 ? 'roof' : 'hip';
    batch.add(roof, 'matte', palette.roof, [x, body + roofHeight / 2, z], [w, roofHeight, d], 0, angles);
    if (house && variant === 0) box(palette.roof, w * 0.22, h - roofHeight * 0.29, d * 0.18, w * 0.13, roofHeight * 0.52, d * 0.12, 2);
  } else {
    const topScale = 1 - steps.length * 0.14;
    box(house ? art.trim : palette.roof, 0, body + roofHeight * 0.22, 0, w * topScale, roofHeight * 0.44, d * topScale);
    box(tower ? palette.accent : art.trim, w * 0.072, body + roofHeight * 0.68, -d * 0.11,
      width * (tower ? 0.32 : 0.25), roofHeight * 0.63, depth * 0.27, 1);
  }
}

export function addVehicle(batch, entity) {
  const [x, , z] = entity.position;
  const [w, h, d] = config.models.vehicle.dimensions.map((size) => size * entity.scale);
  const variant = seedFor(entity.id) % 3;
  const amber = ['#edab40', '#f0c14e', '#db8b38'][variant];
  const part = (color, dx, y, dz, width, height, depth, detail = 0, shape = 'box', rotation) =>
    batch.add(shape, 'matte', color, [x + dx * w, y * h, z + dz * d], [width * w, height * h, depth * d], detail, rotation);
  const excavator = variant === 0;
  part('#444a4b', 0, 0.22, 0, 0.75, 0.28, 0.88);
  part(amber, 0, 0.43, 0, 0.71, 0.18, 0.82);
  part(amber, -0.13, 0.66, excavator ? -0.04 : 0.25, excavator ? 0.4 : 0.63, 0.42, 0.36);
  part('#546c72', -0.13, 0.73, excavator ? 0.145 : 0.435, excavator ? 0.29 : 0.49, 0.23, 0.018, 1);
  if (excavator) {
    for (const side of [-1, 1]) part('#394347', side * 0.36, 0.17, 0, 0.24, 0.32, 0.9);
    part(amber, 0.2, 0.69, 0.17, 0.18, 0.16, 0.5, 0, 'box', [-0.28, 0, 0]);
    part('#56606a', 0.2, 0.34, 0.38, 0.37, 0.21, 0.17);
  } else {
    for (const side of [-1, 1]) for (const axle of [-0.29, 0.28]) {
      batch.add('cylinder', 'matte', '#303638', [x + side * w * 0.37, h * 0.2, z + axle * d],
        [h * 0.4, w * 0.22, h * 0.4], 0, [0, 0, Math.PI / 2]);
    }
    const bed = variant === 1 ? -0.25 : 0.31;
    part(amber, 0, 0.52, bed, 0.82, 0.16, 0.34);
    for (const side of [-1, 1]) part(amber, side * 0.36, 0.65, bed, 0.1, 0.22, 0.34);
  }
  batch.add('disc', 'contact', '#253829', [x, 0.002, z], [w * 1.45, 1, d * 1.2]);
}
