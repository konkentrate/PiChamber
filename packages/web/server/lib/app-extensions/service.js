import { pathToFileURL } from 'node:url';

import { normalizeBlocks, ICON_PATTERN, PANEL_ID_PATTERN, cleanLine } from '../pi/extension-blocks.js';
import { parseExtensionCommandName, normalizeExtensionCommandArgs } from '../pi/extension-commands.js';
import { AppExtensionError } from './manifest.js';
import {
  appExtensionsDataRoot,
  discoverExtensions,
  extensionsRoot,
  readEnabledIds,
  readStorage,
  writeEnabledIds,
  writeStorage,
} from './store.js';

const MAX_HTML = 256_000;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const invalidPanel = (message) => new AppExtensionError('INVALID_APP_PANEL', message);

const normalizeBody = (value, current = null) => {
  if (!isRecord(value)) throw invalidPanel('panel body is invalid');
  const keys = Object.keys(value);
  const hasBlocks = Object.hasOwn(value, 'blocks');
  const hasHtml = Object.hasOwn(value, 'html');
  const hasData = Object.hasOwn(value, 'data');
  if (hasBlocks && hasHtml) throw invalidPanel('panel body cannot hold both blocks and html');
  if (hasBlocks) {
    if (keys.some((key) => key !== 'blocks')) throw invalidPanel('panel body has unsupported fields');
    const checked = normalizeBlocks(value.blocks, { where: 'panel body blocks' });
    if (checked.error) throw invalidPanel(checked.error);
    if (checked.blocks.length === 0) throw invalidPanel('panel body blocks are empty');
    return { blocks: checked.blocks };
  }
  if (hasHtml) {
    if (keys.some((key) => key !== 'html' && key !== 'data')) throw invalidPanel('panel body has unsupported fields');
    if (typeof value.html !== 'string' || value.html.length === 0 || value.html.length > MAX_HTML) {
      throw invalidPanel('panel body html is invalid');
    }
    return { html: value.html, ...(hasData ? { data: value.data } : {}) };
  }
  if (hasData && keys.every((key) => key === 'data')) {
    if (!current?.html) throw invalidPanel('data-only updates need an existing html panel');
    return { html: current.html, data: value.data };
  }
  throw invalidPanel('panel body must hold blocks or html');
};

const normalizePanel = (input, current = null) => {
  if (!isRecord(input)) throw invalidPanel('panel is invalid');
  const allowed = new Set(['id', 'title', 'icon', 'badge', 'count', 'attention', 'body']);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw invalidPanel(`unsupported panel field: ${key}`);
  const id = input.id ?? current?.id;
  if (typeof id !== 'string' || !PANEL_ID_PATTERN.test(id)) throw invalidPanel('panel id is invalid');
  const title = cleanLine(input.title ?? current?.title, 40);
  if (!title) throw invalidPanel('panel title is invalid');
  const panel = { id, title };
  for (const key of ['icon', 'badge']) {
    const raw = Object.hasOwn(input, key) ? input[key] : current?.[key];
    if (raw === null || raw === undefined) continue;
    if (key === 'icon' && (typeof raw !== 'string' || !ICON_PATTERN.test(raw))) throw invalidPanel('panel icon is invalid');
    if (key === 'badge' && (typeof raw !== 'string' || cleanLine(raw, 24).length === 0)) throw invalidPanel('panel badge is invalid');
    panel[key] = key === 'badge' ? cleanLine(raw, 24) : raw;
  }
  const count = Object.hasOwn(input, 'count') ? input.count : current?.count;
  if (count !== null && count !== undefined) {
    if (!Number.isInteger(count) || count < 0 || count > 999) throw invalidPanel('panel count is invalid');
    panel.count = count;
  }
  const attention = Object.hasOwn(input, 'attention') ? input.attention : current?.attention;
  if (attention === 'warning' || attention === 'error') panel.attention = attention;
  panel.body = normalizeBody(Object.hasOwn(input, 'body') ? input.body : current?.body, current?.body ?? null);
  return JSON.parse(JSON.stringify(panel));
};

