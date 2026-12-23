import { World } from './world.mjs';

/**
 * @typedef {import('./git-history.mjs').CommitEvent} CommitEvent
 * @typedef {{position: number, commit: CommitEvent,
 *   updatedEntities: ReturnType<World['applyCommit']>}} PlaybackFrame
 */

/**
 * Create a cursor that consumes one normalised commit per step.
 * @param {AsyncIterable<CommitEvent> | Iterable<CommitEvent>} history
 */
export function createPlayback(history) {
  const world = new World();
  let completed = false;

  async function* replay() {
    let position = 0;
    for await (const commit of history) {
      const updatedEntities = world.applyCommit(commit);
      yield { position: ++position, commit, updatedEntities };
    }
    completed = true;
  }

  const frames = replay();
  return {
    step: () => frames.next(),
    close: () => frames.return(),
    snapshot: () => world.snapshot(),
    async finish() {
      while (!(await frames.next()).done) {
        // Apply each remaining commit without retaining its frame.
      }
      if (!completed) throw new Error('Playback ended before all commits were applied');
      return world.snapshot();
    },
  };
}

/** @typedef {{id: string, committedAt: string, position: number, day: string}} TimelineEntry */

/** @param {{id: string, committedAt: string}[]} commits @returns {TimelineEntry[]} */
export function indexTimeline(commits) {
  return commits.map((commit, index) => ({
    ...commit, position: index + 1, day: new Date(commit.committedAt).toISOString().slice(0, 10),
  }));
}

/** @param {TimelineEntry[]} entries @param {string} from @param {string} to */
export function filterTimeline(entries, from, to) {
  return entries.filter(({ day }) => (!from || from <= day) && (!to || day <= to));
}

/**
 * Move through one indexed history while retaining only the current logical world.
 * @param {TimelineEntry[]} entries
 * @param {() => AsyncIterable<CommitEvent>} openHistory
 */
export function createHistoryNavigator(entries, openHistory) {
  let playback;
  let frame;
  let seeking = false;
  let closed = false;

  return {
    /**
     * @param {number} position
     * @param {{restart?: boolean, onStep?: (frame: PlaybackFrame, snapshot: ReturnType<World['snapshot']>) => void | Promise<void>}} [options]
     */
    async seek(position, { restart = false, onStep } = {}) {
      if (closed || seeking) throw new Error('The history navigator is busy or closed.');
      if (!Number.isInteger(position) || position < 1 || position > entries.length) {
        throw new RangeError('Commit position is outside the timeline.');
      }
      const previous = frame?.position ?? 0;
      seeking = true;
      try {
        if (!playback || restart || position < previous) {
          await playback?.close();
          playback = createPlayback(openHistory());
          frame = undefined;
        }

        let snapshot;
        while ((frame?.position ?? 0) < position) {
          const next = await playback.step();
          if (closed) throw new Error('The history navigator was closed.');
          if (next.done || next.value.commit.id !== entries[next.value.position - 1]?.id) {
            throw new Error('Git history changed. Reload the timeline to continue.');
          }
          frame = next.value;
          if (onStep) {
            snapshot = playback.snapshot();
            await onStep(frame, snapshot);
          }
        }
        if (position === entries.length) {
          // Drain the stream so late Git errors reach the viewer and the reader closes.
          if (!(await playback.step()).done) throw new Error('Git history changed. Reload the timeline to continue.');
        }
        return { frame, snapshot: snapshot ?? playback.snapshot(), adjacent: !restart && position === previous + 1 };
      } catch (error) {
        await playback?.close().catch(() => {});
        playback = undefined;
        frame = undefined;
        throw error;
      } finally {
        seeking = false;
      }
    },
    async close() {
      closed = true;
      await playback?.close();
    },
  };
}

export function createAnimationClock(now = () => performance.now()) {
  let elapsed = 0;
  let started;
  let rate = 1;
  const time = () => started === undefined ? elapsed : elapsed + (now() - started) * rate / 1000;

  return {
    time,
    resume() {
      started ??= now();
    },
    pause() {
      elapsed = time();
      started = undefined;
    },
    setRate(value) {
      elapsed = time();
      if (started !== undefined) started = now();
      rate = value;
    },
    delayUntil(deadline) {
      return Math.max(0, (deadline - time()) * 1000 / rate);
    },
  };
}

/** Convert first-parent commit gaps into seconds on the playback clock. */
export function createCommitTiming({ sourceSecondsPerSecond = 1800, minSeconds = 0.8,
  maxSeconds = 3.2, firstSeconds = 1.6 } = {}) {
  if (![sourceSecondsPerSecond, minSeconds, maxSeconds, firstSeconds].every((n) => Number.isFinite(n) && n > 0)
      || maxSeconds < minSeconds) {
    throw new RangeError('Playback timing requires positive values and a maximum at least as large as its minimum.');
  }
  return (current, previous) => {
    const gap = previous === undefined ? firstSeconds : (Date.parse(current) - Date.parse(previous))
      / (1000 * sourceSecondsPerSecond);
    return Math.min(maxSeconds, Math.max(minSeconds, Number.isFinite(gap) ? gap : minSeconds));
  };
}

const compare = (left, right) => left < right ? -1 : left > right ? 1 : 0;

function orderVisualChanges(changes) {
  const ordered = changes.map((change) => {
    const path = change.path ?? change.id;
    const names = change.type === 'directory' ? path.split('/') : [path];
    return { change, folder: change.type === 'directory', names, folded: names.map((name) => name.toLowerCase()) };
  });
  ordered.sort((a, b) => {
    if (a.folder !== b.folder) return a.folder ? -1 : 1;
    const length = Math.min(a.names.length, b.names.length);
    for (let index = 0; index < length; index++) {
      const result = compare(a.folded[index], b.folded[index]) || compare(a.names[index], b.names[index]);
      if (result) return result;
    }
    return a.names.length - b.names.length || Number(Boolean(b.change.removing)) - Number(Boolean(a.change.removing))
      || compare(a.change.id, b.change.id);
  });
  return ordered.map(({ change }) => change);
}

/** Launch visual changes at evenly spaced deadlines, with bounded work per frame. */
export function createTransitionQueue({ maxStartsPerFrame = 96 } = {}) {
  if (!Number.isSafeInteger(maxStartsPerFrame) || maxStartsPerFrame < 1) {
    throw new RangeError('The visual changes per frame limit must be a positive integer.');
  }
  let steps = [];
  let cursor = 0;
  let started = 0;
  let spacing = 0;
  let duration = 0;

  function* deadlines() {
    for (const [index, change] of steps.entries()) {
      yield { change, start: started + spacing * index, duration };
    }
  }

  return {
    get pending() { return cursor < steps.length; },
    start(changes, time, windowSeconds, effectSeconds, leadSeconds = 0) {
      steps = orderVisualChanges(changes);
      cursor = 0;
      started = time + leadSeconds;
      const visualSeconds = windowSeconds - leadSeconds;
      duration = Math.min(effectSeconds, visualSeconds * (steps.length > 1 ? 0.4 : 1));
      spacing = steps.length > 1 ? (visualSeconds - duration) / (steps.length - 1) : 0;
      return deadlines();
    },
    tick(now) {
      const end = Math.min(cursor + maxStartsPerFrame, steps.length);
      while (cursor < end) {
        const start = started + spacing * cursor;
        if (start - now > 1e-9) break;
        steps[cursor++].start({ start, duration, now });
      }
      if (cursor === steps.length) {
        cursor = 0;
        steps = [];
      }
    },
    clear() {
      steps = [];
      cursor = 0;
    },
  };
}
