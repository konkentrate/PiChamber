import { raceSignalAbort } from '@/lib/concurrency';
import { isCapacitorApp } from '@/lib/platform';
import { isRelayModeActive } from '@/lib/relay/runtime-tunnel';
import { acquireRuntimeUrlAuthToken, refreshRuntimeUrlAuthToken } from '@/lib/runtime-auth';
import { runtimeFetch, type RuntimeFetchOptions } from '@/lib/runtime-fetch';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';
import { parseAppExtensionStreamFrame } from './parse';
import type { AppExtensionStreamFrame, AppExtensionSurface, AppExtensionSurfaceEvent } from './types';

const DEFAULT_HEARTBEAT_TIMEOUT_MS = 30_000;
const DEFAULT_BACKOFF_BASE_MS = 250;
const DEFAULT_BACKOFF_CAP_VISIBLE_MS = 5_000;
const DEFAULT_BACKOFF_CAP_HIDDEN_OR_OFFLINE_MS = 60_000;
const DEFAULT_BACKOFF_MAX_EXPONENT = 8;
const DEFAULT_HEALTH_RESET_MS = 30_000;
const DEFAULT_SETUP_TIMEOUT_MS = 10_000;
const DEFAULT_AUTH_TOKEN_TIMEOUT_MS = 5_000;
const APP_EXTENSION_EVENTS_PATH = '/api/app-extensions/events';

export type AppExtensionStreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'error';

interface AppExtensionStreamHandlers {
  onSnapshot: (surfaces: AppExtensionSurface[]) => void;
  onSurfaceEvent: (event: AppExtensionSurfaceEvent) => void;
  onStatus?: (status: AppExtensionStreamStatus, error?: string) => void;
  onAuthRequired?: () => void;
}

export interface EventSourceLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data?: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
  close: () => void;
}

type FetchLike = (input: string, init?: RuntimeFetchOptions) => Promise<Response>;
type TimeoutHandle = ReturnType<typeof setTimeout>;

interface AppExtensionStreamOptions {
  runtimeKey?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  getRuntimeKeyFn?: () => string;
  isCapacitor?: () => boolean;
  isRelayActive?: () => boolean;
  eventSourceFactory?: (url: string) => EventSourceLike;
  resolveSseUrl?: (path: string) => string;
  refreshUrlAuthToken?: () => Promise<string>;
  acquireUrlAuthToken?: () => () => void;
  isVisible?: () => boolean;
  isOnline?: () => boolean;
  setTimeoutFn?: (handler: () => void, timeout: number) => TimeoutHandle;
  clearTimeoutFn?: (handle: TimeoutHandle) => void;
  reconnectDelayMs?: number;
  heartbeatTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffCapVisibleMs?: number;
  backoffCapHiddenMs?: number;
  maxBackoffExponent?: number;
  healthResetMs?: number;
  setupTimeoutMs?: number;
  authTokenTimeoutMs?: number;
  random?: () => number;
}

export interface AppExtensionStreamHandle {
  dispose: () => void;
  reconnect: (reason?: string) => void;
}

const defaultFetch: FetchLike = (input, init) => runtimeFetch(input, init);

export const computeAppExtensionBackoff = ({
  attempt,
  visible,
  online,
  permanent,
  baseMs,
  visibleCapMs,
  hiddenCapMs,
  maxExponent,
  reconnectDelayMs,
  jitter,
}: {
  attempt: number;
  visible: boolean;
  online: boolean;
  permanent: boolean;
  baseMs: number;
  visibleCapMs: number;
  hiddenCapMs: number;
  maxExponent: number;
  reconnectDelayMs?: number;
  jitter: number;
}): number => {
  const cap = permanent || !visible || !online ? hiddenCapMs : visibleCapMs;
  if (attempt === 0 && reconnectDelayMs !== undefined) {
    return Math.max(0, reconnectDelayMs);
  }
  const exponent = Math.min(maxExponent, Math.max(0, Math.floor(attempt)));
  const delay = Math.min(cap, baseMs * 2 ** exponent);
  const bounded = permanent ? cap : delay;
  return bounded + Math.max(0, Math.floor(jitter));
};

const dispatchSseLine = (
  state: { eventName: string; dataLines: string[] },
  onFrame: (frame: AppExtensionStreamFrame) => void,
  onActivity: () => void,
): void => {
  if (state.dataLines.length === 0) {
    state.eventName = '';
    return;
  }
  const eventName = state.eventName;
  const data = state.dataLines.join('\n').trim();
  state.eventName = '';
  state.dataLines = [];
  if (!data) return;
  if (eventName === 'heartbeat') {
    onActivity();
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return;
  }
  const frame = parseAppExtensionStreamFrame(parsed);
  if (frame) onFrame(frame);
};

