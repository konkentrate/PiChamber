import { readFile, readdir, realpath, lstat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ID = /^[a-z][a-z0-9-]{0,47}$/;
const TEXT_LIMIT = 256 * 1024;
const MANIFEST_LIMIT = 16 * 1024;
const MAX_APPS = 40;
const nonKey = new Set(['constructor', 'prototype']);
export const validAppId = (id) => typeof id === 'string' && ID.test(id) && !nonKey.has(id);
const label = (value, max = 80) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const own = (value, id) => value && Object.hasOwn(value, id) ? value[id] : undefined;

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const readManifest = async (directory, id) => {
  const file = path.join(directory, 'app.json');
  const info = await lstat(file);
  if (!info.isFile() || info.size > MANIFEST_LIMIT) throw new Error('Invalid manifest file');
  const raw = JSON.parse(await readFile(file, 'utf8'));
  if (raw?.apiVersion !== 1 || raw.id !== id || !label(raw.title) || !Array.isArray(raw.panels) || raw.panels.length > 8
    || (raw.description !== undefined && !label(raw.description, 240))) throw new Error('Invalid app manifest');
  const panels = new Map();
  for (const panel of raw.panels) {
    if (!validAppId(panel?.id) || !label(panel.title) || panels.has(panel.id)
      || (panel.icon !== undefined && !validAppId(panel.icon))) throw new Error('Invalid app panel');
    panels.set(panel.id, { id: panel.id, title: panel.title, icon: panel.icon });
  }
  return { id, title: raw.title, description: raw.description, panels: [...panels.values()] };
};

const readCatalog = async (rootDir) => {
  if (!rootDir) return { apps: new Map(), unavailable: [] };
  if (!path.isAbsolute(rootDir)) throw new AppError(503, 'The apps directory must be absolute.');
  const root = await realpath(rootDir);
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => validAppId(entry.name) && entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  if (entries.length > MAX_APPS) throw new AppError(503, 'The apps directory contains too many apps.');
  const apps = new Map();
  const unavailable = [];
  for (const entry of entries) {
    try {
      const directory = path.join(root, entry.name);
      if (await realpath(directory) !== directory) throw new Error('Invalid directory');
      const metadata = await readManifest(directory, entry.name);
      apps.set(entry.name, { metadata, directory });
    } catch {
      unavailable.push(entry.name);
    }
  }
  return { apps, unavailable };
};

const validatedJson = (value) => {
  const json = JSON.stringify(value ?? null);
  if (typeof json !== 'string' || Buffer.byteLength(json) > TEXT_LIMIT) throw new AppError(502, 'The app response is not supported.');
  return JSON.parse(json);
};

const availableAction = (panel, id) => {
  if (!validAppId(id)) return null;
  const value = own(panel.actions, id);
  return typeof value?.validate === 'function' && typeof value.run === 'function' ? value : null;
};

export const createAppRegistry = ({ directory, enablement }) => {
  let catalog;
  // Code and manifests are changeable by the operator at restart, not by an API caller.
  const getCatalog = () => (catalog ??= readCatalog(directory).catch((error) => {
    catalog = null;
    throw error;
  }));
  const load = async (entry) => {
    const file = path.join(entry.directory, 'app.mjs');
    if (await realpath(file) !== file || !(await lstat(file)).isFile()) throw new Error('Invalid app module');
    return (await import(pathToFileURL(file).href)).default;
  };
  const getPanel = async (appId, panelId) => {
    const { apps } = await getCatalog();
    const entry = apps.get(appId);
    if (!entry?.metadata.panels.some(({ id }) => id === panelId) || !(await enablement.read()).has(appId)) {
      throw new AppError(404, 'The app panel is unavailable.');
    }
    const panel = own((await load(entry))?.panels, panelId);
    if (!(await enablement.read()).has(appId)) throw new AppError(404, 'The app panel is unavailable.');
    if (typeof panel?.read !== 'function') throw new AppError(502, 'The app panel could not be loaded.');
    return panel;
  };
  return {
    async list() {
      const { apps, unavailable } = await getCatalog();
      const enabled = await enablement.read();
      return validatedJson({ apps: [...apps.values()].map(({ metadata }) => ({ ...metadata, enabled: enabled.has(metadata.id) })), unavailable });
    },
    async setEnabled(appId, enabled) {
      const { apps } = await getCatalog();
      if (!apps.has(appId)) throw new AppError(404, 'The app is unavailable.');
      if (typeof enabled !== 'boolean') throw new AppError(400, 'Enabled must be a boolean.');
      await enablement.set(appId, enabled);
    },
    async view(appId, panelId) {
      const panel = await getPanel(appId, panelId);
      const body = await panel.read();
      if (body?.kind === 'html' && typeof body.html === 'string') {
        return validatedJson({ kind: 'html', html: body.html, data: body.data ?? null,
          actions: Object.keys(panel.actions ?? {}).filter((id) => availableAction(panel, id)).slice(0, 64) });
      }
      if (body?.kind === 'blocks' && Array.isArray(body.blocks)) {
        const buttons = Array.isArray(body.buttons) ? body.buttons.flatMap((button) => (
          label(button?.label) && availableAction(panel, button.action)
            ? [{ label: button.label, action: button.action, input: button.input ?? null }] : []
        )).slice(0, 12) : [];
        return validatedJson({ kind: 'blocks', blocks: body.blocks, buttons });
      }
      throw new AppError(502, 'The app returned an unsupported view.');
    },
    async invoke(appId, panelId, id, input = null) {
      const panel = await getPanel(appId, panelId);
      const action = availableAction(panel, id);
      if (!action) throw new AppError(404, 'The app action is unavailable.');
      if (action.validate(input) !== true) throw new AppError(400, 'The app action input is invalid.');
      return validatedJson(await action.run(input));
    },
  };
};
