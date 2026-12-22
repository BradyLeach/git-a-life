import { createServer } from 'node:http';
import { readClassificationConfig } from '../src/classification-config.mjs';
import { createViewerHandler } from '../src/viewer-server.mjs';

const [repository, ref, ...extra] = process.argv.slice(2);
const host = process.env.GIT_A_LIFE_HOST?.trim() || '127.0.0.1';
const port = Number(process.env.GIT_A_LIFE_PORT ?? 4173);
const usage = 'Usage: node bin/viewer.mjs <repository-path> [ref]';

if (repository === '--help' && ref === undefined) {
  console.log(usage);
} else if (!repository || extra.length) {
  console.error(usage);
  process.exitCode = 1;
} else if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('GIT_A_LIFE_PORT must be an integer from 1 to 65535.');
  process.exitCode = 1;
} else {
  try {
    const classification = await readClassificationConfig();
    const server = createServer(createViewerHandler(repository, ref, classification));
    server.on('error', (error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
    server.listen(port, host, () => {
      const address = host.includes(':') ? `[${host}]` : host;
      console.log(`Git a life viewer at http://${address}:${port}`);
    });
  } catch (error) {
    console.error(`Invalid classification configuration: ${error.message}`);
    process.exitCode = 1;
  }
}
