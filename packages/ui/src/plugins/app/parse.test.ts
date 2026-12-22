import { describe, expect, test } from 'bun:test';

import {
  normalizeAppCommandResult,
  normalizeAppExtensionView,
  normalizeAppExtensionViews,
  normalizeAppSurface,
  normalizeAppSurfaces,
  parseAppExtensionStreamFrame,
  parseAppSurfaceEvent,
} from './parse';

const surface = {
  extensionId: 'demo',
  id: 'main',
  title: ' Main ',
  icon: 'puzzle',
  body: { blocks: [{ component: 'markdown', props: { text: 'hello' } }] },
};

const view = {
  id: 'demo',
  name: 'Demo App',
  version: '1.0.0',
  enabled: true,
  builtin: false,
  installed: true,
  capabilities: ['ui', 'commands'],
  health: { state: 'ready', pid: 42, activeRequests: 0 },
  surfaces: { count: 1 },
};

describe('app extension normalization', () => {
  test('normalizes a block and an html surface and drops invalid entries', () => {
    const blocks = normalizeAppSurface({
      ...surface,
      body: { blocks: [{ component: 'kv', props: { rows: [{ label: 'A', value: 'B' }] } }] },
    });
    expect(blocks).toMatchObject({ extensionId: 'demo', id: 'main', title: 'Main' });
    expect(blocks && 'kind' in blocks).toBe(false);
    const decorated = normalizeAppSurface({ ...surface, badge: '  busy  ', count: 3, attention: 'warning' });
    expect(decorated).toMatchObject({ badge: 'busy', count: 3, attention: 'warning' });
    expect(normalizeAppSurface({ ...surface, attention: 'nope' })?.attention).toBeUndefined();
    expect(blocks?.body).toMatchObject({ blocks: [{ component: 'kv' }] });

    const html = normalizeAppSurface({
      extensionId: 'demo',
      id: 'page',
      title: 'Page',
      body: { html: '<p>Hi</p>', data: { n: 1 } },
    });
    expect(html?.body).toEqual({ html: '<p>Hi</p>', data: { n: 1 } });

    expect(normalizeAppSurface({ ...surface, kind: 'sheet' })).toMatchObject({ id: 'main' });
    expect(normalizeAppSurface({ ...surface, body: {} })).toBeNull();
    expect(normalizeAppSurface({ ...surface, body: { html: '', blocks: [] } })).toBeNull();
    expect(normalizeAppSurface({ ...surface, id: 'Bad Id' })).toBeNull();
    expect(normalizeAppSurfaces([surface, { ...surface, id: 'second' }, { ...surface, id: 'Bad Id' }]))
      .toHaveLength(2);
    expect(normalizeAppSurfaces('nope')).toBeNull();
  });

  test('normalizes a view and rejects invalid capability/health shapes', () => {
    expect(normalizeAppExtensionView(view)).toMatchObject({
      id: 'demo',
      name: 'Demo App',
      enabled: true,
      builtin: false,
      capabilities: ['ui', 'commands'],
      health: { state: 'ready', pid: 42, activeRequests: 0 },
    });
    expect(normalizeAppExtensionView({ ...view, error: { code: 'APP_START_FAILED', message: 'nope' } })?.error)
      .toEqual({ code: 'APP_START_FAILED', message: 'nope' });
    expect(normalizeAppExtensionView({ ...view, capabilities: ['ui', 'ui'] })).toBeNull();
    expect(normalizeAppExtensionView({ ...view, health: null })).toBeNull();
    expect(normalizeAppExtensionView({ ...view, installed: undefined })).toBeNull();
    expect(normalizeAppExtensionViews([view, { ...view, id: 'other' }])).toHaveLength(2);
    expect(normalizeAppExtensionViews({})).toBeNull();
  });

  test('parses stream frames and events, rejecting mismatched surfaces and unknown frames', () => {
    expect(parseAppExtensionStreamFrame({ type: 'snapshot', surfaces: [surface] }))
      .toMatchObject({ type: 'snapshot' });
    expect(parseAppExtensionStreamFrame({ type: 'snapshot', surfaces: [{ ...surface, icon: 'artboard' }] }))
      .toMatchObject({ type: 'snapshot', surfaces: [{ icon: 'artboard' }] });
    expect(parseAppExtensionStreamFrame({ type: 'snapshot', surfaces: 'bad' })).toBeNull();
    expect(parseAppExtensionStreamFrame({})).toBeNull();
    expect(parseAppSurfaceEvent({ type: 'surface', action: 'remove', extensionId: 'demo', id: 'main' }))
      .toEqual({ type: 'surface', action: 'remove', extensionId: 'demo', id: 'main' });
    expect(parseAppSurfaceEvent({ type: 'surface', action: 'register', extensionId: 'demo', id: 'main', surface })?.surface)
      .toMatchObject({ id: 'main' });
    expect(parseAppSurfaceEvent({
      type: 'surface',
      action: 'register',
      extensionId: 'demo',
      id: 'other',
      surface,
    })).toBeNull();
    expect(parseAppSurfaceEvent({ type: 'surface', action: 'remove', extensionId: 'Bad', id: 'main' })).toBeNull();
  });

  test('normalizes command results', () => {
    expect(normalizeAppCommandResult({ command: 'echo', args: 'hi', result: { echo: 'hi' } }))
      .toEqual({ command: 'echo', args: 'hi', result: { echo: 'hi' } });
    const normalizedNull = normalizeAppCommandResult({ command: 'echo', args: 'hi', result: undefined });
    expect(normalizedNull).not.toBeNull();
    expect(normalizedNull?.result).toBeNull();
    expect(normalizeAppCommandResult({ command: 'echo' })).toBeNull();
    expect(normalizeAppCommandResult(null)).toBeNull();
  });
});
