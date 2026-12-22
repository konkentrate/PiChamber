import { parseExtensionBlocks } from '@/lib/pi/extension-blocks';
import { asRecord, asString } from '@/lib/pi/extension-ui';
import {
  type AppExtensionCapability,
  type AppExtensionCommandResult,
  type AppExtensionErrorPayload,
  type AppExtensionHealth,
  type AppExtensionStreamFrame,
  type AppExtensionSurface,
  type AppExtensionSurfaceBody,
  type AppExtensionSurfaceEvent,
  type AppExtensionView,
} from './types';

// Client-side validation for the App Extension API. The server validates too,
// but surfaces cross a process and SSE boundary and are drawn in the app, so
// malformed values are dropped instead of trusted as render-ready shapes.

const APP_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const APP_SURFACE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const APP_ICON_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_SURFACE_HTML_CHARS = 256_000;
const CAPABILITIES: ReadonlySet<string> = new Set(['storage', 'ui', 'commands', 'notifications']);

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const validId = (value: unknown): value is string => (
  typeof value === 'string' && value.length <= 40 && APP_ID_PATTERN.test(value)
);

const validSurfaceId = (value: unknown): value is string => (
  typeof value === 'string' && APP_SURFACE_ID_PATTERN.test(value)
);

const parseBody = (raw: unknown): AppExtensionSurfaceBody | null => {
  const record = asRecord(raw);
  if (!record) return null;
  const hasBlocks = Object.hasOwn(record, 'blocks');
  const hasHtml = Object.hasOwn(record, 'html');
  if (hasBlocks === hasHtml) return null;
  if (hasBlocks) {
    const blocks = parseExtensionBlocks(record.blocks);
    return blocks.length > 0 ? { blocks } : null;
  }
  const html = asString(record.html);
  if (!html || html.length > MAX_SURFACE_HTML_CHARS) return null;
  return record.data !== undefined ? { html, data: record.data } : { html };
};

