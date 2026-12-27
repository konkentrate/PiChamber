import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createProviderUsageApp } from './app.mjs';

let tempDir;
afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

async function isolated(auth = {}, fetchImpl = vi.fn(), now = Date.parse('2025-03-31T12:00:00Z')) {
  tempDir = await mkdtemp(path.join(tmpdir(), 'provider-usage-'));
  const sessionsDir = path.join(tempDir, 'sessions');
  await mkdir(sessionsDir);
  const authPath = path.join(tempDir, 'auth.json');
  await writeFile(authPath, JSON.stringify(auth));
  return { app: createProviderUsageApp({ authPath, sessionsDir, fetchImpl, env: {}, now: typeof now === 'function' ? now : () => now }), authPath, sessionsDir, fetchImpl };
}
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const text = (view) => JSON.stringify(view);
const itemsIn = (blocks) => blocks.flatMap((block) => block.component === 'section'
  ? itemsIn(block.props.blocks)
  : block.component === 'items' ? block.props.items : []);
const rowsIn = (blocks) => blocks.flatMap((block) => block.component === 'section'
  ? rowsIn(block.props.blocks)
  : block.component === 'kv' ? block.props.rows : []);

describe('provider usage standalone app', () => {
  it('fetches sanitized OpenCode Go and Codex plan usage', async () => {
    const secret = 'synthetic-secret-never-return-this';
    const calls = [];
    const { app } = await isolated({
      'opencode-go': { key: secret },
      'openai-codex': { type: 'oauth', access: 'synthetic-access-token', accountId: 'synthetic-account' },
    }, vi.fn(async (url, options) => {
      calls.push({ url, options });
      return url.startsWith('https://opencode.ai') ? json({ usage: { rolling: { percent: 31 }, weekly: { percent: 52 }, monthly: { percent: 8 } } })
        : json({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: 27, limit_window_seconds: 18000, reset_at: 1743500000 }, secondary_window: { used_percent: 64, limit_window_seconds: 604800, reset_at: 1744000000 } }, credits: { has_credits: true, balance: 12 } });
    }));
    await app.panels.usage.actions.refresh.run({ refresh: true });
    const view = await app.panels.usage.read();
    const output = text(view);
    expect(output).toContain('OpenCode Go');
    expect(output).toContain('Rolling 5h');
    expect(output).toContain('"percent":31');
    expect(output).toContain('"provider":"gocode"');
    expect(output).toContain('ChatGPT');
    expect(output).toContain('Session 5h');
    expect(output).toContain('"percent":27');
    expect(output).toContain('"provider":"openai-codex"');
    expect(output).not.toContain(secret);
    expect(output).not.toContain('synthetic-access-token');
    expect(calls).toHaveLength(2);
    expect(calls.find((call) => call.url.includes('opencode.ai')).options.headers.Authorization).toBe(`Bearer ${secret}`);
    expect(calls.find((call) => call.url.includes('chatgpt.com')).options.headers['ChatGPT-Account-Id']).toBe('synthetic-account');
    expect(calls.every((call) => call.options.redirect === 'manual' && call.options.signal)).toBe(true);
    expect(view.buttons).toEqual([{ label: 'Refresh usage', action: 'refresh', input: { refresh: true } }]);
  });

  it('reads only injected local session files and totals tokens within 30 days', async () => {
    const { app, sessionsDir } = await isolated();
    const old = '2025-02-20T12:00:00Z';
    const recent = '2025-03-20T12:00:00Z';
    await writeFile(path.join(sessionsDir, 'session.jsonl'), [
      JSON.stringify({ type: 'message', timestamp: recent, message: { role: 'assistant', provider: 'openai-codex', usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1 } } }),
      JSON.stringify({ type: 'usage', timestamp: recent, provider: 'opencode-go', usage: { totalTokens: 40 } }),
      JSON.stringify({ type: 'message', timestamp: old, message: { role: 'assistant', provider: 'old-provider', usage: { totalTokens: 99 } } }),
      '{ broken json',
    ].join('\n'));
    const view = await app.panels.usage.read();
    const output = text(view);
    expect(output).toContain('ChatGPT');
    expect(output).toContain('18 tokens · 1 call');
    expect(output).toContain('OpenCode Go');
    expect(output).toContain('40 tokens · 1 call');
    expect(output).not.toContain('old-provider');
  });

  it('aggregates local totals, provider calls, and only the top eight provider/model totals', async () => {
    const { app, sessionsDir } = await isolated();
    const timestamp = '2025-03-20T12:00:00Z';
    const entries = Array.from({ length: 10 }, (_, index) => ({
      type: 'message', timestamp,
      message: { role: 'assistant', provider: 'provider', model: `model-${index}`, usage: { totalTokens: 100 - index } },
    }));
    await writeFile(path.join(sessionsDir, 'usage.jsonl'), entries.map((entry) => JSON.stringify(entry)).join('\n'));
    const blocks = (await app.panels.usage.read()).blocks;
    const items = itemsIn(blocks);
    expect(rowsIn(blocks).find((row) => row.label === 'Total tokens').value).toBe('955');
    expect(items.find((item) => item.title === 'provider').description).toBe('955 tokens · 10 calls');
    expect(items.some((item) => item.title.includes('model-0') && item.description === '100 tokens · 1 call')).toBe(true);
    expect(items.some((item) => item.title.includes('model-9'))).toBe(false);
    expect(items.every((item) => typeof item.id === 'string' && item.id.length <= 64 && typeof item.title === 'string' && item.title.length <= 80 && typeof item.description === 'string' && item.description.length <= 200)).toBe(true);
  });

  it('shows reset countdown and monthly ETA from a stable clock', async () => {
    const now = Date.parse('2025-03-15T12:00:00Z');
    const { app } = await isolated({ 'opencode-go': { key: 'synthetic-key' } }, vi.fn(async () => json({ usage: { monthly: { percent: 50, resetsAt: '2025-04-01T12:00:00Z' } } })), now);
    const output = text(await app.panels.usage.read());
    expect(output).toContain('Monthly');
    expect(output).toContain('"percent":50');
    expect(output).toContain('17d');
    expect(output).toContain('~14d left');
  });

  it('keeps per-provider last-good windows visible when a later refresh fails', async () => {
    let fail = false;
    const fetchImpl = vi.fn(async () => fail ? new Response('private failure', { status: 503 }) : json({ usage: { monthly: { percent: 22 } } }));
    const { app } = await isolated({ 'opencode-go': { key: 'synthetic-key' } }, fetchImpl);
    await app.panels.usage.read();
    fail = true;
    await app.panels.usage.actions.refresh.run({ refresh: true });
    const output = text(await app.panels.usage.read());
    expect(output).toContain('Could not load OpenCode Go usage.');
    expect(output).toContain('Monthly');
    expect(output).toContain('"percent":22');
    expect(output).toContain('Showing last known values.');
    expect(output).not.toContain('private failure');
  });

  it('caches normal reads for five minutes while manual refresh bypasses cache', async () => {
    let clock = Date.parse('2025-03-15T12:00:00Z');
    const fetchImpl = vi.fn(async () => json({ usage: { monthly: { percent: fetchImpl.mock.calls.length } } }));
    const { app } = await isolated({ 'opencode-go': { key: 'synthetic-key' } }, fetchImpl, () => clock);
    await app.panels.usage.read();
    await app.panels.usage.read();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock += 5 * 60 * 1000;
    await app.panels.usage.read();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await app.panels.usage.actions.refresh.run({ refresh: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('shares an in-flight refresh across concurrent reads and manual refreshes', async () => {
    let resolve;
    const fetchImpl = vi.fn(() => new Promise((done) => { resolve = () => done(json({ usage: { monthly: { percent: 7 } } })); }));
    const { app } = await isolated({ 'opencode-go': { key: 'synthetic-key' } }, fetchImpl);
    const first = app.panels.usage.read();
    const second = app.panels.usage.actions.refresh.run({ refresh: true });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    resolve();
    await Promise.all([first, second]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('validates actions and returns fixed credential-free errors for provider failures', async () => {
    const secret = 'synthetic-secret-never-return-this';
    const { app } = await isolated({ 'opencode-go': { key: secret }, 'openai-codex': { type: 'oauth', access: secret } }, vi.fn(async () => { throw new Error(secret); }));
    const action = app.panels.usage.actions.refresh;
    expect(action.validate({ refresh: true })).toBe(true);
    expect(action.validate({ refresh: true, extra: 1 })).toBe(false);
    expect(action.validate({ refresh: 'yes' })).toBe(false);
    await action.run({ refresh: true });
    const output = text(await app.panels.usage.read());
    expect(output).toContain('Could not load OpenCode Go usage.');
    expect(output).toContain('Could not load ChatGPT Codex usage.');
    expect(output).not.toContain(secret);
  });

  it('uses environment fallbacks and avoids network calls without credentials', async () => {
    const fetchImpl = vi.fn();
    const { app } = await isolated({}, fetchImpl);
    await app.panels.usage.read();
    expect(fetchImpl).not.toHaveBeenCalled();
    const fallback = createProviderUsageApp({ authPath: path.join(tempDir, 'absent.json'), sessionsDir: path.join(tempDir, 'none'), env: { OPENCODE_GO_API_KEY: 'synthetic-env-key' }, fetchImpl: vi.fn(async () => json({ usage: { monthly: { percent: 2 } } })), now: Date.now });
    await fallback.panels.usage.read();
    expect(fallback.panels.usage.actions.refresh.validate({ refresh: true })).toBe(true);
  });

  it('aborts timed-out provider requests and presents a credential-free error', async () => {
    const fetchImpl = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('synthetic timeout', 'AbortError')), { once: true });
    }));
    await isolated({ 'opencode-go': { key: 'synthetic-timeout-key' } }, fetchImpl);
    // Use a short injected timeout while preserving the same abort path as production.
    const timedApp = createProviderUsageApp({ authPath: path.join(tempDir, 'auth.json'), sessionsDir: path.join(tempDir, 'sessions'), env: {}, fetchImpl, now: Date.now, requestTimeoutMs: 5 });
    const output = text(await timedApp.panels.usage.read());
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(output).toContain('Could not load OpenCode Go usage.');
    expect(output).not.toContain('synthetic-timeout-key');
  });

  it('bounds response bodies and does not expose response content', async () => {
    const { app } = await isolated({ 'opencode-go': { key: 'synthetic-key' } }, vi.fn(async () => new Response('provider-private-response-' + 'x'.repeat(40 * 1024))));
    const output = text(await app.panels.usage.read());
    expect(output).toContain('Could not load OpenCode Go usage.');
    expect(output).not.toContain('provider-private-response');
  });
});
