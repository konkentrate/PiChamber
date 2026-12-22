import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { useAppExtensionsStore } from '@/plugins/app/store';
import { useAppExtensionUiStore } from '@/plugins/app/uiStore';
import type { AppExtensionSurface, AppExtensionView } from '@/plugins/app/types';

// The block renderer's item tiles read provider logos through a Vite-only glob;
// replace that module fully with a deterministic no-logo result.
mock.module('@/hooks/useProviderLogo', () => ({
  useProviderLogo: () => ({ src: null, hasLogo: false, onError: () => undefined }),
}));

const { AppExtensionsSection } = await import('@/components/sections/plugins/AppExtensionsSection');
const { AppExtensionSurfaceBody } = await import('./AppExtensionSurfaceBody');
const { RailPanelTab } = await import('@/components/extensions/RailPanelTab');
const { showingRailPanel } = await import('@/components/extensions/railPanels');
const { useUIStore } = await import('@/stores/useUIStore');

const surface = (overrides: Partial<AppExtensionSurface> = {}): AppExtensionSurface => ({
  extensionId: 'demo',
  id: 'main',
  title: 'Main',
  body: { blocks: [{ component: 'kv', rows: [{ label: 'Status', value: 'Ready' }] }] },
  ...overrides,
});

const view = (overrides: Partial<AppExtensionView> = {}): AppExtensionView => ({
  id: 'demo',
  name: 'Demo App',
  version: '1.2.3',
  enabled: true,
  builtin: false,
  installed: true,
  capabilities: ['ui', 'commands'],
  health: { state: 'ready', pid: 99, activeRequests: 0 },
  surfaces: { count: 2 },
  ...overrides,
});

const setAppStore = (partial: Partial<ReturnType<typeof useAppExtensionsStore.getInitialState>>) => {
  Object.assign(useAppExtensionsStore.getInitialState(), partial);
  useAppExtensionsStore.setState(partial);
};
const setUiStore = (partial: Partial<ReturnType<typeof useAppExtensionUiStore.getInitialState>>) => {
  Object.assign(useAppExtensionUiStore.getInitialState(), partial);
  useAppExtensionUiStore.setState(partial);
};

