import React from 'react';

import {
  SETTINGS_HELPER_CLASS,
  SETTINGS_LIST_DETAIL_CLASS,
  SettingsCallout,
  SettingsList,
  SettingsListRow,
  SettingsSection,
  SettingsStackedField,
} from '@/components/sections/shared/SettingsSection';
import { reportAppExtensionWrite } from '@/plugins/app/appExtensionWriteReport';
import { useAppExtensionsManagement } from '@/plugins/app/hooks';
import { useAppExtensionsStore, isAppExtensionWritePending } from '@/plugins/app/store';
import { useAppExtensionUiStore } from '@/plugins/app/uiStore';
import type { AppExtensionSurface, AppExtensionView } from '@/plugins/app/types';
import { useMobileAppActions } from '@/apps/mobileAppContext';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { appRailId } from '@/lib/surfaces/panels';
import { useUIStore } from '@/stores/useUIStore';
import { reportSettingsSaveState } from '@/lib/persistence';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Tag } from '@/components/sections/plugins/tags';

const SECTION_INFO = 'Global app extensions add right-rail panel tabs and commands to PiChamber on this server. Drop a folder into the server\'s extensions folder (extensions/ under its data directory) or install a server folder path. A folder extension runs as code with the server user\'s access once it is enabled.';
const INSTALL_INFO = 'The folder must contain a pichamber-app.json manifest and its server entry. It is referenced in place, never copied or changed.';

const sourceLabel = (view: AppExtensionView): string => (
  view.builtin ? 'Built in' : view.installed ? 'Installed' : 'In extensions folder'
);

const HEALTH_LABEL: Record<string, string> = {
  ready: 'Ready',
  starting: 'Starting',
  restarting: 'Restarting',
  stopping: 'Stopping',
  stopped: 'Stopped',
  disabled: 'Off',
  failed: 'Failed',
};

const healthLabel = (state: string): string => HEALTH_LABEL[state] ?? state;

const capabilitiesText = (capabilities: readonly string[]): string => (
  capabilities.length > 0 ? capabilities.join(', ') : 'None'
);