export const normalizeAppSurface = (raw: unknown): AppExtensionSurface | null => {
  const record = asRecord(raw);
  if (!record) return null;
  const extensionId = record.extensionId;
  const id = record.id;
  if (!validId(extensionId) || !validSurfaceId(id)) return null;
  const title = asString(record.title)?.replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const icon = asString(record.icon);
  const badgeRaw = asString(record.badge)?.replace(/\s+/g, ' ').trim();
  const badge = badgeRaw ? badgeRaw.slice(0, 24) : undefined;
  const count = typeof record.count === 'number' && Number.isFinite(record.count)
    ? Math.min(999, Math.max(0, Math.round(record.count)))
    : undefined;
  const attention = record.attention === 'warning' || record.attention === 'error' ? record.attention : undefined;
  const body = parseBody(record.body);
  if (!body) return null;
  return {
    extensionId,
    id,
    title: title.slice(0, 80),
    ...(icon && APP_ICON_PATTERN.test(icon) ? { icon } : {}),
    ...(badge ? { badge } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(attention ? { attention } : {}),
    body,
  };
};

export const normalizeAppSurfaces = (raw: unknown): AppExtensionSurface[] | null => {
  if (!Array.isArray(raw)) return null;
  const surfaces: AppExtensionSurface[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const surface = normalizeAppSurface(entry);
    if (!surface) continue;
    const key = `${surface.extensionId}\u0000${surface.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    surfaces.push(surface);
  }
  return surfaces;
};

const parseCapabilities = (raw: unknown): AppExtensionCapability[] | null => {
  if (!Array.isArray(raw)) return null;
  const capabilities: AppExtensionCapability[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== 'string' || !CAPABILITIES.has(value) || seen.has(value)) return null;
    seen.add(value);
    capabilities.push(value as AppExtensionCapability);
  }
  return capabilities;
};

const parseError = (raw: unknown): AppExtensionErrorPayload | undefined => {
  const record = asRecord(raw);
  if (!record) return undefined;
  const code = asString(record.code);
  if (!code) return undefined;
  const message = asString(record.message)?.trim();
  return { code, ...(message ? { message } : {}) };
};

const parseHealth = (raw: unknown): AppExtensionHealth | null => {
  const record = asRecord(raw);
  if (!record) return null;
  const state = asString(record.state);
  if (!state) return null;
  const pid = record.pid === null || (typeof record.pid === 'number' && Number.isFinite(record.pid))
    ? (record.pid as number | null)
    : null;
  const activeRequests = typeof record.activeRequests === 'number' && Number.isFinite(record.activeRequests)
    ? Math.max(0, Math.trunc(record.activeRequests))
    : 0;
  return { state, pid, activeRequests };
};

const parseSurfaceSummary = (raw: unknown): AppExtensionView['surfaces'] | null => {
  const record = asRecord(raw);
  if (!record) return null;
  const count = typeof record.count === 'number' && Number.isFinite(record.count)
    ? Math.max(0, Math.trunc(record.count))
    : null;
  if (count === null) return null;
  return { count };
};

export const normalizeAppExtensionView = (raw: unknown): AppExtensionView | null => {
  const record = asRecord(raw);
  if (!record) return null;
  const id = record.id;
  if (!validId(id)) return null;
  const name = asString(record.name)?.trim();
  const version = asString(record.version)?.trim();
  if (!name || !version) return null;
  if (typeof record.enabled !== 'boolean' || typeof record.builtin !== 'boolean' || typeof record.installed !== 'boolean') return null;
  const capabilities = parseCapabilities(record.capabilities);
  const health = parseHealth(record.health);
  const surfaces = parseSurfaceSummary(record.surfaces);
  if (!capabilities || !health || !surfaces) return null;
  const error = parseError(record.error);
  return {
    id,
    name,
    version,
    enabled: record.enabled,
    builtin: record.builtin,
    installed: record.installed,
    capabilities,
    health,
    ...(error ? { error } : {}),
    surfaces,
  };
};

export const normalizeAppExtensionViews = (raw: unknown): AppExtensionView[] | null => {
  if (!Array.isArray(raw)) return null;
  const views: AppExtensionView[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const view = normalizeAppExtensionView(entry);
    if (!view || seen.has(view.id)) continue;
    seen.add(view.id);
    views.push(view);
  }
  return views;
};

export const parseAppSurfaceEvent = (raw: unknown): AppExtensionSurfaceEvent | null => {
  const record = asRecord(raw);
  if (!record || record.type !== 'surface') return null;
  const action = record.action;
  if (action !== 'register' && action !== 'update' && action !== 'remove') return null;
  const extensionId = record.extensionId;
  const id = record.id;
  if (!validId(extensionId) || !validSurfaceId(id)) return null;
  if (action === 'remove') {
    return { type: 'surface', action, extensionId, id };
  }
  const surface = normalizeAppSurface(record.surface);
  if (!surface || surface.extensionId !== extensionId || surface.id !== id) return null;
  return { type: 'surface', action, extensionId, id, surface };
};

export const parseAppExtensionStreamFrame = (raw: unknown): AppExtensionStreamFrame | null => {
  const record = asRecord(raw);
  if (!record || typeof record.type !== 'string') return null;
  if (record.type === 'snapshot') {
    const surfaces = normalizeAppSurfaces(record.surfaces);
    if (!surfaces) return null;
    return { type: 'snapshot', surfaces };
  }
  if (record.type === 'surface') return parseAppSurfaceEvent(record);
  return null;
};

export const normalizeAppCommandResult = (raw: unknown): AppExtensionCommandResult | null => {
  const record = asRecord(raw);
  if (!record) return null;
  const command = asString(record.command);
  const args = asString(record.args);
  if (!command || args === undefined) return null;
  return {
    command,
    args,
    result: record.result === undefined ? null : record.result,
  };
};

export const parseAppExtensionErrorPayload = (raw: unknown): AppExtensionErrorPayload | null => {
  const record = asRecord(raw);
  const error = asRecord(record?.error);
  if (!error) return null;
  const code = asString(error.code);
  if (!code) return null;
  const message = asString(error.message)?.trim();
  return { code, ...(message ? { message } : {}) };
};

export { isRecord };
