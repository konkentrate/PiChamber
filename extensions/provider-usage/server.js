import { promises as fs, createReadStream } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
const PANEL_ID = "provider-usage";
const REFRESH_MS = 5 * 60 * 1000;
const HISTORY_DAYS = 30;
const REQUEST_TIMEOUT_MS = 20000;
const getPiChamber = () => globalThis.pichamber;
let activeCtx;
let refreshing;
let loaded = false;
let lastUpdatedAt = 0;
let currentPlans = new Map;
const lastGood = new Map;
const fileCache = new Map;
let localSummary = { tokens: 0, calls: 0, providers: [], models: [] };
function agentDir() {
  return process.env.PI_CODING_AGENT_DIR || path.join(homedir(), ".pi", "agent");
}
async function readAuth() {
  try {
    const raw = await fs.readFile(path.join(agentDir(), "auth.json"), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
async function providerApiKey(ctx, providerId, fallback) {
  try {
    const resolved = await ctx.modelRegistry?.getProviderAuth(providerId);
    if (resolved?.auth?.apiKey)
      return resolved.auth.apiKey;
  } catch {}
  return fallback();
}
async function fetchJson(url, headers) {
  const controller = new AbortController;
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: controller.signal, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      return { ok: false, status: res.status, error: `Redirected (HTTP ${res.status})` };
    }
    if (!res.ok)
      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    const body = await res.json().catch(() => {
      return;
    });
    if (body === undefined || body === null)
      return { ok: false, status: res.status, error: "Empty response" };
    return { ok: true, status: res.status, body };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      return { ok: false, status: 0, error: "Request timed out" };
    }
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}
function toNumber(value) {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
function clampPercent(value) {
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}
function isoFromDate(value) {
  if (typeof value !== "string" || value.trim() === "")
    return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function isoFromEpoch(value) {
  const n = toNumber(value);
  if (n === null || n <= 0)
    return null;
  const ms = n > 1000000000000 ? n : n * 1000;
  return new Date(ms).toISOString();
}
function daysLeft(percent, resetsAt) {
  if (!resetsAt || percent <= 0)
    return null;
  const end = Date.parse(resetsAt);
  if (!Number.isFinite(end) || Date.now() >= end)
    return null;
  if (percent >= 100)
    return "quota used up";
  const start = new Date(end);
  const day = start.getUTCDate();
  start.setUTCMonth(start.getUTCMonth() - 1);
  if (start.getUTCDate() !== day)
    start.setUTCDate(0);
  const elapsedDays = (Date.now() - start.getTime()) / 86400000;
  if (!(elapsedDays > 0))
    return null;
  const days = (100 - percent) * elapsedDays / percent;
  return days < 1 ? "<1d left" : `~${Math.round(days)}d left`;
}
function failPlan(base, error) {
  const previous = lastGood.get(base.id);
  if (previous && previous.windows.length > 0) {
    return { ...previous, ...base, error, stale: true };
  }
  return { ...base, windows: [], error };
}
function goodPlan(plan) {
  lastGood.set(plan.id, plan);
  return plan;
}
async function fetchOpenCodeGo(ctx) {
  const auth = await readAuth();
  const key = await providerApiKey(ctx, "opencode-go", () => auth["opencode-go"]?.key || process.env.OPENCODE_GO_API_KEY || process.env.OPENCODE_API_KEY);
  const base = { id: "opencode-go", name: "OpenCode Go" };
  if (!key) {
    lastGood.delete(base.id);
    return null;
  }
  const res = await fetchJson("https://opencode.ai/zen/go/v1/usage", {
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
    "User-Agent": "pi-provider-usage"
  });
  if (!res.ok) {
    if (res.status === 401)
      return failPlan(base, "OpenCode key rejected (401)");
    if (res.status === 403)
      return failPlan(base, "No OpenCode Go plan on this key (403)");
    return failPlan(base, res.error ?? "OpenCode usage request failed");
  }
  const usage = res.body?.usage;
  const windows = [];
  if (usage && typeof usage === "object") {
    const map = [
      ["rolling", "Rolling 5h"],
      ["weekly", "Weekly"],
      ["monthly", "Monthly"]
    ];
    for (const [key, label] of map) {
      const w = usage[key];
      if (!w || typeof w !== "object")
        continue;
      const record = w;
      const percentRaw = toNumber(record.percent);
      if (percentRaw === null)
        continue;
      const percent = clampPercent(percentRaw);
      const resetsAt = isoFromDate(record.resetsAt);
      const stat = { key, label, percent, resetsAt };
      if (key === "monthly")
        stat.eta = daysLeft(percent, resetsAt);
      windows.push(stat);
    }
  }
  if (windows.length === 0)
    return failPlan(base, "Unrecognised OpenCode usage response");
  return goodPlan({ ...base, windows });
}
function decodeJwtPayload(token) {
  try {
    const part = token.split(".")[1];
    if (!part)
      return null;
    const parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
function extractAccountId(token, stored) {
  if (stored)
    return stored;
  const payload = decodeJwtPayload(token);
  const claim = payload?.["https://api.openai.com/auth"]?.chatgpt_account_id ?? payload?.chatgpt_account_id ?? payload?.account_id;
  return typeof claim === "string" && claim ? claim : undefined;
}
function labelForWindowSeconds(seconds, fallback) {
  if (seconds === 18000)
    return "Session 5h";
  if (seconds === 604800)
    return "Weekly";
  if (seconds === 2592000)
    return "Monthly";
  if (seconds && seconds > 0) {
    const hours = seconds / 3600;
    return hours >= 24 ? `${Math.round(hours / 24)}d window` : `${Math.round(hours)}h window`;
  }
  return fallback;
}
async function fetchChatGpt(ctx) {
  const auth = await readAuth();
  const base = { id: "chatgpt", name: "ChatGPT" };
  const codexOAuth = auth["openai-codex"]?.type === "oauth";
  const chatGptOAuth = auth["openai"]?.type === "oauth";
  if (!codexOAuth && chatGptOAuth) {
    lastGood.delete(base.id);
    return {
      ...base,
      windows: [],
      note: "Sign in with ChatGPT has no usage API; log in to OpenAI Codex to show plan limits."
    };
  }
  if (!codexOAuth) {
    lastGood.delete(base.id);
    return null;
  }
  const providerId = "openai-codex";
  const stored = auth[providerId];
  let token;
  try {
    const resolved = await ctx.modelRegistry?.getProviderAuth(providerId);
    if (resolved?.auth?.apiKey)
      token = resolved.auth.apiKey;
  } catch {}
  if (!token)
    token = stored?.access;
  if (!token)
    return failPlan(base, "ChatGPT credential unavailable");
  const accountId = extractAccountId(token, stored?.accountId);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "User-Agent": "codex-cli"
  };
  if (accountId)
    headers["ChatGPT-Account-Id"] = accountId;
  const res = await fetchJson("https://chatgpt.com/backend-api/wham/usage", headers);
  if (!res.ok) {
    if (res.status === 401)
      return failPlan(base, "ChatGPT login expired — use Pi or run /login");
    if (res.status === 403)
      return failPlan(base, "ChatGPT usage not available for this account (403)");
    return failPlan(base, res.error ?? "ChatGPT usage request failed");
  }
  const body = res.body;
  const planType = typeof body?.plan_type === "string" ? body.plan_type : null;
  const windows = [];
  const addWindow = (raw, key, fallbackLabel) => {
    if (!raw || typeof raw !== "object")
      return;
    const w = raw;
    const percentRaw = toNumber(w.used_percent);
    if (percentRaw === null)
      return;
    const percent = clampPercent(percentRaw);
    const seconds = toNumber(w.limit_window_seconds);
    const label = labelForWindowSeconds(seconds, fallbackLabel);
    const resetsAt = isoFromEpoch(w.reset_at);
    const stat = { key, label, percent, resetsAt };
    if (seconds === 2592000 || label === "Monthly")
      stat.eta = daysLeft(percent, resetsAt);
    windows.push(stat);
  };
  addWindow(body?.rate_limit?.primary_window, "primary", "Session 5h");
  addWindow(body?.rate_limit?.secondary_window, "secondary", "Weekly");
  let credits = null;
  const c = body?.credits;
  if (c && typeof c === "object") {
    if (c.unlimited === true)
      credits = "Credits: unlimited";
    else if (c.has_credits === true) {
      const balance = toNumber(c.balance);
      if (balance !== null)
        credits = `Credits: ${balance}`;
    }
  }
  if (windows.length === 0 && !credits) {
    return failPlan(base, "Unrecognised ChatGPT usage response");
  }
  return goodPlan({ ...base, plan: planType, windows, credits });
}
async function refreshPlans(ctx) {
  const settle = (base, err) => failPlan(base, err instanceof Error ? err.message : String(err));
  return Promise.all([
    fetchOpenCodeGo(ctx).catch((err) => settle({ id: "opencode-go", name: "OpenCode Go" }, err)),
    fetchChatGpt(ctx).catch((err) => settle({ id: "chatgpt", name: "ChatGPT" }, err))
  ]);
}
function providerLabel(provider) {
  switch (provider) {
    case "opencode-go":
      return "OpenCode Go";
    case "openai-codex":
    case "openai":
      return "ChatGPT";
    case "llama-swap":
      return "Local Inference";
    default:
      return provider || "unknown";
  }
}
function tokenCount(usage) {
  if (typeof usage?.totalTokens === "number" && Number.isFinite(usage.totalTokens)) {
    return usage.totalTokens;
  }
  let total = 0;
  for (const field of ["input", "output", "cacheRead", "cacheWrite"]) {
    const n = usage?.[field];
    if (typeof n === "number" && Number.isFinite(n))
      total += n;
  }
  return total;
}
async function listSessionFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...await listSessionFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
  return out;
}
async function parseSessionFile(file) {
  const buckets = new Map;
  const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: 1 / 0 });
  for await (const line of rl) {
    if (!line.includes('"usage"'))
      continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    let provider;
    let model;
    let usage;
    let ts = NaN;
    if (entry?.type === "message" && entry.message?.role === "assistant") {
      provider = entry.message.provider;
      model = entry.message.responseModel ?? entry.message.model;
      usage = entry.message.usage;
      ts = Date.parse(entry.timestamp ?? "");
      if (!Number.isFinite(ts) && typeof entry.message.timestamp === "number")
        ts = entry.message.timestamp;
    } else if (entry?.type === "usage") {
      provider = entry.provider;
      model = entry.model;
      usage = entry.usage;
      ts = Date.parse(entry.timestamp ?? "");
    }
    if (typeof provider !== "string" || !usage || !Number.isFinite(ts))
      continue;
    const day = new Date(ts).toISOString().slice(0, 10);
    const label = providerLabel(provider);
    const modelName = typeof model === "string" && model ? model : "unknown";
    const key = `${day}\x00${label}\x00${modelName}`;
    const bucket = buckets.get(key) ?? { day, provider: label, model: modelName, tokens: 0, calls: 0 };
    bucket.tokens += tokenCount(usage);
    bucket.calls += 1;
    buckets.set(key, bucket);
  }
  return [...buckets.values()];
}
async function scanLocalUsage() {
  const files = await listSessionFiles(path.join(agentDir(), "sessions"));
  const present = new Set(files);
  for (const file of [...fileCache.keys()])
    if (!present.has(file))
      fileCache.delete(file);
  for (const file of files) {
    let stat;
    try {
      stat = await fs.stat(file);
    } catch {
      continue;
    }
    const cached = fileCache.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size)
      continue;
    const buckets = await parseSessionFile(file).catch(() => []);
    fileCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, buckets });
  }
  const cutoff = new Date(Date.now() - HISTORY_DAYS * 86400000).toISOString().slice(0, 10);
  const providers = new Map;
  const models = new Map;
  let tokens = 0;
  let calls = 0;
  for (const cached of fileCache.values()) {
    for (const bucket of cached.buckets) {
      if (bucket.day < cutoff)
        continue;
      tokens += bucket.tokens;
      calls += bucket.calls;
      const p = providers.get(bucket.provider) ?? { provider: bucket.provider, tokens: 0, calls: 0 };
      p.tokens += bucket.tokens;
      p.calls += bucket.calls;
      providers.set(bucket.provider, p);
      const modelKey = `${bucket.provider} / ${bucket.model}`;
      const m = models.get(modelKey) ?? { model: modelKey, tokens: 0, calls: 0 };
      m.tokens += bucket.tokens;
      m.calls += bucket.calls;
      models.set(modelKey, m);
    }
  }
  return {
    tokens,
    calls,
    providers: [...providers.values()].sort((a, b) => b.tokens - a.tokens),
    models: [...models.values()].filter((m) => m.tokens > 0).sort((a, b) => b.tokens - a.tokens).slice(0, 8)
  };
}
function orderedPlans() {
  const order = ["opencode-go", "chatgpt"];
  return order.map((id) => currentPlans.get(id)).filter((p) => Boolean(p));
}
function snapshot() {
  return { loading: !loaded, updatedAt: lastUpdatedAt, plans: orderedPlans(), local: localSummary };
}
export function formatTokens(n) {
  if (n >= 1e6)
    return `${(n / 1e6).toFixed(2).replace(/\.00$/, "")}M`;
  if (n >= 1000)
    return `${Math.round(n / 1000)}k`;
  return String(n);
}
function countdownText(resetsAt) {
  if (!resetsAt)
    return "";
  const ms = Date.parse(resetsAt) - Date.now();
  if (!Number.isFinite(ms))
    return "";
  if (ms <= 0)
    return "resets now";
  const minutes = Math.floor(ms / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes % 1440 / 60);
  const mins = minutes % 60;
  if (days > 0)
    return `resets ${days}d ${hours}h`;
  if (hours > 0)
    return `resets ${hours}h ${mins}m`;
  return `resets ${mins}m`;
}
function badgeText(plans) {
  if (plans.length === 0)
    return;
  const parts = plans.flatMap((plan) => {
    const short = plan.id === "opencode-go" ? "Go" : "GPT";
    if (plan.windows.length === 0)
      return plan.error ? [`${short} !`] : [];
    const max = Math.max(0, ...plan.windows.map((w) => w.percent));
    return [`${short} ${Math.round(max)}%`];
  });
  return parts.length > 0 ? parts.join(" · ").slice(0, 24) : undefined;
}
function attentionLevel(plans) {
  if (plans.some((p) => p.error && p.windows.length === 0))
    return "error";
  if (plans.some((p) => p.windows.some((w) => w.percent >= 90)))
    return "warning";
  return null;
}
function emitPanel(ctx) {
  const api = getPiChamber();
  if (!api || typeof api.panel !== "function") return;
  const snap = snapshot();
  Promise.resolve(api.panel(ctx, {
    id: PANEL_ID,
    title: "Usage",
    icon: "donut-chart",
    badge: badgeText(snap.plans) ?? null,
    attention: attentionLevel(snap.plans),
    body: { data: snap }
  })).catch(() => {});
}
async function refreshAll(ctx) {
  if (refreshing)
    return refreshing;
  refreshing = (async () => {
    const [plans, local] = await Promise.all([
      refreshPlans(ctx),
      scanLocalUsage().catch(() => localSummary)
    ]);
    const next = new Map;
    for (const plan of plans)
      if (plan)
        next.set(plan.id, plan);
    currentPlans = next;
    localSummary = local;
    loaded = true;
    lastUpdatedAt = Date.now();
    emitPanel(ctx);
  })().finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}
