import { beforeEach, describe, expect, test } from 'bun:test';
import { useUIStore } from '@/stores/useUIStore';
import { hasHiddenAppPanels, selectAppPanel, setAppPanelHidden, useAppState } from './appState';

const panel = { appId: 'demo', id: 'blocks', title: 'Blocks' };

describe('standalone app rail visibility', () => {
  beforeEach(() => {
    useUIStore.setState({ contextRailHidden: ['ext:blocks'], contextPanelByDirectory: {} });
    useAppState.setState({
      catalog: { apps: [{ id: 'demo', title: 'Demo', enabled: true, panels: [panel] }], unavailable: [] },
      selected: null,
      directoryOpen: false,
    });
  });

  test('hiding an open app closes the view without changing other preferences or disabling the app', () => {
    selectAppPanel(panel);
    expect(hasHiddenAppPanels(useUIStore.getState().contextRailHidden)).toBe(false);
    setAppPanelHidden(panel, true);
    expect(useAppState.getState().selected).toBeNull();
    expect(useUIStore.getState().contextRailHidden).toEqual(['ext:blocks', 'app:demo/blocks']);
    expect(useAppState.getState().catalog?.apps[0].enabled).toBe(true);
    expect(hasHiddenAppPanels(useUIStore.getState().contextRailHidden)).toBe(true);
    setAppPanelHidden(panel, false);
    expect(useUIStore.getState().contextRailHidden).toEqual(['ext:blocks']);
    expect(useAppState.getState().selected).toBeNull();
  });

  test('disabled or absent apps do not show the Extensions entry on their own', () => {
    setAppPanelHidden(panel, true);
    useAppState.setState({ catalog: { apps: [{ id: 'demo', title: 'Demo', enabled: false, panels: [panel] }], unavailable: [] } });
    expect(hasHiddenAppPanels(useUIStore.getState().contextRailHidden)).toBe(false);
    useAppState.setState({ catalog: null });
    expect(hasHiddenAppPanels(useUIStore.getState().contextRailHidden)).toBe(false);
    expect(useUIStore.getState().contextRailHidden).toContain('app:demo/blocks');
  });
});
