import { create } from 'zustand';

import { getRuntimeKey } from '@/lib/runtime-switch';
import { appExtensionsApi, AppExtensionApiError, type AppExtensionsApi } from './api';
import type {
  AppExtensionCommandResult,
  AppExtensionSurface,
  AppExtensionSurfaceEvent,
  AppExtensionView,
} from './types';

type AppExtensionsLoadStatus = 'idle' | 'loading' | 'ready' | 'error';
type AppExtensionStreamStatus = 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'error';

export type AppExtensionWriteResult =
  | { ok: true; view?: AppExtensionView }
  | { ok: false; error: unknown };

/** Pending key for an install; `__` is outside the extension id pattern. */
const APP_EXTENSION_INSTALL_PENDING_KEY = '__install__';

/** How long a successful management list read is reused. */
const EXTENSIONS_FRESH_MS = 5_000;

interface AppExtensionsState {
  extensions: AppExtensionView[] | null;
  extensionsStatus: AppExtensionsLoadStatus;
  extensionsError: string | null;
  extensionsLoadedAt: number;

  surfaces: AppExtensionSurface[];
  /** True once an authoritative snapshot (SSE first frame or GET) was applied. */
  surfacesAuthoritative: boolean;
  surfacesStatus: AppExtensionStreamStatus;
  surfacesError: string | null;
  surfacesLoadedAt: number;

  /** Writes in flight: an extension id for enable/remove, or the install key. */
  pending: Record<string, true>;

  loadExtensions: (options?: { force?: boolean }) => Promise<void>;
  refreshSurfaces: () => Promise<void>;
  applySurfaceSnapshot: (surfaces: AppExtensionSurface[]) => void;
  applySurfaceEvent: (event: AppExtensionSurfaceEvent) => void;
  setSurfaceStreamStatus: (status: AppExtensionStreamStatus, error?: string) => void;
  setEnabled: (id: string, enabled: boolean) => Promise<AppExtensionWriteResult>;
  install: (path: string) => Promise<AppExtensionWriteResult>;
  remove: (id: string) => Promise<AppExtensionWriteResult>;
  runCommand: (extensionId: string, command: string, args?: string) => Promise<AppExtensionCommandResult>;
  resetForRuntimeSwitch: () => void;
}

interface AppExtensionsStoreDeps {
  api?: AppExtensionsApi;
  getRuntimeKeyFn?: () => string;
  now?: () => number;
}

const errorMessage = (error: unknown): string => (
  error instanceof Error && error.message ? error.message : 'Could not reach the server.'
);

const surfaceKey = (extensionId: string, id: string): string => `${extensionId}\u0000${id}`;

const streamErrorText = (error: string | undefined): string | null => {
  if (!error) return null;
  if (error.startsWith('sse-auth')) return 'Sign in to load app extensions.';
  if (error.startsWith('sse-status-')) return 'The server could not load app extensions.';
  if (error.startsWith('sse-setup-timeout') || error.startsWith('sse-error')) {
    return 'Could not reach the server to load app extensions.';
  }
  return null;
};

