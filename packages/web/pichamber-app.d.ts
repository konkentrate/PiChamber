/**
 * Types for PiChamber app extensions, API version 1.
 *
 * An app extension is a folder with `pichamber-app.json` and an ESM server
 * entry exporting `activate(api)`; it may also ship an `agent` entry loaded
 * into PiChamber sessions as a Pi extension. This file imports nothing, so an
 * extension can copy it next to its code or read it from `@pi-chamber/web/pichamber-app`.
 *
 *   import type { PiChamberAppApi } from '@pi-chamber/web/pichamber-app';
 *   export default async function activate(api: PiChamberAppApi) {
 *     await api.ui.panel.register({
 *       id: 'main', title: 'Hello',
 *       body: { blocks: [{ component: 'markdown', props: { body: 'Hi' } }] },
 *     });
 *   }
 */

/** The `component` / `props` block vocabulary shared with Pi extension cards and panels. */
export type PiChamberAppTone = 'info' | 'success' | 'warning' | 'error' | 'neutral';

export interface PiChamberAppRow {
  label: string;
  value: string;
  tone?: PiChamberAppTone;
}

export interface PiChamberAppStep {
  kind?: 'tool' | 'text';
  text: string;
  state?: 'failed' | 'working';
}

/** A command action in an `actions` block. It runs this app extension's command route. */
export interface PiChamberAppCommandAction {
  label: string;
  command: string;
  args?: string;
  variant?: 'default' | 'outline' | 'ghost';
  icon?: string;
  disabled?: boolean;
  loading?: boolean;
  confirm?: string;
  promptForArgs?: { label?: string; placeholder?: string };
}

/**
 * An open action in an `actions` block. App extension panels have no session
 * panel opener, so open actions are not drawn there; use a command instead.
 */
export interface PiChamberAppOpenAction {
  label: string;
  open: { panel: string; item?: string };
  variant?: 'default' | 'outline' | 'ghost';
  icon?: string;
  disabled?: boolean;
}

export type PiChamberAppAction = PiChamberAppCommandAction | PiChamberAppOpenAction;

type PiChamberAppCardBody =
  | { component: 'markdown'; props: { body: string } }
  | { component: 'kv'; props: { rows: PiChamberAppRow[] } }
  | { component: 'list'; props: { items: PiChamberAppRow[] } }
  | { component: 'table'; props: { columns: string[]; rows: string[][] } }
  | { component: 'progress'; props: { label?: string; value: number; max?: number } }
  | { component: 'badges'; props: { items: Array<{ label: string; tone?: PiChamberAppTone } | string> } }
  | { component: 'code'; props: { language?: string; code: string } }
  | { component: 'steps'; props: { steps: PiChamberAppStep[] } };

export interface PiChamberAppPanelItem {
  id: string;
  title: string;
  description?: string;
  meta?: string;
  status?: { label?: string; tone?: PiChamberAppTone; state?: 'done' | 'failed' | 'working' | 'waiting' | 'stopped' };
  icon?: string | { provider: string };
  number?: number;
  progress?: number;
  step?: string;
  detail?: PiChamberAppBlock[];
}

/** One block in a panel body. Shared limits: 200 blocks, 500 items, depth 4, 8 actions. */
export type PiChamberAppBlock =
  | PiChamberAppCardBody
  | { component: 'section'; props: { title: string; count?: number; collapsed?: boolean; blocks: PiChamberAppBlock[] } }
  | { component: 'items'; props: { layout?: 'list' | 'cards'; items: PiChamberAppPanelItem[] } }
  | { component: 'actions'; props: { actions: PiChamberAppAction[] } };

