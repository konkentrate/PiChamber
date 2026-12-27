import type { PiChamberBlock, PiChamberPanelItem } from './pichamber.js';

export type AppJson = null | boolean | number | string | AppJson[] | { [key: string]: AppJson };

export interface AppManifest {
  apiVersion: 1;
  id: string;
  title: string;
  description?: string;
  panels: Array<{ id: string; title: string; icon?: string }>;
}

/** A button calls a named action on this panel only. */
export interface AppButton {
  label: string;
  action: string;
  input?: AppJson;
}

/** A provider quota window, with percentages in the 0..100 range. */
export interface AppUsageWindow {
  label: string;
  percent: number;
  /** Remaining time until reset, without a UI label. */
  resets?: string;
  /** Optional usage-rate estimate, without a UI label. */
  estimate?: string;
}

/** A compact fact in a provider usage card. */
export interface AppUsageDetail {
  label: string;
  value: string;
}

/** A first-party provider usage card; the client supplies the native styling and logo. */
export interface AppUsageCard {
  component: 'usage-card';
  props: {
    title: string;
    provider?: string;
    description?: string;
    message?: string;
    windows?: AppUsageWindow[];
    details?: AppUsageDetail[];
  };
}

/** Blocks share PiChamber's visual vocabulary, not its Pi command actions. `usage-card` is app-only. */
export type AppBlock =
  | Exclude<PiChamberBlock, { component: 'section' | 'items' | 'actions' }>
  | AppUsageCard
  | { component: 'section'; props: { title: string; count?: number; collapsed?: boolean; layout?: 'stack' | 'cards'; blocks: AppBlock[] } }
  | { component: 'items'; props: { layout?: 'list' | 'cards'; items: Array<Omit<PiChamberPanelItem, 'detail'> & { detail?: AppBlock[] }> } };

export type AppView =
  | { kind: 'blocks'; blocks: AppBlock[]; buttons?: AppButton[] }
  | { kind: 'html'; html: string; data?: AppJson };

type MaybePromise<T> = T | Promise<T>;

export interface AppAction {
  /** Inspect untrusted JSON. Return true only if it matches this action's input contract. */
  validate(input: AppJson): boolean;
  run(input: AppJson): MaybePromise<AppJson | void>;
}

/** The default export of a trusted server-side app.mjs module. */
export interface PiChamberApp {
  panels: Record<string, {
    read(): MaybePromise<AppView>;
    actions?: Record<string, AppAction>;
  }>;
}

/** The window.pichamberApp bridge inside an app's offline HTML frame. */
export interface PiChamberAppPage {
  readonly data: AppJson;
  onData(callback: (data: AppJson) => void): () => void;
  /** Requires a recent gesture inside this view. Only declared local actions are available. */
  invoke(action: string, input?: AppJson): Promise<AppJson>;
}
