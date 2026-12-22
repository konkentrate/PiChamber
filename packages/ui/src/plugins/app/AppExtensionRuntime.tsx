import React from 'react';

import { getRuntimeKey, subscribeRuntimeEndpointChanged, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import { createAppExtensionEventStream, type AppExtensionStreamHandle } from './stream';
import { useAppExtensionsStore } from './store';
import { useAppExtensionUiStore } from './uiStore';

/**
 * Thin lifecycle bridge between the runtime endpoint and the app extension
 * surface stream. Mounted once by the shared desktop shell and by the dedicated
 * mobile shell. On a runtime switch the stream is torn down before the new
 * runtime starts and only restarts after every endpoint-change listener (the
 * app's store reset) has run, so stale snapshots cannot land in the new store.
 */
export const AppExtensionRuntime: React.FC = () => {
  React.useEffect(() => {
    let disposed = false;
    let generation = 0;
    let handle: AppExtensionStreamHandle | null = null;
    let startTimer: ReturnType<typeof setTimeout> | null = null;

    const stop = () => {
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      handle?.dispose();
      handle = null;
    };

    const start = () => {
      stop();
      if (disposed) return;
      const currentGeneration = ++generation;
      const runtimeKey = getRuntimeKey();
      handle = createAppExtensionEventStream({
        onSnapshot: (surfaces) => {
          if (disposed || currentGeneration !== generation) return;
          useAppExtensionsStore.getState().applySurfaceSnapshot(surfaces);
        },
        onSurfaceEvent: (event) => {
          if (disposed || currentGeneration !== generation) return;
          useAppExtensionsStore.getState().applySurfaceEvent(event);
        },
        onStatus: (status, error) => {
          if (disposed || currentGeneration !== generation) return;
          const store = useAppExtensionsStore.getState();
          if (status === 'connected') store.setSurfaceStreamStatus('ready');
          else if (status === 'connecting') store.setSurfaceStreamStatus('connecting');
          else if (status === 'reconnecting') store.setSurfaceStreamStatus('reconnecting', error);
          else store.setSurfaceStreamStatus('error', error);
        },
      }, { runtimeKey });
    };

    const unsubscribeWillChange = subscribeRuntimeEndpointWillChange(() => {
      stop();
      generation += 1;
    });
    const unsubscribeChanged = subscribeRuntimeEndpointChanged((detail) => {
      const sameRuntime = Boolean(detail.runtimeKey) && detail.runtimeKey === detail.previousRuntimeKey;
      if (!sameRuntime) {
        useAppExtensionsStore.getState().resetForRuntimeSwitch();
        useAppExtensionUiStore.getState().resetForRuntimeSwitch();
      }
      // Wait until every endpoint-change listener has run before connecting.
      startTimer = setTimeout(() => {
        startTimer = null;
        start();
      }, 0);
    });

    start();

    return () => {
      disposed = true;
      unsubscribeWillChange();
      unsubscribeChanged();
      stop();
    };
  }, []);

  return null;
};
