import * as React from 'react';

import { appPanelRailId, useEnabledAppPanels } from '@/components/apps/appState';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';
import { parseRailPanelId, resolvePanelIcon } from '@/lib/surfaces/panels';
import { getNativePluginPanel } from '@/plugins/registry';
import { ExtensionPanelOpenerProvider } from './ExtensionPanelOpener';
import { ExtensionPanelSurface } from './ExtensionPanelSurface';
import { useExtensionPanel } from './panelState';

const AppPanelContent = lazyWithChunkRecovery(() => import('@/components/apps/AppPanel').then((module) => ({ default: module.AppPanel })));

/**
 * An `extension-panel` tab's content: a native plugin's panel (Agents), or a
 * live extension panel. The rail id is the tab's `targetPath`.
 */
export const RailPanelTab: React.FC<{
    railId: string | null;
    sessionId: string | null | undefined;
    directory: string;
    onClose: () => void;
}> = ({ railId, sessionId, directory, onClose }) => {
    const ref = parseRailPanelId(railId);
    const app = useEnabledAppPanels().find((panel) => appPanelRailId(panel) === railId);
    if (ref?.kind === 'app') {
        return app ? (
            <React.Suspense fallback={<p className="p-3 typography-meta text-muted-foreground" role="status">Loading app…</p>}>
                <AppPanelContent panel={app} />
            </React.Suspense>
        ) : (
            <div className="space-y-2 p-3 typography-meta" role="status">
                <p>This app panel is no longer available.</p>
                <Button variant="outline" size="sm" onClick={onClose}>Close panel</Button>
            </div>
        );
    }
    if (ref?.kind === 'native') {
        const Component = getNativePluginPanel(railId)?.component;
        if (!Component) return null;
        return (
            <React.Suspense fallback={null}>
                <Component sessionId={sessionId} />
            </React.Suspense>
        );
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
    const app = useEnabledAppPanels().find((entry) => appPanelRailId(entry) === railId);
    const panel = useExtensionPanel(sessionId, ref?.kind === 'extension' ? ref.panelId : null);
    const icon = ref?.kind === 'native'
        ? getNativePluginPanel(railId)?.icon ?? 'puzzle'
        : ref?.kind === 'app'
            ? resolvePanelIcon(app?.icon)
            : resolvePanelIcon(panel?.icon);
    return <Icon name={icon} className="h-3.5 w-3.5" />;
};

/**
 * A panel tab's title: the live panel's, else the label the tab was opened
 * with, then the panel's badge (its short status) when it has one.
 */
export const RailPanelTabTitle: React.FC<{ railId: string | null; sessionId: string | null | undefined; fallback: string }> = ({ railId, sessionId, fallback }) => {
    const ref = parseRailPanelId(railId);
    const app = useEnabledAppPanels().find((entry) => appPanelRailId(entry) === railId);
    const panel = useExtensionPanel(sessionId, ref?.kind === 'extension' ? ref.panelId : null);
    const title = ref?.kind === 'native'
        ? getNativePluginPanel(railId)?.title
        : ref?.kind === 'app' ? app?.title : panel?.title;
    return (
        <>
            {title || fallback}
            {panel?.badge ? <span className="ml-2 font-normal typography-micro text-muted-foreground">{panel.badge}</span> : null}
        </>
    );
};
