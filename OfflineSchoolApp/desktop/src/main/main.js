// desktop/src/main/main.js
"use strict";

/**
 * The desktop application.
 *
 * ── What it is ────────────────────────────────────────────────────────────
 *
 * The same React console that runs in a browser, in a window, with a local
 * database behind it. Not a rewrite and not a port: web/dist is loaded as-is,
 * and the only thing that changes for it is what answers its HTTP calls.
 *
 * ── Where the data lives ─────────────────────────────────────────────────
 *
 * app.getPath("userData"), which on Windows is
 * %APPDATA%/school-desktop — outside the installation directory on purpose, so
 * an application update cannot touch the school's records and an uninstall does
 * not take them with it.
 *
 * ── Why the renderer gets no direct access to any of it ──────────────────
 *
 * contextIsolation on, nodeIntegration off, and a preload that exposes a small
 * named surface. The renderer runs the school's UI, but it also renders text
 * that came from the server and from other users — a pupil's name, an
 * announcement — and a renderer with Node in it turns any injection in that
 * text into a machine that reads the filesystem. The window gets to ask
 * questions; the main process decides how to answer them.
 */

const path = require("path");
const fs   = require("fs");

const { app, BrowserWindow, ipcMain, shell, dialog, protocol, net } = require("electron");

const store        = require("./db/store");
const { outbox, ownOutboxActions } = require("./db/outbox");
const { client }   = require("./sync/client");
const { engine }   = require("./sync/engine");
const { connectivity } = require("./sync/connectivity");
const localApi     = require("./api");
const appProtocol  = require("./appProtocol");
const { normaliseServerUrl, checkServer } = require("./serverAddress");
const { writeUnsentCopy, suggestedName } = require("./unsentCopy");
const logFile      = require("./logFile");

// app://school/ — the window's origin (appProtocol.js says why not file://).
// Privileges must be registered before the app is ready.
protocol.registerSchemesAsPrivileged([appProtocol.SCHEME]);

// ─────────────────────────────────────────────────────────────────────────────
// STARTUP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One window per installation.
 *
 * Two windows would mean two of everything the sync loop assumes is alone —
 * two pullers writing the same cursors, two pushers draining one queue. The
 * second launch focuses the first instead.
 */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
}

let db      = null;
let docs    = null;
let queue   = null;
let syncState = null;
let metaBag = null;
let api     = null;
let sync    = null;
let netWatch = null;   // the connectivity monitor (sync/connectivity.js)

/**
 * Who is signed in, as the window last told us.
 *
 * ── Why the main process needs this at all ────────────────────────────────
 *
 * Until now every local handler answered from the request alone: schoolId came
 * from the query string, and nothing depended on the caller. The approvals list
 * breaks that — it shows everything waiting to somebody who may decide, and only
 * their own requests to somebody who may not, because a person cannot approve
 * what they raised.
 *
 * ── Why it is trusted, and what that does and does not mean ───────────────
 *
 * The renderer supplies it, so it is not a security boundary and is not treated
 * as one. It decides what this machine DRAWS from its own mirror — a mirror that
 * already holds only what this user was permitted to pull. Every write still goes
 * to the server as a real request and is authorised there, so a renderer claiming
 * a capability it does not have gains nothing but a button that fails.
 *
 * Held in memory beside the token, never written to disk, and cleared on sign
 * out — for the same reason as the token: an office machine is shared, and the
 * next person to open the app is not necessarily the last one.
 */
let session = null;

const DB_FILE = () => path.join(app.getPath("userData"), "data", "school.db");

// The built web app. From a checkout: OfflineSchoolApp/web/dist. Packaged:
// resources/web/dist (electron-builder extraResources), the same relative path.
const WEB_DIST = path.join(__dirname, "..", "..", "..", "web", "dist");

/**
 * Open the database, or explain why not and stop.
 *
 * A failure here is not recoverable by carrying on: an app that runs without
 * its local database looks like it is working and silently has nowhere to put
 * the payment somebody is about to record. Better to say so and close.
 */
