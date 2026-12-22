import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isInside = (root, target) => {
  const rel = relative(root, target);
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel);
};

export const parseAppExtensionConfig = (payload) => {
  if (!isRecord(payload) || typeof payload.root !== 'string' || !isAbsolute(payload.root) || !Array.isArray(payload.extensions) || payload.extensions.length > 256) {
    throw new Error('INVALID_ARGUMENT');
  }
  const seen = new Set();
  const extensions = payload.extensions.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.length > 40 || !ID_PATTERN.test(entry.id) || typeof entry.entry !== 'string' || !isAbsolute(entry.entry)) {
      throw new Error('INVALID_ARGUMENT');
    }
    if (seen.has(entry.id)) throw new Error('INVALID_ARGUMENT');
    seen.add(entry.id);
    return { id: entry.id, entry: resolve(entry.entry) };
  });
  return { root: resolve(payload.root), extensions };
};

export const createAppExtensionHost = ({
  importModule = (entry) => import(pathToFileURL(entry).href),
  logger = console,
} = {}) => {
  let loaded = new Map();
  let queue = Promise.resolve();

  const loadFactory = async (root, entry) => {
    const [rootReal, entryReal] = await Promise.all([realpath(root), realpath(entry)]);
    if (!isInside(rootReal, entryReal)) throw new Error('entry is outside the extensions folder');
    const module = await importModule(entryReal);
    if (typeof module?.default !== 'function') throw new Error('agent entry has no default export');
    return { entry: entryReal, factory: module.default };
  };

  const applyConfig = async (payload) => {
    const config = parseAppExtensionConfig(payload);
    const next = new Map();
    const results = [];
    for (const ext of config.extensions) {
      const previous = loaded.get(ext.id);
      try {
        const resolved = previous && previous.requestedEntry === ext.entry
          ? previous
          : await loadFactory(config.root, ext.entry);
        next.set(ext.id, { id: ext.id, requestedEntry: ext.entry, ...resolved });
        results.push({ id: ext.id, loaded: true });
      } catch (error) {
        logger.warn?.(`[app-extensions] could not load agent entry for ${ext.id}: ${error?.code ?? error?.message ?? 'unknown'}`);
        results.push({ id: ext.id, loaded: false, error: 'The agent entry could not be loaded.' });
      }
    }
    const signature = (map) => JSON.stringify([...map.values()].map((item) => [item.id, item.entry]).sort(([a], [b]) => a.localeCompare(b)));
    const enabledChanged = signature(loaded) !== signature(next);
    loaded = next;
    return { enabledChanged, extensions: results };
  };

  const configure = (payload) => {
    const task = queue.then(() => applyConfig(payload));
    queue = task.catch(() => {});
    return task;
  };

  const extensionFactories = () => [...loaded.values()].map((ext) => ({
    name: `pichamber-app:${ext.id}`,
    replaceable: false,
    factory: async (pi) => { await ext.factory(pi, Object.freeze({ id: ext.id })); },
  }));

  return { configure, extensionFactories };
};