export const createAppExtensionEventStream = (
  handlers: AppExtensionStreamHandlers,
  options: AppExtensionStreamOptions = {},
): AppExtensionStreamHandle => {
  const internalController = new AbortController();
  const externalSignal = options.signal;
  const forwardExternalAbort = () => internalController.abort();
  if (externalSignal) {
    if (externalSignal.aborted) internalController.abort();
    else externalSignal.addEventListener('abort', forwardExternalAbort, { once: true });
  }
  const signal = internalController.signal;

  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const getRuntimeKeyFn = options.getRuntimeKeyFn ?? getRuntimeKey;
  const expectedRuntimeKey = options.runtimeKey ?? getRuntimeKeyFn();
  const isCurrentRuntime = () => expectedRuntimeKey === getRuntimeKeyFn();
  const isCapacitor = options.isCapacitor ?? isCapacitorApp;
  const isRelayActive = options.isRelayActive ?? isRelayModeActive;
  const resolveSseUrl = options.resolveSseUrl ?? ((path: string) => getRuntimeUrlResolver().sse(path));
  const refreshUrlAuthToken = options.refreshUrlAuthToken ?? (() => refreshRuntimeUrlAuthToken());
  const acquireUrlAuthToken = options.acquireUrlAuthToken ?? (() => acquireRuntimeUrlAuthToken());
  const isVisible = options.isVisible ?? (() => typeof document === 'undefined' || document.visibilityState === 'visible');
  const isOnline = options.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const setTimeoutFn = options.setTimeoutFn ?? setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;
  const random = options.random ?? Math.random;

  const baseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
  const visibleCapMs = options.backoffCapVisibleMs ?? DEFAULT_BACKOFF_CAP_VISIBLE_MS;
  const hiddenCapMs = options.backoffCapHiddenMs ?? DEFAULT_BACKOFF_CAP_HIDDEN_OR_OFFLINE_MS;
  const maxExponent = options.maxBackoffExponent ?? DEFAULT_BACKOFF_MAX_EXPONENT;
  const healthResetMs = options.healthResetMs ?? DEFAULT_HEALTH_RESET_MS;
  const setupTimeoutMs = options.setupTimeoutMs ?? DEFAULT_SETUP_TIMEOUT_MS;
  const authTokenTimeoutMs = options.authTokenTimeoutMs ?? DEFAULT_AUTH_TOKEN_TIMEOUT_MS;
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;

  const usesEventSource = () => (
    options.eventSourceFactory !== undefined
    || (isCapacitor() && !isRelayActive() && typeof EventSource !== 'undefined')
  );

  let disposed = false;
  let attempt = 0;
  let generation = 0;
  let reconnectTimer: TimeoutHandle | null = null;
  let heartbeatTimer: TimeoutHandle | null = null;
  let healthResetTimer: TimeoutHandle | null = null;
  let activeAbort: (() => void) | null = null;
  let healthyConnection = false;
  let currentPermanent = false;
  let releaseUrlAuth: (() => void) | null = null;

  const clearTimers = () => {
    if (reconnectTimer) clearTimeoutFn(reconnectTimer);
    if (heartbeatTimer) clearTimeoutFn(heartbeatTimer);
    if (healthResetTimer) clearTimeoutFn(healthResetTimer);
    reconnectTimer = null;
    heartbeatTimer = null;
    healthResetTimer = null;
  };

  const invalidateConnection = () => {
    generation += 1;
    activeAbort?.();
    activeAbort = null;
    if (heartbeatTimer) clearTimeoutFn(heartbeatTimer);
    if (healthResetTimer) clearTimeoutFn(healthResetTimer);
    heartbeatTimer = null;
    healthResetTimer = null;
  };

  const resetHeartbeat = (connectionId: number) => {
    if (heartbeatTimer) clearTimeoutFn(heartbeatTimer);
    heartbeatTimer = setTimeoutFn(() => {
      if (connectionId === generation) handleDisconnect('heartbeat-timeout', connectionId);
    }, heartbeatTimeoutMs);
  };

  const markActivity = (connectionId: number) => {
    if (disposed || signal.aborted || connectionId !== generation) return;
    const becameHealthy = !healthyConnection;
    healthyConnection = true;
    currentPermanent = false;
    if (becameHealthy) {
      if (healthResetTimer) clearTimeoutFn(healthResetTimer);
      healthResetTimer = setTimeoutFn(() => {
        healthResetTimer = null;
        if (connectionId === generation && healthyConnection) attempt = 0;
      }, healthResetMs);
    }
    resetHeartbeat(connectionId);
  };

  const markReady = (connectionId: number) => {
    if (disposed || signal.aborted || connectionId !== generation) return;
    handlers.onStatus?.('connected');
    markActivity(connectionId);
  };

  const computeBackoff = (permanent: boolean): number => computeAppExtensionBackoff({
    attempt,
    visible: isVisible(),
    online: isOnline(),
    permanent,
    baseMs,
    visibleCapMs,
    hiddenCapMs,
    maxExponent,
    ...(options.reconnectDelayMs !== undefined ? { reconnectDelayMs: options.reconnectDelayMs } : {}),
    jitter: random() * 100,
  });

  const scheduleReconnect = (reason: string, { permanent = false }: { permanent?: boolean } = {}) => {
    if (disposed || signal.aborted || reconnectTimer) return;
    handlers.onStatus?.('reconnecting', reason);
    const delay = computeBackoff(permanent || currentPermanent);
    reconnectTimer = setTimeoutFn(() => {
      reconnectTimer = null;
      attempt += 1;
      void connect();
    }, delay);
  };

  const wakePendingReconnect = () => {
    if (disposed || signal.aborted || !reconnectTimer) return;
    clearTimeoutFn(reconnectTimer);
    reconnectTimer = null;
    attempt += 1;
    void connect();
  };

  const handleWakeSignal = () => {
    if (!isVisible() || !isOnline()) return;
    wakePendingReconnect();
  };

  const handleDisconnect = (
    reason: string,
    connectionId: number,
    { permanent = false }: { permanent?: boolean } = {},
  ) => {
    if (disposed || signal.aborted || connectionId !== generation) return;
    invalidateConnection();
    healthyConnection = false;
    if (reason === 'runtime-change') {
      handlers.onStatus?.('error');
      return;
    }
    if (reason === 'sse-auth-401' || reason === 'sse-auth-403' || reason === 'sse-auth-probe') {
      handlers.onStatus?.('error', 'Sign in to load app extensions.');
      handlers.onAuthRequired?.();
      return;
    }
    currentPermanent = permanent;
    scheduleReconnect(reason, { permanent });
  };

  const handleFrame = (frame: AppExtensionStreamFrame, connectionId: number) => {
    if (disposed || signal.aborted || connectionId !== generation) return;
    if (!isCurrentRuntime()) {
      handleDisconnect('runtime-change', connectionId);
      return;
    }
    markActivity(connectionId);
    if (frame.type === 'snapshot') handlers.onSnapshot(frame.surfaces);
    else handlers.onSurfaceEvent(frame);
  };

  const fetchAuthTokenBounded = async (): Promise<string> => {
    let timer: TimeoutHandle | null = null;
    try {
      return await Promise.race([
        refreshUrlAuthToken(),
        new Promise<never>((_, reject) => {
          timer = setTimeoutFn(() => reject(new Error('url-token-timeout')), authTokenTimeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeoutFn(timer);
    }
  };

  const connectEventSource = async (connectionId: number): Promise<void> => {
    try {
      await fetchAuthTokenBounded();
    } catch {
      if (connectionId !== generation || disposed || signal.aborted) return;
      handleDisconnect('sse-auth-token-unavailable', connectionId, { permanent: true });
      return;
    }
    if (connectionId !== generation || disposed || signal.aborted || !isCurrentRuntime()) return;
    const createSource = options.eventSourceFactory
      ?? ((url: string) => new EventSource(url) as unknown as EventSourceLike);
    let source: EventSourceLike;
    try {
      if (!releaseUrlAuth) releaseUrlAuth = acquireUrlAuthToken();
      source = createSource(resolveSseUrl(APP_EXTENSION_EVENTS_PATH));
    } catch {
      handleDisconnect('sse-connection-failed', connectionId);
      return;
    }
    let closed = false;
    let setupTimer: TimeoutHandle | null = setTimeoutFn(() => {
      setupTimer = null;
      if (closed) return;
      handleDisconnect('sse-setup-timeout', connectionId);
      close();
    }, setupTimeoutMs);
    const clearSetupTimer = () => {
      if (setupTimer) clearTimeoutFn(setupTimer);
      setupTimer = null;
    };
    const close = () => {
      if (closed) return;
      closed = true;
      clearSetupTimer();
      source.removeEventListener('heartbeat', onHeartbeat);
      source.close();
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => close();
    const onHeartbeat = () => {
      if (!closed) markActivity(connectionId);
    };
    source.addEventListener('heartbeat', onHeartbeat);
    source.onopen = () => {
      if (closed) return;
      clearSetupTimer();
      markReady(connectionId);
    };
    source.onmessage = (event) => {
      if (closed || typeof event.data !== 'string' || !event.data.trim()) return;
      markActivity(connectionId);
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      const frame = parseAppExtensionStreamFrame(parsed);
      if (frame) handleFrame(frame, connectionId);
    };
    source.onerror = () => {
      if (closed) return;
      close();
      handleDisconnect('sse-error', connectionId);
    };
    if (signal.aborted) close();
    else signal.addEventListener('abort', onAbort, { once: true });
    activeAbort = close;
  };

  const connectFetch = async (connectionId: number): Promise<void> => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abort, { once: true });
    let closed = false;
    let ready = false;
    const setupTimer = setTimeoutFn(() => {
      if (closed || ready) return;
      handleDisconnect('sse-setup-timeout', connectionId);
      controller.abort();
    }, setupTimeoutMs);
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimeoutFn(setupTimer);
      signal.removeEventListener('abort', abort);
      activeAbort = null;
    };
    activeAbort = () => {
      cleanup();
      controller.abort();
    };
    try {
      const response = await fetchImpl(APP_EXTENSION_EVENTS_PATH, {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });
      if (closed || disposed || signal.aborted || connectionId !== generation) return;
      if (!response.ok || !response.body) {
        clearTimeoutFn(setupTimer);
        cleanup();
        if (response.status === 401 || response.status === 403) {
          handleDisconnect(`sse-auth-${response.status}`, connectionId);
          return;
        }
        const permanent = response.status >= 400 && response.status < 500
          && response.status !== 408 && response.status !== 429;
        handleDisconnect(`sse-status-${response.status}`, connectionId, { permanent });
        return;
      }
      ready = true;
      clearTimeoutFn(setupTimer);
      markReady(connectionId);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const state = { eventName: '', dataLines: [] as string[] };
      const onFrame = (frame: AppExtensionStreamFrame) => handleFrame(frame, connectionId);
      const onActivity = () => markActivity(connectionId);
      try {
        while (true) {
          const { value, done } = await raceSignalAbort(() => reader.read(), controller.signal);
          if (done) {
            if (state.dataLines.length > 0) dispatchSseLine(state, onFrame, onActivity);
            cleanup();
            handleDisconnect('sse-eof', connectionId);
            return;
          }
          markActivity(connectionId);
          buffer += decoder.decode(value, { stream: true });
          let newline = buffer.indexOf('\n');
          while (newline !== -1) {
            const line = buffer.slice(0, newline).replace(/\r$/, '');
            buffer = buffer.slice(newline + 1);
            if (line.length === 0) {
              dispatchSseLine(state, onFrame, onActivity);
            } else if (line.startsWith('event:')) {
              state.eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              state.dataLines.push(line.slice(5).replace(/^ /, ''));
            }
            newline = buffer.indexOf('\n');
          }
        }
      } catch (error) {
        cleanup();
        if (controller.signal.aborted || disposed || signal.aborted) return;
        if (connectionId !== generation) return;
        const message = error instanceof Error ? error.message.slice(0, 80) : 'read-failed';
        handleDisconnect(`sse-error:${message}`, connectionId);
      }
    } catch (error) {
      cleanup();
      if (controller.signal.aborted || disposed || signal.aborted || connectionId !== generation) return;
      const message = error instanceof Error ? error.message.slice(0, 80) : 'fetch-failed';
      handleDisconnect(`sse-error:${message}`, connectionId);
    }
  };

  const connect = async (): Promise<void> => {
    if (disposed || signal.aborted) return;
    if (!isCurrentRuntime()) {
      handleDisconnect('runtime-change', generation);
      return;
    }
    const connectionId = generation + 1;
    generation = connectionId;
    if (attempt === 0) handlers.onStatus?.('connecting');
    if (usesEventSource()) await connectEventSource(connectionId);
    else await connectFetch(connectionId);
  };

  const wake = () => handleWakeSignal();
  if (typeof window !== 'undefined') window.addEventListener('online', wake);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', wake);

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (typeof window !== 'undefined') window.removeEventListener('online', wake);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', wake);
    externalSignal?.removeEventListener('abort', forwardExternalAbort);
    signal.removeEventListener('abort', cleanup);
    clearTimers();
    invalidateConnection();
    releaseUrlAuth?.();
    releaseUrlAuth = null;
    if (!signal.aborted) internalController.abort();
  };
  if (signal.aborted) cleanup();
  else signal.addEventListener('abort', cleanup, { once: true });

  void connect();

  return {
    dispose: cleanup,
    reconnect: (reason = 'manual') => {
      if (disposed || signal.aborted) return;
      clearTimers();
      invalidateConnection();
      healthyConnection = false;
      currentPermanent = false;
      attempt = 0;
      scheduleReconnect(reason);
    },
  };
};

