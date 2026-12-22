import { describe, expect, test } from 'bun:test';

import type { RuntimeFetchOptions } from '@/lib/runtime-fetch';
import {
  computeAppExtensionBackoff,
  createAppExtensionEventStream,
  type AppExtensionStreamStatus,
  type EventSourceLike,
} from './stream';
import type { AppExtensionSurface, AppExtensionSurfaceEvent } from './types';

const surface: AppExtensionSurface = {
  extensionId: 'demo',
  id: 'main',
  title: 'Main',
  body: { html: '<p>Hi</p>', data: { n: 1 } },
};

const waitFor = async (condition: () => boolean, timeoutMs = 500): Promise<void> => {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const streamResponse = () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(next) {
      controller = next;
    },
  });
  return {
    response: new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    controller,
  };
};

const encoder = new TextEncoder();
const send = (controller: ReadableStreamDefaultController<Uint8Array>, frame: unknown) => {
  controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
};

describe('app extension stream backoff', () => {
  test('grows exponentially, uses the long cap offline/hidden/permanent, and adds jitter', () => {
    const base = {
      visible: true,
      online: true,
      permanent: false,
      baseMs: 250,
      visibleCapMs: 5_000,
      hiddenCapMs: 60_000,
      maxExponent: 8,
      jitter: 0,
    };
    expect(computeAppExtensionBackoff({ ...base, attempt: 0 })).toBe(250);
    expect(computeAppExtensionBackoff({ ...base, attempt: 1 })).toBe(500);
    expect(computeAppExtensionBackoff({ ...base, attempt: 8 })).toBe(5_000);
    expect(computeAppExtensionBackoff({ ...base, attempt: 2, visible: false })).toBe(1_000);
    expect(computeAppExtensionBackoff({ ...base, attempt: 9, visible: false })).toBe(60_000);
    expect(computeAppExtensionBackoff({ ...base, attempt: 9, online: false })).toBe(60_000);
    expect(computeAppExtensionBackoff({ ...base, attempt: 0, permanent: true })).toBe(60_000);
    expect(computeAppExtensionBackoff({ ...base, attempt: 3, jitter: 42 })).toBe(2_042);
    expect(computeAppExtensionBackoff({ ...base, attempt: 0, reconnectDelayMs: 0 })).toBe(0);
  });
});

