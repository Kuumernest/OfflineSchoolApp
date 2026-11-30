// mobile/scripts/check-payroll-cache.js
"use strict";

/**
 * The phone's payroll-run cache, against real SQLite (node:sqlite), on a
 * device whose table predates adjustment_no:
 *
 *   • the column is added, and a pull fills it
 *   • a month's adjustments list directly under it, in order
 *   • a run the server no longer lists (a discarded draft) leaves the cache
 *   • another school's cached runs are untouched by that clean-up
 *
 *   node scripts/check-payroll-cache.js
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

  // The table as an existing phone has it: no adjustment_no.
  raw.exec(`CREATE TABLE payroll_runs_cache (
    id TEXT PRIMARY KEY, school_id TEXT, period_month TEXT, status TEXT,
    staff_count INTEGER NOT NULL DEFAULT 0, total_gross INTEGER NOT NULL DEFAULT 0,
    total_deductions INTEGER NOT NULL DEFAULT 0, total_net INTEGER NOT NULL DEFAULT 0,
    _fetched_at TEXT)`);
  raw.exec(`INSERT INTO payroll_runs_cache (id, school_id, period_month, status)
            VALUES ('discarded', 'S', '2026-11', 'draft'),
                   ('other-school', 'X', '2026-11', 'confirmed')`);

  let serverRuns = [];
  const svc = loadModule("src/services/payroll.service.js", {
    "../db/database":      { getDatabase: async () => db },
    "../db/schemaManager": { ensureTableSchema: async (_t, setup, d) => setup(d) },
    "./api":               { __esModule: true, default: { get: async () => ({ data: { data: serverRuns } }) } },
  });

  serverRuns = [
    { _id: "nov",   periodMonth: "2026-11", adjustmentNo: 0, status: "confirmed", totalNet: 100 },
    { _id: "nov-a2", periodMonth: "2026-11", adjustmentNo: 2, status: "draft",    totalNet: -5 },
    { _id: "nov-a1", periodMonth: "2026-11", adjustmentNo: 1, status: "confirmed", totalNet: 20 },
    { _id: "oct",   periodMonth: "2026-10", status: "reversed", totalNet: 90 },
  ];
  await svc.pullRuns({ schoolId: "S" });

  const cols = raw.prepare("PRAGMA table_info(payroll_runs_cache)").all().map((c) => c.name);
  check("adjustment_no column added", cols.includes("adjustment_no"), true);

  const runs = (await svc.listCachedRuns()).filter((r) => r._id !== "other-school");
  check("month, then its adjustments in order, then older months",
    runs.map((r) => [r._id, r.adjustmentNo]),
    [["nov", 0], ["nov-a1", 1], ["nov-a2", 2], ["oct", 0]]);
  check("discarded draft removed from the cache",
    runs.some((r) => r._id === "discarded"), false);
  check("another school's cache untouched",
    raw.prepare("SELECT COUNT(*) n FROM payroll_runs_cache WHERE school_id = 'X'").get().n, 1);

  serverRuns = [];
  await svc.pullRuns({ schoolId: "S" });
  check("an empty server list empties this school's cache",
    raw.prepare("SELECT COUNT(*) n FROM payroll_runs_cache WHERE school_id = 'S'").get().n, 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
