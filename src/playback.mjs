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
