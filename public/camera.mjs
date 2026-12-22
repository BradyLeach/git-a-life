/** @param {string} id */
const element = (id) => document.getElementById(id);
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const labels = { repository: 'Repository', directory: 'Directory', file: 'File', contributor: 'Contributor' };

function nameOf(entity) {
  return entity.path || entity.name || labels[entity.type];
}

/** @param {HTMLCanvasElement} canvas @param {ReturnType<import('../src/renderer.mjs').createRenderer>} view */
export function setupCamera(canvas, view) {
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
