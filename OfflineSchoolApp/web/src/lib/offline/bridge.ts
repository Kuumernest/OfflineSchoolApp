// web/src/lib/offline/bridge.ts
//
// The desktop application, as the web app sees it.
//
// ── Why this file exists at all ───────────────────────────────────────────
//
// The same bundle runs in a browser and inside Electron. In the browser there is
// no window.school and every one of these is unavailable; on the desktop they
// are the local database and the outbox. One typed accessor, checked once, keeps
// that difference out of every other file — the alternative is `(window as any)`
// scattered through the app, each occurrence its own small lie about what is
// guaranteed to be there.

/** The school server address, checked or saved (desktop serverAddress.js). */
export type ServerAddressResult = { ok: true; url: string } | { ok: false; url?: string; error: string };

/** What the request layer needs to know about a locally-answered call. */
export interface LocalResponse {
  status: number;
  data:   unknown;
}

export interface OutboxEntry {
  seq:         number;
  method:      string;
  path:        string;
  status:      string;
  attempts:    number;
  last_status: number | null;
  last_code?:  string | null;
  last_error:  string | null;
  created_at:  string;
}

export interface OutboxSummary {
  pending: number;
  blocked: number;
  /**
   * Rows (waiting or blocked) that belong to the signed-in account — the ones
   * signing in again would send, and signing out would leave behind. 0 with
   * nobody signed in. Absent from a main process older than this field.
   */
  mine?:   number;
  /** Rows pinned to another configured server, preserved until switching back. */
  otherServers?: number;
  /** Legacy rows whose server was not recorded and could not be inferred. */
  unknownServer?: number;
  /**
   * `owner`: whose the entry is for the account signed in — only "mine" may be
   * discarded, retried or copied (the main process refuses the rest). Absent
   * from a main process older than the field.
   */
  stuck:   Array<{
    seq: number; method: string; path: string; last_status: number | null;
    last_code?: string | null; last_error: string | null;
    owner?: "mine" | "other" | "none";
  }>;
  head:    OutboxSummary["stuck"][number] | null;
}

export interface SyncStatus {
  phase:       "idle" | "pushing" | "pulling" | "offline" | "error" | "blocked" | "unauthenticated";
  /** "done" once a full pull has finished for this server and school. */
  initialSync?: "pending" | "done";
  /** The last pull stopped at the page ceiling; the next cycle continues it. */
  morePending?: boolean;
  lastCycleAt: string | null;
  /**
   * The last pull the server answered, for this server and school; survives a
   * restart. Drives the 21/30-day notice (config/offlinePeriod.ts). Absent from
   * a main process older than this field.
   */
  lastSyncedAt?: string | null;
  lastError:   string | null;
  pushed:      number;
  pulled:      number;
  refused?:    Array<{ collection: string; reason: string; permission?: string }>;
  heldBack?:   string[];
  /**
   * The server answered 401 to this machine's token. "unauthenticated" alone
   * also covers "no token handed over yet"; only this one needs a person to
   * sign in again (engine.js).
   */
  sessionRejected?: boolean;
}

/**
 * What the main process needs to know about the signed-in user.
 *
 * Structurally the auth store's AuthUser, declared separately so this file does
 * not depend on the store — the bridge is the boundary and should not import
 * across it.
 */
export interface AuthUserLike {
  _id:          string;
  role:         string;
  schoolId:     string;
  permissions?: string[];
}

export interface DesktopInfo {
  platform:      string;
  appVersion:    string;
  electron:      string;
  node:          string;
  deviceCode:    string;
  dataDirectory: string;
  logFile?:      string;
  schemaVersion: number;
}

interface SchoolBridge {
  isDesktop: true;
  info:   () => Promise<DesktopInfo>;
  api:    {
    request: (req: { method: string; path: string; query: Record<string, string>; body?: unknown })
      => Promise<LocalResponse | null>;
    routes: () => Promise<string[]>;
  };
  docs: {
    get:   (collection: string, id: string) => Promise<unknown>;
    find:  (collection: string, filter?: unknown, opts?: unknown) => Promise<unknown[]>;
    count: (collection: string, filter?: unknown) => Promise<number>;
  };
  outbox: {
    summary: () => Promise<OutboxSummary>;
    list:    () => Promise<OutboxEntry[]>;
    unblock: (seq: number) => Promise<OutboxSummary>;
    discard: (seq: number) => Promise<OutboxSummary>;
    saveCopy: (seq: number) => Promise<{ ok: true; path: string } | { ok: false; cancelled?: boolean; error?: string; message?: string }>;
  };
  sync: {
    state:    () => Promise<Array<{ collection: string; cursor: string | null; last_pull_at: string | null; last_error: string | null }>>;
    status:   () => Promise<SyncStatus>;
    now:      () => Promise<SyncStatus>;
    setToken: (token: string | null, user?: AuthUserLike | null) => Promise<SyncStatus>;
    onStatus: (handler: (status: SyncStatus) => void) => () => void;
  };
  server: {
    get:   () => Promise<string | null>;
    set:   (url: string) => Promise<ServerAddressResult>;
    check: (url: string) => Promise<ServerAddressResult>;
  };
}

declare global {
  interface Window { school?: SchoolBridge }
}

/**
 * The bridge, or null in a browser.
 *
 * Read through a function rather than exported as a constant: the preload script
 * runs before the bundle, so it is always present by the time anything calls
 * this — but a module-level constant would capture the value at import time and
 * that ordering is not something to depend on.
 */
export const desktop = (): SchoolBridge | null =>
  (typeof window !== "undefined" && window.school?.isDesktop) ? window.school : null;

/** Is this the desktop build? The one question most callers have. */
export const isDesktop = (): boolean => desktop() !== null;
