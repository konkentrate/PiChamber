import * as React from 'react';

import { useThemeSystem } from '@/contexts/useThemeSystem';
import { parseExtensionCommandName } from '@/lib/pi/extension-command';
import { EXTENSION_ITEM_ID_PATTERN, EXTENSION_PANEL_ID_PATTERN } from '@/lib/pi/extension-ui';
import { cn } from '@/lib/utils';
import { buildVisualDocument, canOpenLink, pageUserActive, readVisualTheme, VISUAL_MESSAGE_KEY } from '@/plugins/visuals/document';
import { pageHeightKey, rememberPageHeight, rememberedPageHeight } from '@/plugins/visuals/frameHeights';
import { useNearViewport } from '@/plugins/visuals/frameHooks';
import { PageFrame } from '@/plugins/visuals/VisualFrame';
import { useAppExtensionsStore } from '@/plugins/app/store';

const ACTION_INTERVAL_MS = 250;
const MIN_HEIGHT = 40;
const MAX_INLINE_HEIGHT = 20_000;
const PLACEHOLDER_HEIGHT = 120;

interface AppExtensionFrameProps {
  title: string;
  extensionId: string;
  html: string;
  data: unknown;
  item?: string | null;
  layout: 'inline' | 'fill';
  onOpenPanel?: (panel: string, item?: string) => void;
  className?: string;
}

type Seed = { data: unknown; item: string | null };

const usePage = (html: string, seed: Seed): { srcDoc: string; seeded: Seed } => {
  const { currentTheme } = useThemeSystem();
  const variant = currentTheme.metadata.variant;
  const themeId = currentTheme.metadata.id;
  const seedRef = React.useRef(seed);
  seedRef.current = seed;
  return React.useMemo(() => {
    void themeId;
    const seeded = seedRef.current;
    const theme = readVisualTheme(document.documentElement, variant);
    return {
      srcDoc: buildVisualDocument({ html, theme, allowNetwork: false, extension: { data: seeded.data, item: seeded.item } }),
      seeded,
    };
    // The page document is rebuilt only for new HTML or a theme change.
  }, [html, themeId, variant]);
};

const post = (frame: HTMLIFrameElement | null, message: Record<string, unknown>) => {
  try {
    frame?.contentWindow?.postMessage({ ...message, [VISUAL_MESSAGE_KEY]: true }, '*');
  } catch {
    // A frame that went away has nothing to tell.
  }
};

/**
 * A global app extension panel's own page (`html` body) in the same sandboxed frame
 * Visuals and session extension pages use: no access to PiChamber, storage,
 * cookies, or the network. It exposes `window.pichamber` with live `data` /
 * `onData` and `run(command, args)`, which posts one command to the global
 * command route for this surface's extension.
 */
export const AppExtensionFrame: React.FC<AppExtensionFrameProps> = ({
  title,
  extensionId,
  html,
  data,
  item = null,
  layout,
  onOpenPanel,
  className,
}) => {
  const { srcDoc, seeded } = usePage(html, { data, item });
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const near = useNearViewport(hostRef);
  const mounted = layout === 'fill' || near;
  const [height, setHeight] = React.useState<number | null>(null);
  const heightKey = React.useMemo(() => pageHeightKey(html), [html]);
  const handleHeight = React.useCallback((next: number) => {
    const fitted = Math.min(MAX_INLINE_HEIGHT, Math.max(MIN_HEIGHT, next));
    rememberPageHeight(heightKey, fitted);
    setHeight(fitted);
  }, [heightKey]);

  const frameRef = React.useRef<HTMLIFrameElement | null>(null);
  const sentRef = React.useRef<Seed | null>(null);
  const latestRef = React.useRef<Seed>({ data, item });
  latestRef.current = { data, item };
  const lastActionAtRef = React.useRef(0);
  const openRef = React.useRef(onOpenPanel);
  openRef.current = onOpenPanel;

  React.useEffect(() => {
    sentRef.current = null;
  }, [srcDoc]);

  const sync = React.useCallback(() => {
    const sent = sentRef.current;
    if (!sent) return;
    const latest = latestRef.current;
    if (latest.data !== sent.data) post(frameRef.current, { type: 'data', data: latest.data });
    if (latest.item !== sent.item) post(frameRef.current, { type: 'item', item: latest.item });
    sentRef.current = latest;
  }, []);

  React.useEffect(() => {
    sync();
  }, [data, item, sync]);

  const handleMessage = React.useCallback((message: Record<string, unknown>, frame: HTMLIFrameElement) => {
    if (message.type === 'ready') {
      frameRef.current = frame;
      sentRef.current = seeded;
      sync();
      return;
    }
    if (message.type !== 'run' && message.type !== 'open-panel') return;
    const now = Date.now();
    const allowed = canOpenLink({
      frameFocused: frame.ownerDocument.activeElement === frame,
      userActive: pageUserActive(message) ?? false,
      now,
      lastOpenAt: lastActionAtRef.current,
      intervalMs: ACTION_INTERVAL_MS,
    });
    if (message.type === 'open-panel') {
      const panel = typeof message.panel === 'string' && EXTENSION_PANEL_ID_PATTERN.test(message.panel) ? message.panel : null;
      const target = typeof message.item === 'string' && EXTENSION_ITEM_ID_PATTERN.test(message.item) ? message.item : undefined;
      if (!allowed || !panel || !openRef.current) return;
      lastActionAtRef.current = now;
      openRef.current(panel, target);
      return;
    }
    const id = message.id;
    const reply = (ok: boolean, result?: unknown, error?: string) => post(frame, {
      type: 'result',
      id,
      ok,
      ...(ok ? { result } : {}),
      ...(error ? { error } : {}),
    });
    const command = parseExtensionCommandName(message.command);
    const refusal = !allowed
      ? 'A command runs only right after a click in the page'
      : !command ? 'Not a command name' : null;
    if (refusal || !command) {
      reply(false, undefined, refusal ?? undefined);
      return;
    }
    lastActionAtRef.current = now;
    const args = typeof message.args === 'string' ? message.args : undefined;
    useAppExtensionsStore.getState().runCommand(extensionId, command, args).then(
      (result) => reply(true, result.result),
      () => reply(false, undefined, 'The command did not run'),
    );
  }, [extensionId, seeded, sync]);

  if (layout === 'fill') {
    return (
      <div ref={hostRef} className={cn('flex min-h-0 flex-1 flex-col', className)} data-app-extension-frame="fill">
        <PageFrame title={title} srcDoc={srcDoc} className="min-h-0 flex-1" onPageMessage={handleMessage} />
      </div>
    );
  }
  const shown = height ?? rememberedPageHeight(heightKey) ?? PLACEHOLDER_HEIGHT;
  return (
    <div ref={hostRef} className={cn('w-full', className)} style={{ height: shown }} data-app-extension-frame="inline">
      {mounted ? (
        <PageFrame
          title={title}
          srcDoc={srcDoc}
          style={{ height: shown }}
          onHeight={handleHeight}
          onPageMessage={handleMessage}
        />
      ) : null}
    </div>
  );
};
