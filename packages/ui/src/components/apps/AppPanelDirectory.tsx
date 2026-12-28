import React from 'react';
import { PanelDirectoryRow, PanelDirectorySection } from '@/components/extensions/PanelDirectory';
import { Icon } from '@/components/icon/Icon';
import { resolvePanelIcon } from '@/lib/surfaces/panels';
import { appPanelRailId, selectAppPanel, setAppPanelHidden, useAppPanelVisibility, type AppPanelRef } from './appState';

export function AppPanelDirectory({ onOpenPanel = selectAppPanel }: { onOpenPanel?: (panel: AppPanelRef) => void }) {
  const panels = useAppPanelVisibility();
  if (!panels.length) return null;
  return (
    <PanelDirectorySection title="PiChamber apps" count={panels.length}>
      {panels.map(({ panel, hidden }) => {
        const railId = appPanelRailId(panel);
        return (
          <PanelDirectoryRow key={railId} testId={`extension-panel-row-${railId}`}
            onOpen={() => onOpenPanel(panel)}
            action={hidden ? 'Show on rail' : 'Hide from rail'} onAction={() => setAppPanelHidden(panel, !hidden)}
            content={<>
              <Icon name={panel.icon ? resolvePanelIcon(panel.icon) : 'puzzle'} aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate typography-ui-label text-foreground">{panel.title}</span>
              {hidden ? <span className="ml-auto shrink-0 typography-micro text-muted-foreground">Hidden</span> : null}
            </>} />
        );
      })}
    </PanelDirectorySection>
  );
}
