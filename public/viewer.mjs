import { createAnimationClock, createCommitTiming, createHistoryNavigator, filterTimeline, indexTimeline } from '/src/playback.mjs';
import { createEntityClassifier } from '/src/classification.mjs';
import { createRenderer } from '/src/renderer.mjs';
import { SpatialEngine } from '/src/spatial-engine.mjs';
import { createGalaxyTheme } from '/themes/galaxy/index.mjs';
import { setupCamera } from '/camera.mjs';

/** @param {string} path @param {AbortSignal} signal */
async function* fetchRecords(path, signal) {
  const response = await fetch(path, { signal });
  if (response.status === 409) throw new Error('Git history changed. Reload the timeline to continue.');
  if (!response.ok || !response.body) throw new Error('Could not load Git history.');

  let pending = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    let newline;
    while ((newline = pending.indexOf('\n')) >= 0) {
      const record = JSON.parse(pending.slice(0, newline));
      pending = pending.slice(newline + 1);
      if (record.error) throw new Error(record.error);
      yield record;
    }
  }
  if (pending) throw new Error('Git history ended in the middle of a commit.');
}

const element = (id) => document.getElementById(id);
const status = element('status');
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

/** @param {string} text @param {boolean} [error] */
function showStatus(text, error = false) {
  status.textContent = text;
  status.toggleAttribute('data-error', error);
}

