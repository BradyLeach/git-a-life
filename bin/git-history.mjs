import { pipeline } from 'node:stream/promises';
import { createEntityClassifier } from '../src/classification.mjs';
import { readClassificationConfig } from '../src/classification-config.mjs';
import { readGitHistory } from '../src/git-history.mjs';
import { createPlayback } from '../src/playback.mjs';
import { SpatialEngine } from '../src/spatial-engine.mjs';

const args = process.argv.slice(2);
const mode = ['--world', '--layout'].includes(args[0]) ? args.shift() : undefined;
const [repositoryPath, ref, ...extra] = args;
const usage = 'Usage: node bin/git-history.mjs [--world | --layout] <repository-path> [ref]';

if (!mode && args.length === 1 && args[0] === '--help') {
  console.log(usage);
} else if (!repositoryPath || extra.length) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    const history = readGitHistory(repositoryPath, ref);
    const output = mode ? completedWorld(history, mode) : history;
    await pipeline(output, async function* (records) {
      for await (const record of records) yield `${JSON.stringify(record)}\n`;
    }, process.stdout);
  } catch (error) {
    if (error.code !== 'EPIPE') {
      console.error(error.stderr?.trim() || error.message);
      process.exitCode = 1;
    }
  }
}

/**
 * @param {AsyncIterable<import('../src/git-history.mjs').CommitEvent>} history
 * @param {string} mode
 */
async function* completedWorld(history, mode) {
  const classifier = mode === '--layout' ? createEntityClassifier(await readClassificationConfig()) : undefined;
  const world = await createPlayback(history).finish();
  if (mode === '--world') {
    yield world;
  } else {
    const { repository, directories, files, contributors } = world;
    const entities = [repository, ...directories, ...files, ...contributors].map(classifier.classify);
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    yield new SpatialEngine().update(entities).map((position) => {
      const { sizeBytes, fileTier, depth, directoryClass, domainId, directoryMagnitude,
        descendantFileCount, descendantDirectoryCount, descendantCount } = byId.get(position.id);
      return { ...position, sizeBytes, fileTier, depth, directoryClass, domainId, directoryMagnitude,
        descendantFileCount, descendantDirectoryCount, descendantCount };
    });
  }
}
