// desktop/src/main/sync/engine.js
"use strict";

/**
 * Getting the local mirror and the server to agree.
 *
 * ── Push before pull, always ──────────────────────────────────────────────
 *
 * The order is not a preference. Pulling first would fetch the server's copy of
 * a document this machine has already changed but not yet sent, and the merge
 * would then have to choose between two versions with no way to know that ours
 * is newer. Pushing first removes the question: by the time a page arrives, our
 * write has either been accepted — so the server's version IS the newer one and
 * taking it is correct — or refused, in which case it is sitting blocked in the
 * outbox, dependent writes stay held, and merge() leaves the local row alone.
 *
 * ── One cycle at a time ───────────────────────────────────────────────────
 *
 * Two overlapping cycles would push the same queued request twice and write the
 * same cursor from two places. The server would survive it — the requests are
 * idempotent — but the second push would see a queue the first has already
 * emptied and log failures for work that succeeded.
 *
 * ── What it does not do ───────────────────────────────────────────────────
 *
 * Resolve conflicts. There is no field-level merge, no last-write-wins, no
 * vector clocks. A document is either the server's or this machine's, decided by
 * whether our write reached it. That is a small enough answer to hold in your
 * head, and for this domain it is also the right one: two people editing the
 * same pupil's name in the same hour is rare, and a wrong automatic merge of a
 * fee payment is much worse than a refusal somebody has to look at.
 */

const { SyncError } = require("./client");

/** Between cycles when nothing is waiting. */
const IDLE_INTERVAL_MS = 60_000;

/** After a cycle that could not reach the server. */
const OFFLINE_INTERVAL_MS = 15_000;

/** How many pages of one collection to take in a single cycle. */
const MAX_PAGES_PER_CYCLE = 40;

/**
 * After a cycle that stopped at the page ceiling with more still to come. A
 * first sync of a large school is exactly that, and waiting the idle minute
 * between each forty pages kept the screens half-filled for no reason.
 */
const CONTINUE_INTERVAL_MS = 1_000;

const findVersionedDocument = (value, id) => {
  if (!id || !value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findVersionedDocument(item, id);
      if (found) return found;
    }
    return null;
  }
  if (String(value._id ?? value.id ?? "") === String(id ?? "") &&
      typeof value.updatedAt === "string") {
    return value;
  }
  for (const item of Object.values(value)) {
    const found = findVersionedDocument(item, id);
    if (found) return found;
  }
  return null;
};

/**
 * @param feedCollections  Optional. Leave it out — see the note in pull().
 * @param schoolId         The school to ask for, for a super_admin only (who has
 *                         none of their own). Null for everybody else.
 * @param scope            Which server and school the cursors belong to, as one
 *                         string. When it changes, the cursors are dropped.
 * @param marks            Somewhere to remember the scope and whether a first
 *                         full pull has finished for it (store.meta). Optional:
 *                         without it neither is tracked.
 */
