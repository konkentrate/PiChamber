import { describe, expect, test } from 'bun:test';

import { buildVisualDocument, type VisualTheme } from '@/plugins/visuals/document';

const theme: VisualTheme = {
  colorScheme: 'dark',
  bg: '#111',
  surface: '#222',
  fg: '#eee',
  muted: '#999',
  border: '#333',
  accent: 'oklch(0.7 0.1 250)',
  font: '"Inter", sans-serif',
  mono: 'ui-monospace',
  series: ['#1', '#2', '#3', '#4', '#5'],
  good: 'green',
  warn: 'orange',
  bad: 'red',
};

const innerOf = (doc: string): string => {
  const match = /<iframe id="p" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="([^"]*)"><\/iframe>/.exec(doc);
  if (!match) throw new Error('no inner frame');
  return (match[1] ?? '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
};

const runBridge = (doc: string) => {
  const scripts = [...innerOf(doc).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const bridge = scripts.find((script) => script.includes('window.pichamber'));
  if (!bridge) throw new Error('no bridge');
  const sent: Record<string, unknown>[] = [];
  const parent = { postMessage: (message: Record<string, unknown>) => sent.push(message) };
  let onMessage: ((event: { source: unknown; data: unknown }) => void) | null = null;
  const window: { pichamber?: {
    data: unknown;
    onData: (cb: (data: unknown) => void) => () => void;
    run: (command: string, args?: string) => Promise<unknown>;
  } } = {};
  new Function('window', 'parent', 'addEventListener', bridge)(
    window,
    parent,
    (type: string, listener: typeof onMessage) => { if (type === 'message') onMessage = listener; },
  );
  const deliver = (data: Record<string, unknown>, source: unknown = parent) => onMessage?.({ source, data: { ...data, __pichamberVisual: true } });
  return { api: window.pichamber!, sent, deliver };
};

describe('global app extension HTML bridge', () => {
  test('seeds data, handles onData updates, and resolves run with the command result', async () => {
    const doc = buildVisualDocument({
      html: '<p>Global</p>',
      theme,
      allowNetwork: false,
      extension: { data: { count: 1 }, item: null },
    });
    const { api, sent, deliver } = runBridge(doc);
    expect(api.data).toEqual({ count: 1 });
    const seen: unknown[] = [];
    const stop = api.onData((data) => seen.push(data));
    deliver({ type: 'data', data: { count: 2 } });
    stop();
    deliver({ type: 'data', data: { count: 3 } });
    expect(seen).toEqual([{ count: 1 }, { count: 2 }]);

    const ran = api.run('refresh', 'now');
    expect(sent.at(-1)).toMatchObject({ type: 'run', command: 'refresh', args: 'now', __pichamberVisual: true });
    const message = sent.at(-1)!;
    deliver({ type: 'result', id: message.id, ok: true, result: { refreshed: true } });
    expect(await ran).toEqual({ refreshed: true });

    const failed = api.run('refresh');
    const failedMessage = sent.at(-1)!;
    deliver({ type: 'result', id: failedMessage.id, ok: false, error: 'The command did not run' });
    const error = await failed.then(() => null, (reason: unknown) => reason);
    expect(error instanceof Error ? error.message : null).toBe('The command did not run');
  });
});
