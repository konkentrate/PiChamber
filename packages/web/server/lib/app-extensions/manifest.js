import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

export const APP_API_VERSION = 1;
export const APP_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export class AppExtensionError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'AppExtensionError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const entryPath = (value, packageDir, field, { required = false } = {}) => {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 4096 || value.includes('\0')) {
    throw new AppExtensionError('INVALID_APP_MANIFEST', `${field} is invalid`);
  }
  const raw = value.trim();
  if (isAbsolute(raw)) throw new AppExtensionError('INVALID_APP_MANIFEST', `${field} must be relative`);
  const absolute = resolve(packageDir, raw);
  const rel = relative(packageDir, absolute);
  if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) {
    throw new AppExtensionError('INVALID_APP_MANIFEST', `${field} leaves the extension folder`);
  }
  if (!/\.m?js$/.test(absolute)) throw new AppExtensionError('INVALID_APP_MANIFEST', `${field} must be a .js or .mjs file`);
  return absolute;
};

export const parseAppManifest = (value, { packageDir } = {}) => {
  if (!isRecord(value)) throw new AppExtensionError('INVALID_APP_MANIFEST', 'manifest is invalid');
  if (typeof packageDir !== 'string' || !isAbsolute(packageDir)) {
    throw new AppExtensionError('INVALID_APP_MANIFEST', 'package folder is invalid');
  }
  const allowed = new Set(['apiVersion', 'id', 'name', 'version', 'description', 'server', 'agent']);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new AppExtensionError('INVALID_APP_MANIFEST', `${key} is not supported`);
  }
  if (value.apiVersion !== APP_API_VERSION) throw new AppExtensionError('INVALID_APP_MANIFEST', 'apiVersion is unsupported');
  if (typeof value.id !== 'string' || value.id.length > 40 || !APP_ID_PATTERN.test(value.id)) {
    throw new AppExtensionError('INVALID_APP_MANIFEST', 'id is invalid');
  }
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (!name || name.length > 60) throw new AppExtensionError('INVALID_APP_MANIFEST', 'name is invalid');
  if (typeof value.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value.version)) {
    throw new AppExtensionError('INVALID_APP_MANIFEST', 'version is invalid');
  }
  let description;
  if (value.description !== undefined) {
    description = typeof value.description === 'string' ? value.description.trim() : '';
    if (!description || description.length > 240) throw new AppExtensionError('INVALID_APP_MANIFEST', 'description is invalid');
  }
  const server = entryPath(value.server, packageDir, 'server', { required: true });
  const agent = entryPath(value.agent, packageDir, 'agent');
  return { apiVersion: 1, id: value.id, name, version: value.version, ...(description ? { description } : {}), server, ...(agent ? { agent } : {}) };
};

const assertFileInside = async (folderReal, file, field) => {
  const real = await realpath(file);
  const rel = relative(folderReal, real);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new AppExtensionError('INVALID_APP_MANIFEST', `${field} leaves the extension folder`);
  }
  if (!(await stat(real)).isFile()) throw new AppExtensionError('INVALID_APP_MANIFEST', `${field} is not a file`);
  return real;
};

/** Read and validate `<folder>/pichamber-app.json` and its entry files. */
export const readAppExtension = async (folder) => {
  if (typeof folder !== 'string' || !isAbsolute(folder)) {
    throw new AppExtensionError('INVALID_APP_MANIFEST', 'extension folder is invalid');
  }
  let raw;
  try {
    raw = await readFile(join(folder, 'pichamber-app.json'), 'utf8');
  } catch (error) {
    throw new AppExtensionError('INVALID_APP_MANIFEST', error?.code === 'ENOENT' ? 'pichamber-app.json is missing' : 'pichamber-app.json is unreadable');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppExtensionError('INVALID_APP_MANIFEST', 'pichamber-app.json is invalid JSON');
  }
  const packageDir = await realpath(folder);
  const manifest = parseAppManifest(parsed, { packageDir });
  const server = await assertFileInside(packageDir, manifest.server, 'server');
  const agent = manifest.agent ? await assertFileInside(packageDir, manifest.agent, 'agent') : undefined;
  return { ...manifest, server, ...(agent ? { agent } : {}), packageDir };
};
