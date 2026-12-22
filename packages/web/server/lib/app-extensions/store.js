import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { AppExtensionError, readAppExtension } from './manifest.js';

export const extensionsRoot = (dataDir) => join(resolve(dataDir), 'extensions');
export const appExtensionsDataRoot = (dataDir) => join(resolve(dataDir), 'app-extensions');
const enabledFile = (dataDir) => join(appExtensionsDataRoot(dataDir), 'enabled.json');

export const readEnabledIds = async (dataDir) => {
  try {
    const parsed = JSON.parse(await readFile(enabledFile(dataDir), 'utf8'));
    if (!parsed || parsed.version !== 1 || !parsed.enabled || typeof parsed.enabled !== 'object' || Array.isArray(parsed.enabled)) {
      throw new Error('shape');
    }
    return new Set(Object.keys(parsed.enabled).filter((id) => parsed.enabled[id] === true));
  } catch (error) {
    if (error?.code === 'ENOENT') return new Set();
    throw new AppExtensionError('APP_EXTENSIONS_UNREADABLE', 'The app extension state file is unreadable.');
  }
};

export const writeEnabledIds = async (dataDir, ids) => {
  const file = enabledFile(dataDir);
  await mkdir(appExtensionsDataRoot(dataDir), { recursive: true, mode: 0o700 });
  const enabled = {};
  for (const id of [...ids].sort()) enabled[id] = true;
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, enabled }, null, 2)}\n`, { mode: 0o600 });
  const { rename } = await import('node:fs/promises');
  await rename(temp, file);
};

/** Scan direct subfolders of `<dataDir>/extensions` for valid manifests. */
export const discoverExtensions = async (dataDir, { logger = console } = {}) => {
  let entries;
  try {
    entries = await readdir(extensionsRoot(dataDir), { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return [];
    logger?.warn?.(`[app-extensions] could not scan extensions folder: ${error?.code ?? error?.message ?? 'UNKNOWN'}`);
    return [];
  }
  const found = [];
  const seen = new Set();
  for (const entry of entries.filter((item) => item.isDirectory() && !item.name.startsWith('.')).map((item) => item.name).sort()) {
    try {
      const ext = await readAppExtension(join(extensionsRoot(dataDir), entry));
      if (seen.has(ext.id)) continue;
      seen.add(ext.id);
      found.push(ext);
    } catch (error) {
      logger?.warn?.(`[app-extensions] skipped ${entry}: ${error?.code ?? error?.message ?? 'INVALID_APP_MANIFEST'}`);
    }
  }
  return found;
};

const storageFile = (dataDir, id) => join(appExtensionsDataRoot(dataDir), id, 'storage.json');

export const readStorage = async (dataDir, id) => {
  try {
    const parsed = JSON.parse(await readFile(storageFile(dataDir, id), 'utf8'));
    if (!parsed || parsed.version !== 1 || !parsed.values || typeof parsed.values !== 'object' || Array.isArray(parsed.values)) {
      throw new Error('shape');
    }
    return parsed.values;
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw new AppExtensionError('APP_STORAGE_UNREADABLE', 'The extension storage file is unreadable.');
  }
};

export const writeStorage = async (dataDir, id, values) => {
  const file = storageFile(dataDir, id);
  await mkdir(join(appExtensionsDataRoot(dataDir), id), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, values }, null, 2)}\n`, { mode: 0o600 });
  const { rename } = await import('node:fs/promises');
  await rename(temp, file);
};

export const removeExtensionData = async (dataDir, id) => {
  await rm(join(appExtensionsDataRoot(dataDir), id), { recursive: true, force: true });
};
