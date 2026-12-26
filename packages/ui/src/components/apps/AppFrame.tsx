import React from 'react';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import { buildVisualDocument, canOpenLink, pageUserActive, readVisualTheme, VISUAL_MESSAGE_KEY } from '@/plugins/visuals/document';
import { PageFrame } from '@/plugins/visuals/VisualFrame';

const post = (target: Window | null, message: Record<string, unknown>) => {
  target?.postMessage({ ...message, [VISUAL_MESSAGE_KEY]: true }, '*');
};

export function AppFrame({ title, html, data, actions, invoke }: {
  title: string;
  html: string;
  data: unknown;
  actions: string[];
  invoke: (action: string, input: unknown) => Promise<unknown>;
}) {
  const { currentTheme } = useThemeSystem();
  const { id, variant } = currentTheme.metadata;
  const latestData = React.useRef(data);
  latestData.current = data;
  const frame = React.useRef<HTMLIFrameElement | null>(null);
  const busy = React.useRef(false);
  const lastAction = React.useRef(0);
  const srcDoc = React.useMemo(() => {
    void id;
    return buildVisualDocument({ html, allowNetwork: false, theme: readVisualTheme(document.documentElement, variant), app: { data: latestData.current } });
  }, [html, id, variant]);

  React.useEffect(() => {
    post(frame.current?.contentWindow ?? null, { type: 'app-data', data });
  }, [data]);

  const message = (payload: Record<string, unknown>, sender: HTMLIFrameElement) => {
    if (payload.type === 'app-ready') {
      frame.current = sender;
      post(sender.contentWindow, { type: 'app-data', data: latestData.current });
      return;
    }
    if (payload.type !== 'app-action' || !Number.isSafeInteger(payload.id) || frame.current !== sender) return;
    const requestId = payload.id;
    const target = sender.contentWindow;
    const now = Date.now();
    const reply = (ok: boolean, data?: unknown) => {
      if (sender.isConnected && frame.current === sender) post(target, { type: 'app-result', id: requestId, ok, data });
    };
    const reject = () => reply(false);
    if (typeof payload.action !== 'string' || !actions.includes(payload.action) || busy.current
      || !canOpenLink({ frameFocused: sender.ownerDocument.activeElement === sender,
        userActive: pageUserActive(payload) ?? false, now, lastOpenAt: lastAction.current, intervalMs: 250 })) {
      reject();
      return;
    }
    lastAction.current = now;
    busy.current = true;
    void invoke(payload.action, payload.input).then((result) => {
      reply(true, result);
    }, reject).finally(() => { busy.current = false; });
  };

  return <PageFrame key={srcDoc} title={title} srcDoc={srcDoc} className="min-h-0 flex-1" allowLinks={false} onPageMessage={message} />;
}