async function setup() {
  const canvas = element('viewport');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const params = new URLSearchParams(window.location.search);
  const metropolis = params.get('theme') === 'metropolis';
  const spiralPreview = !metropolis && params.get('layout') === 'spiral-preview';
  const theme = metropolis
    ? (await import('/themes/metropolis/index.mjs')).createMetropolisTheme()
    : createGalaxyTheme({ spiralPreview });
  if (metropolis) document.documentElement.dataset.theme = 'metropolis';
  const view = createRenderer(canvas, theme.scene, {
    reducedMotion: () => reducedMotion.matches,
    bottomOverlay: document.querySelector('.footer'),
  });
  const camera = setupCamera(canvas, view, theme.describe, { accent: theme.accent, navigation: theme.scene.navigation });
  const themeName = spiralPreview ? `${theme.name} · Spiral preview` : theme.name;
  document.title = `Git a life · ${themeName}`;
  element('theme-name').textContent = themeName;
  document.documentElement.style.setProperty('--accent', theme.accent);
  const legend = element('legend');
  for (const { label, color } of theme.legend) {
    const item = document.createElement('li');
    const swatch = document.createElement('span');
    swatch.style.backgroundColor = color;
    item.append(swatch, label);
    legend.append(item);
  }
  const play = element('play');
  const step = element('step');
  const restart = element('restart');
  const latest = element('latest');
  const speed = element('speed');
  const timeline = element('timeline');
  const positionLabel = element('timeline-position');
  const commitDate = element('commit-date');
  const commitLabel = element('commit');
  const entityCount = element('entity-count');
  const range = element('date-range');
  const rangeFields = element('range-fields');
  const rangeFrom = element('range-from');
  const rangeTo = element('range-to');
  const rangeMessage = element('range-message');
  const clock = createAnimationClock();
  const commitDuration = createCommitTiming(theme.playbackTiming);

  let index = [];
  let visible = [];
  let current = -1;
  let navigator;
  let classifier;
  let spatial;
  let classified;
  let positions;
  let abort;
  let timer;
  let nextCommitAt = 0;
  let stepRequested = false;
  let busy = false;
  let playing = false;
  let disposed = false;

  function syncControls(keepThumb = false) {
    const available = visible.length > 0;
    const next = available && current + 1 < visible.length;
    play.textContent = playing ? 'Pause' : 'Play';
    play.disabled = !playing && (busy || (!next && !theme.transitioning));
    step.disabled = busy || playing || stepRequested || !next;
    restart.disabled = busy;
    latest.disabled = busy || !available || (visible.length === index.length && current === visible.length - 1);
    speed.disabled = !available;
    timeline.disabled = busy || visible.length < 2;
    rangeFields.disabled = busy || !available;
    timeline.max = String(Math.max(1, visible.length));
    if (!keepThumb) timeline.value = String(Math.max(1, current + 1));
    const selected = visible[Number(timeline.value) - 1];
    positionLabel.textContent = `${available ? timeline.value : 0} / ${visible.length}`;
    timeline.setAttribute('aria-valuetext', selected ? `Commit ${selected.position}, ${selected.day}` : 'Timeline unavailable');
  }

  function stop() {
    clearTimeout(timer);
    timer = undefined;
    stepRequested = false;
    playing = false;
  }

  function pause() {
    stop();
    clock.pause();
    camera.suspendFollow();
    view.present();
  }

  function presentAnimation() {
    camera.resumeFollow();
    view.present(() => {
      const wasTransitioning = theme.transitioning;
      const active = theme.tick(clock.time());
      if (stepRequested && !theme.transitioning) {
        stepRequested = false;
        void go(current + 1, { animate: true });
      }
      if (playing && timer === undefined) schedule();
      if (!active && !playing) clock.pause();
      if (wasTransitioning && !theme.transitioning && !playing) syncControls();
      return active;
    });
  }

  function placeFrame(frame, snapshot) {
    if (frame.position === 1) spatial = theme.createLayout?.() ?? new SpatialEngine(theme.spatial, theme.strategies);
    classified = activeEntities(snapshot).map(classifier.classify);
    positions = spatial.update(classified);
    if (frame.position % 20 === 0) return new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function go(slot, { animate = false, rewind = false, fit = false, auto = false } = {}) {
    if (busy || disposed || !visible[slot]) return;
    busy = true;
    syncControls();
    if (!animate || current < 0) showStatus('Seeking commit…');
    try {
      const { frame, adjacent } = await navigator.seek(visible[slot].position, { restart: rewind, onStep: placeFrame });
      if (disposed) return;
      const byId = new Map(classified.map((entity) => [entity.id, entity]));
      const placements = positions.map((position) => ({ ...byId.get(position.id), ...position }));
      const { id, contributor, committedAt } = frame.commit;
      const contributorId = frame.updatedEntities.find(({ type }) => type === 'contributor')?.id;
      const motion = animate && adjacent && !reducedMotion.matches;
      const running = playing || !auto;
      if (motion && running) clock.resume();
      const time = clock.time();
      const duration = commitDuration(committedAt, index[frame.position - 2]?.committedAt);
      const animated = theme.update(placements, { id, contributorId, changes: frame.commit.changes }, motion, time, duration);
      nextCommitAt = time + duration;
      view.setBounds(placements, motion);
      camera.update(byId, placements, contributorId, running);
      if (animated && running) presentAnimation();
      else view.present();
      if (fit) view.fit({ world: motion });

      current = slot;
      commitLabel.textContent = `Commit ${frame.position} · ${id.slice(0, 7)} · ${contributor.name}`;
      commitDate.dateTime = committedAt;
      commitDate.textContent = dateFormat.format(new Date(committedAt));
      commitDate.title = new Date(committedAt).toISOString();
      entityCount.textContent = `${placements.length} ${placements.length === 1 ? 'entity' : 'entities'}`;
      const last = current === visible.length - 1;
      if (last) {
        stop();
        if (!animated) clock.pause();
      }
      showStatus(last ? (visible.length === index.length ? 'End of history' : 'End of range') : playing ? 'Playing' : 'Paused');
    } catch (error) {
      pause();
      if (!disposed) showStatus(error.message || 'Playback failed.', true);
    } finally {
      busy = false;
      syncControls();
      schedule();
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = undefined;
    if (!playing || busy || theme.transitioning || current + 1 >= visible.length) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (playing) void go(current + 1, { animate: true, auto: true });
    }, clock.delayUntil(nextCommitAt));
  }

  async function initialize() {
    busy = true;
    pause();
    syncControls();
    showStatus('Loading timeline…');
    try {
      abort?.abort();
      abort = new AbortController();
      const { signal } = abort;
      await navigator?.close();
      const response = await fetch('/api/classification', { signal });
      if (!response.ok) throw new Error('Could not load the classification settings.');
      classifier = createEntityClassifier(await response.json());
      const commits = [];
      for await (const record of fetchRecords('/api/timeline', signal)) commits.push(record);
      if (!commits.length) throw new Error('The selected repository has no commits.');
      if (disposed) return;
      index = indexTimeline(commits);
      visible = index;
      current = -1;
      const tip = index.at(-1).id;
      navigator = createHistoryNavigator(index, () => fetchRecords(`/api/history?tip=${encodeURIComponent(tip)}`, signal));
    } catch (error) {
      if (!disposed) showStatus(error.message || 'Could not load the timeline.', true);
      return;
    } finally {
      busy = false;
      syncControls();
    }
    await go(0, { animate: true, fit: true });
  }

  async function setRange(from, to, atEnd = false) {
    if (busy) return;
    if (from && to && from > to) {
      rangeMessage.textContent = 'The start date must be on or before the end date.';
      return;
    }
    const filtered = filterTimeline(index, from, to);
    if (!filtered.length) {
      rangeMessage.textContent = 'There are no commits in this date range.';
      return;
    }
    pause();
    rangeMessage.textContent = '';
    rangeFrom.value = from;
    rangeTo.value = to;
    range.open = false;
    visible = filtered;
    current = -1;
    await go(atEnd ? visible.length - 1 : 0);
  }

  step.addEventListener('click', () => {
    if (theme.transitioning) {
      stepRequested = true;
      syncControls();
      clock.resume();
      presentAnimation();
    } else {
      void go(current + 1, { animate: true });
    }
  });
  restart.addEventListener('click', () => {
    pause();
    if (visible.length) void go(0, { rewind: true });
    else void initialize();
  });
  latest.addEventListener('click', () => setRange('', '', true));
  timeline.addEventListener('input', () => {
    pause();
    syncControls(true);
    showStatus('Paused');
  });
  timeline.addEventListener('change', () => go(Number(timeline.value) - 1));
  element('range-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void setRange(rangeFrom.value, rangeTo.value);
  });
  element('range-clear').addEventListener('click', () => setRange('', ''));
  speed.addEventListener('change', () => {
    clock.setRate(Number(speed.value));
    schedule();
  });
  play.addEventListener('click', () => {
    if (playing) {
      pause();
      showStatus('Paused');
    } else {
      playing = current + 1 < visible.length;
      stepRequested = false;
      clock.resume();
      if (playing) showStatus('Playing');
      presentAnimation();
      schedule();
    }
    syncControls();
  });
  window.addEventListener('pagehide', ({ persisted }) => {
    if (persisted) return;
    disposed = true;
    stop();
    abort?.abort();
    void navigator?.close().catch(() => {});
    camera.dispose();
    theme.dispose();
    view.dispose();
  });
  void initialize();
}

function activeEntities({ repository, directories, files, contributors }) {
  return [repository, ...directories, ...files, ...contributors];
}

try {
  await setup();
} catch (error) {
  console.error(error);
  showStatus('Could not open the 3D viewer. Check that WebGL 2 is enabled.', true);
}