// ---------------------------------------------------------------------------
// App extension entry point (right-rail panel + usage-refresh command)
// ---------------------------------------------------------------------------

let appPanelApi = null;
let appPanelRegistered = false;

const usageBlocks = (snap) => {
  const blocks = [];
  const plans = Array.isArray(snap?.plans) ? snap.plans : [];
  if (snap?.loading && plans.length === 0) {
    blocks.push({ component: "markdown", props: { body: "Loading usage…" } });
  } else if (plans.length === 0) {
    blocks.push({
      component: "markdown",
      props: { body: "No provider limits available. Sign in to OpenCode Go or ChatGPT in Pi." },
    });
  }
  for (const plan of plans) {
    const child = [];
    const rows = [];
    if (plan.plan) rows.push({ label: "Plan", value: String(plan.plan) });
    if (plan.credits) rows.push({ label: "Credits", value: String(plan.credits) });
    if (plan.note) rows.push({ label: "Note", value: String(plan.note) });
    if (plan.error) {
      rows.push({
        label: "Warning",
        value: `${plan.error}${plan.stale ? " · showing last known values" : ""}`,
        tone: "warning",
      });
    }
    if (rows.length > 0) child.push({ component: "kv", props: { rows } });
    for (const w of plan.windows || []) {
      const detail = [countdownText(w.resetsAt), w.eta].filter(Boolean).join(" · ");
      child.push({
        component: "progress",
        props: {
          label: `${w.label}${detail ? ` · ${detail}` : ""}`,
          value: Math.round(w.percent),
          max: 100,
        },
      });
    }
    if (child.length === 0) {
      child.push({ component: "markdown", props: { body: plan.error ?? "Unavailable" } });
    }
    blocks.push({
      component: "section",
      props: {
        title: plan.name,
        ...(plan.windows?.length ? { count: plan.windows.length } : {}),
        blocks: child,
      },
    });
  }

  const local = snap?.local || { tokens: 0, calls: 0, providers: [], models: [] };
  const localBlocks = [];
  if (Array.isArray(local.providers) && local.providers.length > 0) {
    localBlocks.push({
      component: "kv",
      props: {
        rows: local.providers.map((p) => ({
          label: p.provider,
          value: `${formatTokens(p.tokens)} tokens · ${formatCalls(p.calls)}`,
        })),
      },
    });
  }
  if (Array.isArray(local.models) && local.models.length > 0) {
    localBlocks.push({
      component: "list",
      props: {
        items: local.models.slice(0, 8).map((m) => ({
          label: m.model,
          value: formatTokens(m.tokens),
        })),
      },
    });
  }
  if (localBlocks.length === 0) {
    localBlocks.push({
      component: "markdown",
      props: { body: `No local session usage in the last ${HISTORY_DAYS} days.` },
    });
  }
  blocks.push({
    component: "section",
    props: { title: `Local activity · last ${HISTORY_DAYS} days`, blocks: localBlocks },
  });

  blocks.push({
    component: "actions",
    props: {
      actions: [{ label: "Refresh", command: "usage-refresh", variant: "outline" }],
    },
  });
  return blocks;
};

