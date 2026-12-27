import { promises as fs, createReadStream } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const REQUEST_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 32 * 1024;
const CACHE_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_ORDER = ['OpenCode Go', 'ChatGPT'];

function number(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

async function boundedText(response) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new Error('large response');
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) throw new Error('large response');
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('large response');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

async function requestJson(fetchImpl, url, headers, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { headers, signal: controller.signal, redirect: 'manual' });
    if (!response.ok || (response.status >= 300 && response.status < 400)) throw new Error('provider request failed');
    return JSON.parse(await boundedText(response));
  } finally { clearTimeout(timer); }
}

function decodeAccountId(token, stored) {
  if (typeof stored === 'string' && stored) return stored;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    const claims = payload?.['https://api.openai.com/auth'];
    const value = claims?.chatgpt_account_id ?? payload?.chatgpt_account_id ?? payload?.account_id;
    return typeof value === 'string' && value ? value : undefined;
  } catch { return undefined; }
}

function monthlyEta(percent, resetsAt, now) {
  const end = Date.parse(resetsAt ?? '');
  if (!Number.isFinite(end) || percent <= 0 || end <= now) return null;
  if (percent >= 100) return 'quota used up';
  const start = new Date(end);
  const day = start.getUTCDate();
  start.setUTCMonth(start.getUTCMonth() - 1);
  if (start.getUTCDate() !== day) start.setUTCDate(0);
  const elapsedDays = (now - start.getTime()) / DAY_MS;
  if (elapsedDays <= 0) return null;
  const days = (100 - percent) * elapsedDays / percent;
  return days < 1 ? '<1d left' : `~${Math.round(days)}d left`;
}

function usageWindow(label, raw, percentKey, resetKey, secondsKey, now) {
  if (!raw || typeof raw !== 'object') return null;
  const rawPercent = number(raw[percentKey]);
  if (rawPercent === null) return null;
  const percent = Math.round(Math.max(0, Math.min(100, rawPercent)) * 10) / 10;
  const seconds = number(raw[secondsKey]);
  const reset = resetKey ? number(raw[resetKey]) : null;
  const resetsAt = reset !== null && reset > 0 ? new Date(reset > 1e12 ? reset : reset * 1000).toISOString()
    : typeof raw.resetsAt === 'string' && Number.isFinite(Date.parse(raw.resetsAt)) ? new Date(raw.resetsAt).toISOString() : null;
  const window = {
    label: seconds === 18000 ? 'Session 5h' : seconds === 604800 ? 'Weekly' : seconds === 2592000 ? 'Monthly' : label,
    percent,
    resetsAt,
    countdown: resetsAt ? formatCountdown(Date.parse(resetsAt) - now) : null,
  };
  if (seconds === 2592000 || window.label === 'Monthly') window.eta = monthlyEta(percent, resetsAt, now);
  return window;
}

function formatCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'resetting';
  const totalMinutes = Math.ceil(ms / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function tokenCount(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const total = number(usage.totalTokens);
  if (total !== null && total >= 0) return total;
  return ['input', 'output', 'cacheRead', 'cacheWrite']
    .map((key) => number(usage[key]) ?? 0).reduce((sum, value) => sum + Math.max(0, value), 0);
}

function providerLabel(provider) {
  if (provider === 'opencode-go') return 'OpenCode Go';
  if (provider === 'openai-codex' || provider === 'openai') return 'ChatGPT';
  if (provider === 'llama-swap') return 'Local Inference';
  return provider || 'unknown';
}

async function listJsonl(directory) {
  const files = [];
  async function walk(dir) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(full);
    }
  }
  await walk(directory);
  return files;
}

async function parseSessionFile(file) {
  const buckets = new Map();
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.includes('"usage"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    let provider, model, usage, timestamp;
    if (entry?.type === 'message' && entry.message?.role === 'assistant') {
      provider = entry.message.provider;
      model = entry.message.responseModel ?? entry.message.model;
      usage = entry.message.usage;
      timestamp = Date.parse(entry.timestamp ?? '');
      if (!Number.isFinite(timestamp) && typeof entry.message.timestamp === 'number') timestamp = entry.message.timestamp;
    } else if (entry?.type === 'usage') {
      provider = entry.provider;
      model = entry.model;
      usage = entry.usage;
      timestamp = Date.parse(entry.timestamp ?? '');
    }
    if (typeof provider !== 'string' || !usage || !Number.isFinite(timestamp)) continue;
    const day = new Date(timestamp).toISOString().slice(0, 10);
    const providerName = providerLabel(provider).slice(0, 100);
    const modelName = typeof model === 'string' && model ? model.slice(0, 100) : 'unknown';
    const key = `${day}\0${providerName}\0${modelName}`;
    const bucket = buckets.get(key) ?? { day, provider: providerName, model: modelName, tokens: 0, calls: 0 };
    bucket.tokens += tokenCount(usage);
    bucket.calls += 1;
    buckets.set(key, bucket);
  }
  return [...buckets.values()];
}

