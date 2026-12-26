import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { SETTINGS_LIST_DETAIL_CLASS, SettingsList, SettingsListRow, SettingsSection } from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { resolvePanelIcon } from '@/lib/surfaces/panels';
import { cn } from '@/lib/utils';
import { reportSettingsSaveState } from '@/lib/persistence';
import { appsRequest, getAppEndpointSignal, refreshApps, useAppState } from './appState';

export function AppsSettings() {
  const catalog = useAppState((state) => state.catalog);
  const error = useAppState((state) => state.error);
  const [pending, setPending] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const update = async (id: string, enabled: boolean) => {
    const endpoint = getAppEndpointSignal();
    setPending(id);
    setFailed(false);
    reportSettingsSaveState('saving');
    try {
      await appsRequest(`/${encodeURIComponent(id)}/enabled`, 'PUT', { enabled });
      if (endpoint.aborted) return;
      useAppState.setState(({ catalog: current, selected }) => ({
        catalog: current ? { ...current, apps: current.apps.map((app) => app.id === id ? { ...app, enabled } : app) } : null,
        selected: !enabled && selected?.appId === id ? null : selected,
      }));
      reportSettingsSaveState('saved');
      void refreshApps();
    } catch {
      if (!endpoint.aborted) setFailed(true);
      reportSettingsSaveState('error');
    } finally {
      setPending(null);
    }
  };
  return <SettingsSection title="PiChamber apps" settingsItem="plugins.pichamber-apps" info="Apps run in PiChamber, independently of Pi sessions. Enable an app to show its panels in the right rail or the mobile workspace panel.">
    {!catalog && !error ? <p className="typography-meta text-muted-foreground" role="status">Loading apps…</p> : null}
    {catalog && !catalog.apps.length && !error ? <p className="typography-meta text-muted-foreground">No apps installed on this server.</p> : null}
    {catalog?.apps.length ? (
      <SettingsList aria-label="PiChamber apps">
        {catalog.apps.map((app) => {
          const icon = app.panels[0]?.icon;
          return (
            <SettingsListRow key={app.id} className="items-start py-3"
              leading={<Icon name={icon ? resolvePanelIcon(icon) : 'puzzle'} aria-hidden="true"
                className={cn('size-5 shrink-0', app.enabled ? 'text-foreground' : 'text-muted-foreground')} />}
              title={<span className="truncate typography-ui-label font-medium text-foreground">{app.title}</span>}
              detail={app.description ? <p className={cn(SETTINGS_LIST_DETAIL_CLASS, 'line-clamp-2 text-pretty')}>{app.description}</p> : null}
              trailing={<Switch ariaLabel={`Enable ${app.title}`} checked={app.enabled} disabled={pending !== null || error}
                onChange={(enabled) => { void update(app.id, enabled); }} />}
            />
          );
        })}
      </SettingsList>
    ) : null}
    {catalog?.unavailable.length ? <p className="typography-meta text-muted-foreground">
      {`Apps with unreadable or unsupported manifests: ${catalog.unavailable.join(', ')}`}
    </p> : null}
    {error ? <div className="flex items-center gap-2 typography-meta" role="status">
      <span>The app list couldn’t load.</span><Button variant="outline" size="xs" onClick={() => { void refreshApps(); }}>Try again</Button>
    </div> : null}
    {failed ? <p className="typography-meta text-destructive" role="alert">The app setting couldn’t be saved.</p> : null}
  </SettingsSection>;
}