const formatCalls = (n) => {
  const value = Number(n) || 0;
  return value + (value === 1 ? " call" : " calls");
};

const applyAppPanel = async (payload) => {
  if (!payload || payload.remove === true || !appPanelApi) return;
  const data = payload.body?.data ?? {};
  const blocks = usageBlocks(data);
  const fields = {
    title: typeof payload.title === "string" && payload.title ? payload.title : "Usage",
    icon: typeof payload.icon === "string" && payload.icon ? payload.icon : "donut-chart",
    ...(typeof payload.badge === "string" && payload.badge ? { badge: payload.badge } : {}),
    ...(typeof payload.count === "number" ? { count: payload.count } : {}),
    ...(payload.attention === "warning" || payload.attention === "error" ? { attention: payload.attention } : {}),
  };
  if (!appPanelRegistered) {
    await appPanelApi.ui.panel.register({
      id: PANEL_ID,
      ...fields,
      body: { blocks },
    });
    appPanelRegistered = true;
  } else {
    await appPanelApi.ui.panel.update(PANEL_ID, {
      title: fields.title,
      icon: fields.icon,
      badge: fields.badge ?? null,
      count: fields.count ?? null,
      attention: fields.attention ?? null,
      body: { blocks },
    });
  }
};

export default async function activate(api) {
  appPanelApi = api;
  globalThis.pichamber = {
    panel: async (_ctx, payload) => applyAppPanel(payload),
    card: async () => {},
  };
  const ctx = { ui: { setStatus() {}, setWidget() {}, notify() {} } };
  activeCtx = ctx;
  await applyAppPanel({ id: PANEL_ID, title: "Usage", icon: "donut-chart", body: { data: snapshot() } });
  await api.commands.register("usage-refresh", async () => {
    activeCtx = ctx;
    await refreshAll(ctx);
    return { ok: true };
  });
  void refreshAll(ctx).catch(() => {});
  const refreshTimerApp = setInterval(() => {
    if (activeCtx) void refreshAll(ctx).catch(() => {});
  }, REFRESH_MS);
  const localTimer = setInterval(() => {
    void scanLocalUsage()
      .then((summary) => {
        localSummary = summary;
        lastUpdatedAt = Date.now();
        loaded = true;
        emitPanel(ctx);
      })
      .catch(() => {});
  }, 30_000);
  return async () => {
    activeCtx = undefined;
    clearInterval(refreshTimerApp);
    clearInterval(localTimer);
  };
}

export async function collectUsageSnapshot() {
  const plans = await refreshPlans({});
  const local = await scanLocalUsage().catch(() => localSummary);
  currentPlans = new Map(plans.filter(Boolean).map((plan) => [plan.id, plan]));
  localSummary = local;
  loaded = true;
  lastUpdatedAt = Date.now();
  return snapshot();
}
