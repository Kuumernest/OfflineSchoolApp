// desktop/scripts/check-sync-engine.js
"use strict";

/**
 * Assert that a machine coming back online ends up agreeing with the server.
 *
 * ── What is being pinned ──────────────────────────────────────────────────
 *
 * The engine's job is small to describe and easy to get subtly wrong:
 *
 *   push before pull        or the server's older copy overwrites a local write
 *   never clobber pending   or a refused write is silently erased
 *   commit page WITH cursor or an interrupted sync loses its place, or its rows
 *   stop at a blocked write or later changes land without earlier ones
 *   still pull when blocked or one stuck document freezes the whole machine
 *   take the server's copy   or a receipt number printed locally never matches
 *     back after a write        the record
 *   send a STABLE idem key   or a replayed write creates a second record, and a
 *                            fresh key per attempt defeats the mechanism
 *   settle EVERY row a       or a row nothing settles stays pending for ever,
 *     request wrote            and a pending row is never overwritten by a pull
 *   an in-flight 409 waits   or the queue blocks on a request that was about to
 *                            succeed on its own
 *
 * Each has an assertion below, driven against a REAL HTTP server that can be
 * told to fail, refuse or vanish — because every one of these failures is about
 * what happens when the network misbehaves, and a stubbed client would be
 * asserting the stub.
 *
 *   node scripts/check-sync-engine.js
 */

const fs   = require("fs");
const os   = require("os");
const path = require("path");
const http = require("http");

const store        = require("../src/main/db/store");
const { outbox }   = require("../src/main/db/outbox");
const { client }   = require("../src/main/sync/client");
const { engine }   = require("../src/main/sync/engine");

let pass = 0, fail = 0;
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    pass++;
  } else {
    fail++;
    console.log(`  FAIL ${label}:\n       got      ${JSON.stringify(actual)}\n       expected ${JSON.stringify(expected)}`);
  }
};

const dir  = fs.mkdtempSync(path.join(os.tmpdir(), "school-engine-"));
const file = path.join(dir, "school.db");
const cleanup = () => {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  catch (err) { console.log(`  (could not remove ${dir}: ${err.code})`); }
};

// ─────────────────────────────────────────────────────────────────────────────
// A SERVER THAT CAN MISBEHAVE ON REQUEST
// ─────────────────────────────────────────────────────────────────────────────

const fakeServer = () => {
  /** What the server holds, and what it has been asked to do. */
  const st = {
    // collection -> [documents], kept in updatedAt/_id order
    data:    {},
    // Requests it received, so ordering can be asserted rather than assumed.
    seen:    [],
    // path -> { status, body } to answer with instead of accepting
    refuse:  {},
    // Every write is remembered by its id so a replay can be detected.
    written: new Set(),
    // The Idempotency-Key each write arrived with. What the server does with it
    // is asserted against the real middleware in the parity harness; here the
    // question is only whether the client sends one, and whether it is the same
    // one on a second attempt.
    keys:    [],
    preconditions: [],
    // path → a fixed 200 answer, for a write whose reply has its own shape.
    answer: {},
    unauthorized: false,
    pageSize: 100,
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      st.seen.push(`${req.method} ${url.pathname}`);
      if (req.method !== "GET") {
        st.keys.push({ path: url.pathname, key: req.headers["idempotency-key"] ?? null });
        st.preconditions.push({ path: url.pathname, value: req.headers["if-match"] ?? null });
      }

      const send = (status, payload, headers = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(payload));
      };

      if (st.unauthorized) return send(401, { message: "jwt expired" });

      // ── the change feed ────────────────────────────────────────────────
      if (url.pathname === "/api/sync/changes") {
        const wanted = (url.searchParams.get("collections") || "").split(",").filter(Boolean);
        let cursors = {};
        try { cursors = JSON.parse(url.searchParams.get("cursors") || "{}"); } catch { /* none */ }

        const collections = {};
        const refused = [];

        for (const name of wanted) {
          if (st.refuse[`feed:${name}`]) {
            refused.push({ collection: name, reason: "FORBIDDEN", permission: "x.view" });
            continue;
          }
          const all   = st.data[name] ?? [];
          const after = cursors[name]
            ? JSON.parse(Buffer.from(cursors[name], "base64url").toString("utf8"))
            : null;

          // The same (updatedAt, _id) ordering the real feed uses.
          const remaining = all.filter((d) =>
            !after ||
            d.updatedAt > after.at ||
            (d.updatedAt === after.at && String(d._id) > after.id)
          );

          const page = remaining.slice(0, st.pageSize);
          collections[name] = {
            documents: page,
            hasMore:   remaining.length > page.length,
            cursor: page.length
              ? Buffer.from(JSON.stringify({
                  at: page[page.length - 1].updatedAt,
                  id: String(page[page.length - 1]._id),
                })).toString("base64url")
              : (cursors[name] ?? null),
          };
        }

        return send(200, { success: true, serverTime: new Date().toISOString(), collections, refused });
      }

      // ── anything else is a write being replayed ────────────────────────
      const rule = st.refuse[url.pathname];
      if (rule) return send(rule.status, rule.body ?? { message: "refused" }, rule.headers);
      if (st.answer[url.pathname]) return send(200, st.answer[url.pathname]);

      const parsed = body ? JSON.parse(body) : {};
      const id = parsed._id ?? parsed.id ?? null;

      // Replay: answer 200 rather than a conflict, which is what the real
      // payments endpoint does and what the outbox depends on.
      if (id && st.written.has(id)) {
        return send(200, {
          success: true, replay: true,
          data: { ...parsed, _id: id, updatedAt: "2026-06-01T00:00:00.000Z" },
        });
      }
      if (id) st.written.add(id);

      // The server fills in what the client could not know. A receipt number is
      // the reason the engine takes the response document back.
      return send(201, {
        success: true,
        data: { ...parsed, _id: id, receiptNo: `RCT-SERVER-${st.written.size}`, updatedAt: "2026-06-01T00:00:00.000Z" },
      });
    });
  });

  return { st, server };
};

