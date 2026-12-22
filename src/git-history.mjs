import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { posix } from 'node:path';
import { promisify } from 'node:util';

const runGit = promisify(execFile);
const logOptions = ['--first-parent', '--reverse', '--no-color', '--no-decorate', '--no-notes', '--no-show-signature'];

/**
 * @typedef {({type: 'create' | 'modify' | 'delete', path: string} |
 *   {type: 'rename' | 'move', path: string, previousPath: string}) & {sizeBytes?: number | null}} FileChange
 * @typedef {{id: string, parentIds: string[], committedAt: string,
 *   contributor: {name: string, email: string}, changes: FileChange[]}} CommitEvent
 * @typedef {Omit<CommitEvent, 'changes'> & {changes: (FileChange & {blob?: string | null})[]}} RawCommit
 */

/**
 * @template T
 * @param {string} repositoryPath @param {string} ref @param {string[]} options
 * @param {(stream: AsyncIterable<Uint8Array>) => AsyncIterable<T>} parse
 */
async function* readLog(repositoryPath, ref, options, parse) {
  const gitOptions = ['-C', repositoryPath];
  const { stdout: resolvedRef } = await runGit('git', [
    ...gitOptions, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`,
  ]);

  const git = spawn('git', [
    ...gitOptions, 'log', ...logOptions, ...options,
    resolvedRef.trim(), '--',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const completion = once(git, 'close').then(
    ([code, signal]) => ({ code, signal }),
    (error) => ({ error }),
  );
  let stderr = '';
  git.stderr.setEncoding('utf8');
  git.stderr.on('data', (chunk) => { stderr += chunk; });

  try {
    yield* parse(git.stdout);
    const result = await completion;
    if (result.error) throw result.error;
    if (result.code !== 0) {
      throw new Error(stderr.trim() || `Git log exited with ${result.signal ?? result.code}`);
    }
  } finally {
    if (git.exitCode === null && git.signalCode === null) git.kill();
    await completion;
  }
}

/**
 * Read first-parent history from root to tip, with merge deltas against the first parent.
 * @param {string} repositoryPath @param {string} [ref] @returns {AsyncGenerator<CommitEvent>}
 */
export async function* readGitHistory(repositoryPath, ref = 'HEAD') {
  const history = readLog(repositoryPath, ref, [
    '--root', '--diff-merges=first-parent', '--find-renames', '--no-relative',
    '--no-ext-diff', '--no-textconv', '--encoding=UTF-8',
    '--format=%x00%H%x00%P%x00%cI%x00%an%x00%ae', '--raw', '--no-abbrev', '-z',
  ], parseHistory);
  /** @type {ReturnType<typeof openBlobSizes> | undefined} */
  let reader;
  /** @type {Map<string, number | null>} */
  const cache = new Map();

  try {
    for await (const commit of history) {
      /** @type {Map<string, number | null>} */
      const sizes = new Map();
      const missing = new Set();
      for (const { blob } of commit.changes) {
        if (!blob) continue;
        if (cache.has(blob)) sizes.set(blob, cache.get(blob));
        else missing.add(blob);
      }

      if (missing.size) {
        reader ??= openBlobSizes(repositoryPath);
        for await (const [blob, size] of reader.readBatches([...missing])) {
          sizes.set(blob, size);
          cache.set(blob, size);
          if (cache.size > 8192) cache.delete(cache.keys().next().value);
        }
      }

      yield {
        ...commit,
        changes: commit.changes.map(({ blob, ...change }) => blob === undefined ? change : {
          ...change, sizeBytes: sizes.get(blob) ?? null,
        }),
      };
    }
  } finally {
    await reader?.close();
  }
}

/** @param {string} repositoryPath */
function openBlobSizes(repositoryPath) {
  const git = spawn('git', ['-C', repositoryPath, 'cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  });
  const completion = once(git, 'close').then(([code]) => ({ code }), (error) => ({ error }));
  const lines = readTokens(git.stdout, '\n');
  let stderr = '';
  git.stderr.setEncoding('utf8');
  git.stderr.on('data', (chunk) => { stderr += chunk; });
  // A failed write also reaches the callback below.
  git.stdin.on('error', () => {});

  return {
    /** @param {string[]} ids */
    async *readBatches(ids) {
      const batchSize = 128;
      for (let start = 0; start < ids.length; start += batchSize) {
        const batch = ids.slice(start, start + batchSize);
        await new Promise((resolve, reject) => {
          git.stdin.write(`${batch.join('\n')}\n`, (error) => error ? reject(error) : resolve());
        });
        for (const expected of batch) {
          const { value, done } = await lines.next();
          if (done) {
            const result = await completion;
            if (result.error) throw result.error;
            throw new Error(stderr.trim() || 'Git ended the blob size lookup early');
          }
          const [id, type, bytes] = value.split(' ');
          if (id !== expected) throw new Error('Unexpected object in Git blob size output');
          const size = Number(bytes);
          yield [id, type === 'blob' && Number.isSafeInteger(size) && size >= 0 ? size : null];
        }
      }
    },
    async close() {
      git.stdin.end();
      if (git.exitCode === null && git.signalCode === null) git.kill();
      await lines.return();
      await completion;
    },
  };
}

/** @param {string} repositoryPath @param {string} [ref] */
export function readGitTimeline(repositoryPath, ref = 'HEAD') {
  return readLog(repositoryPath, ref, ['--no-patch', '--format=%H%x00%cI', '-z'], async function* (stream) {
    const tokens = readTokens(stream);
    for await (const id of tokens) yield { id, committedAt: await readToken(tokens) };
  });
}

/** @param {AsyncIterable<Uint8Array>} stream @param {string} [separator] */
async function* readTokens(stream, separator = '\0') {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let remainder = '';

  for await (const chunk of stream) {
    const tokens = (remainder + decoder.decode(chunk, { stream: true })).split(separator);
    remainder = tokens.pop();
    yield* tokens;
  }

  if (remainder + decoder.decode()) throw new Error('Truncated Git log output');
}

/** @param {AsyncIterator<string>} tokens */
async function readToken(tokens) {
  const { value, done } = await tokens.next();
  if (done) throw new Error('Truncated Git log output');
  return value;
}

/**
 * @param {AsyncIterable<Uint8Array>} stream
 * @returns {AsyncGenerator<RawCommit>}
 */
async function* parseHistory(stream) {
  const tokens = readTokens(stream);
  /** @type {RawCommit | undefined} */
  let commit;

  for await (const token of tokens) {
    // The format prefixes each commit header with an empty NUL-delimited field.
    if (token === '') {
      if (commit) yield commit;
      const id = await readToken(tokens);
      const parents = await readToken(tokens);
      const committedAt = await readToken(tokens);
      const name = await readToken(tokens);
      const email = await readToken(tokens);
      commit = {
        id,
        parentIds: parents ? parents.split(' ') : [],
        committedAt,
        contributor: { name, email },
        changes: [],
      };
      continue;
    }

    if (!commit) throw new Error('Missing commit header in Git log output');
    // Raw diff headers carry modes and full object IDs before the NUL-delimited paths.
    const [sourceMode, targetMode, , targetBlob, status] = token.trim().split(' ');
    if (!sourceMode.startsWith(':') || !status) throw new Error('Invalid raw Git diff header');
    const blob = targetMode.startsWith('100') ? targetBlob : null;
    const path = await readToken(tokens);

    switch (status[0]) {
      case 'A':
        commit.changes.push({ type: 'create', path, blob });
        break;
      case 'C':
        commit.changes.push({ type: 'create', path: await readToken(tokens), blob });
        break;
      case 'D':
        commit.changes.push({ type: 'delete', path });
        break;
      case 'M':
      case 'T':
        commit.changes.push({ type: 'modify', path, blob });
        break;
      case 'R': {
        const destination = await readToken(tokens);
        const type = posix.dirname(path) === posix.dirname(destination) ? 'rename' : 'move';
        commit.changes.push({ type, path: destination, previousPath: path, blob });
        break;
      }
      default:
        throw new Error(`Unexpected Git file status: ${JSON.stringify(status)}`);
    }
  }

  if (commit) yield commit;
}
