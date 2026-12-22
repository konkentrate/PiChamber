import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAppExtensionService } from './service.js';
import { createAppExtensionHost } from '../pi/session-daemon/app-extension-host.js';
import { extensionsRoot } from './store.js';

const dirs = [];
afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const writeExtension = async (dataDir, id) => {
  const folder = join(extensionsRoot(dataDir), id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'pichamber-app.json'), JSON.stringify({
    apiVersion: 1,
    id,
    name: 'Demo',
    version: '1.0.0',
    server: './server.js',
    agent: './agent.js',
  }));
  await writeFile(join(folder, 'server.js'), `export default async function activate(api) {
    await api.storage.set('count', 0);
    await api.commands.register('bump', async (args) => {
      const count = Number(await api.storage.get('count')) + 1;
      await api.storage.set('count', count);
      await api.ui.panel.update('main', { body: { data: { count } } });
      return { count, args };
    });
    await api.ui.panel.register({ id: 'main', title: 'Demo panel', body: { html: '<p>hi</p>', data: { count: 0 } } });
    return async () => {};
  }\n`);
  await writeFile(join(folder, 'agent.js'), `export default function (pi, app) { pi.registerTool({ name: 'demo_tool_' + app.id, description: 'demo', parameters: { type: 'object' } }); }\n`);
  return folder;
};

describe('app extensions core', () => {
  it('discovers extensions disabled and activates them on enable', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'pichamber-apps-'));
    dirs.push(dataDir);
    await writeExtension(dataDir, 'demo');
    const service = createAppExtensionService({ dataDir, logger: { warn: vi.fn() } });
    expect(await service.list()).toEqual([expect.objectContaining({ id: 'demo', name: 'Demo', version: '1.0.0', enabled: false, installed: true, surfaces: { count: 0 }, panels: 0 })]);
    const enabled = await service.setEnabled('demo', true);
    expect(enabled).toMatchObject({ id: 'demo', enabled: true, panels: 1 });
    expect(await service.panelsSnapshot()).toEqual({ surfaces: [{
      extensionId: 'demo', id: 'main', title: 'Demo panel', body: { html: '<p>hi</p>', data: { count: 0 } },
    }] });
    const result = await service.runCommand('demo', 'bump', 'x');
    expect(result).toEqual({ command: 'bump', args: 'x', result: { count: 1, args: 'x' } });
    expect(await service.panelsSnapshot()).toMatchObject({ surfaces: [{ body: { html: '<p>hi</p>', data: { count: 1 } } }] });
    expect(await service.agentEntries()).toEqual({ root: extensionsRoot(dataDir), extensions: [{ id: 'demo', entry: join(extensionsRoot(dataDir), 'demo', 'agent.js') }] });
    await service.setEnabled('demo', false);
    expect(await service.panelsSnapshot()).toEqual({ surfaces: [] });
    await service.shutdown();
  });

  it('declares the Host API and panel shapes in pichamber-app.d.ts', async () => {
    const types = await readFile(new URL('../../../pichamber-app.d.ts', import.meta.url), 'utf8');
    for (const name of [
      'interface PiChamberAppApi',
      'interface PiChamberAppPanel',
      'interface PiChamberAppPage',
      'readonly storage: PiChamberAppStorage',
      'readonly ui: PiChamberAppUi',
      'readonly commands: PiChamberAppCommands',
      'register(panel: PiChamberAppPanel)',
      'update(id: string, patch: PiChamberAppPanelPatch)',
      'remove(id: string)',
    ]) {
      expect(types).toContain(name);
    }
  });

  it('loads configured agent entries in the daemon host and swaps factories on change', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'pichamber-apps-host-'));
    dirs.push(dataDir);
    await writeExtension(dataDir, 'demo');
    const host = createAppExtensionHost({ logger: { warn: vi.fn() } });
    const root = extensionsRoot(dataDir);
    const entry = join(root, 'demo', 'agent.js');
    const configured = await host.configure({ root, extensions: [{ id: 'demo', entry }] });
    expect(configured).toMatchObject({ enabledChanged: true, extensions: [{ id: 'demo', loaded: true }] });
    const factories = host.extensionFactories();
    expect(factories).toHaveLength(1);
    expect(factories[0].name).toBe('pichamber-app:demo');
    const tools = [];
    await factories[0].factory({ registerTool: (tool) => tools.push(tool) });
    expect(tools.map((tool) => tool.name)).toEqual(['demo_tool_demo']);
    const off = await host.configure({ root, extensions: [] });
    expect(off.enabledChanged).toBe(true);
    expect(host.extensionFactories()).toEqual([]);
  });
});
