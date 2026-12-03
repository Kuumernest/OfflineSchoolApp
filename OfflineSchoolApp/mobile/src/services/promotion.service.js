// mobile/src/services/promotion.service.js
"use strict";

/**
 * End-of-year rollover on the phone.
 *
 * Generating, reviewing, committing, reversing and discarding a rollover are
 * the web console's own calls (web/src/services/promotion.service.ts) against
 * backend/src/routes/promotion.routes.js, and they are ONLINE ONLY. A rollover
 * rewrites the class of every student in one act, so nothing here is queued:
 * two phones committing the same rollover offline would each move a roster the
 * other had already moved. Online, the server is the single judge — a run that
 * is no longer a draft refuses a change, a commit or a discard (NOT_DRAFT,
 * services/promotion.service.js), a second run for the same years is refused
 * by its unique index (RUN_EXISTS), and a commit with an undecided pupil is
 * refused (UNASSIGNED) — so a stale phone cannot do harm, only be told no.
 *
 * What the phone also needs is the other direction: which class a student
 * was in, year by year. That is a read, it is small, and it is what a parent
 * standing in front of you asks about — so it is cached per student and opens
 * with no signal.
 */

import { getDatabase }       from "../db/database";
import { ensureTableSchema } from "../db/schemaManager";
import api                   from "./api";

const HISTORY = "enrollment_history";

const ensureSchema = async (db) => {
  await ensureTableSchema(HISTORY, async (database) => {
    await database.execAsync(`CREATE TABLE IF NOT EXISTS ${HISTORY} (
      id            TEXT PRIMARY KEY,
      school_id     TEXT,
      student_id    TEXT NOT NULL,
      academic_year TEXT NOT NULL,
      class_id      TEXT,
      class_name    TEXT,
      outcome       TEXT,
      _fetched_at   TEXT
    )`);
    await database.execAsync(
      `CREATE INDEX IF NOT EXISTS idx_enrollment_history_student
       ON ${HISTORY}(student_id, academic_year)`
    ).catch(() => {});
  }, db);
};

const mapRow = (row) => ({
  _id:          row.id,
  studentId:    row.student_id,
  academicYear: row.academic_year,
  classId:      row.class_id,
  className:    row.class_name,
  outcome:      row.outcome,
});

/** Last-known history for a student. Works with no signal. */
export const cachedHistory = async (studentId) => {
  const db = await getDatabase();
  await ensureSchema(db);
  const rows = await db.getAllAsync(
    `SELECT * FROM ${HISTORY} WHERE student_id = ? ORDER BY academic_year ASC`,
    [studentId]
  );
  return (rows ?? []).map(mapRow);
};

/**
 * Refresh one student's history.
 *
 * Rows are replaced rather than merged: the server is the only writer here, so
 * a row this device holds that the server no longer has is not local work worth
 * protecting — it is a reversed rollover that has been undone, and keeping it
 * would show a year the student never completed.
 */
