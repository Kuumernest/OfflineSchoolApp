// mobile/src/services/payroll.service.js
"use strict";

/**
 * Payroll on the phone: the same online-only actions as the web console
 * (web/src/pages/finance/payroll.tsx), and a cache of the runs list.
 *
 * Every write here goes straight to the server and nothing is queued. This is
 * a correctness decision rather than a scoping one. Payslip numbers come from a
 * server-side counter, and "which salary was in force in March" is a date query
 * against rows the server closes to the millisecond. Two phones generating the
 * same month offline would mint colliding payslip numbers against a salary
 * history neither could reconstruct — so there is no offline write path here,
 * and no outbox entry to lose. The web console treats these as online-only for
 * the same reason (payroll.tsx:74-76).
 *
 * Reads are cached so the screen opens with last-known figures when there is no
 * signal. A cached run is history, not a live figure: it is stamped with when
 * it was fetched so the screen can say so rather than implying it is current.
 * After every successful action the run the server answered with is written to
 * the cache at once (a discarded draft is removed), and then the whole list is
 * pulled again, so the list never shows a run the server no longer has.
 */

import { getDatabase }       from "../db/database";
import { ensureTableSchema } from "../db/schemaManager";
import api                   from "./api";

const RUNS = "payroll_runs_cache";

const ensureSchema = async (db) => {
  await ensureTableSchema(RUNS, async (database) => {
    await database.execAsync(`CREATE TABLE IF NOT EXISTS ${RUNS} (
      id               TEXT PRIMARY KEY,
      school_id        TEXT,
      period_month     TEXT,
      status           TEXT,
      staff_count      INTEGER NOT NULL DEFAULT 0,
      total_gross      INTEGER NOT NULL DEFAULT 0,
      total_deductions INTEGER NOT NULL DEFAULT 0,
      total_net        INTEGER NOT NULL DEFAULT 0,
      _fetched_at      TEXT
    )`);
    // Pre-existing installs won't have it. 0 = the month's own run; n = the
    // server's "Adjustment n" correcting a confirmed month.
    await database.execAsync(
      `ALTER TABLE ${RUNS} ADD COLUMN adjustment_no INTEGER NOT NULL DEFAULT 0`
    ).catch(() => {});
    // The list's "In review" and open-query badges (GET /finance/payroll adds
    // reviewState and openQueries to each run — finance.routes.js:680-700).
    await database.execAsync(
      `ALTER TABLE ${RUNS} ADD COLUMN review_state TEXT`
    ).catch(() => {});
    await database.execAsync(
      `ALTER TABLE ${RUNS} ADD COLUMN open_queries INTEGER NOT NULL DEFAULT 0`
    ).catch(() => {});
  }, db);
};

const mapRun = (row) => ({
  _id:             row.id,
  periodMonth:     row.period_month,
  adjustmentNo:    row.adjustment_no ?? 0,
  status:          row.status,
  staffCount:      row.staff_count,
  totalGross:      row.total_gross,
  totalDeductions: row.total_deductions,
  totalNet:        row.total_net,
  reviewState:     row.review_state ?? "none",
  openQueries:     row.open_queries ?? 0,
  fetchedAt:       row._fetched_at,
});

/** Last-known runs, straight from the cache. Works with no signal. */
export const listCachedRuns = async () => {
  const db = await getDatabase();
  await ensureSchema(db);
  const rows = await db.getAllAsync(
    // A month's adjustments sit directly under it, as on the web.
    `SELECT * FROM ${RUNS} ORDER BY period_month DESC, adjustment_no ASC`
  );
  return (rows ?? []).map(mapRun);
};

