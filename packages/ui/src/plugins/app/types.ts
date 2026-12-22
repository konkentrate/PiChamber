import type { ExtensionBlock } from '@/lib/pi/extension-blocks';

/** Capabilities an app extension manifest may declare (server contract). */
export type AppExtensionCapability = 'storage' | 'ui' | 'commands' | 'notifications';

export type AppExtensionSurfaceBody =
  | { blocks: ExtensionBlock[] }
  | { html: string; data?: unknown };

/** A live right-rail panel contributed by an enabled app extension. */
export interface AppExtensionSurface {
  extensionId: string;
  id: string;
  title: string;
  icon?: string;
  badge?: string;
  count?: number;
  attention?: 'warning' | 'error';
  body: AppExtensionSurfaceBody;
}

export interface AppExtensionSurfaceSummary {
  count: number;
}

export interface AppExtensionErrorPayload {
  code: string;
  message?: string;
}

export interface AppExtensionHealth {
  state: string;
  pid: number | null;
  activeRequests: number;
}

/** One app extension as the management routes return it. */
export interface AppExtensionView {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  builtin: boolean;
  /** False only for a folder found in the server's extensions folder and not yet enabled/registered. */
  installed: boolean;
  capabilities: AppExtensionCapability[];
  health: AppExtensionHealth;
  error?: AppExtensionErrorPayload;
  surfaces: AppExtensionSurfaceSummary;
}

export type AppExtensionSurfaceAction = 'register' | 'update' | 'remove';

export type AppExtensionSurfaceEvent = {
  type: 'surface';
  action: AppExtensionSurfaceAction;
  extensionId: string;
  id: string;
  surface?: AppExtensionSurface;
};

export type AppExtensionStreamFrame =
  | { type: 'snapshot'; surfaces: AppExtensionSurface[] }
  | AppExtensionSurfaceEvent;

export interface AppExtensionCommandResult {
  command: string;
  args: string;
  result: unknown;
}