// ─────────────────────────────────────────────────────────────────────────────

const main = async () => {
  const { st, server } = fakeServer();
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;

  const db    = store.open(file);
  const docs  = store.documents(db);
  const queue = outbox(db);
  const state = store.state(db);
  const meta  = store.meta(db);

  const api = client({ meta });
  api.setServerUrl(`http://127.0.0.1:${port}`);
  api.setToken("test-token");

  const COLLECTIONS = ["student", "feeCharge"];
  let published = [];
  const eng = engine({
    docs, queue, state, client: api,
    feedCollections: COLLECTIONS,
    onChange: (s) => published.push(s.phase),
  });

  const requestsBeforeMismatch = st.seen.length;
  let mismatchCode = null;
  try {
    await api.replay({
      method: "POST", path: "/api/fees/payments", body: { _id: "wrong-server" },
      idem_key: "wrong-server-key", server_url: "http://different-server.example",
    });
  } catch (err) {
    mismatchCode = err.code;
  }
  check("a queued request for another server is rejected locally", mismatchCode, "SERVER_MISMATCH");
  check("the mismatched request never reaches this server", st.seen.length, requestsBeforeMismatch);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- a first sync takes everything, in pages ---");

  st.data.student = Array.from({ length: 250 }, (_, i) => ({
    _id: `s${String(i).padStart(3, "0")}`,
    schoolId: "sch-1", studentName: `Pupil ${i}`,
    updatedAt: "2026-01-01T00:00:00.000Z", deletedAt: null,
  }));

  await eng.cycle();

  check("every pupil arrived", docs.count("student"), 250);
  check("in three pages of a hundred",
    st.seen.filter((s) => s.includes("/api/sync/changes")).length, 3);
  check("and the cycle ends idle", eng.status().phase, "idle");

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- and the next sync takes only what changed ---");

  st.seen.length = 0;
  await eng.cycle();
  check("nothing new means nothing stored", eng.status().pulled, 0);

  st.data.student.push({
    _id: "s999", schoolId: "sch-1", studentName: "New Pupil",
    updatedAt: "2026-02-01T00:00:00.000Z", deletedAt: null,
  });
  await eng.cycle();
  check("one new pupil arrives alone", eng.status().pulled, 1);
  check("and is readable locally", docs.get("student", "s999")?.studentName, "New Pupil");

  // The cursor has to have been kept from the LAST page, not the last page that
  // had more after it — the mistake that makes a sync re-fetch for ever.
  check("without re-fetching what it already had", docs.count("student"), 251);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- a deletion is applied, not ignored ---");

  st.data.student = st.data.student.map((d) =>
    d._id === "s999"
      ? { ...d, deletedAt: "2026-03-01T00:00:00.000Z", updatedAt: "2026-03-01T00:00:00.000Z" }
      : d
  );
  await eng.cycle();
  check("the row is still present", Boolean(docs.get("student", "s999")), true);
  check("but marked deleted, which is what the screens filter on",
    Boolean(docs.get("student", "s999").deletedAt), true);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- a local write goes out, and the server's answer comes back ---");

  // What write:local does in the app: the document and its request, together.
  docs.tx(() => {
    docs.put("feePayment", { _id: "pay-1", schoolId: "sch-1", studentId: "s001", amount: 30000 }, { pending: true });
    queue.add({
      method: "post", path: "/api/fees/payments",
      body: { _id: "pay-1", schoolId: "sch-1", studentId: "s001", amount: 30000 },
      collection: "feePayment", docId: "pay-1", idemKey: "pay-1",
    });
  });

  check("it is pending before the sync", docs.get("feePayment", "pay-1")._pending, true);

  st.seen.length = 0;
  await eng.cycle();

  check("the write was sent", eng.status().pushed, 1);
  check("the queue is empty", queue.all().length, 0);
  check("the row is no longer provisional", docs.get("feePayment", "pay-1")._pending, false);

  // THE POINT OF TAKING THE RESPONSE BACK. The receipt number is issued by the
  // server; without this the bursar prints one number and the record holds none.
  check("and carries the receipt number the server issued",
    docs.get("feePayment", "pay-1").receiptNo, "RCT-SERVER-1");

  docs.put("class", {
    _id: "class-conditional", schoolId: "sch-1", name: "JSS 1",
    updatedAt: "2026-05-01T12:00:00.000Z",
  });
  docs.tx(() => {
    docs.put("class", {
      _id: "class-conditional", schoolId: "sch-1", name: "JSS One",
      updatedAt: "2026-05-02T12:00:00.000Z",
    }, { pending: true });
    queue.add({
      method: "put", path: "/api/admin/classes/class-conditional",
      body: { _id: "class-conditional", name: "JSS One" },
      collection: "class", docId: "class-conditional",
      ifMatch: "2026-05-01T12:00:00.000Z", userId: "user-1",
    });
    docs.put("class", {
      _id: "class-conditional", schoolId: "sch-1", name: "JSS One Revised",
      updatedAt: "2026-05-03T12:00:00.000Z",
    }, { pending: true });
    queue.add({
      method: "put", path: "/api/admin/classes/class-conditional",
      body: { _id: "class-conditional", name: "JSS One Revised" },
      collection: "class", docId: "class-conditional",
      ifMatch: "2026-05-01T12:00:00.000Z", userId: "user-1",
    });
  });
  await eng.cycle();
  check("the first queued update sends its captured server version",
    st.preconditions.find((entry) => entry.path === "/api/admin/classes/class-conditional")?.value,
    "2026-05-01T12:00:00.000Z");
  check("a sequential update is rebased to its predecessor's server version",
    st.preconditions.filter((entry) => entry.path === "/api/admin/classes/class-conditional").map((entry) => entry.value),
    ["2026-05-01T12:00:00.000Z", "2026-06-01T00:00:00.000Z"]);

  // A write that changes a second row (setting the default template clears the
  // old default): a queued edit to that row must take its new version from
  // the answer too, or this machine's own edit comes back 412.
  st.answer["/api/templates/tpl-b/default"] = {
    success: true,
    template: { _id: "tpl-b", isDefault: true, updatedAt: "2026-06-03T00:00:00.000Z" },
    cleared:  [{ _id: "tpl-a", isDefault: false, updatedAt: "2026-06-04T00:00:00.000Z" }],
  };
  docs.tx(() => {
    docs.put("reportTemplate", { _id: "tpl-b", schoolId: "sch-1", isDefault: true }, { pending: true });
    docs.put("reportTemplate", { _id: "tpl-a", schoolId: "sch-1", isDefault: false }, { pending: true });
    queue.add({
      method: "patch", path: "/api/templates/tpl-b/default", body: {},
      collection: "reportTemplate", docId: "tpl-b",
      extraDocs: [{ collection: "reportTemplate", docId: "tpl-a" }],
      ifMatch: "2026-05-01T12:00:00.000Z", userId: "user-1",
    });
    queue.add({
      method: "put", path: "/api/templates/tpl-a", body: { name: "A renamed" },
      collection: "reportTemplate", docId: "tpl-a",
      ifMatch: "2026-05-01T12:00:00.000Z", userId: "user-1",
    });
  });
  await eng.cycle();
  check("an edit to a row the previous write also changed is rebased onto that row's new version",
    st.preconditions.filter((entry) => entry.path === "/api/templates/tpl-a").map((entry) => entry.value),
    ["2026-06-04T00:00:00.000Z"]);

  // Side effects the request did not name (backend db/plugins/syncVersions.js):
  // a coefficient change re-weights exam subjects of OTHER collections. The
  // server lists them in syncVersions; a queued edit to one is rebased onto it,
  // and one it did not list keeps its own version.
  st.answer["/api/admin/subjects/sub-x"] = {
    success: true,
    subject: { _id: "sub-x", coefficient: 3, updatedAt: "2026-06-05T00:00:00.000Z" },
    syncVersions: [
      { collection: "subject",     _id: "sub-x", updatedAt: "2026-06-05T00:00:00.000Z" },
      { collection: "examSubject", _id: "es-x",  updatedAt: "2026-06-05T00:00:01.000Z" },
    ],
  };
  docs.tx(() => {
    docs.put("subject", { _id: "sub-x", schoolId: "sch-1", coefficient: 3 }, { pending: true });
    queue.add({
      method: "put", path: "/api/admin/subjects/sub-x", body: { coefficient: 3 },
      collection: "subject", docId: "sub-x",
      ifMatch: "2026-05-01T12:00:00.000Z", userId: "user-1",
    });
    docs.put("examSubject", { _id: "es-x", schoolId: "sch-1", maxScore: 40 }, { pending: true });
    queue.add({
      method: "put", path: "/api/exams/ex-x/subjects/es-x", body: { maxScore: 40 },
      collection: "examSubject", docId: "es-x",
      ifMatch: "2026-05-01T12:00:00.000Z", userId: "user-1",
    });
    docs.put("examSubject", { _id: "es-y", schoolId: "sch-1", maxScore: 40 }, { pending: true });
    queue.add({
      method: "put", path: "/api/exams/ex-x/subjects/es-y", body: { maxScore: 40 },
      collection: "examSubject", docId: "es-y",
      ifMatch: "2026-05-01T12:00:00.000Z", userId: "user-1",
    });
  });
  await eng.cycle();
  check("a queued edit to a row the server listed as changed is rebased onto it",
    st.preconditions.filter((entry) => entry.path === "/api/exams/ex-x/subjects/es-x").map((entry) => entry.value),
    ["2026-06-05T00:00:01.000Z"]);
  check("one it did not list keeps the version it was made against",
    st.preconditions.filter((entry) => entry.path === "/api/exams/ex-x/subjects/es-y").map((entry) => entry.value),
    ["2026-05-01T12:00:00.000Z"]);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- push happens before pull ---");

  st.seen.length = 0;
  docs.tx(() => {
    docs.put("feePayment", { _id: "pay-2", schoolId: "sch-1", amount: 5000 }, { pending: true });
    queue.add({
      method: "post", path: "/api/fees/payments", body: { _id: "pay-2", amount: 5000 },
      collection: "feePayment", docId: "pay-2", idemKey: "pay-2",
    });
  });
  await eng.cycle();

  // Not a preference: pulling first would fetch the server's copy of a document
  // this machine has already changed, with no way to know ours is newer.
  check("the write left before any page was fetched",
    st.seen[0], "POST /api/fees/payments");

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- a refused write holds dependents but not unrelated writes or the pull ---");

  st.refuse["/api/fees/penalties"] = { status: 403, body: { message: "fees.penalize required" } };

  docs.tx(() => {
    docs.put("feeCharge", { _id: "pen-1", schoolId: "sch-1", amount: 5000 }, { pending: true });
    queue.add({
      method: "post", path: "/api/fees/penalties",
      body: { _id: "pen-1", schoolId: "sch-1", amount: 5000 },
      collection: "feeCharge", docId: "pen-1", idemKey: "pen-1",
    });
  });

  // An unrelated action behind it must still be sent.
  queue.add({ method: "post", path: "/api/fees/reminders", body: {}, idemKey: "rem-1" });

  st.data.feeCharge = [{
    _id: "c-new", schoolId: "sch-1", amount: 100,
    updatedAt: "2026-04-01T00:00:00.000Z", deletedAt: null,
  }];

  await eng.cycle();

  check("the cycle reports being blocked", eng.status().phase, "blocked");
  check("the refusal is recorded against the entry", queue.summary().blocked, 1);
  check("the unrelated request behind it was sent", st.seen.includes("POST /api/fees/reminders"), true);
  check("no independent request remains pending", queue.summary().pending, 0);

  // One stuck document must not freeze the machine: the bursar may not look at
  // it until Friday, and the school still needs the news from the server.
  check("but the pull still happened", Boolean(docs.get("feeCharge", "c-new")), true);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- and a pending row is never overwritten by the server ---");

  // THE MOST IMPORTANT ASSERTION HERE. pen-1 is still waiting, blocked. The
  // server now claims a different version of the same document. Taking it would
  // silently erase what somebody typed.
  st.data.feeCharge.push({
    _id: "pen-1", schoolId: "sch-1", amount: 999999,
    updatedAt: "2026-04-02T00:00:00.000Z", deletedAt: null,
  });

  await eng.cycle();

  check("the local version survives",
    docs.get("feeCharge", "pen-1").amount, 5000);
  check("and is still pending", docs.get("feeCharge", "pen-1")._pending, true);
  check("the disagreement is reported rather than hidden",
    (eng.status().heldBack ?? []).includes("feeCharge/pen-1"), true);

  // Once the block is resolved, the machine converges.
  delete st.refuse["/api/fees/penalties"];
  queue.unblock(queue.summary().stuck[0].seq);
  db.prepare("UPDATE outbox SET next_try_at = ?").run("2000-01-01T00:00:00.000Z");

  await eng.cycle();
  check("after the write goes through, the queue drains", queue.all().length, 0);
  check("and the row settles", docs.get("feeCharge", "pen-1")._pending, false);

  await eng.cycle();
  check("then the server's version is accepted",
    docs.get("feeCharge", "pen-1").amount, 999999);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- a replay is a success, not a conflict ---");

  // The case that would otherwise block the queue on work that succeeded: the
  // request arrived, the response did not.
  docs.tx(() => {
    docs.put("feePayment", { _id: "pay-1", schoolId: "sch-1", amount: 30000 }, { pending: true });
    queue.add({
      method: "post", path: "/api/fees/payments", body: { _id: "pay-1", amount: 30000 },
      collection: "feePayment", docId: "pay-1", idemKey: "pay-1-again",
    });
  });
  await eng.cycle();
  check("the second attempt is accepted", queue.all().length, 0);
  check("and the row settles rather than blocking", docs.get("feePayment", "pay-1")._pending, false);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- a replayed write carries a stable idempotency key ---");

  /**
   * ── Why the header at all ───────────────────────────────────────────────
   *
   * The first two endpoints mirrored accept a client-generated _id, so a replay
   * finds the row already there and answers 200. Almost nothing else does —
   * POST /api/exams hard-codes its own uuid, so a replay would create a SECOND
   * exam — and for a while this layer replayed every queued write with no
   * protection whatever.
   *
   * backend/middleware/idempotency.js is mounted across /api and answers a
   * repeat with the STORED response, which makes any write replay-safe without
   * touching a hundred endpoints. It works only if the key is stable across
   * attempts: a fresh key per attempt looks like a fresh request and defeats the
   * entire mechanism. That is the second assertion below, and it is the one a
   * well-meaning change is most likely to break.
   */
  st.keys.length = 0;
  st.refuse["/api/exams"] = { status: 500, body: { message: "database unavailable" } };

  docs.tx(() => {
    docs.put("exam", { _id: "exam-1", schoolId: "sch-1", title: "Term 2 Maths" }, { pending: true });
    queue.add({
      method: "post", path: "/api/exams",
      body: { _id: "exam-1", schoolId: "sch-1", title: "Term 2 Maths" },
      collection: "exam", docId: "exam-1", idemKey: "exam-1-create",
    });
  });

  await eng.cycle();
  check("the first attempt sent a key", st.keys.at(-1)?.key, "exam-1-create");
  check("a 500 leaves it queued", queue.summary().pending, 1);

  // The passage of time, as in check-outbox.js: the entry is waiting out its
  // backoff, and nothing else would make it due.
  db.prepare("UPDATE outbox SET next_try_at = ?").run("2000-01-01T00:00:00.000Z");
  delete st.refuse["/api/exams"];

  await eng.cycle();
  check("the retry reused the same key",
    st.keys.filter((k) => k.path === "/api/exams").map((k) => k.key),
    ["exam-1-create", "exam-1-create"]);
  check("and it drained", queue.summary().pending, 0);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- one request, two rows, settled together ---");

  /**
   * ── The failure this prevents is permanent ───────────────────────────────
   *
   * Most writes change one document. Reversing a payment changes two: it appends
   * a row with the opposite sign AND stamps the original with reversedById,
   * because that stamp is what stops the same payment being reversed again.
   *
   * If the second row is written but not recorded on the queue entry, nothing
   * ever settles it. And a pending row is deliberately never overwritten by a
   * pull — that rule is what stops a sync erasing what somebody typed — so the
   * row does not heal on the next cycle, or the one after. It disagrees with the
   * school's own record until a person goes looking, and the only sign is a
   * document listed as held back on the sync screen.
   */
  docs.tx(() => {
    docs.put("feePayment", { _id: "pay-9", schoolId: "sch-1", amount: 8000 }, { pending: true });
    docs.put("feePayment", {
      _id: "pay-9r", schoolId: "sch-1", amount: -8000, reversesId: "pay-9",
    }, { pending: true });
    queue.add({
      method: "post", path: "/api/fees/payments/pay-9/reverse",
      body: { reason: "wrong student" },
      collection: "feePayment", docId: "pay-9r",
      extraDocs: [{ collection: "feePayment", docId: "pay-9" }],
      idemKey: "reverse-pay-9",
    });
  });

  check("both rows start provisional", [
    docs.get("feePayment", "pay-9")._pending,
    docs.get("feePayment", "pay-9r")._pending,
  ], [true, true]);

  await eng.cycle();

  check("the request drained", queue.all().length, 0);
  check("the row the request created is settled",
    docs.get("feePayment", "pay-9r")._pending, false);
  // THE ASSERTION THIS SECTION EXISTS FOR.
  check("and so is the OTHER row it changed",
    docs.get("feePayment", "pay-9")._pending, false);

  // Until it lands, both stay provisional — a half-applied reversal is worse
  // than one that has visibly not been sent.
  st.refuse["/api/fees/payments/pay-8/reverse"] = { status: 500, body: { message: "down" } };
  docs.tx(() => {
    docs.put("feePayment", { _id: "pay-8", schoolId: "sch-1", amount: 3000 }, { pending: true });
    docs.put("feePayment", {
      _id: "pay-8r", schoolId: "sch-1", amount: -3000, reversesId: "pay-8",
    }, { pending: true });
    queue.add({
      method: "post", path: "/api/fees/payments/pay-8/reverse",
      body: { reason: "typo" },
      collection: "feePayment", docId: "pay-8r",
      extraDocs: [{ collection: "feePayment", docId: "pay-8" }],
      idemKey: "reverse-pay-8",
    });
  });

  await eng.cycle();
  check("a failure leaves both provisional", [
    docs.get("feePayment", "pay-8")._pending,
    docs.get("feePayment", "pay-8r")._pending,
  ], [true, true]);

  delete st.refuse["/api/fees/payments/pay-8/reverse"];
  db.prepare("UPDATE outbox SET next_try_at = ?").run("2000-01-01T00:00:00.000Z");
  await eng.cycle();
  check("and the retry settles both", [
    docs.get("feePayment", "pay-8")._pending,
    docs.get("feePayment", "pay-8r")._pending,
  ], [false, false]);

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- a request already in flight is not a refusal ---");

  /**
   * The server answers 409 IDEMPOTENCY_IN_PROGRESS, with Retry-After, when an
   * identical request is still being processed. It means "ask again shortly".
   * Every OTHER 409 is a refusal, and treating this one as one blocked the queue
   * on a request that was merely mid-flight — so a person had to release
   * something that was about to succeed on its own.
   */
  st.refuse["/api/exams"] = {
    status: 409,
    body: { success: false, code: "IDEMPOTENCY_IN_PROGRESS", message: "already being processed" },
    headers: { "Retry-After": "15" },
  };
  queue.add({
    method: "post", path: "/api/exams", body: { _id: "exam-2", title: "Term 2 English" },
    collection: "exam", docId: "exam-2", idemKey: "exam-2-create",
  });

  await eng.cycle();
  check("it is not blocked", queue.summary().blocked, 0);
  check("it waits and tries again", queue.summary().pending, 1);
  check("it honors the server's Retry-After minimum",
    Date.parse(queue.all()[0].next_try_at) - Date.now() >= 14_000, true);

  // A stale-version conflict requires a person to reconcile the change; it is
  // never retried in the background.
  st.refuse["/api/exams"] = {
    status: 412, body: { code: "VERSION_CONFLICT", message: "the record changed on the server" },
  };
  db.prepare("UPDATE outbox SET next_try_at = ?").run("2000-01-01T00:00:00.000Z");

  await eng.cycle();
  check("but a stale-version conflict remains blocked for review", queue.summary().blocked, 1);
  check("the conflict code reaches the review panel", queue.summary().stuck[0].last_code, "VERSION_CONFLICT");

  queue.discard(queue.summary().stuck[0].seq);
  delete st.refuse["/api/exams"];

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- a refused collection is reported and then left alone ---");

  st.refuse["feed:feeCharge"] = true;
  st.seen.length = 0;
  await eng.cycle();

  check("the refusal reaches the status",
    (eng.status().refused ?? []).map((r) => r.collection), ["feeCharge"]);
  delete st.refuse["feed:feeCharge"];

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- an expired session stops the cycle rather than emptying the queue ---");

  queue.add({ method: "post", path: "/api/fees/reminders", body: {}, idemKey: "rem-2" });
  st.unauthorized = true;

  await eng.cycle();
  check("the phase says so", eng.status().phase, "unauthenticated");
  // The window shows "sign in again" on this, and only on this.
  check("and that the server refused the session", eng.status().sessionRejected, true);
  // Nothing is wrong with the request, so marking it blocked would be a lie
  // that a person then has to unblock by hand once they sign in again.
  check("the queued write is untouched", queue.summary().blocked, 0);
  check("and still waiting", queue.summary().pending, 1);

  st.unauthorized = false;

  // Signing in again hands over a token the server accepts; the refusal must
  // not outlive the session it was about.
  await eng.cycle();
  check("a cycle the server accepts clears the refusal",
    [eng.status().phase === "unauthenticated", eng.status().sessionRejected], [false, false]);
  check("and sends what was held", queue.summary().pending, 0);
  // Something waiting again, for the offline case below.
  queue.add({ method: "post", path: "/api/fees/reminders", body: {}, idemKey: "rem-3" });

  // ═══════════════════════════════════════════════════════════════════════
  console.log("--- and an unreachable server is offline, not broken ---");

  await new Promise((r) => server.close(r));

  await eng.cycle();
  check("the phase distinguishes it from a refusal", eng.status().phase, "offline");
  check("the write is still queued", queue.summary().pending, 1);
  check("nothing was blocked", queue.summary().blocked, 0);

  // No token at all is a different state again, and the one a fresh install is
  // in — reported rather than retried.
  api.setToken(null);
  await eng.cycle();
  check("no session is its own state", eng.status().phase, "unauthenticated");
  // Signed out, or not told yet: nothing for a person to do, so no prompt.
  check("and not a refusal", eng.status().sessionRejected, false);

  await eng.pause();
  const beforePausedCycle = st.seen.length;
  await eng.cycle();
  check("a paused engine cannot start another cycle", st.seen.length, beforePausedCycle);

  eng.stop();
  db.close();

  console.log(`\n  ${pass} passed, ${fail} failed`);
};

main()
  .catch((err) => { console.error("\nHarness error:", err); fail++; })
  .finally(() => { cleanup(); process.exit(fail ? 1 : 0); });