const openDatabase = () => {
  const file = DB_FILE();
  try {
    db        = store.open(file);
    syncState = store.state(db);
    metaBag   = store.meta(db);
    api       = client({ meta: metaBag });
    docs      = store.documents(db, { serverUrl: () => api.serverUrl() });
    docs.pinUnscopedToServer(api.serverUrl());
    queue     = outbox(db, { serverUrl: () => api.serverUrl() });
    queue.pinUnassignedToServer(api.serverUrl());

    console.log(`[db] ${file}`);
    console.log(`[db] installation ${metaBag.deviceCode()}`);

    sync = engine({
      docs, queue, state: syncState, client: api,
      // The engine sends only the signed-in account's queued requests.
      currentUser: () => session?.userId ?? null,
      // A super_admin has no school of their own and must name one, or the feed
      // sends them nothing. Everybody else's school comes from their token.
      schoolId: () => (session?.role === "super_admin" ? session.schoolId : null),
      // The cursors belong to this server and this school. No school yet (a
      // super_admin who has not entered one) is no scope, so nothing is reset.
      scope: () => (session?.schoolId ? `${api.serverUrl()}|${session.schoolId}` : null),
      marks: metaBag,
      // No collection list: the server decides what this caller may mirror, so
      // the desktop holds no copy of the feed table to drift from it.
      onChange: (status) => {
        // A cycle that could not reach the server puts the monitor on watch;
        // one that did takes it off.
        netWatch?.engineStatus(status.phase);
        // Pushed rather than polled, so a window can show "3 waiting to send"
        // without asking every second.
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send("sync:status", status);
        }
      },
    });

    /**
     * Noticing the connection come back, so a write that failed offline is
     * sent then rather than when its backoff (up to ten minutes) runs out.
     * Idle while online; while offline, net.isOnline() every few seconds (a
     * local check, no traffic) and, once that says yes and stays yes, the
     * server's /api/health. See sync/connectivity.js.
     */
    netWatch = connectivity({
      isOnline: () => net.isOnline(),
      probe: async () => {
        const url = api.serverUrl();
        if (!url) return false;
        return (await checkServer(url, (u, init) => net.fetch(u, init), 10_000)).ok;
      },
      // Only for somebody signed in: there is nothing to send otherwise.
      onReconnect: () => (session && api.hasToken() ? sync.reconnected() : null),
    });

    return true;
  } catch (err) {
    dialog.showErrorBox(
      "The local database could not be opened",
      `${err.message}\n\n${file}\n\n` +
      "The application cannot run without it. If this machine's disk is full " +
      "or the file is on a network share, that is the first thing to check."
    );
    return false;
  }
};

const createWindow = () => {
  const win = new BrowserWindow({
    width:  1400,
    height: 900,
    minWidth:  1024,
    minHeight: 640,
    // Shown only once there is something to look at, rather than a white
    // rectangle while the bundle parses.
    show: false,
    backgroundColor: "#F9FAFB",
    title: "School",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration:  false,
      sandbox: true,
    },
  });

  win.once("ready-to-show", () => win.show());

  // A link to somewhere else opens in the browser, not in here. A window that
  // can be navigated away from the app is a window that can be navigated to
  // somebody else's page while holding the app's session.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    const target = new URL(url);
    const here   = new URL(win.webContents.getURL() || "file:///");
    if (target.origin !== here.origin) {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });

  // ── What to load ────────────────────────────────────────────────────────
  //
  // The dev server when one is running, so the same React hot-reload workflow
  // survives; otherwise the built bundle next door. Nothing is copied or
  // duplicated — this reads web/dist directly, so a `vite build` in the web
  // package is immediately what the desktop shows.
  const devServer = process.env.VITE_DEV_SERVER_URL;
  const built     = path.join(WEB_DIST, "index.html");

  if (devServer) {
    console.log(`[window] ${devServer}`);
    win.loadURL(devServer);
    win.webContents.openDevTools({ mode: "detach" });
  } else if (fs.existsSync(built)) {
    // Served by the app:// scheme (registered in whenReady), not loadFile.
    console.log(`[window] ${appProtocol.ORIGIN}/ ← ${WEB_DIST}`);
    // A smoke run may start on a deep link, to prove the router takes it.
    const start = process.env.SCHOOL_DESKTOP_SMOKE && process.env.SCHOOL_DESKTOP_START_PATH
      ? process.env.SCHOOL_DESKTOP_START_PATH : "/";
    win.loadURL(`${appProtocol.ORIGIN}${start}`);
  } else {
    // Said plainly rather than showing a blank window, because this is the
    // first thing that will go wrong for anybody building this.
    dialog.showErrorBox(
      "The interface has not been built",
      "Expected to find:\n\n" + built + "\n\n" +
      "Run `npm run build` in OfflineSchoolApp/web first, or set " +
      "VITE_DEV_SERVER_URL to a running dev server."
    );
    app.quit();
  }

  return win;
};

// ─────────────────────────────────────────────────────────────────────────────
// WHAT THE WINDOW MAY ASK FOR
//
// Deliberately narrow, and shaped around what the renderer needs rather than
// around what the database can do. There is no "run this SQL" channel: the
// renderer is where server-supplied text is rendered, and a channel that
// executes arbitrary queries would make any injection in that text into a
// reader of the whole school's records.
// ─────────────────────────────────────────────────────────────────────────────

