import { readFile } from 'node:fs/promises';
import { createEntityClassifier } from './classification.mjs';

export async function readClassificationConfig(path = process.env.GIT_A_LIFE_CLASSIFICATION) {
  if (!path) return {};
  const config = JSON.parse(await readFile(path, 'utf8'));
  createEntityClassifier(config);
  return config;
}
