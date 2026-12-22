import { describe, expect, test } from 'bun:test';

import { AppExtensionApiError, type AppExtensionsApi } from './api';
import { createAppExtensionsStore } from './store';
import type { AppExtensionCommandResult, AppExtensionSurface, AppExtensionView } from './types';

const view = (overrides: Partial<AppExtensionView> = {}): AppExtensionView => ({
  id: 'demo',
  name: 'Demo App',
  version: '1.0.0',
  enabled: false,
  builtin: false,
  installed: true,
  capabilities: ['ui', 'commands'],
  health: { state: 'disabled', pid: null, activeRequests: 0 },
  surfaces: { count: 0 },
  ...overrides,
});

const surface = (overrides: Partial<AppExtensionSurface> = {}): AppExtensionSurface => ({
  extensionId: 'demo',
  id: 'main',
  title: 'Main',
  body: { blocks: [{ component: 'kv', rows: [{ label: 'Status', value: 'Ready' }] }] },
  ...overrides,
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const makeStore = () => {
  let runtimeKey = 'runtime-1';
  let clock = 1000;
  const impl = {
    list: async (): Promise<AppExtensionView[]> => [],
    setEnabled: async (id: string, enabled: boolean): Promise<AppExtensionView> => view({ id, enabled }),
    install: async (path: string): Promise<AppExtensionView> => view({ id: 'installed', name: path }),
    remove: async (): Promise<void> => undefined,
    getSurfaces: async (): Promise<AppExtensionSurface[]> => [],
    dispatchCommand: async (extensionId: string, command: string, args?: string): Promise<AppExtensionCommandResult> => ({
      command,
      args: args ?? '',
      result: { extensionId },
    }),
  };
  const api: AppExtensionsApi = {
    list: () => impl.list(),
    setEnabled: (id, enabled) => impl.setEnabled(id, enabled),
    install: (path) => impl.install(path),
    remove: () => impl.remove(),
    getSurfaces: () => impl.getSurfaces(),
    dispatchCommand: (extensionId, command, args) => impl.dispatchCommand(extensionId, command, args),
  };
  const store = createAppExtensionsStore({
    api,
    getRuntimeKeyFn: () => runtimeKey,
    now: () => clock,
  });
  return {
    store,
    impl,
    setRuntimeKey: (key: string) => { runtimeKey = key; },
    advanceClock: (ms: number) => { clock += ms; },
  };
};

describe('useAppExtensionsStore', () => {
  test('loads the management list and keeps the previous list on refresh failure', async () => {
    const { store, impl } = makeStore();
    impl.list = async () => [view()];
    await store.getState().loadExtensions();
    expect(store.getState().extensionsStatus).toBe('ready');
    expect(store.getState().extensions?.[0]?.id).toBe('demo');

    impl.list = async () => {
      throw new Error('offline');
    };
    await store.getState().loadExtensions({ force: true });
    expect(store.getState().extensionsStatus).toBe('error');
    expect(store.getState().extensionsError).toBe('offline');
    expect(store.getState().extensions?.[0]?.id).toBe('demo');
  });

  test('a failed first management read is an error, not an empty list', async () => {
    const { store, impl } = makeStore();
    impl.list = async () => {
      throw new Error('offline');
    };
    await store.getState().loadExtensions();
    expect(store.getState().extensions).toBeNull();
    expect(store.getState().extensionsStatus).toBe('error');
  });

  test('applies snapshots and register/update/remove events, preserving unaffected surfaces', () => {
    const { store } = makeStore();
    const first = surface({ id: 'first' });
    const second = surface({ id: 'second', title: 'Second' });
    store.getState().applySurfaceSnapshot([first, second]);
    expect(store.getState().surfaces).toEqual([first, second]);
    expect(store.getState().surfacesAuthoritative).toBe(true);

    const updated = surface({ id: 'second', title: 'Updated' });
    store.getState().applySurfaceEvent({
      type: 'surface',
      action: 'update',
      extensionId: 'demo',
      id: 'second',
      surface: updated,
    });
    const afterUpdate = store.getState().surfaces;
    expect(afterUpdate).toHaveLength(2);
    expect(afterUpdate[0]).toBe(first);
    expect(afterUpdate[1]).toBe(updated);

    store.getState().applySurfaceEvent({
      type: 'surface',
      action: 'remove',
      extensionId: 'demo',
      id: 'missing',
    });
    expect(store.getState().surfaces).toBe(afterUpdate);

    store.getState().applySurfaceEvent({
      type: 'surface',
      action: 'remove',
      extensionId: 'demo',
      id: 'first',
    });
    expect(store.getState().surfaces).toEqual([updated]);

    store.getState().applySurfaceEvent({
      type: 'surface',
      action: 'register',
      extensionId: 'demo',
      id: 'third',
      surface: surface({ id: 'third' }),
    });
    expect(store.getState().surfaces.map((entry) => entry.id)).toEqual(['second', 'third']);
  });

  test('a failed surface refresh preserves the last snapshot and stays distinct from empty success', async () => {
    const { store, impl } = makeStore();
    const current = surface();
    store.getState().applySurfaceSnapshot([current]);
    impl.getSurfaces = async () => {
      throw new Error('offline');
    };
    await store.getState().refreshSurfaces();
    expect(store.getState().surfaces).toEqual([current]);
    expect(store.getState().surfacesAuthoritative).toBe(true);
    expect(store.getState().surfacesError).toBe('offline');

    const fresh = makeStore();
    fresh.impl.getSurfaces = async () => {
      throw new Error('offline');
    };
    await fresh.store.getState().refreshSurfaces();
    expect(fresh.store.getState().surfaces).toEqual([]);
    expect(fresh.store.getState().surfacesAuthoritative).toBe(false);
    expect(fresh.store.getState().surfacesStatus).toBe('error');
  });

  test('surfaces optimistic enable and rolls back with a reread on failure', async () => {
    const { store, impl } = makeStore();
    impl.list = async () => [view()];
    await store.getState().loadExtensions();
    const answer = deferred<AppExtensionView>();
    impl.setEnabled = () => answer.promise;
    const write = store.getState().setEnabled('demo', true);
    expect(store.getState().extensions?.[0]?.enabled).toBe(true);
    expect(store.getState().pending.demo).toBe(true);
    answer.resolve(view({ enabled: true, health: { state: 'ready', pid: 7, activeRequests: 0 } }));
    const result = await write;
    expect(result.ok).toBe(true);
    expect(store.getState().pending.demo).toBeUndefined();
    expect(store.getState().extensions?.[0]?.health.pid).toBe(7);

    let reads = 0;
    impl.list = async () => {
      reads += 1;
      return [view({ enabled: true })];
    };
    impl.setEnabled = async () => {
      throw new AppExtensionApiError('APP_START_FAILED');
    };
    const failed = await store.getState().setEnabled('demo', false);
    expect(failed.ok).toBe(false);
    expect(store.getState().extensions?.[0]?.enabled).toBe(true);
    expect(store.getState().pending.demo).toBeUndefined();
    await Promise.resolve();
    await Promise.resolve();
    expect(reads).toBe(1);
  });

  test('install adds the returned view, remove drops the extension and its surfaces, and errors leave state intact', async () => {
    const { store, impl } = makeStore();
    impl.list = async () => [view()];
    await store.getState().loadExtensions();
    store.getState().applySurfaceSnapshot([surface()]);

    impl.install = async (path) => view({ id: 'new-app', name: path });
    const installed = await store.getState().install('/srv/new-app');
    expect(installed.ok).toBe(true);
    expect(store.getState().extensions?.map((entry) => entry.id)).toEqual(['demo', 'new-app']);

    impl.install = async () => {
      throw new AppExtensionApiError('APP_ALREADY_INSTALLED');
    };
    const duplicate = await store.getState().install('/srv/dup');
    expect(duplicate.ok).toBe(false);
    expect(store.getState().extensions?.map((entry) => entry.id)).toEqual(['demo', 'new-app']);

    impl.remove = async () => undefined;
    const removed = await store.getState().remove('demo');
    expect(removed.ok).toBe(true);
    expect(store.getState().extensions?.map((entry) => entry.id)).toEqual(['new-app']);
    expect(store.getState().surfaces).toEqual([]);
  });

  test('drops stale responses and state after a runtime switch', async () => {
    const { store, impl, setRuntimeKey } = makeStore();
    const answer = deferred<AppExtensionView[]>();
    impl.list = () => answer.promise;
    const load = store.getState().loadExtensions();
    setRuntimeKey('runtime-2');
    store.getState().resetForRuntimeSwitch();
    answer.resolve([view()]);
    await load;
    expect(store.getState().extensions).toBeNull();
    expect(store.getState().extensionsStatus).toBe('idle');
    expect(store.getState().surfaces).toEqual([]);
    expect(store.getState().surfacesAuthoritative).toBe(false);
    expect(store.getState().pending).toEqual({});
  });

  test('a read started before a write keeps the written extension view', async () => {
    const { store, impl } = makeStore();
    impl.list = async () => [view()];
    await store.getState().loadExtensions();

    const readAnswer = deferred<AppExtensionView[]>();
    impl.list = () => readAnswer.promise;
    const refresh = store.getState().loadExtensions({ force: true });

    impl.setEnabled = async () => view({ enabled: true });
    const write = store.getState().setEnabled('demo', true);
    await Promise.resolve();
    await Promise.resolve();
    await write;

    readAnswer.resolve([view({ enabled: false })]);
    await refresh;
    expect(store.getState().extensions?.[0]?.enabled).toBe(true);
  });

  test('delegates global commands', async () => {
    const { store, impl } = makeStore();
    let seen: [string, string, string | undefined] | null = null;
    impl.dispatchCommand = async (extensionId, command, args) => {
      seen = [extensionId, command, args];
      return { command, args: args ?? '', result: 'ok' };
    };
    const result = await store.getState().runCommand('demo', 'echo', 'hi');
    expect(seen).toEqual(['demo', 'echo', 'hi']);
    expect(result.result).toBe('ok');
  });
});
