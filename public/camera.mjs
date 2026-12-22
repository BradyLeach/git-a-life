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

/**
 * @param {HTMLCanvasElement} canvas @param {ReturnType<import('../src/renderer.mjs').createRenderer>} view
 * @param {(entity: object) => string | undefined} [describe]
 */
export function setupCamera(canvas, view, describe) {
  const fit = element('fit');
  const fullscreen = element('fullscreen');
  const inspector = element('inspector');
  let entities = new Map();
  let selection;
  let gesture;

  function inspect(id) {
    const entity = entities.get(id);
    selection = entity?.id;
    view.select(selection);
    inspector.hidden = !entity;
    if (!entity) return;

    const parent = entities.get(entity.parentId);
    element('selection-name').textContent = nameOf(entity);
    element('selection-kind').textContent = labels[entity.type] ?? entity.type;
    setDetail('selection-representation', describe?.(entity));
    setDetail('selection-tier', entity.fileTier);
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
    if (distance <= 6) inspect(view.pick(event.clientX, event.clientY));
  });

  fit.addEventListener('click', () => view.fit());
  element('focus-selection').addEventListener('click', () => view.focusSelection());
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
    update(next) {
      entities = next;
      fit.disabled = !entities.size;
      inspect(selection);
    },
  };
}
