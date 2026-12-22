import { readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { readGitHistory, readGitTimeline } from './git-history.mjs';

const assets = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/viewer.css', ['public/viewer.css', 'text/css']],
  ['/config/classification.json', ['config/classification.json', 'application/json']],
  ...['public/viewer.mjs', 'public/camera.mjs', 'src/renderer.mjs', 'src/playback.mjs', 'src/world.mjs',
    'src/spatial-engine.mjs', 'src/spatial-grid.mjs', 'src/classification.mjs'].map((path) => [
    '/' + path.replace(/^public\//, ''), [path, 'text/javascript'],
  ]),
  ['/vendor/three.module.js', ['node_modules/three/build/three.module.js', 'text/javascript']],
  ['/vendor/three.core.js', ['node_modules/three/build/three.core.js', 'text/javascript']],
  ['/vendor/OrbitControls.js', ['node_modules/three/examples/jsm/controls/OrbitControls.js', 'text/javascript']],
]);

/** @param {string} path */
function themeAsset(path) {
  if (!/^\/themes\/[a-z0-9-]+(?:\/[a-z0-9-]+)+\.(?:mjs|json)$/.test(path)) return undefined;
  return [path.slice(1), path.endsWith('.json') ? 'application/json' : 'text/javascript'];
}

/** @param {AsyncIterable<object>} records */
async function* jsonRecords(records) {
  try {
    for await (const event of records) {
      yield `${JSON.stringify(event)}\n`;
    }
  } catch (error) {
    console.error(error.stderr?.trim() || error.message);
    yield `${JSON.stringify({ error: 'Git could not read the selected repository and ref.' })}\n`;
  }
}

/**
 * @param {string} repository @param {string} [ref]
 * @param {import('./classification.mjs').ClassificationOptions} [classification]
 * @returns {import('node:http').RequestListener}
 */
export function createViewerHandler(repository, ref, classification = {}) {
  const indexedTips = new Set();
  async function* timeline() {
    let tip;
    for await (const record of readGitTimeline(repository, ref)) {
      tip = record.id;
      yield record;
    }
    if (!tip) return;
    indexedTips.delete(tip);
    indexedTips.add(tip);
    if (indexedTips.size > 32) indexedTips.delete(indexedTips.values().next().value);
  }

  return async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end('Method not allowed');
      return;
    }

    const [path, query] = request.url?.split('?', 2) ?? [];
    try {
      if (path === '/api/classification') {
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.end(JSON.stringify(classification));
        return;
      }
      if (path === '/api/history' || path === '/api/timeline') {
        const tip = new URLSearchParams(query).get('tip');
        if (path === '/api/history' && tip !== null && !indexedTips.has(tip)) {
          response.writeHead(409).end('Reload the timeline to continue.');
          return;
        }
        response.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        const records = path === '/api/timeline' ? timeline() : readGitHistory(repository, tip ?? ref);
        await pipeline(jsonRecords(records), response);
        return;
      }

      const asset = assets.get(path) ?? themeAsset(path);
      if (!asset) {
        response.writeHead(404).end('Not found');
        return;
      }
      const [file, type] = asset;
      const content = await readFile(new URL(`../${file}`, import.meta.url));
      response.setHeader('Content-Type', `${type}; charset=utf-8`);
      response.end(content);
    } catch (error) {
      if (response.destroyed) return;
      if (error.code === 'ENOENT') {
        response.writeHead(404).end('Not found');
        return;
      }
      console.error(error.message);
      if (response.headersSent) response.destroy();
      else response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Viewer request failed');
    }
  };
}