/** `window.pichamber` inside an app extension's sandboxed HTML page. */
export interface PiChamberAppPage {
  /** Current `body.data`, seeded before the page's scripts run. */
  readonly data: unknown;
  /** Currently null for app extension HTML panels; list/detail is only wired for block bodies today. */
  readonly item: string | null;
  /** Called now with data when present, then on every change. Returns an unsubscribe. */
  onData(callback: (data: unknown) => void): () => void;
  /** Present for parity with Pi extension pages; not wired to a list/detail selection on app extension HTML today. */
  onItem(callback: (item: string | null) => void): () => void;
  /**
   * Run one of this app extension's registered commands. Honoured only right
   * after a click or key action inside the page; resolves with the command's
   * `result` value, or rejects when it did not run.
   */
  run(command: string, args?: string): Promise<unknown>;
  /** Present for parity with Pi extension pages; no-op on app extension HTML today. */
  open(panel: string, item?: string): void;
}

export type PiChamberAppPanelBody =
  | { blocks: PiChamberAppBlock[] }
  | { html: string; data?: unknown };

/** A right-rail panel declared with `api.ui.panel.register`. */
export interface PiChamberAppPanel {
  /** Lowercase letters, digits and dashes, up to 40. */
  id: string;
  /** Up to 40 characters, cleaned to one line. */
  title: string;
  /** Optional icon name; unknown names fall back to the puzzle icon. */
  icon?: string | null;
  /** Up to 24 characters, shown as the rail description/tooltip. */
  badge?: string | null;
  /** 0 to 999, drawn on the rail item unless `attention` is set. */
  count?: number | null;
  /** A warning/error dot on the rail item; replaces the count badge while set. */
  attention?: 'warning' | 'error' | null;
  /** Blocks, or a sandboxed HTML page (up to 256,000 characters) with optional JSON data. */
  body: PiChamberAppPanelBody;
}

/** Patch passed to `api.ui.panel.update`; fields merge over the current panel. */
export interface PiChamberAppPanelPatch {
  id?: string;
  title?: string;
  icon?: string | null;
  badge?: string | null;
  count?: number | null;
  attention?: 'warning' | 'error' | null;
  /**
   * Replaces the whole body. `{ data }` alone updates an existing HTML panel's
   * data without reloading the page; it throws when the panel has no HTML body.
   */
  body?: PiChamberAppPanelBody | { data: unknown };
}

export interface PiChamberAppPublishedPanel extends PiChamberAppPanel {
  extensionId: string;
}

export interface PiChamberAppStorage {
  get(key: string): Promise<unknown>;
  /** Stores a plain JSON value (serialized through JSON; `undefined` becomes null). */
  set(key: string, value: unknown): Promise<true>;
  delete(key: string): Promise<boolean>;
}

export interface PiChamberAppUi {
  panel: {
    register(panel: PiChamberAppPanel): Promise<PiChamberAppPublishedPanel>;
    update(id: string, patch: PiChamberAppPanelPatch): Promise<PiChamberAppPublishedPanel>;
    remove(id: string): Promise<boolean>;
  };
}

export interface PiChamberAppCommandContext {
  extensionId: string;
  command: string;
}

export interface PiChamberAppCommands {
  /**
   * Register a command that a panel action or HTML page can run. `name` may
   * have one leading `/`; the stored name matches `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`.
   * `args` is one trimmed line, at most 2,000 characters.
   */
  register(
    name: string,
    handler: (args: string, context: PiChamberAppCommandContext) => unknown | Promise<unknown>,
  ): Promise<{ name: string }>;
}

/** The frozen object passed to the server entry's `activate(api)`. */
export interface PiChamberAppApi {
  readonly storage: PiChamberAppStorage;
  readonly ui: PiChamberAppUi;
  readonly commands: PiChamberAppCommands;
}

/** Server entry default export: awaited by the host; may return a cleanup function. */
export type PiChamberAppServer = (
  api: PiChamberAppApi,
) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;

/** Second argument passed to the optional agent entry's default export. */
export interface PiChamberAppAgentContext {
  readonly id: string;
}

/**
 * Optional agent entry default export. It is loaded as a Pi extension factory
 * into PiChamber sessions while this app extension is enabled, so it can use
 * the normal Pi extension API (`pi.registerTool`, `pi.registerCommand`, events).
 */
export type PiChamberAppAgent = (pi: unknown, app: PiChamberAppAgentContext) => void | Promise<void>;
