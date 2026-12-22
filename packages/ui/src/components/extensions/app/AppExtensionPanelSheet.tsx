import * as React from 'react';

import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { useAppExtensionSurface } from '@/plugins/app/hooks';
import { useAppExtensionsStore } from '@/plugins/app/store';
import { useAppExtensionUiStore } from '@/plugins/app/uiStore';
import { AppExtensionSurfaceBody } from './AppExtensionSurfaceBody';
import { AppExtensionSurfaceFallback } from './AppExtensionSurfaceFallback';

/** Dedicated mobile sheet host for a global app extension rail panel. */
export const AppExtensionPanelSheet: React.FC = () => {
  const activePanel = useAppExtensionUiStore((state) => state.activePanel);
  const closePanel = useAppExtensionUiStore((state) => state.closePanel);
  const surface = useAppExtensionSurface(activePanel);
  const authoritative = useAppExtensionsStore((state) => state.surfacesAuthoritative);
  const status = useAppExtensionsStore((state) => state.surfacesStatus);
  const error = useAppExtensionsStore((state) => state.surfacesError);
  const retry = useAppExtensionsStore((state) => state.refreshSurfaces);

  let body: React.ReactNode = null;
  if (activePanel) {
    if (surface) {
      body = (
        <div className="min-h-60 px-1 py-1">
          <AppExtensionSurfaceBody surface={surface} layout="inline" />
        </div>
      );
    } else if (!authoritative && (status === 'idle' || status === 'connecting' || status === 'reconnecting')) {
      body = <AppExtensionSurfaceFallback mode="loading" />;
    } else if (!authoritative && status === 'error') {
      body = (
        <AppExtensionSurfaceFallback
          mode="error"
          message={error ?? undefined}
          onRetry={() => void retry()}
          onClose={closePanel}
        />
      );
    } else {
      body = <AppExtensionSurfaceFallback mode="unavailable" onClose={closePanel} />;
    }
  }

  return (
    <MobileOverlayPanel
      open={activePanel !== null}
      title={surface?.title ?? 'App panel'}
      onClose={closePanel}
    >
      {body}
    </MobileOverlayPanel>
  );
};
