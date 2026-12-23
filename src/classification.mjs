import defaults from '../config/classification.json' with { type: 'json' };

/**
 * @typedef {{id: string, minBytes: number, diameter: number}} FileTier
 * @typedef {{id: string, minDepth: number}} DepthBand
 * @typedef {{id: string, minDescendants: number}} MagnitudeBand
 * @typedef {{classId: string, domainId?: string} & ({prefix: string} | {pattern: string})} DirectoryOverride
 * @typedef {{files?: {tiers?: FileTier[], unknownTier?: string},
 *    directories?: {depths?: DepthBand[], magnitudes?: MagnitudeBand[], overrides?: DirectoryOverride[]}}} ClassificationOptions
 */

function validateSection(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`);
}

function identifier(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function bands(items, field, minimum) {
  if (!Array.isArray(items) || !items.length || items[0]?.[field] !== minimum) {
    throw new Error(`${field} bands must start at ${minimum}`);
  }
  const ids = new Set();
  let previous = minimum - 1;
  return items.map((item) => {
    if (!item || !identifier(item.id) || ids.has(item.id)) throw new Error(`${field} bands require unique IDs`);
    const threshold = item[field];
    if (!Number.isSafeInteger(threshold) || threshold <= previous) {
      throw new Error(`${field} thresholds must be increasing integers`);
    }
    ids.add(item.id);
    previous = threshold;
    return Object.freeze({ ...item });
  });
}

// A star absorbs zero or more values. Remember its last match so either kind of wildcard
// can move forward without recursively exploring every possible split.
function matchesSequence(pattern, values, star, matches) {
  let token = 0;
  let cursor = 0;
  let lastStar = -1;
  let consumed = 0;
  while (cursor < values.length) {
    if (pattern[token] === star) {
      lastStar = token++;
      consumed = cursor;
    } else if (token < pattern.length && matches(pattern[token], values[cursor])) {
      token++;
      cursor++;
    } else if (lastStar >= 0) {
      token = lastStar + 1;
      cursor = ++consumed;
    } else {
      return false;
    }
  }
  while (pattern[token] === star) token++;
  return token === pattern.length;
}

function matchesSegment(pattern, name) {
  if (typeof pattern === 'string') return pattern === name;
  return matchesSequence(pattern, [...name], '*', (token, char) => token === '?' || token === char);
}

/** @param {DirectoryOverride[]} overrides */
function compileOverrides(overrides) {
  if (!Array.isArray(overrides)) throw new Error('Directory overrides must be an array');
  return overrides.map((rule) => {
    if (!rule || !identifier(rule.classId) || (rule.domainId !== undefined && !identifier(rule.domainId))) {
      throw new Error('Directory overrides require a classId and accept an optional domainId');
    }
    const literal = rule.prefix !== undefined;
    const pattern = rule.prefix ?? rule.pattern;
    if (literal === (rule.pattern !== undefined) || typeof pattern !== 'string') {
      throw new Error('Each directory override requires one prefix or pattern');
    }
    const segments = pattern.split('/');
    if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\0'))) {
      throw new Error(`Directory override must be a repository-relative path: ${JSON.stringify(pattern)}`);
    }
    const tokens = segments.map((segment) => segment !== '**' && /[*?]/.test(segment) ? [...segment] : segment);
    const literalCount = literal ? segments.length : tokens.filter((segment) => typeof segment === 'string' && segment !== '**').length;
    const constrainedCount = literal ? segments.length : tokens.filter((segment) => segment !== '**').length;
    return {
      classId: rule.classId,
      domainId: rule.domainId,
      constrainedCount,
      literalCount,
      matches: (path, parts) => literal ? path === pattern || path.startsWith(`${pattern}/`)
        : matchesSequence(tokens, parts, '**', matchesSegment),
    };
  }).sort((a, b) => b.constrainedCount - a.constrainedCount || b.literalCount - a.literalCount);
}

/** Compile independently configurable file tiers and directory rules. @param {ClassificationOptions} [options] */
export function createEntityClassifier(options = {}) {
  validateSection(options, 'Classification');
  if (options.files !== undefined) validateSection(options.files, 'File classification');
  if (options.directories !== undefined) validateSection(options.directories, 'Directory classification');
  const files = { ...defaults.files, ...options.files };
  const directories = { ...defaults.directories, ...options.directories };
  const tiers = bands(files.tiers, 'minBytes', 0);
  for (const { id, diameter } of tiers) {
    if (!Number.isFinite(diameter) || diameter <= 0) throw new Error(`Tier ${id} requires a positive diameter`);
  }
  const unknown = tiers.find(({ id }) => id === files.unknownTier);
  if (!unknown) throw new Error('unknownTier must name a configured file tier');
  const depths = bands(directories.depths, 'minDepth', 1);
  const magnitudes = bands(directories.magnitudes, 'minDescendants', 0);
  const overrides = compileOverrides(directories.overrides);

  /** @param {number | null} [sizeBytes] */
  function classifyFile(sizeBytes) {
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) return unknown;
    return tiers.findLast(({ minBytes }) => minBytes <= sizeBytes);
  }

  /** @param {string} path */
  function classifyDirectory(path) {
    const parts = path.split('/');
    const depth = parts.length;
    const override = overrides.find((rule) => rule.matches(path, parts));
    if (override) return { depth, directoryClass: override.classId, domainId: override.domainId };
    const band = depths.findLast(({ minDepth }) => minDepth <= depth);
    return { depth, directoryClass: band.id };
  }

  /** @param {number} descendantCount */
  function classifyDirectoryMagnitude(descendantCount) {
    if (!Number.isSafeInteger(descendantCount) || descendantCount < 0) return magnitudes[0];
    return magnitudes.findLast(({ minDescendants }) => minDescendants <= descendantCount);
  }

  return {
    classifyFile,
    classifyDirectory,
    classifyDirectoryMagnitude,
    classify(entity) {
      if (entity.type === 'file') {
        const { id, diameter } = classifyFile(entity.sizeBytes);
        return { ...entity, fileTier: id, diameter };
      }
      if (entity.type === 'directory') {
        const descendantCount = (entity.descendantFileCount ?? 0) + (entity.descendantDirectoryCount ?? 0);
        const { id: directoryMagnitude } = classifyDirectoryMagnitude(descendantCount);
        return { ...entity, ...classifyDirectory(entity.path), descendantCount, directoryMagnitude };
      }
      return entity;
    },
  };
}