export const pullHistory = async ({ schoolId, studentId }) => {
  const { data } = await api.get(`/promotion/students/${studentId}/history`, {
    params: { schoolId },
  });
  const rows = data?.data ?? [];

  const db = await getDatabase();
  await ensureSchema(db);
  const now = new Date().toISOString();

  await db.runAsync(`DELETE FROM ${HISTORY} WHERE student_id = ?`, [studentId])
    .catch(() => {});

  for (const r of rows) {
    await db.runAsync(
      `INSERT OR REPLACE INTO ${HISTORY}
         (id, school_id, student_id, academic_year, class_id, class_name, outcome, _fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [r._id, schoolId, r.studentId, r.academicYear, r.classId ?? null,
       r.className ?? null, r.outcome ?? null, now]
    ).catch(() => {});
  }

  return rows.length;
};

// ─────────────────────────────────────────────────────────────────────────────
// RUNS — online reads, not cached
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Rollovers, newest first.
 *
 * Not cached: a rollover is looked at around the one week a year it happens,
 * and a stale copy of something this consequential is worse than an honest
 * "no connection".
 */
export const fetchRuns = async ({ schoolId }) => {
  const { data } = await api.get("/promotion/runs", { params: { schoolId } });
  return data?.data ?? [];
};

export const fetchRun = async ({ schoolId, runId }) => {
  const { data } = await api.get(`/promotion/runs/${runId}`, { params: { schoolId } });
  return data?.data ?? { run: null, decisions: [] };
};

// ─────────────────────────────────────────────────────────────────────────────
// RUN ACTIONS — online only, the web console's calls
// (web/src/services/promotion.service.ts:53-96)
// ─────────────────────────────────────────────────────────────────────────────

/** Whole-cohort work (web/src/lib/axios.ts:392-396 TIMEOUTS.long). */
const LONG = 120_000;

/** Produces a DRAFT; no student moves until it is committed (routes :207-235). */
export const generateRun = async ({ schoolId, fromYear, toYear }) => {
  const { data } = await api.post(
    "/promotion/runs", { schoolId, fromYear, toYear }, { timeout: LONG }
  );
  return data; // { run, message }
};

/** One pupil's decision on a draft (routes :237-259). */
export const setDecision = async ({ schoolId, runId, studentId, outcome, toClassId }) => {
  const { data } = await api.patch(
    `/promotion/runs/${runId}/decisions/${studentId}`,
    { schoolId, outcome, toClassId }
  );
  return data; // { data: decision, counts }
};

/** Applies a draft (routes :298-311). Refused while a pupil is unassigned. */
export const commitRun = async ({ schoolId, runId }) => {
  const { data } = await api.post(
    `/promotion/runs/${runId}/commit`, { schoolId }, { timeout: LONG }
  );
  return data; // { run, applied }
};

/** Undoes a committed run; the reason is required (routes :313-332). */
export const reverseRun = async ({ schoolId, runId, reason }) => {
  const { data } = await api.post(
    `/promotion/runs/${runId}/reverse`, { schoolId, reason }, { timeout: LONG }
  );
  return data; // { run, restored, enrollmentsRemoved }
};

/** Only a draft can be discarded (routes :272-296). */
export const discardRun = async ({ schoolId, runId }) => {
  await api.delete(`/promotion/runs/${runId}`, { params: { schoolId } });
};

// ─────────────────────────────────────────────────────────────────────────────
// PROGRESSION — which class leads to which, and the year's bars
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The progression map; with `year`, also what a run for that year would judge
 * each class by (routes :55-122). Same shape as web fetchProgression
 * (web/src/services/promotion.service.ts:22-26).
 */
export const fetchProgression = async ({ schoolId, year }) => {
  const params = { schoolId };
  if (year) params.year = year;
  const { data } = await api.get("/promotion/progression", { params });
  return {
    data:       data?.data ?? [],
    count:      data?.count ?? 0,
    incomplete: data?.incomplete ?? 0,
    year:       data?.year ?? null,
  };
};

/** Destinations and final-year flags (routes :124-176). */
export const saveProgression = async ({ schoolId, entries }) => {
  const { data } = await api.put("/promotion/progression", { schoolId, entries });
  return data?.data ?? [];
};

/**
 * A year's promotion bars, as web saveBars (web/src/services/
 * academicRules.service.ts:62-76): validated, refused while a draft run exists
 * (PROMOTION_RUN_DRAFT), audited with the reason (REASON_REQUIRED) —
 * backend/src/routes/academicStructure.routes.js:337-400.
 */
export const saveBars = async ({ schoolId, year, bars, reason }) => {
  const { data } = await api.put(
    `/academic-structure/${encodeURIComponent(schoolId)}/${encodeURIComponent(year)}/rules`,
    { rules: bars, reason }
  );
  return { changed: Boolean(data?.changed), rules: data?.rules };
};

/**
 * The school's current academic year, as web useSchoolYear reads it
 * (web/src/hooks/useSchoolYear.ts:26-46): GET /admin/school-info, else null.
 */
export const fetchSchoolYear = async ({ schoolId }) => {
  const { data } = await api.get("/admin/school-info", { params: { schoolId } });
  const s = data?.school || data;
  const y = s?.currentAcademicYear;
  return typeof y === "string" && y ? y.replace("-", "/") : null;
};

export default {
  cachedHistory, pullHistory, fetchRuns, fetchRun,
  generateRun, setDecision, commitRun, reverseRun, discardRun,
  fetchProgression, saveProgression, saveBars, fetchSchoolYear,
};