describe('createAppExtensionEventStream', () => {
  test('reads the snapshot and live events from the runtime SSE route and drops events after a runtime switch', async () => {
    const { response, controller } = streamResponse();
    const calls: Array<{ input: string; init?: RuntimeFetchOptions }> = [];
    const snapshots: AppExtensionSurface[][] = [];
    const events: AppExtensionSurfaceEvent[] = [];
    const statuses: AppExtensionStreamStatus[] = [];
    let runtimeKey = 'runtime-a';

    const handle = createAppExtensionEventStream({
      onSnapshot: (next) => snapshots.push(next),
      onSurfaceEvent: (event) => events.push(event),
      onStatus: (status) => statuses.push(status),
    }, {
      runtimeKey,
      getRuntimeKeyFn: () => runtimeKey,
      isCapacitor: () => false,
      isRelayActive: () => false,
      fetchImpl: async (input, init) => {
        calls.push({ input, init });
        return response;
      },
      backoffBaseMs: 1,
      backoffCapVisibleMs: 5,
      backoffCapHiddenMs: 20,
      healthResetMs: 20,
      reconnectDelayMs: 0,
    });

    send(controller, { type: 'snapshot', surfaces: [surface] });
    await waitFor(() => snapshots.length === 1);
    expect(calls[0]?.input).toBe('/api/app-extensions/events');
    expect(calls[0]?.init?.headers).toEqual({ Accept: 'text/event-stream' });
    expect(snapshots[0]).toEqual([surface]);

    send(controller, {
      type: 'surface',
      action: 'register',
      extensionId: 'demo',
      id: 'main',
      surface,
    });
    await waitFor(() => events.length === 1);
    expect(events[0]?.action).toBe('register');

    controller.enqueue(encoder.encode('event: heartbeat\ndata: {}\n\n'));
    await waitFor(() => statuses.includes('connected'));

    runtimeKey = 'runtime-b';
    send(controller, { type: 'surface', action: 'remove', extensionId: 'demo', id: 'main' });
    await waitFor(() => statuses.includes('error'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toHaveLength(1);
    expect(events).toHaveLength(1);
    handle.dispose();
  });

  test('reconnects after a transient failure and reaches the snapshot again', async () => {
    let calls = 0;
    const snapshots: AppExtensionSurface[][] = [];
    let live: ReturnType<typeof streamResponse> | null = null;
    const statuses: AppExtensionStreamStatus[] = [];
    const handle = createAppExtensionEventStream({
      onSnapshot: (next) => snapshots.push(next),
      onSurfaceEvent: () => undefined,
      onStatus: (status) => statuses.push(status),
    }, {
      runtimeKey: 'runtime-a',
      getRuntimeKeyFn: () => 'runtime-a',
      isCapacitor: () => false,
      isRelayActive: () => false,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) return new Response('unavailable', { status: 503 });
        live = streamResponse();
        return live.response;
      },
      backoffBaseMs: 1,
      backoffCapVisibleMs: 5,
      backoffCapHiddenMs: 20,
      healthResetMs: 10,
      reconnectDelayMs: 0,
      random: () => 0,
    });

    await waitFor(() => live !== null);
    send(live!.controller, { type: 'snapshot', surfaces: [surface] });
    await waitFor(() => snapshots.length === 1);
    expect(calls).toBe(2);
    expect(statuses).toContain('reconnecting');
    expect(statuses).toContain('connected');
    handle.dispose();
  });

  test('stops retrying on an authorization failure and reports it', async () => {
    let calls = 0;
    let authRequired = 0;
    const statuses: Array<{ status: AppExtensionStreamStatus; error?: string }> = [];
    const handle = createAppExtensionEventStream({
      onSnapshot: () => undefined,
      onSurfaceEvent: () => undefined,
      onStatus: (status, error) => statuses.push({ status, error }),
      onAuthRequired: () => { authRequired += 1; },
    }, {
      runtimeKey: 'runtime-a',
      getRuntimeKeyFn: () => 'runtime-a',
      isCapacitor: () => false,
      isRelayActive: () => false,
      fetchImpl: async () => {
        calls += 1;
        return new Response('no', { status: 401 });
      },
      backoffBaseMs: 1,
      backoffCapVisibleMs: 5,
      backoffCapHiddenMs: 20,
      reconnectDelayMs: 0,
    });

    await waitFor(() => authRequired === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
    expect(statuses.some((entry) => entry.status === 'error')).toBe(true);
    handle.dispose();
  });

  test('uses the resolver SSE URL and mints the URL token before native EventSource connects', async () => {
    const order: string[] = [];
    const urls: string[] = [];
    const snapshots: AppExtensionSurface[][] = [];
    const listeners = new Map<string, () => void>();
    const source: EventSourceLike & { closed: boolean } = {
      closed: false,
      onopen: null,
      onmessage: null,
      onerror: null,
      addEventListener: (type, listener) => { listeners.set(type, listener); },
      removeEventListener: (type) => { listeners.delete(type); },
      close: () => { source.closed = true; },
    };
    const handle = createAppExtensionEventStream({
      onSnapshot: (next) => snapshots.push(next),
      onSurfaceEvent: () => undefined,
    }, {
      runtimeKey: 'runtime-a',
      getRuntimeKeyFn: () => 'runtime-a',
      isCapacitor: () => true,
      isRelayActive: () => false,
      refreshUrlAuthToken: async () => {
        order.push('mint');
        return 'token';
      },
      acquireUrlAuthToken: () => () => { order.push('release'); },
      resolveSseUrl: (path) => {
        urls.push(path);
        return `https://example.test${path}`;
      },
      eventSourceFactory: (url) => {
        order.push(`create:${url}`);
        return source;
      },
      setupTimeoutMs: 100,
    });

    await waitFor(() => order.includes('create:https://example.test/api/app-extensions/events'));
    expect(order[0]).toBe('mint');
    expect(urls).toEqual(['/api/app-extensions/events']);
    source.onopen?.({});
    source.onmessage?.({ data: JSON.stringify({ type: 'snapshot', surfaces: [surface] }) });
    await waitFor(() => snapshots.length === 1);
    expect(snapshots[0]).toEqual([surface]);
    handle.dispose();
    expect(source.closed).toBe(true);
    expect(order).toContain('release');
  });
});
