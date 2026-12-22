import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { parseRailPanelId, resolvePanelIcon } from '@/lib/surfaces/panels';
import { getNativePluginPanel } from '@/plugins/registry';
import { ExtensionPanelOpenerProvider } from './ExtensionPanelOpener';
import { ExtensionPanelSurface } from './ExtensionPanelSurface';
import { useExtensionPanel } from './panelState';
import { useAppExtensionSurface } from '@/plugins/app/hooks';
import { useAppExtensionsStore } from '@/plugins/app/store';
import { AppExtensionSurfaceBody } from './app/AppExtensionSurfaceBody';
import { AppExtensionSurfaceFallback } from './app/AppExtensionSurfaceFallback';

const AppRailPanelTab: React.FC<{ extensionId: string; panelId: string; onClose: () => void }> = ({
    extensionId,
    panelId,
    onClose,
}) => {
    const surface = useAppExtensionSurface({ extensionId, id: panelId });
    const authoritative = useAppExtensionsStore((state) => state.surfacesAuthoritative);
    const status = useAppExtensionsStore((state) => state.surfacesStatus);
    const error = useAppExtensionsStore((state) => state.surfacesError);
    const retry = useAppExtensionsStore((state) => state.refreshSurfaces);
    if (surface) {
        return (
            <div className="flex h-full min-h-0 flex-col" data-testid="app-extension-panel" data-app-panel={surface.id}>
                <AppExtensionSurfaceBody surface={surface} layout="fill" />
            </div>
        );
    }
    if (!authoritative && (status === 'idle' || status === 'connecting' || status === 'reconnecting')) {
        return <AppExtensionSurfaceFallback mode="loading" />;
    }
    if (!authoritative && status === 'error') {
        return (
            <AppExtensionSurfaceFallback
                mode="error"
                message={error ?? undefined}
                onRetry={() => void retry()}
                onClose={onClose}
            />
        );
    }
    return <AppExtensionSurfaceFallback mode="unavailable" onClose={onClose} />;
};

/**
 * An `extension-panel` tab's content: a native plugin's panel (Agents), a live
 * extension panel, or a global app extension `panel`/`rail` surface. The rail
 * id is the tab's `targetPath`.
 */
export const RailPanelTab: React.FC<{
    railId: string | null;
    sessionId: string | null | undefined;
    directory: string;
    onClose: () => void;
}> = ({ railId, sessionId, directory, onClose }) => {
    const ref = parseRailPanelId(railId);
    if (ref?.kind === 'native') {
        const Component = getNativePluginPanel(railId)?.component;
        if (!Component) return null;
        return (
            <React.Suspense fallback={null}>
                <Component sessionId={sessionId} />
            </React.Suspense>
        );
    }
    if (ref?.kind === 'app') {
        return <AppRailPanelTab extensionId={ref.extensionId} panelId={ref.panelId} onClose={onClose} />;
    }
    if (ref?.kind !== 'extension') return null;
    return (
        <ExtensionPanelOpenerProvider sessionId={sessionId} directory={directory}>
            <ExtensionPanelSurface sessionId={sessionId} panelId={ref.panelId} onClose={onClose} />
        </ExtensionPanelOpenerProvider>
    );
};

/** A panel tab's icon: the native panel's, or the extension's while its panel is live. */
export const RailPanelTabIcon: React.FC<{ railId: string | null; sessionId: string | null | undefined }> = ({ railId, sessionId }) => {
    const ref = parseRailPanelId(railId);
    const panel = useExtensionPanel(sessionId, ref?.kind === 'extension' ? ref.panelId : null);
    const appSurface = useAppExtensionSurface(ref?.kind === 'app' ? { extensionId: ref.extensionId, id: ref.panelId } : null);
    const icon = ref?.kind === 'native'
        ? getNativePluginPanel(railId)?.icon ?? 'puzzle'
        : ref?.kind === 'app' ? resolvePanelIcon(appSurface?.icon) : resolvePanelIcon(panel?.icon);
    return <Icon name={icon} className="h-3.5 w-3.5" />;
};

/**
 * A panel tab's title: the live panel's, else the label the tab was opened
 * with, then the panel's badge (its short status) when it has one.
 */
export const RailPanelTabTitle: React.FC<{ railId: string | null; sessionId: string | null | undefined; fallback: string }> = ({ railId, sessionId, fallback }) => {
    const ref = parseRailPanelId(railId);
    const panel = useExtensionPanel(sessionId, ref?.kind === 'extension' ? ref.panelId : null);
    const appSurface = useAppExtensionSurface(ref?.kind === 'app' ? { extensionId: ref.extensionId, id: ref.panelId } : null);
    const title = ref?.kind === 'native'
        ? getNativePluginPanel(railId)?.title
        : ref?.kind === 'app' ? appSurface?.title : panel?.title;
    return (
        <>
            {title || fallback}
            {panel?.badge ? <span className="ml-2 font-normal typography-micro text-muted-foreground">{panel.badge}</span> : null}
        </>
    );
};