/** One row's body: version, source, capabilities, health, error, and contributed surface actions. */
function ExtensionDetail({
  view,
  surfaces,
  canOpenPanel,
  onOpenSurface,
}: {
  view: AppExtensionView;
  surfaces: AppExtensionSurface[];
  canOpenPanel: boolean;
  onOpenSurface: (surface: AppExtensionSurface) => void;
}) {
  const openable = canOpenPanel ? surfaces : [];
  const pidText = view.health.pid !== null ? ` · PID ${view.health.pid}` : '';
  const requestText = view.health.activeRequests > 0 ? ` · ${view.health.activeRequests} active` : '';
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className={cn(SETTINGS_LIST_DETAIL_CLASS, 'text-pretty')}>
        {`v${view.version} · ${sourceLabel(view)} · Capabilities: ${capabilitiesText(view.capabilities)}`}
      </p>
      {!view.installed ? (
        <p className={cn(SETTINGS_LIST_DETAIL_CLASS, 'text-pretty')}>
          {'Found in the server\'s extensions folder. Turn it on to register and run it.'}
        </p>
      ) : null}
      <p className={cn(SETTINGS_LIST_DETAIL_CLASS, 'text-pretty')}>
        {`Health: ${healthLabel(view.health.state)}${pidText}${requestText}`}
      </p>
      {view.error ? (
        <p className="text-pretty typography-meta text-[var(--status-error)]">
          {`${view.error.code}${view.error.message ? `: ${view.error.message}` : ''}`}
        </p>
      ) : null}
      {openable.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {openable.map((surface) => (
            <Button
              key={surface.id}
              type="button"
              variant="outline"
              size="xs"
              onClick={() => onOpenSurface(surface)}
            >
              {`Open ${surface.title}`}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ExtensionRow({
  view,
  surfaces,
  canOpenPanel,
  onOpenSurface,
}: {
  view: AppExtensionView;
  surfaces: AppExtensionSurface[];
  canOpenPanel: boolean;
  onOpenSurface: (surface: AppExtensionSurface) => void;
}) {
  const setEnabled = useAppExtensionsStore((state) => state.setEnabled);
  const pending = useAppExtensionsStore((state) => state.pending);
  const busy = isAppExtensionWritePending(pending, view.id);
  const contributed = surfaces.filter((surface) => surface.extensionId === view.id);

  const toggle = (next: boolean) => {
    reportSettingsSaveState('saving');
    void setEnabled(view.id, next).then((result) => reportAppExtensionWrite(result, view.name));
  };

  return (
    <SettingsListRow
      settingsItem={`plugins.app-extensions.${view.id}`}
      className="items-start py-3"
      title={view.name}
      titleAccessory={(
        <>
          <Tag title={view.builtin ? 'Built in to PiChamber' : view.installed ? 'Installed from a folder on the server' : "Found in the server's extensions folder"}>
            {sourceLabel(view)}
          </Tag>
          {contributed.length > 0 ? (
            <Tag title="Live right-rail panels this app extension contributes">
              {contributed.length === 1 ? '1 panel' : `${contributed.length} panels`}
            </Tag>
          ) : null}
        </>
      )}
      detail={<ExtensionDetail view={view} surfaces={contributed} canOpenPanel={canOpenPanel} onOpenSurface={onOpenSurface} />}
      trailing={(
        <>
          <Switch
            checked={view.enabled}
            disabled={busy}
            ariaLabel={`${view.name} enabled`}
            onChange={toggle}
          />
        </>
      )}
    />
  );
}

/**
 * Settings → Extensions & Plugins → App extensions: installed/built-in global
 * app extensions with enable/remove controls, install from a server folder,
 * health and capability facts, and links into contributed screens/settings.
 */
export const AppExtensionsSection: React.FC = () => {
  const { extensions, status, error, reload } = useAppExtensionsManagement();
  const surfaces = useAppExtensionsStore((state) => state.surfaces);
  const mobileActions = useMobileAppActions();
  const directory = useEffectiveDirectory() ?? null;
  const canOpenPanel = Boolean(mobileActions?.openAppPanel) || Boolean(directory);

  const openSurface = (surface: AppExtensionSurface) => {
    const ref = { extensionId: surface.extensionId, id: surface.id };
    if (mobileActions?.openAppPanel) {
      mobileActions.openAppPanel(surface.extensionId, surface.id);
      return;
    }
    if (directory) {
      useUIStore.getState().setSettingsDialogOpen(false);
      useUIStore.getState().openContextRailPanel(
        directory,
        appRailId(surface.extensionId, surface.id),
        surface.title,
        { toggle: false },
      );
      return;
    }
    useAppExtensionUiStore.getState().openPanel(ref);
  };

  let listBody: React.ReactNode;
  if (!extensions && status === 'error') {
    listBody = (
      <SettingsCallout
        title="Could not load app extensions"
        action={(
          <Button variant="outline" size="sm" onClick={() => void reload()}>
            {'Try again'}
          </Button>
        )}
      >
        {error ?? 'The server did not answer.'}
      </SettingsCallout>
    );
  } else if (!extensions) {
    listBody = <p role="status" className={SETTINGS_HELPER_CLASS}>{'Loading app extensions…'}</p>;
  } else if (extensions.length === 0) {
    listBody = (
      <p className={SETTINGS_HELPER_CLASS}>
        {'No app extensions yet. Put a folder with a pichamber-app.json manifest in the server\'s extensions folder.'}
      </p>
    );
  } else {
    listBody = (
      <>
        {status === 'error' ? (
          <SettingsCallout title="Could not refresh app extensions">
            {'Showing the last known list. It may be out of date.'}
          </SettingsCallout>
        ) : null}
        <SettingsList aria-label="App extensions">
          {extensions.map((view) => (
            <ExtensionRow
              key={view.id}
              view={view}
              surfaces={surfaces}
              canOpenPanel={canOpenPanel}
              onOpenSurface={openSurface}
            />
          ))}
        </SettingsList>
      </>
    );
  }

  return (
    <SettingsSection
      title="App extensions"
      info={SECTION_INFO}
      settingsItem="plugins.app-extensions"
      contentClassName="space-y-4"
    >
      {listBody}
    </SettingsSection>
  );
};
