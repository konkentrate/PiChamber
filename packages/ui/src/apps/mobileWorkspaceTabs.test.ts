import { describe, expect, test } from 'bun:test';

import {
  appMobileWorkspaceTabId,
  getVisibleMobileWorkspaceTabs,
  isMobileAppWorkspaceTab,
  isMobileGitHubTab,
  isMobileWorkspaceTab,
  parseMobileAppWorkspaceTab,
  resolveMobileWorkspaceTab,
  sanitizeMobileWorkspaceTab,
} from './mobileWorkspaceTabs';

const appPanels = [
  { extensionId: 'provider-usage', id: 'usage', title: 'Usage', icon: 'pie-chart' },
  { extensionId: 'scheduler', id: 'scheduler', title: 'Scheduler', icon: 'not-a-sprite-icon' },
];

describe('mobile workspace tabs', () => {
  test('keeps the core tabs and appends enabled app extension panels', () => {
    const tabs = getVisibleMobileWorkspaceTabs(true, appPanels);
    expect(tabs.map((tab) => tab.id)).toEqual([
      'changes',
      'files',
      'terminal',
      'pull-requests',
      'issues',
      'app:provider-usage/usage',
      'app:scheduler/scheduler',
    ]);
    expect(tabs.at(-2)).toMatchObject({ label: 'Usage', icon: 'pie-chart' });
    expect(tabs.at(-1)).toMatchObject({ label: 'Scheduler', icon: 'puzzle' });
  });

  test('hides GitHub tabs when GitHub is unavailable but keeps app panels visible', () => {
    const tabs = getVisibleMobileWorkspaceTabs(false, appPanels);
    expect(tabs.map((tab) => tab.id)).toEqual([
      'changes',
      'files',
      'terminal',
      'app:provider-usage/usage',
      'app:scheduler/scheduler',
    ]);
  });

  test('parses and sanitizes app tab ids through the shared rail id format', () => {
    const id = appMobileWorkspaceTabId('scheduler', 'scheduler');
    expect(id).toBe('app:scheduler/scheduler');
    expect(parseMobileAppWorkspaceTab(id)).toEqual({ extensionId: 'scheduler', panelId: 'scheduler' });
    expect(isMobileAppWorkspaceTab(id)).toBe(true);
    expect(isMobileWorkspaceTab(id)).toBe(true);
    expect(sanitizeMobileWorkspaceTab(id)).toBe(id);
    expect(isMobileAppWorkspaceTab('app:scheduler')).toBe(false);
    expect(sanitizeMobileWorkspaceTab('app:scheduler')).toBe('changes');
    expect(sanitizeMobileWorkspaceTab('unknown')).toBe('changes');
  });

  test('falls back to Changes when an app panel or GitHub tab disappears', () => {
    expect(resolveMobileWorkspaceTab('app:scheduler/scheduler', true, appPanels)).toBe('app:scheduler/scheduler');
    expect(resolveMobileWorkspaceTab('app:scheduler/scheduler', true, appPanels.slice(0, 1))).toBe('changes');
    expect(resolveMobileWorkspaceTab('app:scheduler/scheduler', true, [])).toBe('changes');
    expect(isMobileGitHubTab('pull-requests')).toBe(true);
    expect(resolveMobileWorkspaceTab('pull-requests', false, appPanels)).toBe('changes');
    expect(resolveMobileWorkspaceTab('terminal', false, appPanels)).toBe('terminal');
  });
});