export const createAppExtensionsStore = (deps: AppExtensionsStoreDeps = {}) => {
  const api = deps.api ?? appExtensionsApi;
  const getRuntimeKeyFn = deps.getRuntimeKeyFn ?? getRuntimeKey;
  const now = deps.now ?? (() => Date.now());

  let generation = 0;
  let writeSeq = 0;
  let surfaceRevision = 0;
  const lastWriteById = new Map<string, number>();
  const removedSeqById = new Map<string, number>();
  let extensionsInFlight: { promise: Promise<void>; token: object; generation: number; runtimeKey: string } | null = null;
  let surfacesInFlight: { promise: Promise<void>; token: object; generation: number; runtimeKey: string } | null = null;

  const pendingError = (): AppExtensionWriteResult => ({
    ok: false,
    error: new AppExtensionApiError('APP_REQUEST_PENDING'),
  });

  const runtimeError = (): AppExtensionWriteResult => ({
    ok: false,
    error: new AppExtensionApiError('RUNTIME_CHANGED'),
  });

  return create<AppExtensionsState>()((set, get) => ({
    extensions: null,
    extensionsStatus: 'idle',
    extensionsError: null,
    extensionsLoadedAt: 0,

    surfaces: [],
    surfacesAuthoritative: false,
    surfacesStatus: 'idle',
    surfacesError: null,
    surfacesLoadedAt: 0,

    pending: {},

    loadExtensions: async (options) => {
      const state = get();
      if (!options?.force && state.extensionsStatus === 'ready' && now() - state.extensionsLoadedAt < EXTENSIONS_FRESH_MS) {
        return;
      }
      const runtimeKey = getRuntimeKeyFn();
      const startGeneration = generation;
      if (
        extensionsInFlight
        && extensionsInFlight.generation === startGeneration
        && extensionsInFlight.runtimeKey === runtimeKey
      ) {
        return extensionsInFlight.promise;
      }
      const seqAtStart = writeSeq;
      set((current) => ({
        extensions: current.extensions,
        extensionsStatus: 'loading',
        extensionsError: null,
      }));

      const requestToken = {};
      const request = (async () => {
        try {
          const views = await api.list();
          if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return;
          set((current) => {
            const currentList = current.extensions ?? [];
            const localById = new Map(currentList.map((view) => [view.id, view]));
            const serverViews = views.filter((view) => {
              const removedAt = removedSeqById.get(view.id);
              return removedAt === undefined || removedAt <= seqAtStart;
            });
            const serverIds = new Set(serverViews.map((view) => view.id));
            const merged = serverViews.map((view) => {
              const local = localById.get(view.id);
              const touched = (lastWriteById.get(view.id) ?? 0) > seqAtStart;
              return local && touched ? local : view;
            });
            for (const local of currentList) {
              if (serverIds.has(local.id)) continue;
              const touched = (lastWriteById.get(local.id) ?? 0) > seqAtStart;
              const removedAt = removedSeqById.get(local.id);
              if (touched && (removedAt === undefined || removedAt <= seqAtStart)) {
                merged.push(local);
              }
            }
            for (const [id, removedAt] of removedSeqById) {
              if (removedAt <= seqAtStart) removedSeqById.delete(id);
            }
            return {
              extensions: merged,
              extensionsStatus: 'ready',
              extensionsError: null,
              extensionsLoadedAt: now(),
            };
          });
        } catch (error) {
          if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return;
          set((current) => ({
            extensions: current.extensions,
            extensionsStatus: 'error',
            extensionsError: errorMessage(error),
            extensionsLoadedAt: current.extensionsLoadedAt,
          }));
        } finally {
          if (extensionsInFlight?.token === requestToken) extensionsInFlight = null;
        }
      })();
      extensionsInFlight = { promise: request, token: requestToken, generation: startGeneration, runtimeKey };
      return request;
    },

    refreshSurfaces: async () => {
      const runtimeKey = getRuntimeKeyFn();
      const startGeneration = generation;
      if (
        surfacesInFlight
        && surfacesInFlight.generation === startGeneration
        && surfacesInFlight.runtimeKey === runtimeKey
      ) {
        return surfacesInFlight.promise;
      }
      const revisionAtStart = surfaceRevision;
      set((current) => ({
        surfacesStatus: current.surfacesAuthoritative ? current.surfacesStatus : 'connecting',
        surfacesError: null,
      }));

      const requestToken = {};
      const request = (async () => {
        try {
          const surfaces = await api.getSurfaces();
          if (
            startGeneration !== generation
            || getRuntimeKeyFn() !== runtimeKey
            || revisionAtStart !== surfaceRevision
          ) {
            return;
          }
          surfaceRevision += 1;
          set({
            surfaces,
            surfacesAuthoritative: true,
            surfacesStatus: 'ready',
            surfacesError: null,
            surfacesLoadedAt: now(),
          });
        } catch (error) {
          if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return;
          set((current) => ({
            surfaces: current.surfaces,
            surfacesStatus: current.surfacesAuthoritative ? current.surfacesStatus : 'error',
            surfacesError: errorMessage(error),
            surfacesLoadedAt: current.surfacesLoadedAt,
          }));
        } finally {
          if (surfacesInFlight?.token === requestToken) surfacesInFlight = null;
        }
      })();
      surfacesInFlight = { promise: request, token: requestToken, generation: startGeneration, runtimeKey };
      return request;
    },

    applySurfaceSnapshot: (surfaces) => {
      surfaceRevision += 1;
      set({
        surfaces,
        surfacesAuthoritative: true,
        surfacesStatus: 'ready',
        surfacesError: null,
        surfacesLoadedAt: now(),
      });
    },

    applySurfaceEvent: (event) => {
      if (event.action === 'remove') {
        const key = surfaceKey(event.extensionId, event.id);
        const exists = get().surfaces.some((surface) => surfaceKey(surface.extensionId, surface.id) === key);
        if (!exists) return;
        surfaceRevision += 1;
        set((current) => ({
          surfaces: current.surfaces.filter((surface) => surfaceKey(surface.extensionId, surface.id) !== key),
        }));
        return;
      }
      if (!event.surface) return;
      surfaceRevision += 1;
      const key = surfaceKey(event.extensionId, event.id);
      set((current) => {
        const index = current.surfaces.findIndex((surface) => surfaceKey(surface.extensionId, surface.id) === key);
        if (index === -1) {
          return { surfaces: [...current.surfaces, event.surface as AppExtensionSurface] };
        }
        const next = current.surfaces.slice();
        next[index] = event.surface as AppExtensionSurface;
        return { surfaces: next };
      });
    },

    setSurfaceStreamStatus: (status, error) => {
      set((current) => {
        if (status === 'error') {
          return {
            surfacesStatus: current.surfacesAuthoritative ? current.surfacesStatus : 'error',
            surfacesError: streamErrorText(error) ?? (current.surfacesAuthoritative ? current.surfacesError : errorMessage(error)),
          };
        }
        if (status === 'reconnecting') {
          return {
            surfacesStatus: current.surfacesAuthoritative ? current.surfacesStatus : 'reconnecting',
            surfacesError: current.surfacesError,
          };
        }
        if (status === 'connecting') {
          return {
            surfacesStatus: current.surfacesAuthoritative ? current.surfacesStatus : 'connecting',
            surfacesError: current.surfacesAuthoritative ? current.surfacesError : null,
          };
        }
        return current.surfacesAuthoritative
          ? { surfacesStatus: 'ready', surfacesError: null }
          : { surfacesStatus: 'connecting', surfacesError: null };
      });
    },

    setEnabled: async (id, enabled) => {
      if (get().pending[id]) return pendingError();
      const runtimeKey = getRuntimeKeyFn();
      const startGeneration = generation;
      const seq = ++writeSeq;
      lastWriteById.set(id, seq);
      let hadPrevious = false;
      let previousEnabled = false;

      set((current) => {
        const list = current.extensions;
        if (!list) return { pending: { ...current.pending, [id]: true } };
        const next = list.map((view) => {
          if (view.id !== id) return view;
          hadPrevious = true;
          previousEnabled = view.enabled;
          return view.enabled === enabled ? view : { ...view, enabled };
        });
        return {
          pending: { ...current.pending, [id]: true },
          extensions: next,
        };
      });

      try {
        const view = await api.setEnabled(id, enabled);
        if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return runtimeError();
        set((current) => {
          const pending = { ...current.pending };
          delete pending[id];
          const list = current.extensions;
          if (!list) return { pending };
          const exists = list.some((entry) => entry.id === id);
          return {
            pending,
            extensions: exists
              ? list.map((entry) => (entry.id === id ? view : entry))
              : [...list, view],
          };
        });
        void get().refreshSurfaces();
        return { ok: true, view };
      } catch (error) {
        if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return runtimeError();
        set((current) => {
          const pending = { ...current.pending };
          delete pending[id];
          const list = current.extensions;
          if (!list) return { pending };
          return {
            pending,
            extensions: list.map((entry) => {
              if (entry.id !== id) return entry;
              if (lastWriteById.get(id) !== seq || entry.enabled !== enabled || !hadPrevious) return entry;
              return { ...entry, enabled: previousEnabled };
            }),
          };
        });
        void get().loadExtensions({ force: true });
        return { ok: false, error };
      }
    },

    install: async (path) => {
      const pendingKey = APP_EXTENSION_INSTALL_PENDING_KEY;
      if (get().pending[pendingKey]) return pendingError();
      const runtimeKey = getRuntimeKeyFn();
      const startGeneration = generation;
      const seq = ++writeSeq;
      set((current) => ({ pending: { ...current.pending, [pendingKey]: true } }));

      try {
        const view = await api.install(path);
        if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return runtimeError();
        lastWriteById.set(view.id, seq);
        removedSeqById.delete(view.id);
        set((current) => {
          const pending = { ...current.pending };
          delete pending[pendingKey];
          const list = current.extensions ?? [];
          const exists = list.some((entry) => entry.id === view.id);
          return {
            pending,
            extensions: exists
              ? list.map((entry) => (entry.id === view.id ? view : entry))
              : [...list, view],
            extensionsStatus: 'ready',
            extensionsError: null,
            extensionsLoadedAt: now(),
          };
        });
        void get().refreshSurfaces();
        return { ok: true, view };
      } catch (error) {
        if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return runtimeError();
        set((current) => {
          const pending = { ...current.pending };
          delete pending[pendingKey];
          return { pending };
        });
        return { ok: false, error };
      }
    },

    remove: async (id) => {
      if (get().pending[id]) return pendingError();
      const runtimeKey = getRuntimeKeyFn();
      const startGeneration = generation;
      const seq = ++writeSeq;
      lastWriteById.set(id, seq);
      set((current) => ({ pending: { ...current.pending, [id]: true } }));

      try {
        await api.remove(id);
        if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return runtimeError();
        removedSeqById.set(id, seq);
        set((current) => {
          const pending = { ...current.pending };
          delete pending[id];
          const list = current.extensions;
          return {
            pending,
            extensions: list ? list.filter((entry) => entry.id !== id) : null,
            surfaces: current.surfaces.filter((surface) => surface.extensionId !== id),
          };
        });
        return { ok: true };
      } catch (error) {
        if (startGeneration !== generation || getRuntimeKeyFn() !== runtimeKey) return runtimeError();
        set((current) => {
          const pending = { ...current.pending };
          delete pending[id];
          return { pending };
        });
        return { ok: false, error };
      }
    },

    runCommand: (extensionId, command, args) => api.dispatchCommand(extensionId, command, args),

    resetForRuntimeSwitch: () => {
      generation += 1;
      writeSeq = 0;
      surfaceRevision += 1;
      lastWriteById.clear();
      removedSeqById.clear();
      extensionsInFlight = null;
      surfacesInFlight = null;
      set({
        extensions: null,
        extensionsStatus: 'idle',
        extensionsError: null,
        extensionsLoadedAt: 0,
        surfaces: [],
        surfacesAuthoritative: false,
        surfacesStatus: 'idle',
        surfacesError: null,
        surfacesLoadedAt: 0,
        pending: {},
      });
    },
  }));
};

export const useAppExtensionsStore = createAppExtensionsStore();

export const isAppExtensionWritePending = (
  pending: Record<string, true>,
  id: string,
): boolean => pending[id] === true;

export const isAppExtensionInstallPending = (pending: Record<string, true>): boolean => (
  pending[APP_EXTENSION_INSTALL_PENDING_KEY] === true
);
