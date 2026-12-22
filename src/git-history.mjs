import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { posix } from 'node:path';
import { promisify } from 'node:util';

const runGit = promisify(execFile);
const logOptions = ['--first-parent', '--reverse', '--no-color', '--no-decorate', '--no-notes', '--no-show-signature'];

/**
 * @typedef {{type: 'create' | 'modify' | 'delete', path: string} |
 *   {type: 'rename' | 'move', path: string, previousPath: string}} FileChange
 * @typedef {{id: string, parentIds: string[], committedAt: string,
 *   contributor: {name: string, email: string}, changes: FileChange[]}} CommitEvent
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
export function readGitHistory(repositoryPath, ref = 'HEAD') {
  return readLog(repositoryPath, ref, [
    '--root', '--diff-merges=first-parent', '--find-renames', '--no-relative',
    '--no-ext-diff', '--no-textconv', '--encoding=UTF-8',
    '--format=%x00%H%x00%P%x00%cI%x00%an%x00%ae', '--name-status', '-z',
  ], parseHistory);
}

/** @param {string} repositoryPath @param {string} [ref] */
export function readGitTimeline(repositoryPath, ref = 'HEAD') {
  return readLog(repositoryPath, ref, ['--no-patch', '--format=%H%x00%cI', '-z'], async function* (stream) {
    const tokens = readTokens(stream);
    for await (const id of tokens) yield { id, committedAt: await readToken(tokens) };
  });
}

/** @param {AsyncIterable<Uint8Array>} stream */
async function* readTokens(stream) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let remainder = '';

  for await (const chunk of stream) {
    const tokens = (remainder + decoder.decode(chunk, { stream: true })).split('\0');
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
 * @returns {AsyncGenerator<CommitEvent>}
 */
async function* parseHistory(stream) {
  const tokens = readTokens(stream);
  /** @type {CommitEvent | undefined} */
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
    // Git adds a newline before the first status in each commit's diff.
    const status = token.replace(/^\n/, '');
    const path = await readToken(tokens);

    switch (status[0]) {
      case 'A':
        commit.changes.push({ type: 'create', path });
        break;
      case 'C':
        commit.changes.push({ type: 'create', path: await readToken(tokens) });
        break;
      case 'D':
        commit.changes.push({ type: 'delete', path });
        break;
      case 'M':
      case 'T':
        commit.changes.push({ type: 'modify', path });
        break;
      case 'R': {
        const destination = await readToken(tokens);
        const type = posix.dirname(path) === posix.dirname(destination) ? 'rename' : 'move';
        commit.changes.push({ type, path: destination, previousPath: path });
        break;
      }
      default:
        throw new Error(`Unexpected Git file status: ${JSON.stringify(status)}`);
    }
  }

  if (commit) yield commit;
}
