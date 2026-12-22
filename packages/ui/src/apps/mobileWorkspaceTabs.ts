import type { IconName } from '@/components/icon/icons';
import { parseRailPanelId, resolvePanelIcon } from '@/lib/surfaces/panels';

/**
 * Capacitor mobile workspace tabs (phone drawer + tablet side panel/header).
 *
 * Intentional v1 parity differences with the desktop rail (see
 * `packages/ui/src/apps/DOCUMENTATION.md` and `packages/mobile/README.md`):
 * - Drawer tabs are icon-only with accessible labels/tooltips for the narrow
 *   phone strip; the tablet header switcher shows the same icons as tooltips.
 * - PR detail shows Overview and Checks: the drawer renders
 *   `PullRequestsSurface hideFilesTab`. Files/review on mobile is a follow-up.
 * - No composer link picker on mobile (no attach-menu entry point).
 *
 * App extension panels join the same workspace strip as the built-in surfaces
 * once their extension is enabled and it publishes a panel. Their tab id is
 * the shared `app:<extensionId>/<panelId>` rail id, so the same panel can be
 * opened from the phone workspace strip, the tablet header switcher, and
 * Settings → App extensions.
 */
export type MobileAppWorkspaceTab = `app:${string}/${string}`;
export type MobileWorkspaceTab = 'changes' | 'files' | 'terminal' | 'pull-requests' | 'issues' | MobileAppWorkspaceTab;

export type MobileWorkspaceAppPanelSource = {
  extensionId: string;
  id: string;
  title: string;
  icon?: string;
};

export type MobileWorkspaceTabDef = {
  id: MobileWorkspaceTab;
  label: string;
  icon: IconName;
};

export const MOBILE_WORKSPACE_TABS: readonly MobileWorkspaceTabDef[] = [
  { id: 'changes', label: 'Changes', icon: 'git-branch' },
  { id: 'files', label: 'Files', icon: 'file-text' },
  { id: 'terminal', label: 'Terminal', icon: 'terminal-box' },
  // Intentional mobile difference: GitHub tabs are availability-gated (see
  // `getVisibleMobileWorkspaceTabs`) and keep-alive mounted like the core
  // tabs once visited, while desktop remounts these singleton surfaces on
  // every switch. Stores restore filters/selection either way.
  { id: 'pull-requests', label: 'PRs', icon: 'git-pull-request' },
  { id: 'issues', label: 'Issues', icon: 'task' },
];

const KNOWN_TABS: ReadonlySet<string> = new Set(MOBILE_WORKSPACE_TABS.map((tab) => tab.id));
const EMPTY_APP_PANELS: readonly MobileWorkspaceAppPanelSource[] = [];

export const appMobileWorkspaceTabId = (extensionId: string, panelId: string): MobileAppWorkspaceTab => (
  `app:${extensionId}/${panelId}`
);

export const parseMobileAppWorkspaceTab = (value: string): { extensionId: string; panelId: string } | null => {
  const ref = parseRailPanelId(value);
  return ref?.kind === 'app' ? { extensionId: ref.extensionId, panelId: ref.panelId } : null;
};

export const isMobileAppWorkspaceTab = (value: unknown): value is MobileAppWorkspaceTab => (
  typeof value === 'string' && parseMobileAppWorkspaceTab(value) !== null
);

export const isMobileWorkspaceTab = (value: unknown): value is MobileWorkspaceTab => {
  return typeof value === 'string' && (KNOWN_TABS.has(value) || isMobileAppWorkspaceTab(value));
};

/**
 * Sanitize any persisted or external tab value (older builds stored only the
 * core tabs; unknown values fall back to Changes, never throw). App tabs are
 * accepted while well-formed; `resolveMobileWorkspaceTab` drops one whose
 * extension stops publishing a panel.
 */
export const sanitizeMobileWorkspaceTab = (value: unknown): MobileWorkspaceTab => {
  return isMobileWorkspaceTab(value) ? value : 'changes';
};

export const isMobileGitHubTab = (tab: MobileWorkspaceTab): boolean => {
  return tab === 'pull-requests' || tab === 'issues';
};

/**
 * Visible drawer/header tabs under the shared `github-repo` rule: the caller
 * resolves availability with `isGitHubRepoAvailable` from
 * `lib/surfaces/registry` and passes a boolean here so this module stays
 * free of store subscriptions (and stays unit-testable in isolation).
 * App panels follow the core tabs in the order the extensions were loaded.
 */
export const getVisibleMobileWorkspaceTabs = (
  githubAvailable: boolean,
  appPanels: readonly MobileWorkspaceAppPanelSource[] = EMPTY_APP_PANELS,
): readonly MobileWorkspaceTabDef[] => {
  const base = githubAvailable
    ? MOBILE_WORKSPACE_TABS
    : MOBILE_WORKSPACE_TABS.filter((tab) => !isMobileGitHubTab(tab.id));
  const apps: MobileWorkspaceTabDef[] = appPanels.map((panel) => ({
    id: appMobileWorkspaceTabId(panel.extensionId, panel.id),
    label: panel.title,
    icon: resolvePanelIcon(panel.icon),
  }));
  return apps.length > 0 ? [...base, ...apps] : base;
};

/**
 * Fall back to Changes when the active tab is a GitHub tab but GitHub is not
 * available (scope loading with no result, or resolved with zero repos), or
 * when an app extension tab's panel disappeared (extension disabled/removed).
 */
export const resolveMobileWorkspaceTab = (
  active: MobileWorkspaceTab,
  githubAvailable: boolean,
  appPanels: readonly MobileWorkspaceAppPanelSource[] = EMPTY_APP_PANELS,
): MobileWorkspaceTab => {
  if (!githubAvailable && isMobileGitHubTab(active)) return 'changes';
  if (isMobileAppWorkspaceTab(active)) {
    const ref = parseMobileAppWorkspaceTab(active);
    const present = Boolean(ref && appPanels.some((panel) => (
      panel.extensionId === ref.extensionId && panel.id === ref.panelId
    )));
    if (!present) return 'changes';
  }
  return active;
};