const resetStores = () => {
  setAppStore({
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
  setUiStore({ activePanel: null });
  useUIStore.setState({ contextPanelByDirectory: {}, contextRailHidden: [], contextRailOrder: [] });
};

beforeEach(resetStores);
afterEach(resetStores);

describe('App rail panels', () => {
  test('opens in the extension-panel tab mode, pins the active rail item, and keeps loading/error/unavailable states', () => {
    setAppStore({ surfacesAuthoritative: true, surfacesStatus: 'ready', surfaces: [surface({ id: 'status', title: 'Status' })] });
    useUIStore.getState().openContextRailPanel('/work', 'app:demo/status', 'Status', { toggle: false });
    const panelState = useUIStore.getState().contextPanelByDirectory['/work'];
    expect(panelState?.isOpen).toBe(true);
    expect(panelState?.tabs[0]).toMatchObject({
      id: 'extension-panel:app:demo/status',
      mode: 'extension-panel',
      targetPath: 'app:demo/status',
      label: 'Status',
    });
    expect(showingRailPanel(panelState)).toEqual({ railId: 'app:demo/status', label: 'Status' });

    const markup = renderToStaticMarkup(
      <RailPanelTab railId="app:demo/status" sessionId={null} directory="/work" onClose={() => undefined} />,
    );
    expect(markup).toContain('data-testid="app-extension-panel"');
    expect(markup).toContain('Status');
    expect(markup).toContain('Ready');

    // Live removal while the tab is open falls back explicitly.
    setAppStore({ surfaces: [], surfacesAuthoritative: true, surfacesStatus: 'ready', surfacesError: null });
    const removed = renderToStaticMarkup(
      <RailPanelTab railId="app:demo/status" sessionId={null} directory="/work" onClose={() => undefined} />,
    );
    expect(removed).toContain('This surface is not available');
    expect(removed).toContain('Close');

    setAppStore({ surfaces: [], surfacesAuthoritative: false, surfacesStatus: 'connecting', surfacesError: null });
    const loading = renderToStaticMarkup(
      <RailPanelTab railId="app:demo/status" sessionId={null} directory="/work" onClose={() => undefined} />,
    );
    expect(loading).toContain('Loading app extension');

    setAppStore({ surfaces: [], surfacesAuthoritative: false, surfacesStatus: 'error', surfacesError: 'offline' });
    const failed = renderToStaticMarkup(
      <RailPanelTab railId="app:demo/status" sessionId={null} directory="/work" onClose={() => undefined} />,
    );
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('offline');
    expect(failed).toContain('Try again');
  });
});

describe('AppExtensionSurfaceBody', () => {
  test('draws declarative blocks with a working command action for the global scope', () => {
    const blocksSurface = surface({
      body: {
        blocks: [
          {
            component: 'section',
            title: 'Status',
            blocks: [
              { component: 'kv', rows: [{ label: 'Health', value: 'Ready' }] },
              { component: 'actions', actions: [{ label: 'Refresh', command: 'refresh' }] },
            ],
          },
        ],
      },
    });
    const markup = renderToStaticMarkup(
      <AppExtensionSurfaceBody surface={blocksSurface} layout="inline" />,
    );
    expect(markup).toContain('data-app-surface="main"');
    expect(markup).toContain('Status');
    expect(markup).toContain('Health');
    expect(markup).toContain('Ready');
    expect(markup).toContain('>Refresh</button>');
    expect(markup).not.toContain('<iframe');
  });
});

describe('AppExtensionsSection management', () => {
  test('renders name, version, source, capabilities, health, error, controls, open actions, and install form', () => {
    const broken = view({
      id: 'broken',
      name: 'Broken App',
      version: '0.5.0',
      builtin: false,
      installed: true,
      enabled: true,
      health: { state: 'failed', pid: null, activeRequests: 2 },
      error: { code: 'APP_START_FAILED', message: 'boom' },
      capabilities: ['ui', 'notifications'],
    });
    const builtIn = view({
      id: 'demo',
      name: 'Demo App',
      builtin: true,
      capabilities: ['ui', 'commands'],
      surfaces: { count: 2 },
    });
    const discovered = view({
      id: 'found',
      name: 'Found App',
      builtin: false,
      installed: false,
      enabled: false,
      health: { state: 'disabled', pid: null, activeRequests: 0 },
      capabilities: ['ui'],
      surfaces: { count: 0 },
    });
    setAppStore({
      extensions: [builtIn, broken, discovered],
      extensionsStatus: 'ready',
      extensionsError: null,
      pending: {},
      surfacesAuthoritative: true,
      surfacesStatus: 'ready',
      surfaces: [
        surface({ extensionId: 'demo', id: 'board', title: 'Board' }),
        surface({ extensionId: 'demo', id: 'prefs', title: 'Preferences' }),
        surface({ extensionId: 'demo', id: 'status', title: 'Rail' }),
      ],
    });
    const markup = renderToStaticMarkup(<AppExtensionsSection />);
    expect(markup).toContain('data-settings-item="plugins.app-extensions"');
    expect(markup).toContain('Demo App');
    expect(markup).toContain('Built in');
    expect(markup).toContain('Installed');
    expect(markup).toContain('v1.2.3');
    expect(markup).toContain('Capabilities: ui, commands');
    expect(markup).toContain('Health: Ready');
    expect(markup).toContain('PID 99');
    expect(markup).toContain('Broken App');
    expect(markup).toContain('APP_START_FAILED: boom');
    expect(markup).toContain('Health: Failed');
    expect(markup).toContain('2 active');
    expect(markup).toContain('aria-label="Demo App enabled"');
    expect(markup).toContain('aria-label="Broken App enabled"');
    // Built-ins cannot be removed; folder extensions can.
    expect(markup).not.toContain('aria-label="Remove Demo App"');
    expect(markup).toContain('aria-label="Remove Broken App"');
    expect(markup).toContain('Open Board');
    expect(markup).toContain('Open Preferences');
    expect(markup).toContain('Open Rail');
    expect(markup).toContain('In extensions folder');
    expect(markup).toContain('Found in the server');
    expect(markup).not.toContain('aria-label="Remove Found App"');
    expect(markup).toContain('data-settings-item="plugins.app-extensions.install"');
    expect(markup).toContain('aria-label="App extension folder path on the server"');
  });

  test('shows a first-load failure with retry and an empty state as distinct results', () => {
    setAppStore({
      extensions: null,
      extensionsStatus: 'error',
      extensionsError: 'offline',
      pending: {},
    });
    const failed = renderToStaticMarkup(<AppExtensionsSection />);
    expect(failed).toContain('Could not load app extensions');
    expect(failed).toContain('offline');
    expect(failed).toContain('Try again');

    setAppStore({
      extensions: [],
      extensionsStatus: 'ready',
      extensionsError: null,
      pending: {},
    });
    const empty = renderToStaticMarkup(<AppExtensionsSection />);
    expect(empty).toContain('No app extensions yet');
  });
});
