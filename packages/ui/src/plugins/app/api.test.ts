import { describe, expect, test } from 'bun:test';

import type { RuntimeFetchOptions } from '@/lib/runtime-fetch';
import { AppExtensionApiError, createAppExtensionsApi } from './api';

const view = {
  id: 'demo',
  name: 'Demo App',
  version: '1.0.0',
  enabled: false,
  builtin: false,
  installed: true,
  capabilities: ['ui', 'commands'],
  health: { state: 'disabled', pid: null, activeRequests: 0 },
  surfaces: { count: 0 },
};

const surface = {
  extensionId: 'demo',
  id: 'main',
  title: 'Main',
  body: { blocks: [{ component: 'markdown', props: { text: 'hi' } }] },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

type Call = { input: string; init?: RuntimeFetchOptions; method?: string; body?: unknown };

const makeApi = (respond: (call: Call) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const api = createAppExtensionsApi(async (input, init) => {
    const call: Call = {
      input,
      init,
      method: init?.method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  });
  return { api, calls };
};

const failure = async (promise: Promise<unknown>): Promise<AppExtensionApiError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppExtensionApiError) return error;
    throw error;
  }
  throw new Error('expected failure');
};

describe('app extension HTTP API', () => {
  test('lists, enables, installs, removes, and reads surfaces through the runtime routes', async () => {
    const next: unknown = { extensions: [view] };
    const { api, calls } = makeApi((call) => {
      if (call.input === '/api/app-extensions/surfaces') return json({ surfaces: [surface] });
      if (call.input === '/api/app-extensions/install') return json(view);
      if (call.input === '/api/app-extensions/demo' && call.method === 'PUT') return json({ ...view, enabled: true });
      if (call.input === '/api/app-extensions/demo' && call.method === 'DELETE') return json({ ok: true });
      return json(next);
    });

    const listed = await api.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe('demo');
    expect(calls[0]).toMatchObject({ input: '/api/app-extensions' });

    const installed = await api.install('/srv/apps/demo');
    expect(installed.id).toBe('demo');
    expect(calls[1]).toMatchObject({ input: '/api/app-extensions/install', method: 'POST', body: { path: '/srv/apps/demo' } });

    expect((await api.setEnabled('demo', true)).enabled).toBe(true);
    expect(calls[2]).toMatchObject({ input: '/api/app-extensions/demo', method: 'PUT', body: { enabled: true } });

    expect((await api.getSurfaces())).toHaveLength(1);
    expect(calls[3]).toMatchObject({ input: '/api/app-extensions/surfaces' });

    await api.remove('demo');
    expect(calls[4]).toMatchObject({ input: '/api/app-extensions/demo', method: 'DELETE' });
  });

  test('dispatches a command with the server id/command path and optional args body', async () => {
    const { api, calls } = makeApi(() => json({ command: 'note:add', args: ' hi ', result: { added: true } }));
    const result = await api.dispatchCommand('demo', 'note:add', ' hi ');
    expect(result).toEqual({ command: 'note:add', args: ' hi ', result: { added: true } });
    expect(calls[0]).toMatchObject({
      input: '/api/app-extensions/demo/commands/note%3Aadd',
      method: 'POST',
      body: { args: ' hi ' },
    });

    await api.dispatchCommand('demo', 'refresh');
    expect(calls[1]?.body).toEqual({});
  });

  test('maps server error codes and treats malformed payloads as failure, not empty success', async () => {
    const { api: duplicateApi } = makeApi(() => json({ error: { code: 'APP_ALREADY_INSTALLED' } }, 409));
    const duplicate = await failure(duplicateApi.install('/tmp/demo'));
    expect(duplicate.code).toBe('APP_ALREADY_INSTALLED');
    expect(duplicate.status).toBe(409);

    const { api: badListApi } = makeApi(() => json({ extensions: 'not-an-array' }));
    expect((await failure(badListApi.list())).code).toBe('INVALID_APP_RESPONSE');

    const { api: badSurfacesApi } = makeApi(() => json({ surfaces: null }));
    expect((await failure(badSurfacesApi.getSurfaces())).code).toBe('INVALID_APP_RESPONSE');

    const { api: badRemoveApi } = makeApi(() => json({ ok: false }));
    expect((await failure(badRemoveApi.remove('demo'))).code).toBe('INVALID_APP_RESPONSE');

    const { api: badCommandApi } = makeApi(() => json({ command: 'x' }));
    expect((await failure(badCommandApi.dispatchCommand('demo', 'x'))).code).toBe('INVALID_APP_RESPONSE');
  });
});
