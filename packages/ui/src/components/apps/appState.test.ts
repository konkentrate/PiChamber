import { beforeEach, describe, expect, test } from 'bun:test';
import { useUIStore } from '@/stores/useUIStore';
import { appPanelRailId, hasHiddenAppPanels, reorderAppPanels, selectAppPanel, setAppPanelHidden, sortAppPanelsByRailOrder, useAppState } from './appState';

const panel = { appId: 'demo', id: 'blocks', title: 'Blocks' };

describe('standalone app rail ordering', () => {
  const entries = ['first', 'second', 'third'].map((id) => ({ panel: { appId: 'demo', id, title: id } }));

  test('saved app ids reorder while unlisted panels keep catalog order', () => {
    const ordered = sortAppPanelsByRailOrder(entries, [appPanelRailId(entries[2].panel), appPanelRailId(entries[0].panel)]);
    expect(ordered.map(({ panel }) => panel.id)).toEqual(['third', 'first', 'second']);
  });

  test('reorders only visible app ids and keeps unrelated and absent rail ids in place', () => {
    const appIds = entries.slice(0, 2).map(({ panel }) => appPanelRailId(panel));
    const current = ['git', appIds[0], 'app:demo/absent', 'plugin:subagents/agents', appIds[1]];
    expect(reorderAppPanels(current, appIds, appIds[1], appIds[0])).toEqual([
      'git', appIds[1], 'app:demo/absent', 'plugin:subagents/agents', appIds[0],
    ]);
  });

  test('the saved app order removes empty and duplicate ids', () => {
    useUIStore.getState().setAppPanelRailOrder(['app:demo/first', '', 'app:demo/first']);
    expect(useUIStore.getState().appPanelRailOrder).toEqual(['app:demo/first']);
  });
});

describe('standalone app rail visibility', () => {
  beforeEach(() => {
    useUIStore.setState({ contextRailHidden: ['ext:blocks'], contextPanelByDirectory: {}, appPanelRailOrder: [] });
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
