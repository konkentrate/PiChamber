import React from 'react';
import { Button } from '@/components/ui/button';
import { ExtensionBlocks } from '@/components/extensions/ExtensionBlocks';
import { parseExtensionBlocks, type ExtensionBlock } from '@/lib/pi/extension-blocks';
import { AppFrame } from './AppFrame';
import { appsRequest, panelPath, type AppPanelRef } from './appState';

type View =
  | { kind: 'blocks'; blocks: unknown; buttons: Array<{ label: string; action: string; input: unknown }> }
  | { kind: 'html'; html: string; actions: string[]; data: unknown };

// This renderer is shared with Pi panels; session actions and panel references
// are not part of an app view. Only the separate app buttons can dispatch.
const withoutSessionActions = (blocks: ExtensionBlock[]): ExtensionBlock[] => blocks.flatMap((block): ExtensionBlock[] => {
  if (block.component === 'actions') return [];
  if (block.component === 'section') return [{ ...block, blocks: withoutSessionActions(block.blocks) }];
  if (block.component === 'items') return [{ ...block, items: block.items.map(({ detail, ...item }) => ({
    ...item, detail: detail ? withoutSessionActions(detail) : undefined,
  })) }];
  return [block];
});

export function AppPanel({ panel }: { panel: AppPanelRef }) {
  const path = panelPath(panel);
  const [view, setView] = React.useState<View | null>(null);
  const [loadError, setLoadError] = React.useState(false);
  const [failedAction, setFailedAction] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [detail, setDetail] = React.useState<ExtensionBlock[] | null>(null);
  const [revision, refresh] = React.useReducer((value: number) => value + 1, 0);
  const lifecycle = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);
  React.useEffect(() => {
    const controller = new AbortController();
    setLoadError(false);
    void appsRequest(path, undefined, undefined, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      const next = value as View;
      if (next?.kind !== 'blocks' && next?.kind !== 'html') throw new Error('Unsupported app view');
      setView(next);
    }).catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [path, revision]);

  const invoke = async (action: string, input: unknown) => {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted) throw new Error('The app view closed');
    return appsRequest(`${path}/actions/${encodeURIComponent(action)}`, 'POST', { input }, signal);
  };
  const runButton = async (action: string, input: unknown) => {
    const signal = lifecycle.current?.signal;
    if (!signal) return;
    setBusy(true);
    setFailedAction(false);
    try {
      await invoke(action, input);
      if (!signal.aborted) { setDetail(null); refresh(); }
    } catch {
      if (!signal.aborted) setFailedAction(true);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };
  const blocks = React.useMemo(() => view?.kind === 'blocks' ? withoutSessionActions(parseExtensionBlocks(view.blocks)) : [], [view]);

  if (loadError) return (
    <div className="space-y-2 p-3 typography-meta" role="status">
      <p>The app panel couldn’t load.</p><Button variant="outline" size="sm" onClick={refresh}>Try again</Button>
    </div>
  );
  if (!view) return <p className="p-3 typography-meta text-muted-foreground" role="status">Loading app…</p>;
  if (view.kind === 'html') return <AppFrame title={panel.title} html={view.html} data={view.data} actions={view.actions} invoke={invoke} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {detail ? <Button variant="ghost" size="sm" className="self-start" onClick={() => setDetail(null)}>Back to panel</Button> : null}
      <ExtensionBlocks blocks={detail ?? blocks} messageId={`app:${panel.appId}/${panel.id}:${revision}`}
        onOpenItem={detail ? undefined : (item) => { if (item.detail?.length) setDetail(item.detail); }} />
      {!detail && view.buttons.length > 0 ? <div className="flex flex-wrap gap-2">
        {view.buttons.map((button, index) => <Button key={`${button.action}:${index}`} variant="outline" size="sm"
          disabled={busy} onClick={() => { void runButton(button.action, button.input); }}>{button.label}</Button>)}
      </div> : null}
      {failedAction ? <p className="typography-meta text-destructive" role="alert">The app action failed.</p> : null}
    </div>
  );
}
