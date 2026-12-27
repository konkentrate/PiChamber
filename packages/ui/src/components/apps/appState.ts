import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { useUIStore } from '@/stores/useUIStore';
import { reorderRailGroup } from '@/lib/surfaces/panels';
import { subscribeRuntimeEndpointChanged, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';

export interface AppPanelRef { appId: string; id: string; title: string; icon?: string }
/** Shared-panel key used when a standalone app opens without a project directory. */
export const APP_PANEL_CONTEXT_KEY = 'pichamber:global-app-panels';
interface AppEntry {
  id: string;
  title: string;
  description?: string;
  enabled: boolean;
  panels: Array<Omit<AppPanelRef, 'appId'>>;
}
interface Catalog { apps: AppEntry[]; unavailable: string[] }
interface AppState {
  catalog: Catalog | null;
  error: boolean;
  selected: AppPanelRef | null;
  directoryOpen: boolean;
}

export const useAppState = create<AppState>(() => ({ catalog: null, error: false, selected: null, directoryOpen: false }));
let generation = 0;
let version = 0;
let endpointAbort = new AbortController();
let mountedShells = 0;

const resetAppEndpoint = () => {
  generation += 1;
  version += 1;
  endpointAbort.abort();
  endpointAbort = new AbortController();
  useAppState.setState({ catalog: null, error: false, selected: null, directoryOpen: false });
};
export const getAppEndpointSignal = () => endpointAbort.signal;

export const appsRequest = async (path: string, method?: string, value?: unknown, signal?: AbortSignal): Promise<unknown> => {
  const started = generation;
  const response = await runtimeFetch(`/api/apps${path}`, {
    ...(method ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) } : {}),
    signal: signal ? AbortSignal.any([signal, endpointAbort.signal]) : endpointAbort.signal,
  });
  if (started !== generation || !response.ok) throw new Error('App request failed');
  const payload: unknown = await response.json();
  if (started !== generation) throw new Error('App request expired');
  return payload;
};

export const panelPath = ({ appId, id }: AppPanelRef): string => `/${encodeURIComponent(appId)}/panels/${encodeURIComponent(id)}`;

export const refreshApps = async () => {
  const request = ++version;
  try {
    const payload = await appsRequest('') as Catalog;
    if (!Array.isArray(payload?.apps) || !Array.isArray(payload?.unavailable)) throw new Error('Invalid app catalog');
    if (version !== request) return;
    useAppState.setState(({ selected, directoryOpen }) => ({
      catalog: payload,
      error: false,
      directoryOpen: directoryOpen && payload.apps.some((app) => app.enabled && app.panels.length > 0),
      selected: selected && payload.apps.some((app) => app.id === selected.appId && app.enabled
        && app.panels.some(({ id }) => id === selected.id)) ? selected : null,
    }));
  } catch {
    if (version === request) useAppState.setState({ error: true });
  }
};

export const selectAppPanel = (selected: AppPanelRef | null) => useAppState.setState({ selected, directoryOpen: false });
export const openAppPanelDirectory = () => useAppState.setState({ selected: null, directoryOpen: true });

export const appPanelRailId = (panel: Pick<AppPanelRef, 'appId' | 'id'>) => `app:${panel.appId}/${panel.id}`;
export const isAppPanelRailId = (railId: string): boolean => railId.startsWith('app:');

export const sortAppPanelsByRailOrder = <T extends { panel: AppPanelRef }>(
  entries: readonly T[],
  order: readonly string[],
): T[] => {
  const rank = new Map<string, number>();
  order.forEach((id, index) => { if (!rank.has(id)) rank.set(id, index); });
  return entries
    .map((entry, index) => ({ entry, index, rank: rank.get(appPanelRailId(entry.panel)) ?? Number.POSITIVE_INFINITY }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ entry }) => entry);
};

export const reorderAppPanels = (
  order: readonly string[],
  visibleIds: readonly string[],
  activeId: string,
  overId: string,
): string[] | null => reorderRailGroup(order, visibleIds, activeId, overId);

export const setAppPanelHidden = (panel: AppPanelRef, hidden: boolean) => {
  const railId = appPanelRailId(panel);
  const selected = useAppState.getState().selected;
  if (hidden && selected && appPanelRailId(selected) === railId) selectAppPanel(null);
  useUIStore.getState().setContextRailPanelHidden(railId, hidden);
};

const hasHiddenPanels = (catalog: Catalog | null, hidden: readonly string[]) => !!catalog?.apps.some((app) =>
  app.enabled && app.panels.some(({ id }) => hidden.includes(appPanelRailId({ appId: app.id, id }))),
);

export const hasHiddenAppPanels = (hidden: readonly string[]) => hasHiddenPanels(useAppState.getState().catalog, hidden);

export const useEnabledAppPanels = () => {
  const catalog = useAppState((state) => state.catalog);
  return useMemo(() => catalog?.apps.flatMap((app) => app.enabled
    ? app.panels.map((panel) => ({ ...panel, appId: app.id })) : []) ?? [], [catalog]);
};

export const useAppPanelVisibility = () => {
  const panels = useEnabledAppPanels();
  const hidden = useUIStore((state) => state.contextRailHidden);
  return useMemo(() => panels.map((panel) => ({ panel, hidden: hidden.includes(appPanelRailId(panel)) })), [panels, hidden]);
};

export const useAppCatalogSync = () => {
  useEffect(() => {
    const refresh = () => { void refreshApps(); };
    mountedShells += 1;
    if (mountedShells === 1) refresh();
    const unsubWillChange = subscribeRuntimeEndpointWillChange(resetAppEndpoint);
    const unsubChanged = subscribeRuntimeEndpointChanged(refresh);
    window.addEventListener('focus', refresh);
    return () => {
      unsubWillChange();
      unsubChanged();
      window.removeEventListener('focus', refresh);
      mountedShells -= 1;
      if (mountedShells === 0) resetAppEndpoint();
    };
  }, []);
};
