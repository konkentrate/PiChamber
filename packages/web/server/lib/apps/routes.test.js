import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerAppRoutes } from './routes.js';

let root, directory, dataDir, server, base;
const call = (suffix = '', method = 'GET', body) => fetch(`${base}/api/apps${suffix}`, {
  method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
});
const panel = '/demo/panels/blocks';
const enable = (enabled = true) => call('/demo/enabled', 'PUT', { enabled });

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pichamber-apps-'));
  directory = path.join(root, 'packages');
  dataDir = path.join(root, 'data');
  await cp(fileURLToPath(new URL('./fixtures/app-directory', import.meta.url)), directory, { recursive: true });
  const app = express();
  const requireAuth = (req, res, next) => req.get('x-test-deny') ? res.status(401).end() : next();
  registerAppRoutes(app, { express, requireAuth, dataDir, directory });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(root, { force: true, recursive: true });
});

describe('standalone app routes', () => {
  it('uses the normal API gate for the catalog and mutations', async () => {
    const headers = { 'x-test-deny': '1', 'Content-Type': 'application/json' };
    expect((await fetch(`${base}/api/apps`, { headers })).status).toBe(401);
    expect((await fetch(`${base}/api/apps/demo/enabled`, { headers, method: 'PUT', body: '{"enabled":true}' })).status).toBe(401);
    expect((await (await call()).json()).apps[0].enabled).toBe(false);
    expect((await fetch(`${base}/api/apps/demo/enabled`, { method: 'PUT', body: 'enabled=true' })).status).toBe(415);
  });

  it('bounds the catalog before an oversized configured directory can return partial results', async () => {
    await Promise.all(Array.from({ length: 40 }, (_, index) => mkdir(path.join(directory, `extra-${index}`))));
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'The apps directory contains too many apps.' });
  });

  it('returns JSON errors for malformed and oversized app requests', async () => {
    const malformed = await fetch(`${base}/api/apps/demo/enabled`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{',
    });
    expect(malformed.status).toBe(400);
    expect(malformed.headers.get('content-type')).toContain('application/json');
    expect(await malformed.json()).toMatchObject({ error: 'The app request is not valid JSON.' });

    const oversized = await fetch(`${base}/api/apps/demo/enabled`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, padding: 'x'.repeat(300 * 1024) }),
    });
    expect(oversized.status).toBe(413);
    expect(oversized.headers.get('content-type')).toContain('application/json');
    expect(await oversized.json()).toMatchObject({ error: 'The app request exceeds the 256 KiB limit.' });
    expect((await call()).status).toBe(200);
  });
  it('lists the manifest by default, gates disabled panels, and renders both when enabled', async () => {
    const { apps } = await (await call()).json();
    expect(apps[0]).toMatchObject({ id: 'demo', enabled: false, panels: [{ id: 'blocks' }, { id: 'page' }] });
    expect((await call(panel)).status).toBe(404);
    expect((await call(`${panel}/actions/increment`, 'POST', { input: 1 })).status).toBe(404);
    expect((await enable()).status).toBe(200);
    expect(await (await call(panel)).json()).toMatchObject({ kind: 'blocks', buttons: [{ action: 'increment' }] });
    expect(await (await call('/demo/panels/page')).json()).toMatchObject({ kind: 'html', data: { count: 0 }, actions: ['increment'] });
    expect((await enable(false)).status).toBe(200);
    expect((await call('/demo/panels/page')).status).toBe(404);
  });

  it('dispatches only owned named actions and validates input', async () => {
    await enable();
    expect((await call(`${panel}/actions/constructor`, 'POST', { input: 1 })).status).toBe(404);
    expect((await call(`${panel}/actions/increment`, 'POST', { input: { count: 9 } })).status).toBe(400);
    expect((await call('/demo/panels/missing/actions/increment', 'POST', { input: 1 })).status).toBe(404);
    expect(await (await call('/demo/panels/page/actions/increment', 'POST', { input: 2 })).json()).toEqual({ count: 2 });
    expect(await (await call(panel)).json()).toMatchObject({ blocks: [{ props: { body: '**Count: 2**' } }] });
  });

  it('does not execute modules during discovery and rejects a symlinked entry point', async () => {
    const entry = path.join(directory, 'demo', 'app.mjs');
    const outside = path.join(root, 'outside.mjs');
    await rm(entry);
    await writeFile(outside, 'throw new Error("must not run");');
    await symlink(outside, entry);
    expect((await call()).status).toBe(200);
    expect((await enable()).status).toBe(200);
    expect(await (await call(panel)).json()).toEqual({ error: 'The app request could not be completed.' });
  });

  it('isolates malformed manifests and does not overwrite corrupt enablement', async () => {
    const broken = path.join(directory, 'broken');
    await mkdir(broken);
    await writeFile(path.join(broken, 'app.json'), '{');
    const catalog = await (await call()).json();
    expect(catalog.unavailable).toEqual(['broken']);
    expect(catalog.apps.map((app) => app.id)).toEqual(['demo']);
    await enable();
    await writeFile(path.join(dataDir, 'apps', 'enabled.json'), '{}');
    expect((await call()).status).toBe(503);
    expect((await enable(false)).status).toBe(503);
    expect((await call(panel)).status).toBe(503);
  });
});