const registerHandlers = () => {
  // ── Facts about this installation ───────────────────────────────────────
  ipcMain.handle("app:info", () => ({
    platform:      process.platform,
    appVersion:    app.getVersion(),
    electron:      process.versions.electron,
    node:          process.versions.node,
    deviceCode:    metaBag.deviceCode(),
    dataDirectory: path.dirname(DB_FILE()),
    logFile:       path.join(app.getPath("logs"), "main.log"),
    schemaVersion: store.SCHEMA_VERSION,
  }));

  /**
   * The server contract, answered locally.
   *
   * This is what the window's axios adapter calls for every read. Returning null
   * means "not answered here", and the adapter then goes to the network exactly
   * as it always did — so an endpoint that has no local handler yet behaves
   * today the way it behaves in a browser.
   */
  ipcMain.handle("api:request", async (_e, req) => {
    // Awaited: the messaging handlers ask the server first (handlers/messages.js).
    // `server` and `offline` are for them — the copy they keep is scoped to
    // this account, and answers only when the server cannot.
    const result = await localApi.handle(req, {
      docs, meta: metaBag, queue, session, state: syncState,
      server:  api,
      offline: () => sync?.status().phase === "offline",
    });

    // Something was queued: try to send it immediately rather than waiting for
    // the interval. Online this makes an offline-capable write indistinguishable
    // from a direct one; offline it costs one failed connection attempt, which
    // the backoff then spaces out.
    if (result?.queued) void sync.cycle();

    return result;
  });

  /** Which routes are answered locally, for the diagnostics screen. */
  ipcMain.handle("api:routes", () => localApi.routes());

  // ── Reading the mirror ──────────────────────────────────────────────────
  ipcMain.handle("docs:get",   (_e, collection, id)            => docs.get(collection, id));
  ipcMain.handle("docs:find",  (_e, collection, filter, opts)  => docs.find(collection, filter, opts));
  ipcMain.handle("docs:count", (_e, collection, filter)        => docs.count(collection, filter));

  // ── Writing locally, and queueing the request that makes it real ────────
  //
  // One channel, because the two halves must not be separable. A document
  // written locally with no queued request is a change that will never reach
  // the school; a queued request with no local document is a screen that does
  // not show what the user just did. They commit together.
  // There was a write:local channel here, taking a document and a request from
  // the renderer. It is gone: api:request now covers it, and the difference
  // matters. With write:local the RENDERER decided what to store and what to
  // queue — so the shape of a locally-created payment was defined in the UI,
  // beside the form, where nothing could check it against the server's. Now a
  // write is described once, in the main process, next to the read handler that
  // has to agree with it and inside reach of the parity harness.

  // ── The state of the queue, for the UI to show ──────────────────────────
  /**
   * The summary, plus how many of the waiting rows belong to whoever is signed
   * in. The window needs that number in two places — "sign in again to send N"
   * and "you have N changes not yet sent" before signing out — and in both it
   * is this person's rows that matter: another account's queue is sent when
   * THEY sign in (the engine sends only the signed-in account's requests).
   */
  const summaryForSession = () => ({
    // userId: each stuck entry says whether it is this person's, so the panel
    // offers its buttons only on their own (ownOutboxActions below).
    ...queue.summary({ userId: session?.userId ?? null, serverUrl: api.serverUrl() }),
    mine: session?.userId
      ? db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE user_id = ? AND server_url = ?")
          .get(String(session.userId), api.serverUrl())?.n ?? 0
      : 0,
  });

  ipcMain.handle("outbox:summary", () => summaryForSession());
  ipcMain.handle("outbox:list",    () => session?.userId ? queue.all({ userId: session.userId }) : []);

  /**
   * Try again, Save a copy, Discard: on the signed-in account's own entries
   * only. Another account's, and an entry with no owner, are read-only — the
   * owner's decision, enforced here and not only by the panel hiding the
   * buttons (db/outbox.js ownOutboxActions). A refusal throws, and changes
   * nothing.
   */
  const ownActions = ownOutboxActions({
    queue, docs, state: syncState, currentUser: () => session?.userId ?? null,
  });

  ipcMain.handle("outbox:unblock", (_e, seq) => { ownActions.unblock(seq); return summaryForSession(); });
  /**
   * Save a copy of a blocked entry before it is discarded (unsentCopy.js).
   * The person chooses where; nothing is written without the dialog.
   */
  ipcMain.handle("outbox:saveCopy", async (e, seq) => {
    let row;
    try {
      row = ownActions.entryForCopy(seq);
    } catch (err) {
      return { ok: false, error: err.code ?? "REFUSED", message: err.message };
    }
    if (!row) return { ok: false, error: "NOT_FOUND" };
    const win = BrowserWindow.fromWebContents(e.sender);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath("documents"), suggestedName(row)),
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (canceled || !filePath) return { ok: false, cancelled: true };
    try {
      writeUnsentCopy(row, filePath);
      return { ok: true, path: filePath };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle("outbox:discard", (_e, seq) => {
    // The local rows this request wrote are undone with it (ownOutboxActions):
    // a created row removed, an edited one put back to the server's version.
    ownActions.discard(seq);
    return summaryForSession();
  });

  // ── Sync bookkeeping ────────────────────────────────────────────────────
  ipcMain.handle("sync:state",  () => syncState.all());
  ipcMain.handle("sync:status", () => sync.status());

  /**
   * The renderer hands over its access token.
   *
   * The main process cannot obtain one itself — signing in is the UI's job, and
   * refreshing it is the axios layer's. So the arrangement is: whenever the
   * renderer's token changes, it says so, and the engine either starts or stops
   * accordingly. Held in memory only; see sync/client.js.
   */
  ipcMain.handle("session:set", (_e, tokenValue, user = null) => {
    api.setToken(tokenValue);

    // Kept together with the token deliberately: a token without an identity
    // would let the sync loop run while the handlers had no idea whose data they
    // were drawing, and the two becoming inconsistent is the sort of thing that
    // shows one person another person's queue.
    session = tokenValue && user
      ? {
          userId:      String(user._id ?? user.id ?? ""),
          role:        user.role ?? null,
          schoolId:    user.schoolId ?? null,
          permissions: Array.isArray(user.permissions) ? user.permissions : [],
        }
      : null;

    console.log(
      `[session] ${session ? `${session.role} of school ${session.schoolId ?? "(none)"}` : "signed out"}` +
      ` — server ${api.serverUrl() || "(none)"}`
    );

    if (tokenValue) {
      sync.start();
      // Immediately, not on the next interval: somebody who has just signed in
      // is waiting to see their data.
      void sync.cycle();
    } else {
      sync.stop();
    }
    return sync.status();
  });

  /**
   * Which server this installation belongs to. Persisted.
   *
   * Every request the local mirror cannot answer, and all of sync, goes to it
   * (appProtocol.js, sync/client.js). Set from the first-run screen, or
   * shipped as the package default (package.json config.defaultServerUrl).
   */
  ipcMain.handle("server:get", () => api.serverUrl() || null);
  ipcMain.handle("server:set", async (_e, url) => {
    const normalised = normaliseServerUrl(url);
    if (!normalised.ok) return { ok: false, error: normalised.error };
    if (normalised.url === api.serverUrl()) return { ok: true, url: api.serverUrl() };
    await sync?.pause();
    api.setServerUrl(normalised.url);
    docs.setServerUrl(normalised.url);
    docs.pinUnscopedToServer(normalised.url);
    queue.pinUnassignedToServer(normalised.url);
    if (sync && session) {
      sync.start();
      void sync.cycle();
    }
    return { ok: true, url: api.serverUrl() };
  });
  /** Is there a school server at this address? Before it is saved. */
  ipcMain.handle("server:check", (_e, url) => checkServer(url, (u, init) => net.fetch(u, init)));

  /**
   * Sync now — a button. Also brings forward requests backing off only
   * because the network had failed: a person pressing it has a connection
   * in mind, and waiting out a ten-minute backoff is not what they asked for.
   */
  ipcMain.handle("sync:now", () => sync.syncNow());

  /**
   * The window's own online / offline events (preload.js). A hint only: an
   * "online" is confirmed against the server before anything is sent.
   */
  ipcMain.on("net:status", (_e, online) => netWatch?.signal(Boolean(online)));
};

// ─────────────────────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  // First, so the database path and everything after it reach the file.
  const logPath = logFile.install(app.getPath("logs"));
  console.log(`[app] ${app.getName()} ${app.getVersion()} — log ${logPath ?? "(not writable)"}`);

  if (!openDatabase()) { app.quit(); return; }

  registerHandlers();
  netWatch.start();

  protocol.handle("app", appProtocol.createAppProtocolHandler({
    distDir:   WEB_DIST,
    serverUrl: () => api?.serverUrl() || "",
    // Chromium's network stack: the machine's proxy and certificate settings,
    // as a browser on it would use.
    fetchImpl: (url, init) => net.fetch(url, { ...init, bypassCustomProtocolHandlers: true }),
    // Pupil photos for offline use (appProtocol.js photoCache) — beside the
    // mirror database, which already holds the same pupils' records.
    photoCacheDir: path.join(app.getPath("userData"), "data", "photos"),
  }));

  createWindow();

  // A smoke mode, so a build can be checked without a person watching. Opens
  // everything the real launch opens, then leaves.
  //
  // The result goes to a WRITABLE directory, chosen at runtime. It used to be
  // written beside the source, which is fine from a checkout and impossible in
  // an installed build: there the app lives inside resources/app.asar, a
  // read-only archive, so the smoke that exists to verify a package was the one
  // thing a package could not run.
  if (process.env.SCHOOL_DESKTOP_SMOKE) {
    const out = app.isPackaged
      ? path.join(app.getPath("temp"), "school-desktop-smoke.txt")
      : path.join(__dirname, "..", "..", "smoke-result.txt");

    setTimeout(async () => {
      const win = BrowserWindow.getAllWindows()[0];

      // What the window itself sees: where it is, whether the app rendered,
      // and what a request from the page to /api gets — through app://, to the
      // server (or 503 NO_SERVER with none set). The proof the packaged app
      // reaches its server, which a window merely existing never was.
      let renderer = "-";
      if (win) {
        try {
          renderer = JSON.stringify(await win.webContents.executeJavaScript(`(async () => {
            const health = await fetch("/api/health").then(
              async (r) => ({ status: r.status, body: (await r.text()).slice(0, 120) }),
              (e) => ({ error: String(e) }));
            // What axios actually uses in the window, and a write with a body.
            const xhr = await new Promise((done) => {
              const x = new XMLHttpRequest();
              x.open("GET", "/api/health");
              x.onload  = () => done({ status: x.status });
              x.onerror = () => done({ error: "network error" });
              x.send();
            });
            const post = await fetch("/api/echo", { method: "POST",
              headers: { "content-type": "application/json" }, body: JSON.stringify({ probe: 1 }) }).then(
              async (r) => ({ status: r.status, body: (await r.text()).slice(0, 120) }),
              (e) => ({ error: String(e) }));
            return { href: location.href, xhr, post,
                     mounted: (document.getElementById("root")?.childElementCount || 0) > 0,
                     text: document.body.innerText.replace(/\\s+/g, " ").slice(0, 160),
                     health };
          })()`));
        } catch (err) { renderer = `FAILED — ${err.message}`; }
      }

      // How many routes the local API registered. This is the line that proves
      // the shared modules resolved: every handler requires at least one of
      // them at load, so a broken path in a packaged build shows up here as a
      // smaller number or a crash rather than as a screen quietly going to the
      // network for everything.
      let routes = "FAILED";
      try { routes = String(localApi.routes().length); } catch (err) { routes = `FAILED — ${err.message}`; }

      fs.writeFileSync(out, [
        `packaged       ${app.isPackaged}`,
        `electron       ${process.versions.electron}`,
        `node           ${process.versions.node}`,
        `database       ${fs.existsSync(DB_FILE()) ? "opened" : "MISSING"}`,
        `device         ${metaBag.deviceCode()}`,
        `window         ${win ? "created" : "MISSING"}`,
        `title          ${win ? JSON.stringify(win.getTitle()) : "-"}`,
        `url            ${win ? win.webContents.getURL().slice(0, 160) : "-"}`,
        `local routes   ${routes}`,
        `renderer       ${renderer}`,
        `schema         ${store.SCHEMA_VERSION}`,
        `result file    ${out}`,
      ].join("\n") + "\n");

      // Printed as well: in a packaged run the file is in the temp directory and
      // nothing else says where.
      console.log(`[smoke] wrote ${out}`);
      app.quit();
    }, Number(process.env.SCHOOL_DESKTOP_SMOKE) || 4000);
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Closing the last window ends the app on every platform including macOS.
// This is a single-purpose tool for one machine in a school office, not
// something anybody wants living in a dock with no window.
app.on("window-all-closed", () => app.quit());

app.on("before-quit", () => {
  try { netWatch?.stop(); } catch { /* nothing useful to do while exiting */ }
  try { sync?.stop(); } catch { /* nothing useful to do while exiting */ }
  // Give an in-progress sync cycle a moment to finish before closing the
  // database. Without this, SQL operations on the closed handle throw into
  // the engine's catch block. 2 seconds is enough for any in-flight HTTP
  // request to complete or time out on a local network.
  const closeDb = () => {
    try { db?.close(); } catch { /* nothing useful to do while exiting */ }
  };
  setTimeout(closeDb, 2000);
});