async function scanSessions(directory, now, fileCache) {
  const cutoff = new Date(now - 30 * DAY_MS).toISOString().slice(0, 10);
  const files = await listJsonl(directory);
  const present = new Set(files);
  for (const file of fileCache.keys()) if (!present.has(file)) fileCache.delete(file);
  for (const file of files) {
    let stat;
    try { stat = await fs.stat(file); } catch { continue; }
    const cached = fileCache.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) continue;
    try { fileCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data: await parseSessionFile(file) }); }
    catch { fileCache.delete(file); }
  }
  const providers = new Map();
  const models = new Map();
  let tokens = 0;
  let calls = 0;
  for (const { data } of fileCache.values()) {
    for (const item of data) {
      if (item.day < cutoff) continue;
      tokens += item.tokens;
      calls += item.calls;
      const provider = providers.get(item.provider) ?? { provider: item.provider, tokens: 0, calls: 0 };
      provider.tokens += item.tokens;
      provider.calls += item.calls;
      providers.set(item.provider, provider);
      const key = `${item.provider}\0${item.model}`;
      const model = models.get(key) ?? { provider: item.provider, model: item.model, tokens: 0, calls: 0 };
      model.tokens += item.tokens;
      model.calls += item.calls;
      models.set(key, model);
    }
  }
  const rank = (a, b) => b.tokens - a.tokens || b.calls - a.calls || a.provider.localeCompare(b.provider);
  return { tokens, calls, providers: [...providers.values()].sort(rank), models: [...models.values()].sort(rank).slice(0, 8) };
}

function formatTokens(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2).replace(/\.00$/, '')}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