export const createAppExtensionService = ({ dataDir, logger = console, onChange = () => {} } = {}) => {
  if (typeof dataDir !== 'string' || dataDir.length === 0) throw new Error('dataDir is required');
  const discovered = new Map();
  const enabled = new Set();
  const runtimes = new Map(); // id -> { panels: Map, commands: Map, cleanup, error }
  const listeners = new Set();
  let loaded = false;
  let loadPromise = null;
  let mutation = Promise.resolve();
  const serialize = (fn) => {
    const next = mutation.catch(() => {}).then(fn);
    mutation = next.catch(() => {});
    return next;
  };

  const emit = (frame) => {
    const copy = JSON.parse(JSON.stringify(frame));
    for (const listener of [...listeners]) {
      try { listener(copy); } catch {}
    }
  };

  const publicPanel = (extensionId, panel) => ({ extensionId, ...panel });

  const panelSnapshot = () => {
    const surfaces = [];
    for (const extensionId of [...runtimes.keys()].sort()) {
      const runtime = runtimes.get(extensionId);
      if (!runtime) continue;
      for (const panelId of [...runtime.panels.keys()].sort()) {
        surfaces.push(publicPanel(extensionId, runtime.panels.get(panelId)));
      }
    }
    return { surfaces };
  };

  const makeApi = (extId, runtime) => {
    const publish = (panel, existed) => {
      const copy = JSON.parse(JSON.stringify(panel));
      runtime.panels.set(copy.id, copy);
      emit({ type: 'surface', action: existed ? 'update' : 'register', extensionId: extId, id: copy.id, surface: publicPanel(extId, copy) });
      return publicPanel(extId, copy);
    };
    const api = {
      storage: {
        get: async (key) => (await readStorage(dataDir, extId))[key],
        set: async (key, value) => {
          if (typeof key !== 'string' || !key || key === '__proto__' || key === 'prototype' || key === 'constructor') {
            throw new AppExtensionError('INVALID_APP_STORAGE', 'storage key is invalid');
          }
          const values = await readStorage(dataDir, extId);
          values[key] = JSON.parse(JSON.stringify(value ?? null));
          await writeStorage(dataDir, extId, values);
          return true;
        },
        delete: async (key) => {
          const values = await readStorage(dataDir, extId);
          if (!Object.hasOwn(values, key)) return false;
          delete values[key];
          await writeStorage(dataDir, extId, values);
          return true;
        },
      },
      ui: {
        panel: {
          register: async (panel) => publish(normalizePanel(panel), false),
          update: async (id, patch) => {
            if (!isRecord(patch)) throw invalidPanel('panel patch is invalid');
            const current = runtime.panels.get(id);
            if (!current) throw new AppExtensionError('APP_PANEL_NOT_FOUND', 'No panel has that id.');
            return publish(normalizePanel({ ...current, ...patch, id }, current), true);
          },
          remove: async (id) => {
            if (!runtime.panels.delete(id)) return false;
            emit({ type: 'surface', action: 'remove', extensionId: extId, id });
            return true;
          },
        },
      },
      commands: {
        register: async (name, handler) => {
          const normalized = parseExtensionCommandName(name);
          if (!normalized) throw new AppExtensionError('INVALID_APP_COMMAND', 'command name is invalid');
          if (typeof handler !== 'function') throw new AppExtensionError('INVALID_APP_COMMAND', 'command handler must be a function');
          runtime.commands.set(normalized, handler);
          return { name: normalized };
        },
      },
    };
    return Object.freeze({
      storage: Object.freeze(api.storage),
      ui: Object.freeze({ panel: Object.freeze(api.ui.panel) }),
      commands: Object.freeze(api.commands),
    });
  };

  const clearRuntime = async (id) => {
    const runtime = runtimes.get(id);
    if (!runtime) return;
    runtimes.delete(id);
    for (const panelId of [...runtime.panels.keys()]) {
      emit({ type: 'surface', action: 'remove', extensionId: id, id: panelId });
    }
    try { await runtime.cleanup?.(); } catch {}
  };

  const activate = async (ext) => {
    await clearRuntime(ext.id);
    const runtime = { panels: new Map(), commands: new Map(), cleanup: null, error: null };
    runtimes.set(ext.id, runtime);
    try {
      const module = await import(pathToFileURL(ext.server).href);
      if (typeof module?.default !== 'function') throw new AppExtensionError('APP_ACTIVATION_FAILED', 'server entry has no default export');
      const cleanup = await module.default(makeApi(ext.id, runtime));
      if (typeof cleanup === 'function') runtime.cleanup = cleanup;
    } catch (error) {
      runtime.error = { code: typeof error?.code === 'string' ? error.code : 'APP_ACTIVATION_FAILED', message: String(error?.message ?? error).slice(0, 300) };
      for (const panelId of [...runtime.panels.keys()]) emit({ type: 'surface', action: 'remove', extensionId: ext.id, id: panelId });
      runtime.panels.clear();
      runtime.commands.clear();
      logger?.warn?.(`[app-extensions] could not activate ${ext.id}: ${runtime.error.code}`);
    }
  };

  const load = async () => {
    if (loaded) return;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      const found = await discoverExtensions(dataDir, { logger });
      discovered.clear();
      for (const ext of found) discovered.set(ext.id, ext);
      enabled.clear();
      for (const id of await readEnabledIds(dataDir)) if (discovered.has(id)) enabled.add(id);
      for (const id of [...enabled]) await activate(discovered.get(id));
      loaded = true;
    })().finally(() => { loadPromise = null; });
    return loadPromise;
  };

  const view = (ext) => {
    const runtime = runtimes.get(ext.id);
    const error = runtime?.error;
    const on = enabled.has(ext.id);
    const panelCount = runtime ? runtime.panels.size : 0;
    return {
      id: ext.id,
      name: ext.name,
      version: ext.version,
      ...(ext.description ? { description: ext.description } : {}),
      enabled: on,
      builtin: false,
      installed: true,
      capabilities: ['ui', 'commands', 'storage'],
      health: { state: !on ? 'disabled' : error ? 'failed' : 'ready', pid: null, activeRequests: 0 },
      ...(error ? { error } : {}),
      surfaces: { count: panelCount },
      panels: panelCount,
    };
  };

  const list = async () => {
    await load();
    const all = [...discovered.values()].sort((a, b) => a.id.localeCompare(b.id));
    return all.map(view);
  };

  const setEnabled = (id, nextEnabled) => serialize(async () => {
    await load();
    if (typeof nextEnabled !== 'boolean') throw new AppExtensionError('INVALID_APP_REQUEST', 'enabled must be a boolean');
    const ext = discovered.get(id);
    if (!ext) throw new AppExtensionError('APP_NOT_FOUND', 'No app extension has that id.');
    if (nextEnabled) {
      enabled.add(id);
      await writeEnabledIds(dataDir, enabled);
      await activate(ext);
    } else {
      enabled.delete(id);
      await writeEnabledIds(dataDir, enabled);
      await clearRuntime(id);
    }
    await onChange();
    return view(ext);
  });

  const panelsSnapshot = async () => {
    await load();
    return panelSnapshot();
  };

  const subscribePanels = async (listener) => {
    await load();
    listeners.add(listener);
    listener({ type: 'snapshot', ...panelSnapshot() });
    return () => listeners.delete(listener);
  };

  const runCommand = async (extensionId, commandName, rawArgs) => {
    await load();
    if (!enabled.has(extensionId)) throw new AppExtensionError('APP_EXTENSION_DISABLED', 'The app extension is not enabled.');
    const runtime = runtimes.get(extensionId);
    if (!runtime?.commands.size) throw new AppExtensionError('APP_COMMAND_NOT_FOUND', 'The command is not registered.');
    const command = parseExtensionCommandName(commandName);
    if (!command) throw new AppExtensionError('INVALID_APP_COMMAND', 'The command name is invalid.');
    const handler = runtime.commands.get(command);
    if (!handler) throw new AppExtensionError('APP_COMMAND_NOT_FOUND', 'The command is not registered.');
    const args = normalizeExtensionCommandArgs(rawArgs);
    const result = await handler(args, { extensionId, command });
    return { command, args, result: result === undefined ? null : result };
  };

  const agentEntries = async () => {
    await load();
    return {
      root: extensionsRoot(dataDir),
      extensions: [...enabled].sort().map((id) => discovered.get(id)).filter((ext) => ext?.agent).map((ext) => ({ id: ext.id, entry: ext.agent })),
    };
  };

  const shutdown = () => serialize(async () => {
    for (const id of [...runtimes.keys()]) await clearRuntime(id);
    listeners.clear();
  });

  return { list, setEnabled, panelsSnapshot, subscribePanels, runCommand, agentEntries, shutdown, dataRoot: appExtensionsDataRoot(dataDir) };
};
