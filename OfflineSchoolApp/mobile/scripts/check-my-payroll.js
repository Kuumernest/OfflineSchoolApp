// mobile/scripts/check-my-payroll.js
"use strict";

/**
 * "My pay" on the phone (src/services/myPayroll.service.js), against real
 * SQLite (node:sqlite):
 *
 *   • GET /my-payroll round-trips through the cache, newest first, per account
 *   • form options are cached too
 *   • raising a query offline enqueues it in the outbox with a clientId, and
 *     it shows as "waiting to send"
 *   • a later fetch whose line carries that clientId drops the pending entry
 *   • a query the server refuses (4xx) is thrown, not queued; one with no
 *     answer is queued
 *   • withdrawing offline is refused with a clear error
 *   • sign-out clears the cache
 *
 *   node scripts/check-my-payroll.js
 */

const path  = require("path");
const babel = require("@babel/core");
const { DatabaseSync } = require("node:sqlite");

const MOBILE = path.join(__dirname, "..");

let pass = 0, fail = 0;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}: got ${a}, expected ${e}`); }
};

const adapt = (db) => ({
  execAsync:     async (sql) => { db.exec(sql); },
  runAsync:      async (sql, params = []) => db.prepare(sql).run(...params),
  getAllAsync:   async (sql, params = []) => db.prepare(sql).all(...params),
  getFirstAsync: async (sql, params = []) => db.prepare(sql).get(...params) ?? null,
});

const loadModule = (rel, stubs) => {
  const abs = path.join(MOBILE, rel);
  const { code } = babel.transformFileSync(abs, {
    presets: [require.resolve("babel-preset-expo")],
    caller:  { name: "check", supportsStaticESM: false },
    babelrc: false, configFile: false,
  });
  const dir = path.dirname(abs);
  const mod = { exports: {} };
  const req = (id) => {
    if (id in stubs) return stubs[id];
    return require(id.startsWith(".") ? path.resolve(dir, id) : id);
  };
  new Function("module", "exports", "require", code)(mod, mod.exports, req);
  return mod.exports;
};

(async () => {
  const raw = new DatabaseSync(":memory:");
  const db  = adapt(raw);

  // The outbox as the queue keeps it (only the columns the service reads).
  raw.exec(`CREATE TABLE mutation_outbox (
    id TEXT PRIMARY KEY, entity_key TEXT, method TEXT, endpoint TEXT, payload TEXT,
    status TEXT, error TEXT, created_at TEXT, owner_id TEXT)`);

  let online = true;
  let user = { _id: "teacher-1" };
  let serverItems = [];
  let postImpl = async () => { throw new Error("unset"); };
  const enqueued = [];
  let n = 0;

  const svc = loadModule("src/services/myPayroll.service.js", {
    "@react-native-community/netinfo": { __esModule: true, default: { fetch: async () => ({ isConnected: online }) } },
    "../db/database":      { getDatabase: async () => db },
    "../db/schemaManager": { ensureTableSchema: async (_t, setup, d) => setup(d) },
    "../utils/authHelpers": { getCurrentAuth: () => ({ user }) },
    "../utils/idHelpers":  { generateUUID: () => `cid-${++n}` },
    "../utils/appError":   { appError: (k, m) => Object.assign(new Error(m), { i18nKey: k }) },
    "./mutationQueue.service": {
      classifyError: (err) => (!err?.response || err.response.status >= 500 ? "transient" : "permanent"),
      MutationQueue: {
        enqueue: async (m) => {
          enqueued.push(m);
          raw.prepare(`INSERT INTO mutation_outbox (id, entity_key, method, endpoint, payload, status, created_at, owner_id)
                       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`)
            .run(`row-${enqueued.length}`, m.entityKey, m.method, m.endpoint, JSON.stringify(m.payload),
                 new Date().toISOString(), user._id);
          return `row-${enqueued.length}`;
        },
        cancelUnsent: async (key) => raw.prepare("DELETE FROM mutation_outbox WHERE entity_key = ? AND status != 'synced'").run(key).changes,
      },
    },
    "./api": {
      __esModule: true,
      default: {
        get: async (url) => {
          if (!online) throw Object.assign(new Error("offline"), { isOffline: true });
          if (url === "/my-payroll") return { data: { success: true, data: serverItems } };
          if (url === "/my-payroll/form-options") {
            return { data: { data: { periods: [{ _id: "p3", name: "Period 3" }], colleagues: [{ _id: "u9", name: "Mr X" }] } } };
          }
          throw new Error(`unexpected GET ${url}`);
        },
        post: async (url, body) => postImpl(url, body),
      },
    },
  });

  const nov = {
    run:  { _id: "run-nov", periodMonth: "2026-11", adjustmentNo: 0, status: "draft", reviewState: "open", reviewDeadline: "2026-12-05T17:00:00.000Z" },
    line: { _id: "line-nov", payType: "hourly", hourlyRate: 2000, periodsTaught: 40, net: 80000, allowances: [], deductions: [] },
    queries: [],
  };
  const oct = {
    run:  { _id: "run-oct", periodMonth: "2026-10", adjustmentNo: 0, status: "confirmed", reviewState: "closed" },
    line: { _id: "line-oct", payType: "monthly", baseAmount: 100000, net: 95000, allowances: [], deductions: [] },
    queries: [{ _id: "q-old", kind: "other", status: "accepted", message: "x", response: "ok" }],
  };

  console.log("--- the cache ---");
  serverItems = [nov, oct];
  await svc.pull();
  let cached = await svc.listCached();
  check("cache round-trips, newest first", cached.items.map((i) => i.line._id), ["line-nov", "line-oct"]);
  check("a cached item keeps its run, line and queries", cached.items[1], oct);
  check("the cache says when it was fetched", typeof cached.fetchedAt === "string" && cached.fetchedAt.length > 0, true);
  check("the open review is found", svc.openReviewDeadline(cached.items), { deadline: "2026-12-05T17:00:00.000Z" });

  await svc.pullFormOptions();
  online = false;
  check("form options read back offline", (await svc.cachedFormOptions()).colleagues, [{ _id: "u9", name: "Mr X" }]);
  check("the cache still opens offline", (await svc.listCached()).items.length, 2);

  user = { _id: "teacher-2" };
  check("another account on this phone sees none of it", (await svc.listCached()).items.length, 0);
  user = { _id: "teacher-1" };

  console.log("--- an offline query ---");
  const res = await svc.raiseQuery("line-nov", { kind: "marked_absent", date: "2026-11-12", periodId: "p3", periods: 1, message: "" });
  check("offline: answered as queued", res, { status: "queued", clientId: "cid-1" });
  check("one outbox entry", enqueued.length, 1);
  check("keyed by the clientId", enqueued[0].entityKey, "payroll-query:cid-1");
  check("POSTs to the line's queries", [enqueued[0].method, enqueued[0].endpoint], ["POST", "/my-payroll/lines/line-nov/queries"]);
  check("the payload carries the clientId, and no blank message",
    enqueued[0].payload, { kind: "marked_absent", date: "2026-11-12", periodId: "p3", periods: 1, clientId: "cid-1" });
  check("no local-table metadata in the payload", "__local" in enqueued[0].payload, false);

  let pending = await svc.listPending();
  check("it shows as waiting to send", pending.map((p) => [p.clientId, p.lineId, p.state]), [["cid-1", "line-nov", "waiting"]]);

  console.log("--- the server takes it ---");
  online = true;
  raw.prepare("UPDATE mutation_outbox SET status = 'synced' WHERE entity_key = 'payroll-query:cid-1'").run();
  check("sent but not yet fetched: still shown, as sent", (await svc.listPending()).map((p) => p.state), ["sent"]);
  serverItems = [
    { ...nov, queries: [{ _id: "q1", kind: "marked_absent", date: "2026-11-12", periodName: "Period 3", periods: 1, status: "open", clientId: "cid-1" }] },
    oct,
  ];
  await svc.pull();
  check("a fetch carrying that clientId drops the pending entry", (await svc.listPending()).length, 0);
  check("and the query is in the cache", (await svc.listCached()).items[0].queries.map((q) => q._id), ["q1"]);

  console.log("--- online paths ---");
  postImpl = async (url, body) => ({ data: { data: { _id: "q2", kind: body.kind, status: "open", message: body.message, clientId: body.clientId } } });
  const sent = await svc.raiseQuery("line-nov", { kind: "other", message: "  Bonus missing  " });
  check("online: sent directly", [sent.status, sent.query._id], ["sent", "q2"]);
  check("nothing queued", enqueued.length, 1);
  check("the answered query is merged into the cache",
    (await svc.listCached()).items[0].queries.map((q) => q._id), ["q1", "q2"]);

  postImpl = async () => { throw Object.assign(new Error("closed"), { response: { status: 409, data: { code: "REVIEW_CLOSED" } } }); };
  let thrown = null;
  try { await svc.raiseQuery("line-nov", { kind: "other", message: "late" }); } catch (e) { thrown = e; }
  check("a refusal is thrown with the server's code", thrown?.response?.data?.code, "REVIEW_CLOSED");
  check("and not queued", enqueued.length, 1);

  postImpl = async () => { throw new Error("Network Error"); };
  const lost = await svc.raiseQuery("line-nov", { kind: "other", message: "no answer" });
  check("no answer: queued", lost.status, "queued");
  check("and pending", (await svc.listPending()).map((p) => p.clientId), [lost.clientId]);

  console.log("--- a queued query the server later refused ---");
  raw.prepare("UPDATE mutation_outbox SET status = 'conflict', error = 'Review closed' WHERE entity_key = ?").run(`payroll-query:${lost.clientId}`);
  pending = await svc.listPending();
  check("shown as not accepted, with the reason", pending.map((p) => [p.state, p.error]), [["failed", "Review closed"]]);
  await svc.dismissPending(lost.clientId);
  check("dismissed: gone from the list and the outbox",
    [(await svc.listPending()).length,
     raw.prepare("SELECT COUNT(*) n FROM mutation_outbox WHERE entity_key = ?").get(`payroll-query:${lost.clientId}`).n],
    [0, 0]);

  console.log("--- withdraw ---");
  online = false;
  thrown = null;
  try { await svc.withdrawQuery("q1"); } catch (e) { thrown = e; }
  check("offline withdraw is refused with a translatable error", thrown?.i18nKey, "myPay.errWithdrawOffline");

  online = true;
  postImpl = async (url) => ({ data: { data: { _id: "q1", kind: "marked_absent", status: "withdrawn", clientId: "cid-1", url } } });
  await svc.withdrawQuery("q1");
  check("online withdraw updates the cached query",
    (await svc.listCached()).items[0].queries.find((q) => q._id === "q1").status, "withdrawn");

  console.log("--- sign-out ---");
  await svc.clearMyPayroll();
  check("cache cleared", (await svc.listCached()).items.length, 0);
  check("form options cleared", (await svc.cachedFormOptions()).periods.length, 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
