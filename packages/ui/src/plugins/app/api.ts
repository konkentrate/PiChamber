import { runtimeFetch, type RuntimeFetchOptions } from '@/lib/runtime-fetch';
import {
  isRecord,
  normalizeAppCommandResult,
  normalizeAppExtensionViews,
  normalizeAppExtensionView,
  normalizeAppSurfaces,
  parseAppExtensionErrorPayload,
} from './parse';
import type {
  AppExtensionCommandResult,
  AppExtensionSurface,
  AppExtensionView,
} from './types';

type FetchLike = (input: string, init?: RuntimeFetchOptions) => Promise<Response>;

export class AppExtensionApiError extends Error {
  readonly code: string;
  readonly status: number | undefined;

  constructor(code: string, message?: string, status?: number) {
    super(message || code);
    this.name = 'AppExtensionApiError';
    this.code = code;
    this.status = status;
  }
}

export interface AppExtensionsApi {
  list(): Promise<AppExtensionView[]>;
  setEnabled(id: string, enabled: boolean): Promise<AppExtensionView>;
  install(path: string): Promise<AppExtensionView>;
  remove(id: string): Promise<void>;
  getSurfaces(): Promise<AppExtensionSurface[]>;
  dispatchCommand(extensionId: string, command: string, args?: string): Promise<AppExtensionCommandResult>;
}

const responseError = async (response: Response): Promise<AppExtensionApiError> => {
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  const parsed = parseAppExtensionErrorPayload(payload);
  if (parsed) return new AppExtensionApiError(parsed.code, parsed.message, response.status);
  return new AppExtensionApiError(
    response.status === 401 || response.status === 403 ? 'AUTH_REQUIRED' : 'APP_REQUEST_FAILED',
    undefined,
    response.status,
  );
};

const readJson = async (response: Response): Promise<unknown> => {
  if (!response.ok) throw await responseError(response);
  try {
    return await response.json();
  } catch {
    throw new AppExtensionApiError('INVALID_APP_RESPONSE');
  }
};

const jsonInit = (method: string, body: unknown): RuntimeFetchOptions => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const assertRecord = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) throw new AppExtensionApiError('INVALID_APP_RESPONSE');
  return value;
};

const parseView = (value: unknown): AppExtensionView => {
  const view = normalizeAppExtensionView(value);
  if (!view) throw new AppExtensionApiError('INVALID_APP_RESPONSE');
  return view;
};

const parseSurfaces = (value: unknown): AppExtensionSurface[] => {
  const record = assertRecord(value);
  const surfaces = normalizeAppSurfaces(record.surfaces);
  if (!surfaces) throw new AppExtensionApiError('INVALID_APP_RESPONSE');
  return surfaces;
};

export const createAppExtensionsApi = (fetchImpl: FetchLike = runtimeFetch): AppExtensionsApi => ({
  async list() {
    const response = await fetchImpl('/api/app-extensions');
    const record = assertRecord(await readJson(response));
    const views = normalizeAppExtensionViews(record.extensions);
    if (!views) throw new AppExtensionApiError('INVALID_APP_RESPONSE');
    return views;
  },

  async setEnabled(id, enabled) {
    const response = await fetchImpl(
      `/api/app-extensions/${encodeURIComponent(id)}`,
      jsonInit('PUT', { enabled }),
    );
    return parseView(await readJson(response));
  },

  async install(path) {
    const response = await fetchImpl('/api/app-extensions/install', jsonInit('POST', { path }));
    return parseView(await readJson(response));
  },

  async remove(id) {
    const response = await fetchImpl(
      `/api/app-extensions/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
    const record = assertRecord(await readJson(response));
    if (record.ok !== true) throw new AppExtensionApiError('INVALID_APP_RESPONSE');
  },

  async getSurfaces() {
    const response = await fetchImpl('/api/app-extensions/surfaces');
    return parseSurfaces(await readJson(response));
  },

  async dispatchCommand(extensionId, command, args) {
    const response = await fetchImpl(
      `/api/app-extensions/${encodeURIComponent(extensionId)}/commands/${encodeURIComponent(command)}`,
      jsonInit('POST', args === undefined ? {} : { args }),
    );
    const result = normalizeAppCommandResult(await readJson(response));
    if (!result) throw new AppExtensionApiError('INVALID_APP_RESPONSE');
    return result;
  },
});

export const appExtensionsApi: AppExtensionsApi = createAppExtensionsApi();