export function createProviderUsageApp(options = {}) {
  const root = options.agentDir ?? process.env.PI_CODING_AGENT_DIR ?? path.join(homedir(), '.pi', 'agent');
  const authPath = options.authPath ?? path.join(root, 'auth.json');
  const sessionsDir = options.sessionsDir ?? path.join(root, 'sessions');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const lastGood = new Map();
  const fileCache = new Map();
  let localSnapshot = { tokens: 0, calls: 0, providers: [], models: [] };
  let snapshot;
  let fetchedAt = 0;
  let refreshing;

  async function readAuth() {
    try {
      const value = JSON.parse(await fs.readFile(authPath, 'utf8'));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }

  async function refresh(force = false) {
    if (refreshing) return refreshing;
    if (!force && snapshot && now() - fetchedAt < CACHE_MS) return snapshot;
    refreshing = (async () => {
      const auth = await readAuth();
      const results = new Map();
      const tasks = [];
      const goKey = auth['opencode-go']?.key || env.OPENCODE_GO_API_KEY || env.OPENCODE_API_KEY;
      const hasGoKey = typeof goKey === 'string' && goKey.trim().length > 0;
      if (hasGoKey) tasks.push((async () => {
        const base = { name: 'OpenCode Go' };
        try {
          const body = await requestJson(fetchImpl, 'https://opencode.ai/zen/go/v1/usage', { Authorization: `Bearer ${goKey}`, Accept: 'application/json', 'User-Agent': 'pi-provider-usage' }, requestTimeoutMs);
          const usage = body?.usage;
          const windows = [usageWindow('Rolling 5h', usage?.rolling, 'percent', null, null, now()), usageWindow('Weekly', usage?.weekly, 'percent', null, null, now()), usageWindow('Monthly', usage?.monthly, 'percent', null, null, now())].filter(Boolean);
          results.set(base.name, windows.length ? { ...base, windows } : { ...base, error: 'Usage response was not recognized.' });
        } catch { results.set(base.name, { ...base, error: 'Could not load OpenCode Go usage.' }); }
      })());
      const codex = auth['openai-codex'];
      if (codex?.type === 'oauth' && typeof codex.access === 'string' && codex.access) tasks.push((async () => {
        const base = { name: 'ChatGPT' };
        try {
          const headers = { Authorization: `Bearer ${codex.access}`, Accept: 'application/json', 'User-Agent': 'codex-cli' };
          const accountId = decodeAccountId(codex.access, codex.accountId);
          if (accountId) headers['ChatGPT-Account-Id'] = accountId;
          const body = await requestJson(fetchImpl, 'https://chatgpt.com/backend-api/wham/usage', headers, requestTimeoutMs);
          const windows = [usageWindow('Session 5h', body?.rate_limit?.primary_window, 'used_percent', 'reset_at', 'limit_window_seconds', now()), usageWindow('Weekly', body?.rate_limit?.secondary_window, 'used_percent', 'reset_at', 'limit_window_seconds', now())].filter(Boolean);
          const plan = typeof body?.plan_type === 'string' ? body.plan_type.slice(0, 60) : undefined;
          const credits = body?.credits?.unlimited === true ? 'Unlimited' : body?.credits?.has_credits === true && number(body.credits.balance) !== null ? String(number(body.credits.balance)) : undefined;
          results.set(base.name, windows.length || credits ? { ...base, ...(plan ? { plan } : {}), windows, ...(credits ? { credits } : {}) } : { ...base, error: 'Usage response was not recognized.' });
        } catch { results.set(base.name, { ...base, error: 'Could not load ChatGPT Codex usage.' }); }
      })());
      if (!hasGoKey) {
        lastGood.delete('OpenCode Go');
        results.set('OpenCode Go', { name: 'OpenCode Go', error: 'OpenCode Go credentials are not configured.' });
      }
      if (codex?.type !== 'oauth' || typeof codex.access !== 'string' || !codex.access) {
        lastGood.delete('ChatGPT');
        const note = auth.openai?.type === 'oauth'
          ? 'Standard ChatGPT sign-in has no usage API; sign in with OpenAI Codex to show plan limits.'
          : 'ChatGPT Codex credentials are not configured.';
        results.set('ChatGPT', { name: 'ChatGPT', note });
      }
      await Promise.all(tasks);
      const plans = PLAN_ORDER.map((name) => {
        const plan = results.get(name);
        if (!plan) return { name, error: `${name} credentials are not configured.` };
        if (plan.error && lastGood.has(name)) return { ...lastGood.get(name), stale: true, error: plan.error };
        if (!plan.error && plan.windows?.length) lastGood.set(name, plan);
        return plan;
      });
      try { localSnapshot = await scanSessions(sessionsDir, now(), fileCache); } catch { /* Keep the last complete local summary on a scan failure. */ }
      snapshot = { plans, local: localSnapshot, fetchedAt: new Date(now()).toISOString() };
      fetchedAt = now();
      return snapshot;
    })();
    try { return await refreshing; } finally { refreshing = undefined; }
  }

  const refreshAction = {
    validate: (input) => input !== null && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 1 && input.refresh === true,
    run: () => refresh(true),
  };

  return {
    panels: { usage: { read: async () => {
      const data = await refresh(false);
      const planBlocks = data.plans.map((plan) => ({
        component: 'section',
        props: {
          title: plan.name,
          blocks: [
            ...(plan.error || plan.note ? [{ component: 'markdown', props: { body: `${plan.error ?? plan.note}${plan.stale ? ' · Showing last known values.' : ''}` } }] : []),
            ...(plan.plan ? [{ component: 'kv', props: { rows: [{ label: 'Plan', value: plan.plan }] } }] : []),
            ...(plan.windows ?? []).flatMap((window) => [
              { component: 'progress', props: { label: `${window.label} · ${Math.round(window.percent)}% used`, value: window.percent, max: 100 } },
              ...(window.countdown || window.eta ? [{ component: 'kv', props: { rows: [
                ...(window.countdown ? [{ label: 'Resets', value: window.countdown }] : []),
                ...(window.eta ? [{ label: 'Estimated pace', value: window.eta }] : []),
              ] } }] : []),
            ]),
            ...(plan.credits ? [{ component: 'kv', props: { rows: [{ label: 'Credits', value: plan.credits }] } }] : []),
          ],
        },
      }));
      const local = data.local;
      const providerItems = local.providers.slice(0, 100).map((item, index) => ({
        id: `provider-${index}`,
        title: item.provider.slice(0, 80),
        description: `${formatTokens(item.tokens)} tokens · ${item.calls} ${item.calls === 1 ? 'call' : 'calls'}`,
      }));
      const modelItems = local.models.map((item, index) => ({
        id: `model-${index}`,
        title: `${item.provider} / ${item.model}`.slice(0, 80),
        description: `${formatTokens(item.tokens)} tokens · ${item.calls} ${item.calls === 1 ? 'call' : 'calls'}`,
      }));
      const localBlocks = [
        { component: 'kv', props: { rows: [
          { label: 'Total tokens', value: formatTokens(local.tokens) },
          { label: 'Total calls', value: String(local.calls) },
        ] } },
        { component: 'items', props: { items: providerItems.length ? providerItems : [{ id: 'no-providers', title: 'Providers', description: 'No local session usage found.' }] } },
        ...(modelItems.length ? [{ component: 'items', props: { items: modelItems } }] : []),
        ...(local.providers.length > providerItems.length ? [{ component: 'markdown', props: { body: `${local.providers.length - providerItems.length} additional providers not shown.` } }] : []),
      ];
      return { kind: 'blocks', blocks: [
        ...planBlocks,
        { component: 'section', props: { title: 'Local activity · last 30 days', blocks: localBlocks } },
        { component: 'markdown', props: { body: `Updated ${new Date(data.fetchedAt).toLocaleTimeString()}. Usage data stays on this PiChamber server; provider credentials are never included in panel data.` } },
      ], buttons: [{ label: 'Refresh usage', action: 'refresh', input: { refresh: true } }] };
    }, actions: { refresh: refreshAction } } },
  };
}

export default createProviderUsageApp();
