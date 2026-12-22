import React from 'react';

import { useAppExtensionsStore } from './store';
import type { AppExtensionSurface } from './types';

/**
 * The management list for Settings → Extensions & Plugins: loads on mount and
 * refreshes when the window comes back, reusing reads fresher than 5 s.
 */
export function useAppExtensionsManagement() {
  const extensions = useAppExtensionsStore((state) => state.extensions);
  const status = useAppExtensionsStore((state) => state.extensionsStatus);
  const error = useAppExtensionsStore((state) => state.extensionsError);
  const pending = useAppExtensionsStore((state) => state.pending);
  const load = useAppExtensionsStore((state) => state.loadExtensions);

  React.useEffect(() => {
    void load();
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      void load();
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [load]);

  return {
    extensions,
    status,
    error,
    pending,
    reload: React.useCallback(() => load({ force: true }), [load]),
  };
}

/** One surface by `{ extensionId, id }`, or null when it is absent. */
export function useAppExtensionSurface(
  ref: { extensionId: string; id: string } | null,
): AppExtensionSurface | null {
  return useAppExtensionsStore((state) => {
    if (!ref) return null;
    return state.surfaces.find(
      (surface) => surface.extensionId === ref.extensionId && surface.id === ref.id,
    ) ?? null;
  });
}
