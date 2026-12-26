import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';
import { MobileSurfaceHeader } from '@/apps/MobileSurfaceHeader';
import { MobileWorkspaceTabButton } from '@/apps/MobileWorkspaceTabButton';
import { resolvePanelIcon } from '@/lib/surfaces/panels';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';
import { AppPanelDirectory } from './AppPanelDirectory';
import { appPanelRailId, openAppPanelDirectory, selectAppPanel, setAppPanelHidden, useAppPanelVisibility, useAppState, type AppPanelRef } from './appState';

const Content = lazyWithChunkRecovery(() => import('./AppPanel').then((module) => ({ default: module.AppPanel })));

export function MobileAppTabs({ workspaceOpen = true, compact, selectionLayoutId, reducedMotion, onSelect }: {
  workspaceOpen?: boolean;
  compact?: boolean;
  selectionLayoutId?: string;
  reducedMotion?: boolean;
  onSelect?: (wasActive: boolean) => void;
}) {
  const panels = useAppPanelVisibility();
  const selected = useAppState((state) => state.selected);
  const directoryOpen = useAppState((state) => state.directoryOpen);
  const presentation = { compact, selectionLayoutId, reducedMotion };
  if (!panels.length) return null;
  return (
    <>
      {panels.map(({ panel, hidden }) => {
        const active = workspaceOpen && selected?.appId === panel.appId && selected.id === panel.id;
        // Like session panels, a hidden tab opened from Extensions stays visible until left.
        if (hidden && !active) return null;
        return (
          <ContextMenu key={appPanelRailId(panel)}>
            <ContextMenuTrigger render={<div role="presentation" className={active && !compact ? 'flex min-w-0' : 'shrink-0'} />}>
              <MobileWorkspaceTabButton {...presentation} label={panel.title} active={active}
                icon={panel.icon ? resolvePanelIcon(panel.icon) : 'puzzle'}
                onSelect={() => { selectAppPanel(panel); onSelect?.(active); }} />
            </ContextMenuTrigger>
            <ContextMenuContent positionerClassName="z-[55]">
              <ContextMenuItem onClick={() => setAppPanelHidden(panel, true)}>
                <Icon name="eye-off" className="mr-2 size-3.5" />
                <span>Hide from rail</span>
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        );
      })}
      {directoryOpen || panels.some(({ hidden }) => hidden) ? (
        <MobileWorkspaceTabButton {...presentation} label="Extensions" icon="plug-2"
          active={workspaceOpen && directoryOpen}
          onSelect={() => { openAppPanelDirectory(); onSelect?.(workspaceOpen && directoryOpen); }} />
      ) : null}
    </>
  );
}

function AppPanelContent({ selected }: { selected: AppPanelRef | null }) {
  return selected ? (
    <React.Suspense fallback={<p className="p-3 typography-meta text-muted-foreground" role="status">Loading app…</p>}>
      <Content key={appPanelRailId(selected)} panel={selected} />
    </React.Suspense>
  ) : (
    <div className="min-h-0 flex-1 overflow-y-auto"><AppPanelDirectory /></div>
  );
}

export function MobileWorkspaceAppPanel() {
  const selected = useAppState((state) => state.selected);
  const directoryOpen = useAppState((state) => state.directoryOpen);
  if (!selected && !directoryOpen) return null;
  const title = selected?.title ?? 'Extensions';
  return (
    <section role="tabpanel" aria-label={title} className="flex h-full min-h-0 flex-col bg-background">
      <MobileSurfaceHeader title={title} />
      <AppPanelContent selected={selected} />
    </section>
  );
}

export function SelectedAppPanel() {
  const selected = useAppState((state) => state.selected);
  const directoryOpen = useAppState((state) => state.directoryOpen);
  if (!selected && !directoryOpen) return null;
  const title = selected?.title ?? 'Extensions';
  return (
    <aside aria-label={title} className="flex w-[min(42%,34rem)] min-w-0 shrink-0 flex-col border-l border-border bg-background">
      <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <h2 className="truncate typography-ui-header font-semibold">{title}</h2>
        <Button type="button" variant="ghost" size="icon" aria-label="Close app panel" onClick={() => selectAppPanel(null)}>
          <Icon name="close" className="size-4" aria-hidden="true" />
        </Button>
      </header>
      <AppPanelContent selected={selected} />
    </aside>
  );
}
