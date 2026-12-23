/** @typedef {import('./git-history.mjs').CommitEvent} CommitEvent */
/** @typedef {CommitEvent['changes'][number]} FileChange */

/**
 * @typedef {{id: string, parentId: string | null, createdAt: string | null,
 *   modifiedAt: string | null, state: 'active' | 'deleted'}} Entity
 * @typedef {Entity & {type: 'repository' | 'directory' | 'file', path: string, sizeBytes?: number | null,
 *   descendantFileCount?: number, descendantDirectoryCount?: number}} PathEntity
 * @typedef {Entity & {type: 'contributor', name: string, email: string}} Contributor
 * @typedef {{entity: PathEntity, childCount: number}} Directory
 */

/** @param {string} path */
function parentPath(path) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

export class World {
  /** @type {PathEntity} */
  #repository = {
    id: 'repository', type: 'repository', path: '', parentId: null,
    createdAt: null, modifiedAt: null, state: 'active', descendantFileCount: 0, descendantDirectoryCount: 0,
  };

  /** @type {Map<string, Directory>} */
  #directories = new Map([['', { entity: this.#repository, childCount: 0 }]]);
  /** @type {Map<string, PathEntity>} */
  #files = new Map();
  /** @type {Map<string, Contributor>} */
  #contributors = new Map();
  /** @type {string | null} */
  #commitId = null;

  /**
   * Apply a commit delta and return detached snapshots of the affected entities.
   * @param {CommitEvent} commit
   */
  applyCommit(commit) {
    if ((commit.parentIds[0] ?? null) !== this.#commitId) {
      throw new Error(`Commit ${commit.id} does not follow ${this.#commitId ?? 'the empty world'}`);
    }

    const operations = this.#planFileChanges(commit.changes);
    /** @type {Set<PathEntity | Contributor>} */
    const updated = new Set();
    const affectedPaths = new Set(['']);

    // Resolve sources before applying destinations. A commit may reuse a vacated path.
    for (const { change, source } of operations) {
      if (!source || change.type === 'modify') continue;
      const oldParent = parentPath(source.path);
      this.#files.delete(source.path);
      this.#directories.get(oldParent).childCount--;
      this.#adjustDescendants(oldParent, 'descendantFileCount', -1);
      affectedPaths.add(oldParent);
    }

    for (const { change, source } of operations) {
      const directoryPath = parentPath(change.path);
      const file = source ?? this.#newPathEntity('file', change.path, commit);
      file.modifiedAt = commit.committedAt;
      if (change.sizeBytes !== undefined) file.sizeBytes = change.sizeBytes;

      switch (change.type) {
        case 'delete':
          file.state = 'deleted';
          break;
        case 'modify':
          affectedPaths.add(directoryPath);
          break;
        default: {
          const directory = this.#ensureDirectory(directoryPath, commit, updated);
          file.path = change.path;
          file.parentId = directory.entity.id;
          directory.childCount++;
          this.#adjustDescendants(directoryPath, 'descendantFileCount', 1);
          this.#files.set(file.path, file);
          affectedPaths.add(directoryPath);
        }
      }

      updated.add(file);
    }

    // A directory survives if the commit leaves any tracked descendants in it.
    this.#updateDirectories(affectedPaths, commit.committedAt, updated);
    this.#repository.createdAt ??= commit.committedAt;
    updated.add(this.#recordContributor(commit));
    this.#commitId = commit.id;
    return Array.from(updated, (entity) => ({ ...entity }));
  }

  /** Return a serialisable snapshot of the active world. */
  snapshot() {
    return {
      commitId: this.#commitId,
      repository: { ...this.#repository },
      directories: Array.from(this.#directories.values())
        .map(({ entity }) => ({ ...entity }))
        .filter(({ type }) => type === 'directory'),
      files: Array.from(this.#files.values(), (entity) => ({ ...entity })),
      contributors: Array.from(this.#contributors.values(), (entity) => ({ ...entity })),
    };
  }

  /** @param {FileChange[]} changes */
  #planFileChanges(changes) {
    const sources = new Set();
    const vacated = new Set();
    const destinations = new Set();

    const operations = changes.map((change) => {
      let source;
      if (change.type !== 'create') {
        const path = 'previousPath' in change ? change.previousPath : change.path;
        source = this.#files.get(path);
        if (!source || sources.has(path)) {
          throw new Error(`Invalid source file ${JSON.stringify(path)}`);
        }
        sources.add(path);
        if (change.type !== 'modify') vacated.add(path);
      }

      if (change.type !== 'delete') {
        if (destinations.has(change.path)) {
          throw new Error(`Duplicate destination ${JSON.stringify(change.path)}`);
        }
        destinations.add(change.path);
      }
      return { change, source };
    });

    for (const { change } of operations) {
      if (change.type === 'delete' || change.type === 'modify') continue;
      if (this.#files.has(change.path) && !vacated.has(change.path)) {
        throw new Error(`Destination already exists ${JSON.stringify(change.path)}`);
      }
    }

    return operations;
  }

  /**
   * @param {'file' | 'directory'} type
   * @param {string} path
   * @param {CommitEvent} commit
   * @returns {PathEntity}
   */
  #newPathEntity(type, path, commit) {
    return {
      id: `${type}:${commit.id}:${path}`, type, path, parentId: null,
      createdAt: commit.committedAt, modifiedAt: commit.committedAt, state: 'active',
    };
  }

  /**
   * @param {string} path
   * @param {CommitEvent} commit
   * @param {Set<PathEntity | Contributor>} updated
   * @returns {Directory}
   */
  #ensureDirectory(path, commit, updated) {
    const existing = this.#directories.get(path);
    if (existing) return existing;

    const parent = this.#ensureDirectory(parentPath(path), commit, updated);
    const entity = this.#newPathEntity('directory', path, commit);
    entity.parentId = parent.entity.id;
    entity.descendantFileCount = 0;
    entity.descendantDirectoryCount = 0;
    const directory = { entity, childCount: 0 };
    this.#directories.set(path, directory);
    parent.childCount++;
    this.#adjustDescendants(parent.entity.path, 'descendantDirectoryCount', 1);
    updated.add(entity);
    return directory;
  }

  /** @param {string} path @param {'descendantFileCount' | 'descendantDirectoryCount'} field @param {number} delta */
  #adjustDescendants(path, field, delta) {
    for (;;) {
      this.#directories.get(path).entity[field] += delta;
      if (!path) return;
      path = parentPath(path);
    }
  }

  /**
   * @param {Set<string>} affectedPaths
   * @param {string} date
   * @param {Set<PathEntity | Contributor>} updated
   */
  #updateDirectories(affectedPaths, date, updated) {
    for (const affected of affectedPaths) {
      let path = affected;
      while (path && this.#directories.get(path)?.childCount === 0) {
        const { entity } = this.#directories.get(path);
        entity.state = 'deleted';
        entity.modifiedAt = date;
        updated.add(entity);
        this.#directories.delete(path);
        path = parentPath(path);
        this.#directories.get(path).childCount--;
        this.#adjustDescendants(path, 'descendantDirectoryCount', -1);
      }
    }

    const visited = new Set();
    for (const affected of affectedPaths) {
      let path = affected;
      while (!visited.has(path)) {
        visited.add(path);
        const directory = this.#directories.get(path);
        if (directory) {
          directory.entity.modifiedAt = date;
          updated.add(directory.entity);
        }
        if (!path) break;
        path = parentPath(path);
      }
    }
  }

  /** @param {CommitEvent} commit */
  #recordContributor({ contributor: { name, email }, committedAt }) {
    const id = email ? `contributor:email:${email}` : `contributor:name:${name}`;
    let contributor = this.#contributors.get(id);
    if (!contributor) {
      contributor = {
        id, type: 'contributor', name, email, parentId: this.#repository.id,
        createdAt: committedAt, modifiedAt: committedAt, state: 'active',
      };
      this.#contributors.set(id, contributor);
    }
    contributor.name = name;
    contributor.modifiedAt = committedAt;
    return contributor;
  }
}
