export type RedlinezMode = 'off' | 'dev' | 'team' | 'public';

export interface RedlinezUser {
  id?: string | number;
  name?: string;
  email?: string;
}

export interface RedlinezOptions {
  /** off | dev | team | public. Default: `dev` when NODE_ENV is development, otherwise `off`. In production builds `dev` is treated as `off`. */
  mode?: RedlinezMode;
  /** Where marks are sent. Default: http://localhost:4480 in dev mode. */
  serverUrl?: string;
  /** Public project key from your Redlinez server. Not needed for a local server. */
  projectKey?: string;
  /** The signed-in person, attached to each mark. */
  user?: RedlinezUser | null;
  /** HMAC-SHA256 (hex) of `user.id` made on your backend with the project secret; marks the identity as verified. */
  userSignature?: string;
  /** `false` hides the overlay; `true` shows it in team mode without an invite link (for example for staff). */
  enabled?: boolean;
  /** Team invite token. Normally picked up from `?redlinez=<token>` in the URL. */
  invite?: string;
  /** Keyboard shortcut that starts marking. Default `alt+shift+r`. Pass `''` to turn it off. */
  hotkey?: string;
  /** Corner the button starts in. Default `right`. People can drag it anywhere; the spot is remembered per browser. */
  position?: 'right' | 'left';
  /** Text on the button. Default `Redline`. */
  label?: string;
  /** Replace typed text in inputs with dots in screenshots. Default `true`. Password fields are always masked. */
  maskInputs?: boolean;
  /** Capture a screenshot with each submission. Default `true`. */
  screenshot?: boolean;
  /** Build details attached to each mark, for example `{ commit, branch, version }`. */
  build?: { commit?: string; branch?: string; version?: string; env?: string };
  onSent?: (result: { id: string; approved: boolean; marks: number; notice?: string }) => void;
  onError?: (error: Error) => void;
}

export interface PendingSubmission {
  clientId: string;
  createdAt: number;
  attempts: number;
  lastError: string | null;
  payload: Record<string, unknown>;
}

export interface RedlinezInstance {
  open(): void;
  /** Open marking mode with the history panel showing. */
  history(): void;
  close(): void;
  /** Try to send everything saved in this browser now. */
  flush(): Promise<{ sent: { clientId: string; result: unknown }[]; failed: number; left: number }>;
  /** Submissions saved in this browser that the server has not confirmed yet. */
  pending(): Promise<PendingSubmission[]>;
  setUser(user: RedlinezUser | null | undefined, signature?: string): void;
  /** Whether a screenshot is taken with each submission (the prop, unless the website's server setting is Off). */
  readonly screenshots: boolean;
  destroy(): void;
  readonly active: boolean;
}

export const SDK_VERSION: string;
export const LOCAL_SERVER: string;
export const CLOUD_SERVER: string;

/**
 * Checks the mode and the server's settings, then mounts the overlay. Resolves to null when feedback is off,
 * when `isCancelled()` returns true once the config has loaded, or when a newer call has started meanwhile
 * (only the newest call mounts, so React Strict Mode's double effects cannot leave the page without a widget).
 */
export function initRedlinez(options?: RedlinezOptions, isCancelled?: () => boolean): Promise<RedlinezInstance | null>;
/** Mounts the overlay immediately, without asking the server. */
export function mountRedlinez(options?: RedlinezOptions): RedlinezInstance | null;
export function fetchRemoteConfig(options: { serverUrl: string; projectKey?: string; invite?: string }): Promise<{ enabled: boolean; mode: RedlinezMode | null } | null>;
