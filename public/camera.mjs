/** @param {string} id */
const element = (id) => document.getElementById(id);
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const number = new Intl.NumberFormat();
const labels = { repository: 'Repository', directory: 'Directory', file: 'File', contributor: 'Contributor' };

function nameOf(entity) {
  return entity.path || entity.name || labels[entity.type];
}

function setDetail(id, value) {
  const field = element(id);
  field.hidden = field.previousElementSibling.hidden = value === undefined;
  field.textContent = value ?? '';
}

function setupMinimap(view, { accent, mapAxes = [0, 2], mapColors = {}, activeIds, activate }) {
  const panel = element('minimap');
  const canvas = element('minimap-canvas');
  const toggle = element('minimap-toggle');
  const context = canvas.getContext('2d');
  const background = document.createElement('canvas');
  const staticContext = background.getContext('2d');
  const inset = 10;
  const activityColor = mapColors.activity ?? '#f7d497';
  let placements = [];
  let contributor;
  let eye;
  let target;
  let screenCursor;
  let dirty = true;
  let projection;
  let markers = [];

  function project(position) {
    return [projection.x + position[mapAxes[0]] * projection.scale,
      projection.y + position[mapAxes[1]] * projection.scale];
  }

  function buildBackground(width, height) {
    staticContext.clearRect(0, 0, width, height);
    markers = [];
    projection = undefined;
    if (!placements.length) return;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const { position, scale } of placements) {
      const x = position[mapAxes[0]], y = position[mapAxes[1]];
      minX = Math.min(minX, x - scale / 2);
      maxX = Math.max(maxX, x + scale / 2);
      minY = Math.min(minY, y - scale / 2);
      maxY = Math.max(maxY, y + scale / 2);
    }
    const scale = Math.min(Math.max(1, width - inset * 2) / Math.max(1, maxX - minX),
      Math.max(1, height - inset * 2) / Math.max(1, maxY - minY));
    projection = { scale, x: (width - (minX + maxX) * scale) / 2, y: (height - (minY + maxY) * scale) / 2 };

    for (const type of ['directory', 'repository']) {
      staticContext.fillStyle = mapColors[type] ?? accent;
      staticContext.globalAlpha = type === 'repository' ? 0.95 : 0.58;
      staticContext.beginPath();
      for (const { id, type: kind, position, scale } of placements) {
        if (type !== kind) continue;
        const [x, y] = project(position);
        const radius = type === 'repository' ? 3 : Math.max(1, Math.min(2.6, scale * projection.scale * 0.48));
        staticContext.moveTo(x + radius, y);
        staticContext.arc(x, y, radius, 0, Math.PI * 2);
        markers.push({ id, x, y });
      }
      staticContext.fill();
    }
    staticContext.globalAlpha = 1;
  }

  const bounded = (value, size) => Math.max(6, Math.min(size - 6, value));
  function draw() {
    if (panel.hidden || !context || !staticContext) return;
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const pixels = Math.round(width * ratio), lines = Math.round(height * ratio);
    if (canvas.width !== pixels || canvas.height !== lines || background.width !== pixels || background.height !== lines) {
      canvas.width = background.width = pixels;
      canvas.height = background.height = lines;
      context.setTransform(pixels / width, 0, 0, lines / height, 0, 0);
      staticContext.setTransform(pixels / width, 0, 0, lines / height, 0, 0);
      dirty = true;
    }
    if (dirty) {
      buildBackground(width, height);
      dirty = false;
    }
    context.clearRect(0, 0, width, height);
    context.drawImage(background, 0, 0, width, height);
    if (!projection) return;

    const active = new Set(contributor ? [contributor] : []);
    for (const id of activeIds?.() ?? []) {
      active.add(id);
      if (active.size >= 12) break;
    }
    context.fillStyle = activityColor;
    for (const id of active) {
      const position = view.positionOf(id);
      if (!position) continue;
      const [x, y] = project(position);
      context.globalAlpha = id === contributor ? 1 : 0.58;
      context.beginPath();
      context.arc(bounded(x, width), bounded(y, height), id === contributor ? 3.4 : 2.2, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;

    if (eye && target) {
      const [rawX, rawY] = project(eye.toArray());
      const [aimX, aimY] = project(target.toArray());
      const x = bounded(rawX, width), y = bounded(rawY, height);
      const angle = Math.atan2(aimY - rawY, aimX - rawX);
      context.save();
      context.translate(x, y);
      context.rotate(angle);
      context.fillStyle = '#f1f6ff';
      context.beginPath();
      context.moveTo(6, 0);
      context.lineTo(-4, 3.5);
      context.lineTo(-2, 0);
      context.lineTo(-4, -3.5);
      context.closePath();
      context.fill();
      context.restore();
    }

    if (screenCursor) {
      context.strokeStyle = '#e3efff';
      context.beginPath();
      context.arc(...screenCursor, 5, 0, Math.PI * 2);
      context.stroke();
    }
  }

  function jump(x, y) {
    if (!projection || !target) return;
    let picked;
    let closest = 8;
    for (const marker of markers) {
      const distance = Math.hypot(x - marker.x, y - marker.y);
      if (distance >= closest) continue;
      closest = distance;
      picked = marker.id;
    }
    const point = target.toArray();
    point[mapAxes[0]] = (x - projection.x) / projection.scale;
    point[mapAxes[1]] = (y - projection.y) / projection.scale;
    activate(picked, point);
  }

  function setOpen(open) {
    const restoreFocus = !open && document.activeElement === canvas;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) draw();
    if (restoreFocus) toggle.focus({ preventScroll: true });
  }

  const unsubscribe = view.onViewChange((position, aim) => {
    eye = position;
    target = aim;
    draw();
  });
  const resize = new ResizeObserver(draw);
  resize.observe(canvas);
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  canvas.addEventListener('click', (event) => {
    const rect = canvas.getBoundingClientRect();
    screenCursor = undefined;
    jump(event.clientX - rect.left, event.clientY - rect.top);
  });
  canvas.addEventListener('blur', () => {
    if (!screenCursor) return;
    screenCursor = undefined;
    draw();
  });
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  canvas.addEventListener('keydown', (event) => {
    if (!projection || !target) return;
    const direction = arrows[event.key];
    if (!direction && event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    const cursor = screenCursor ?? project(target.toArray());
    if (direction) {
      screenCursor = [bounded(cursor[0] + direction[0] * 12, canvas.clientWidth),
        bounded(cursor[1] + direction[1] * 12, canvas.clientHeight)];
      draw();
    } else {
      jump(bounded(cursor[0], canvas.clientWidth), bounded(cursor[1], canvas.clientHeight));
    }
  });

  return {
    update(next, id) {
      placements = next;
      contributor = id;
      toggle.disabled = !next.length;
      dirty = true;
    },
    close() { setOpen(false); },
    dispose() {
      unsubscribe();
      resize.disconnect();
    },
  };
}

/**
 * @param {HTMLCanvasElement} canvas @param {ReturnType<import('../src/renderer.mjs').createRenderer>} view
 * @param {(entity: object) => string | undefined} [describe]
 */
export function setupCamera(canvas, view, describe, { accent = '#a9c9ff', navigation } = {}) {
  const fit = element('fit');
  const followButton = element('follow-contributor');
  const fullscreen = element('fullscreen');
  const inspector = element('inspector');
  let entities = new Map();
  let contributor;
  let following = false;
  let selection;
  let gesture;

  function explore() {
    if (!following) return;
    following = false;
    followButton.setAttribute('aria-pressed', 'false');
    view.follow(undefined);
  }

  const minimap = setupMinimap(view, {
    accent, ...navigation,
    activate(id, point) {
      explore();
      if (id) inspect(id, true);
      if (!id || !view.focusSelection()) view.recenter(point);
    },
  });
  const unsubscribe = view.onManualNavigation(explore);

  function inspect(id, manual = false) {
    const entity = entities.get(id);
    selection = entity?.id;
    view.select(selection);
    inspector.hidden = !entity;
    if (!entity) return;
    if (manual && window.matchMedia('(max-width: 530px)').matches) minimap.close();

    const parent = entities.get(entity.parentId);
    element('selection-name').textContent = nameOf(entity);
    element('selection-kind').textContent = labels[entity.type] ?? entity.type;
    setDetail('selection-representation', describe?.(entity));
    setDetail('selection-tier', entity.fileTier ?? entity.directoryMagnitude);
    setDetail('selection-descendants', entity.descendantCount === undefined ? undefined : number.format(entity.descendantCount));
    setDetail('selection-size', entity.type === 'file'
      ? (Number.isSafeInteger(entity.sizeBytes) ? `${number.format(entity.sizeBytes)} bytes` : 'Unknown') : undefined);
    setDetail('selection-depth', entity.depth);
    setDetail('selection-class', entity.directoryClass);
    setDetail('selection-domain', entity.domainId);
    element('selection-parent').textContent = parent ? nameOf(parent) : '—';
    element('selection-updated').textContent = entity.modifiedAt ? date.format(new Date(entity.modifiedAt)) : '—';
  }

  canvas.addEventListener('pointerdown', (event) => {
    gesture = event.isPrimary && event.button === 0
      ? { id: event.pointerId, x: event.clientX, y: event.clientY } : undefined;
  });
  canvas.addEventListener('pointermove', (event) => {
    if (gesture?.id === event.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 6) {
      gesture = undefined;
    }
  });
  canvas.addEventListener('pointercancel', () => { gesture = undefined; });
  canvas.addEventListener('pointerup', (event) => {
    if (gesture?.id !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
    gesture = undefined;
    if (distance <= 6) inspect(view.pick(event.clientX, event.clientY), true);
  });

  followButton.addEventListener('click', () => {
    if (following) explore();
    else if (contributor) {
      following = true;
      followButton.setAttribute('aria-pressed', 'true');
      view.follow(contributor);
    }
  });
  fit.addEventListener('click', () => {
    explore();
    view.fit();
  });
  element('focus-selection').addEventListener('click', () => {
    explore();
    view.focusSelection();
  });
  element('clear-selection').addEventListener('click', () => inspect(undefined));
  fullscreen.hidden = !document.fullscreenEnabled;
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      element('camera-status').textContent = 'Fullscreen is unavailable.';
    }
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen';
    element('camera-status').textContent = '';
  });

  return {
    update(next, placements, activeContributor, followNow) {
      entities = next;
      contributor = activeContributor;
      fit.disabled = !entities.size;
      followButton.disabled = !contributor;
      minimap.update(placements, contributor);
      inspect(selection);
      if (!contributor) explore();
      else if (following && followNow) view.follow(contributor);
    },
    suspendFollow() { view.suspendFollow(); },
    resumeFollow() { if (following && contributor) view.follow(contributor); },
    dispose() {
      unsubscribe();
      minimap.dispose();
    },
  };
}