const engine = ({
  docs, queue, state, client, feedCollections = null, onChange = () => {}, currentUser = () => null,
  schoolId = () => null, scope = () => null, marks = null,
}) => {
  let running  = false;
  let timer    = null;
  let stopped  = false;
  const whenIdle = [];

  /** The last thing that happened, for the UI to render. */
  let status = {
    phase:      "idle",   // idle | pushing | pulling | offline | error | blocked | unauthenticated
    // "done" once a full pull has finished for the current server and school;
    // "pending" before that. See initialSync() below.
    initialSync: "pending",
    lastCycleAt: null,
    // Last SUCCESSFUL pull for this server and school (see lastSyncedAt()).
    lastSyncedAt: null,
    lastError:   null,
    pushed:      0,
    pulled:      0,
    // "unauthenticated" means two different things: nobody has handed this
    // machine a token (signed out, or the window has not said yet), or the
    // server answered 401 to the one it holds. Only the second needs a person
    // to sign in again, and the window has no other way to tell them apart.
    sessionRejected: false,
  };

  /**
   * Has this machine ever finished a full pull for the server and school it is
   * signed in to?
   *
   * "pending" is the state in which every screen is empty for a reason that is
   * not "the school has nothing": the mirror has simply not been filled yet, or
   * filling it failed. The window shows that instead of empty lists.
   */
  const initialSync = () => {
    if (!marks) return "done";
    const current = scope();
    // No school (a super_admin on the platform pages): nothing to wait for.
    if (!current) return "done";
    return marks.get("initialSyncFor") === current ? "done" : "pending";
  };

  /**
   * Cursors belong to one server and one school. Drop them when either changes.
   *
   * Previously nothing did: pointing an installation at another server, or a
   * second school signing in on the same machine, carried on from the old
   * positions and silently skipped everything older.
   */
  const checkScope = () => {
    if (!marks) return;
    const current = scope();
    if (!current) return;
    if (marks.get("syncScope") === current) return;
    state.clear();
    marks.set("syncScope", current);
    console.log(`[sync] new scope ${current}: starting the pull from the beginning`);
  };

  /**
   * When this machine last completed a pull from the server, for the current
   * server and school — the clock the 30-day offline period runs on (the
   * window warns from day 21, web/src/config/offlinePeriod.ts).
   *
   * lastCycleAt is not it: a cycle that failed sets that too. Kept in marks so
   * it survives a restart (a machine offline for three weeks is restarted many
   * times in between), and tied to the scope so another school's sync never
   * counts. Null when unknown.
   */
  let lastSyncedMemo = null; // { scope, at } when there are no marks
  const lastSyncedAt = () => {
    const current = scope();
    if (!marks) return lastSyncedMemo && lastSyncedMemo.scope === current ? lastSyncedMemo.at : null;
    if (!current || marks.get("lastSyncedFor") !== current) return null;
    return marks.get("lastSyncedAt") || null;
  };
  const markSynced = (at) => {
    const current = scope();
    if (!marks) { lastSyncedMemo = { scope: current, at }; return; }
    if (!current) return;
    marks.set("lastSyncedFor", current);
    marks.set("lastSyncedAt", at);
  };

  const publish = (next) => {
    status = { ...status, ...next, initialSync: initialSync(), lastSyncedAt: lastSyncedAt() };
    onChange(status);
  };

  // ── PUSH ────────────────────────────────────────────────────────────────

  /**
   * Send what is waiting, oldest first. Permanent refusals hold dependent
   * writes, while independent requests continue; transient failures stop the
   * line until their retry is due.
   *
   * @returns {Promise<{sent:number, stopped:string|null}>}
   */
  const push = async () => {
    let sent = 0;

    // Re-read each time rather than iterating one snapshot: a success removes an
    // entry and a failure may block the queue, so the batch after this one is a
    // different batch.
    for (;;) {
      // Only the signed-in account's requests. See migration 4 in db/schema.js.
      const batch = queue.nextBatch(1, {
        userId: currentUser(),
        serverUrl: client.serverUrl(),
      });
      if (!batch.length) {
        return {
          sent,
          stopped: queue.hasBlocked({ userId: currentUser(), serverUrl: client.serverUrl() })
            ? "blocked"
            : null,
        };
      }

      const item = batch[0];

      try {
        const answer = await client.replay(item);
        const versionedDoc = findVersionedDocument(answer, item.doc_id);
        if (versionedDoc?.updatedAt && typeof queue.advanceIfMatch === "function") {
          queue.advanceIfMatch(item.seq, {
            collection: item.collection,
            docId: item.doc_id,
            userId: item.user_id,
            serverUrl: item.server_url,
            updatedAt: versionedDoc.updatedAt,
          });
        }
        // Every version-checked row the request changed as a side effect, as the
        // server lists them (backend db/plugins/syncVersions.js): marks move
        // their exam subject, a coefficient moves every exam subject of the
        // subject, thresholds move the school. A later queued edit to any of
        // them must carry the new version, or this machine's own edit comes
        // back 412.
        if (typeof queue.advanceIfMatch === "function" && Array.isArray(answer?.syncVersions)) {
          for (const v of answer.syncVersions) {
            if (!v?.collection || !v?._id || !v?.updatedAt) continue;
            queue.advanceIfMatch(item.seq, {
              collection: v.collection,
              docId: v._id,
              userId: item.user_id,
              serverUrl: item.server_url,
              updatedAt: v.updatedAt,
            });
          }
        }

        // Rows the request changed besides its own (setting a default template
        // clears the old default): their new versions are in the answer too, and
        // a later queued edit to one of them must carry it, or this machine's
        // own edit comes back 412.
        if (typeof queue.advanceIfMatch === "function") {
          for (const extra of item.extraDocs ?? []) {
            if (!extra?.collection || !extra?.docId) continue;
            const version = findVersionedDocument(answer, extra.docId);
            if (!version?.updatedAt) continue;
            queue.advanceIfMatch(item.seq, {
              collection: extra.collection,
              docId: extra.docId,
              userId: item.user_id,
              serverUrl: item.server_url,
              updatedAt: version.updatedAt,
            });
          }
        }

        // The server has it. The local rows are no longer provisional.
        queue.markSent(item.seq);

        // Rows this request changed besides the primary — see the note on
        // extra_docs in schema.js. Settled FIRST so that an exception thrown
        // while taking the response's copy below cannot leave them pending: a
        // pending row is never overwritten by a pull, so it would disagree with
        // the server permanently rather than until the next cycle.
        //
        // ── Settled only by the LAST queued write to a row ─────────────────
        //
        // Two edits to one pupil queued, the first accepted and the second
        // still waiting: settling on the first cleared the pending flag, so
        // the pull in this same cycle overwrote the screen with the server's
        // copy — the FIRST edit — while the second was still queued. While
        // another request for the row is queued it stays pending and keeps
        // showing the latest local change; the server's answer is kept under
        // it (rebase), which is what a discard of the later write restores.
        for (const extra of item.extraDocs ?? []) {
          if (!extra?.collection || !extra?.docId) continue;
          if (!queue.queuedFor(extra.collection, extra.docId)) docs.settle(extra.collection, extra.docId);
        }

        const stillQueued = Boolean(item.collection && item.doc_id) && queue.queuedFor(item.collection, item.doc_id);
        if (stillQueued) {
          const stored = answer?.data ?? answer?.admin ?? answer?.teacher ?? null;
          if (stored && String(stored._id ?? stored.id) === String(item.doc_id)) {
            docs.rebase(item.collection, item.doc_id, stored);
          }
        } else if (item.collection && item.doc_id) {
          docs.settle(item.collection, item.doc_id);

          /**
           * ── Correcting the local guess from the server's answer ────────────
           *
           * The server fills in things the client could not know, and a receipt
           * number is exactly that: without this the mirror keeps the number it
           * invented and the bursar's printed paper does not match the record.
           *
           * ── This copy is transient, and that matters ───────────────────────
           *
           * A write response is not shaped like a feed document. The feed sends
           * lean Mongo rows; an endpoint returns a mongoose document, and
           * FeePayment sets toJSON: { virtuals: true } with isReversal and
           * isReversed declared on it — so the response carries three keys
           * (those two and the id virtual) that no feed document has.
           *
           * They land in the mirror and are replaced by the pull in this same
           * cycle, which is what push-before-pull is for. So the mirror's shape
           * between the two halves is not something to depend on, and nothing
           * does: the reads answer from whatever the row holds.
           *
           * Filtering them out here was tried and reverted. The only rule that
           * needs no list of virtuals is "keep the keys the local guess already
           * had" — and that drops the receipt number in the case where the
           * server issues one the client never had, which is the very reason
           * this copy is taken. A narrower fix belongs on the server, where the
           * write response and the feed could be made to agree.
           */
          const stored = answer?.data ?? answer?.admin ?? answer?.teacher ?? null;
          if (stored && (stored._id ?? stored.id)) docs.put(item.collection, stored);
        }
        sent++;
      } catch (err) {
        if (!(err instanceof SyncError)) throw err;

        // A token that will not authenticate stops the whole cycle rather than
        // burning through the queue marking everything blocked. Nothing is
        // wrong with the requests; the session is over.
        if (err.status === 401) return { sent, stopped: "unauthenticated" };

        const decision = queue.markFailed(item.seq, {
          status:  err.status,
          // The server's own code, so the queue can tell a refusal from a
          // request that is simply still being processed.
          code:    err.code,
          message: err.message,
          retryAfter: err.retryAfter,
        });

        // A refusal is now visible in the queue, where dependent writes will
        // remain held, while the next selection may find independent work.
        if (decision === "blocked") continue;
        return { sent, stopped: "waiting" };
      }
    }
  };

  // ── PULL ────────────────────────────────────────────────────────────────

  /**
   * Take everything new, one page at a time, remembering the place as it goes.
   *
   * Each page is stored together with its cursor in a single transaction. An
   * interrupted first sync of a large school therefore resumes where it stopped
   * rather than starting again — which over the connections this is built for is
   * the difference between finishing and never finishing.
   */
  const pull = async () => {
    let pulled = 0;
    // Whether this pull reached the end of every collection, or stopped at the
    // page ceiling with more to come.
    let complete = false;
    let pages = 0;
    const refusedNow = [];
    const heldBack   = [];

    // WHAT TO ASK FOR: nothing, normally.
    //
    // Omitting the parameter means "everything I am allowed to have", and the
    // server answers with the collections this caller's capabilities permit.
    // The alternative — a list of collection names kept here — would be a copy
    // of the server's feed table living in a separately-released application,
    // and the two would drift the first time a collection was added. This way a
    // change to the feed reaches every desktop on its next sync with no release
    // at all.
    //
    // A list may still be passed, which the tests use to keep their fixtures
    // small.
    let collections = feedCollections;

    for (let page = 0; page < MAX_PAGES_PER_CYCLE; page++) {
      // Cursors for everything already seen. Read from the table rather than
      // from a list of names, so a collection whose name this build has never
      // heard of still resumes from where it got to.
      const cursors = {};
      for (const row of state.all()) {
        if (!row.cursor) continue;
        if (collections && !collections.includes(row.collection)) continue;
        cursors[row.collection] = row.cursor;
      }

      const answer = await client.changes({ collections, cursors, schoolId: schoolId() });
      pages++;

      for (const r of answer.refused ?? []) refusedNow.push(r);

      // A refused collection is dropped from subsequent pages rather than asked
      // for forty times over. Only possible when an explicit list was given —
      // with no list the server simply does not offer what it will not send.
      if (collections && answer.refused?.length) {
        const gone = new Set(answer.refused.map((r) => r.collection));
        collections = collections.filter((c) => !gone.has(c));
      }

      let more = false;

      for (const [name, slice] of Object.entries(answer.collections ?? {})) {
        if (slice.error) continue;

        const before = state.cursorFor(name);

        // The page and its cursor commit together. Written the other way round,
        // an interruption between the two either loses the rows or loses the
        // place; there is no safe order for two separate commits.
        docs.tx(() => {
          let cursor = slice.cursor;

          if (slice.documents?.length) {
            // Tombstones are not rows to keep: each removes the row it names
            // (a hard delete on the server), under the same hold rule.
            const tombstones = name === "syncTombstone";
            const { stored, held, firstHeldIndex } = tombstones
              ? docs.applyTombstones(slice.documents)
              : docs.merge(name, slice.documents);
            pulled += stored;
            for (const id of held) heldBack.push(tombstones ? id : `${name}/${id}`);

            // THE CURSOR MAY NOT PASS A DOCUMENT THAT WAS NOT STORED.
            //
            // merge() leaves a row alone while a local write to it is still
            // waiting. If the cursor moved past that document anyway, the
            // server's version would never be offered again once the local
            // write settled, and the mirror would differ from the server for
            // ever with nothing to notice it. So the cursor stops at the last
            // document actually taken before the first one held.
            //
            // The cost is that this collection stops advancing while that write
            // is stuck — which is a stall, and visible, rather than a silent
            // divergence. A blocked write is already a state somebody has to
            // resolve.
            if (firstHeldIndex === 0) {
              cursor = before;
            } else if (firstHeldIndex > 0) {
              const last = slice.documents[firstHeldIndex - 1];
              cursor = Buffer.from(JSON.stringify({
                at: new Date(last.updatedAt).toISOString(),
                id: String(last._id ?? last.id),
              })).toString("base64url");
            }
          }

          if (cursor) state.setCursor(name, cursor);
        });

        // Only worth another page if this one actually moved. A cursor held
        // back by a pending row would otherwise be re-requested up to the page
        // ceiling, fetching the same documents every time.
        if (slice.hasMore && state.cursorFor(name) !== before) more = true;
      }

      if (!more) { complete = true; break; }
    }

    return { pulled, refused: refusedNow, heldBack, complete, pages };
  };

  // ── ONE CYCLE ───────────────────────────────────────────────────────────

  const cycle = async () => {
    if (running || stopped) return status;
    running = true;

    try {
      if (!client.hasToken()) {
        publish({ phase: "unauthenticated", lastError: null, sessionRejected: false });
        return status;
      }
      if (!client.serverUrl()) {
        publish({ phase: "unauthenticated", lastError: "No server address configured", sessionRejected: false });
        return status;
      }

      queue.pinUnassignedToServer?.(client.serverUrl());

      // The last cycle could not reach the server. If this one can, the
      // connection is back — see the second push after the pull.
      const wasOffline = status.phase === "offline";

      // A cycle with a token starts with no verdict on it: a new token handed
      // over after signing in again must not inherit the old one's refusal.
      publish({ phase: "pushing", sessionRejected: false });
      const pushed = await push();

      if (pushed.stopped === "unauthenticated") {
        publish({ phase: "unauthenticated", pushed: pushed.sent, sessionRejected: true });
        return status;
      }

      // Pulled even when the queue is stuck. A blocked write is one document's
      // problem; refusing to take any news from the server because of it would
      // make the whole machine stale over something the bursar may not look at
      // until Friday.
      checkScope();
      publish({ phase: "pulling", pushed: pushed.sent });
      const startedAt    = Date.now();
      const pulledResult = await pull();
      const pullMs       = Date.now() - startedAt;

      // Only a pull that reached the end of every collection counts. One that
      // stopped at the page ceiling has more to fetch, and is continued at once
      // (see scheduleNext) rather than declared finished.
      if (pulledResult.complete && marks && scope()) marks.set("initialSyncFor", scope());

      // The server answered every page asked for: this is a successful sync,
      // whether or not more pages remain or a write is blocked.
      markSynced(new Date().toISOString());

      // ── Back from offline: send now, not when the backoff runs out ───────
      //
      // The push above ran while the queue still believed the network was
      // gone: a request that failed for want of a connection may be backing
      // off for up to ten minutes. The pull just reached the server, so that
      // belief is out of date. Bring those requests forward and push again,
      // once. Refused (blocked) and 5xx-backed-off requests are untouched —
      // see outbox.retryNetworkNow().
      if (wasOffline && queue.retryNetworkNow({
        userId: currentUser(),
        serverUrl: client.serverUrl(),
      }) > 0) {
        publish({ phase: "pushing" });
        const again = await push();
        pushed.sent += again.sent;
        pushed.stopped = again.stopped;
        if (again.stopped === "unauthenticated") {
          publish({ phase: "unauthenticated", pushed: pushed.sent, sessionRejected: true });
          return status;
        }
      }

      console.log(
        `[sync] pulled ${pulledResult.pulled} row(s) in ${pulledResult.pages} page(s), ${pullMs} ms` +
        (pulledResult.complete ? "" : " — more to come") +
        (pulledResult.refused.length ? `; refused: ${pulledResult.refused.map((r) => r.collection).join(", ")}` : "")
      );

      publish({
        phase:       pushed.stopped === "blocked" ? "blocked" : "idle",
        lastCycleAt: new Date().toISOString(),
        lastError:   null,
        pushed:      pushed.sent,
        pulled:      pulledResult.pulled,
        refused:     pulledResult.refused,
        heldBack:    pulledResult.heldBack,
        morePending: !pulledResult.complete,
        lastPullMs:  pullMs,
      });

      return status;
    } catch (err) {
      const offline = err instanceof SyncError && err.status === null;
      // A refusal or a server fault is "error", not "idle". Reported as idle,
      // the window had no way to tell a failed first sync from a school with no
      // data, and showed empty screens.
      console.warn(
        `[sync] cycle failed (${offline ? "unreachable" : `status ${err.status ?? "?"}`}): ${err.message}` +
        ` — server ${client.serverUrl() || "(none)"}`
      );
      publish({
        phase:     offline ? "offline" : err.status === 401 ? "unauthenticated" : "error",
        sessionRejected: !offline && err.status === 401,
        lastError: err.message,
        lastCycleAt: new Date().toISOString(),
      });
      return status;
    } finally {
      running = false;
      // Anything waiting for this cycle to finish (kick, below).
      for (const resolve of whenIdle.splice(0)) resolve();
      // A cycle run on demand (sign-in, a local write) is not followed by
      // scheduleNext, so without this the rest of a first sync would wait the
      // full idle interval. Re-arming is safe: scheduleNext clears any timer.
      if (status.morePending && !stopped) scheduleNext();
    }
  };

  // ── SCHEDULING ──────────────────────────────────────────────────────────

  const scheduleNext = () => {
    if (stopped) return;
    clearTimeout(timer);

    const wait =
      status.phase === "offline" || status.phase === "error" ? OFFLINE_INTERVAL_MS :
      status.morePending ? CONTINUE_INTERVAL_MS :
      IDLE_INTERVAL_MS;

    timer = setTimeout(async () => {
      try { await cycle(); } catch { /* cycle() has its own error handling */ }
      scheduleNext();
    }, wait);
    // Never a reason to keep the process alive on its own.
    timer.unref?.();
  };

  /**
   * A cycle now, with network backoffs brought forward first — for "Sync now"
   * and for the connection coming back.
   *
   * If a cycle is already running, its push may have passed over requests
   * that were not due; so another runs straight after it rather than this
   * call being dropped, as cycle() alone would drop it.
   */
  let rerun = null;
  const kick = async () => {
    queue.retryNetworkNow({ userId: currentUser(), serverUrl: client.serverUrl() });
    if (!running) return cycle();
    if (!rerun) {
      rerun = (async () => {
        while (running) await new Promise((r) => whenIdle.push(r));
        rerun = null;
        queue.retryNetworkNow({ userId: currentUser(), serverUrl: client.serverUrl() });
        return cycle();
      })();
    }
    return rerun;
  };

  return {
    /** Run one cycle now — on sign-in, on a local write, on a button. */
    cycle,

    /** "Sync now": send what is waiting for the network, then sync. */
    syncNow: kick,

    /**
     * The connectivity monitor (sync/connectivity.js) saw the connection come
     * back and the server answer. Same as Sync now; named for the log.
     */
    reconnected: () => {
      console.log("[sync] connection back: sending what was waiting for it");
      return kick();
    },

    start() {
      stopped = false;
      scheduleNext();
    },

    stop() {
      stopped = true;
      clearTimeout(timer);
    },

    async pause() {
      stopped = true;
      clearTimeout(timer);
      if (running) await new Promise((resolve) => whenIdle.push(resolve));
    },

    status: () => ({ ...status, initialSync: initialSync(), lastSyncedAt: lastSyncedAt() }),
  };
};

module.exports = {
  engine,
  IDLE_INTERVAL_MS,
  OFFLINE_INTERVAL_MS,
  CONTINUE_INTERVAL_MS,
  MAX_PAGES_PER_CYCLE,
};