/** Refresh the cache from the server. Throws when offline — callers decide. */
export const pullRuns = async ({ schoolId }) => {
  const { data } = await api.get("/finance/payroll", { params: { schoolId } });
  const runs = data?.data ?? [];

  const db = await getDatabase();
  await ensureSchema(db);
  const now = new Date().toISOString();

  for (const r of runs) {
    await db.runAsync(
      `INSERT OR REPLACE INTO ${RUNS}
         (id, school_id, period_month, adjustment_no, status, staff_count,
          total_gross, total_deductions, total_net, review_state, open_queries,
          _fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r._id, schoolId, r.periodMonth, r.adjustmentNo ?? 0, r.status, r.staffCount ?? 0,
       r.totalGross ?? 0, r.totalDeductions ?? 0, r.totalNet ?? 0,
       r.reviewState ?? "none", r.openQueries ?? 0, now]
    ).catch(() => {});
  }

  // The server's list is the whole truth for this school. A draft discarded
  // in the web console is simply absent from it, and without this the phone
  // would keep showing it forever.
  const ids = runs.map((r) => String(r._id));
  await db.runAsync(
    ids.length
      ? `DELETE FROM ${RUNS} WHERE school_id = ? AND id NOT IN (${ids.map(() => "?").join(", ")})`
      : `DELETE FROM ${RUNS} WHERE school_id = ?`,
    [schoolId, ...ids]
  ).catch(() => {});

  return runs.length;
};

/**
 * One run with its payslips.
 *
 * Not cached: a payslip list is long, rarely looked at twice, and only useful
 * when it is current. The screen asks for it on demand and says plainly when
 * there is no signal to fetch it.
 */
export const fetchRunDetail = async ({ schoolId, runId }) => {
  const { data } = await api.get(`/finance/payroll/${runId}`, { params: { schoolId } });
  return data?.data ?? { run: null, payslips: [] };
};

// ─────────────────────────────────────────────────────────────────────────────
// KEEPING THE CACHE TRUE AFTER AN ACTION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Write one run the server just answered with into the cache.
 *
 * An upsert rather than INSERT OR REPLACE: an action answers with the stored
 * run document, which carries neither the list's openQueries count nor its
 * reviewState, and a replace would reset both until the next pull.
 */
export const cacheRun = async ({ schoolId, run }) => {
  if (!run?._id) return;
  const db = await getDatabase();
  await ensureSchema(db);
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO ${RUNS}
       (id, school_id, period_month, adjustment_no, status, staff_count,
        total_gross, total_deductions, total_net, review_state, open_queries,
        _fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       period_month     = excluded.period_month,
       adjustment_no    = excluded.adjustment_no,
       status           = excluded.status,
       staff_count      = excluded.staff_count,
       total_gross      = excluded.total_gross,
       total_deductions = excluded.total_deductions,
       total_net        = excluded.total_net,
       review_state     = COALESCE(?, review_state),
       _fetched_at      = excluded._fetched_at`,
    [String(run._id), schoolId, run.periodMonth, run.adjustmentNo ?? 0, run.status,
     run.staffCount ?? 0, run.totalGross ?? 0, run.totalDeductions ?? 0, run.totalNet ?? 0,
     run.reviewState ?? "none", run.openQueries ?? 0, now,
     run.reviewState ?? null]
  ).catch(() => {});
};

/** Drop a run from the cache — a discarded draft no longer exists. */
export const dropCachedRun = async ({ runId }) => {
  const db = await getDatabase();
  await ensureSchema(db);
  await db.runAsync(`DELETE FROM ${RUNS} WHERE id = ?`, [String(runId)]).catch(() => {});
};

/**
 * After a successful action: the answer first (so the cache is right even if
 * the signal drops now), then the server's whole list, which also brings the
 * review state and query counts the answer does not carry.
 */
const settle = async ({ schoolId, run, discardedId }) => {
  if (discardedId) await dropCachedRun({ runId: discardedId });
  else if (run) await cacheRun({ schoolId, run });
  await pullRuns({ schoolId }).catch(() => {});
};

// ─────────────────────────────────────────────────────────────────────────────
// ACTIONS — the same endpoints and bodies as web/src/services/finance.service.ts
// ─────────────────────────────────────────────────────────────────────────────
//
// Each throws on failure (offline included); the screen says which. All need
// payroll.process (finance.routes.js:101, routes at 755-1026).

/** Who can be put on a run (GET /finance/staff — payroll.view). */
export const fetchStaff = async ({ schoolId }) => {
  const { data } = await api.get("/finance/staff", { params: { schoolId } });
  return data?.data ?? [];
};

/** Draft payslips for a month (POST /finance/payroll/generate { periodMonth }). */
export const generateRun = async ({ schoolId, periodMonth }) => {
  const { data } = await api.post("/finance/payroll/generate", { schoolId, periodMonth });
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Pay a draft (or approved) run (POST …/confirm { method }). */
export const confirmRun = async ({ schoolId, runId, method }) => {
  const { data } = await api.post(`/finance/payroll/${runId}/confirm`, { schoolId, method });
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Reverse a confirmed run; a reason is required (finance.routes.js:902-905). */
export const reverseRun = async ({ schoolId, runId, reason }) => {
  const { data } = await api.post(`/finance/payroll/${runId}/reverse`, { schoolId, reason });
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Change one draft line (PATCH …/lines/:lineId). Stored on the payslip only. */
export const editLine = async ({ schoolId, runId, lineId, patch }) => {
  const { data } = await api.patch(`/finance/payroll/${runId}/lines/${lineId}`, { schoolId, ...patch });
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Leave a line off this draft, or put it back (POST …/exclude { excluded }). */
export const setLineExcluded = async ({ schoolId, runId, lineId, excluded }) => {
  const { data } = await api.post(
    `/finance/payroll/${runId}/lines/${lineId}/exclude`, { schoolId, excluded }
  );
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Add a line by hand (POST …/lines { userId, … }). */
export const addLine = async ({ schoolId, runId, userId, patch }) => {
  const { data } = await api.post(`/finance/payroll/${runId}/lines`, { schoolId, userId, ...patch });
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Rebuild unedited lines from the salaries in force now. */
export const regenerateRun = async ({ schoolId, runId }) => {
  const { data } = await api.post(`/finance/payroll/${runId}/regenerate`, { schoolId });
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Throw a draft (or approved, unpaid) run away; the month can be generated again. */
export const discardRun = async ({ schoolId, runId }) => {
  const { data } = await api.post(`/finance/payroll/${runId}/discard`, { schoolId });
  await settle({ schoolId, discardedId: runId });
  return data;
};

/** Send a draft to the staff on it for review. Answers { run, days, staff }. */
export const sendForReview = async ({ schoolId, runId }) => {
  const { data } = await api.post(`/finance/payroll/${runId}/review/send`, { schoolId });
  await settle({ schoolId, run: data?.run });
  return data;
};

/** End the staff review early (refused while a query is open). */
export const closeReview = async ({ schoolId, runId }) => {
  const { data } = await api.post(`/finance/payroll/${runId}/review/close`, { schoolId });
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Answer a staff query: { decision: "accept"|"reject", response?, periods? }. */
export const respondToQuery = async ({ schoolId, runId, queryId, body }) => {
  const { data } = await api.post(
    `/finance/payroll/${runId}/queries/${queryId}/respond`, { schoolId, ...body }
  );
  await settle({ schoolId, run: data?.run });
  return data;
};

/** Open "Adjustment n" against a confirmed month. */
export const createAdjustment = async ({ schoolId, runId }) => {
  const { data } = await api.post(`/finance/payroll/${runId}/adjustments`, { schoolId });
  await settle({ schoolId, run: data?.run });
  return data;
};

// ─────────────────────────────────────────────────────────────────────────────
// SALARIES — online, like the web console's Salaries page
// ─────────────────────────────────────────────────────────────────────────────

/** Salaries currently in force (GET /finance/salary-structures — payroll.view). */
export const fetchSalaries = async ({ schoolId }) => {
  const { data } = await api.get("/finance/salary-structures", { params: { schoolId } });
  return data?.data ?? [];
};

/**
 * Set a salary from a date (POST — payroll.setSalary, finance.routes.js:451).
 * The server closes the one in force rather than overwriting it.
 */
export const createSalary = async (payload) => {
  const { data } = await api.post("/finance/salary-structures", payload);
  return data?.data;
};

/**
 * Correct the salary in force (PATCH — payroll.setSalary, finance.routes.js:550).
 * Refused once a payslip has been paid against it, or once it is superseded.
 */
export const updateSalary = async (id, payload) => {
  const { data } = await api.patch(`/finance/salary-structures/${id}`, payload);
  return data?.data;
};

export default {
  listCachedRuns,
  pullRuns,
  fetchRunDetail,
  cacheRun,
  dropCachedRun,
  fetchStaff,
  generateRun,
  confirmRun,
  reverseRun,
  editLine,
  setLineExcluded,
  addLine,
  regenerateRun,
  discardRun,
  sendForReview,
  closeReview,
  respondToQuery,
  createAdjustment,
  fetchSalaries,
  createSalary,
  updateSalary,
};
