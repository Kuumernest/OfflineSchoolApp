// src/services/attendance.service.js
"use strict";

/**
 * attendance.service.js
 *
 * Fixed issues:
 *  #C2   — schemaVerified flag replaced with ensureTableSchema
 *  #C5   — local generateId replaced with generateUUID from idHelpers
 *  #M1   — safeAddColumn imported from dbHelpers (local duplicate removed)
 *  #M3   — NOT_DELETED constant used in queries
 *  #PERF — NetInfo.fetch() removed from every method hot path; connectivity
 *           state is now read from the same background listener used in api.js
 *  #DDL  — Multi-statement db.execAsync strings split into individual calls
 *           so expo-sqlite never receives more than one statement at a time
 *  #COL  — _synced filter uses (_synced = 0 OR _synced IS NULL) consistently
 *           and never references columns that may not exist in older schemas
 */

import api                   from "./api";
import { withTransaction }   from "../db/dbHelpers";
import { getDatabase }       from "../db/database";
import { ensureTableSchema } from "../db/schemaManager";
import {
  safeAddColumn,
  tableExists,
  getTableColumns,
  NOT_DELETED,
}                            from "../db/dbHelpers";
import { generateUUID }      from "../utils/idHelpers";
import NetInfo               from "@react-native-community/netinfo";
import { MutationQueue }     from "./mutationQueue.service";
import { fetchScheduledTeachersLocal } from "./teacherStats.service";
import { todayKey, toDateKey } from "../utils/localDate";

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 1 — CONNECTIVITY TRACKING
// ═════════════════════════════════════════════════════════════════════════════

let _isConnected = true;

const _unsubscribe = NetInfo.addEventListener((state) => {
  _isConnected = state.isConnected !== false;
});
void _unsubscribe;

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 2 — TIME HELPERS
// ═════════════════════════════════════════════════════════════════════════════

// The phone's own calendar day, not UTC's: the register a teacher takes just
// after midnight in UTC+1 is today's, and toISOString() filed it as
// yesterday's. The server keeps whatever day it is sent (shared/attendance.js
// dateStr), so this is the decision that sticks. Same rule as the web console.
const todayStr = todayKey;
const nowStr   = () => new Date().toISOString();

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 3 — ID RESOLVERS
// ═════════════════════════════════════════════════════════════════════════════

const resolveStudentId = (value) => {
  if (value == null) return null;
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim() || null;
  }
  const raw =
    value.studentId  ??
    value.student_id ??
    value._id        ??
    value.id         ??
    null;
  return raw != null ? String(raw).trim() || null : null;
};

const resolveClassId = (value) => {
  if (value == null) return null;
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim() || null;
  }
  const raw =
    value.classId  ??
    value.class_id ??
    value._id      ??
    value.id       ??
    null;
  return raw != null ? String(raw).trim() || null : null;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 4 — COLUMN NAME CACHE
// ═════════════════════════════════════════════════════════════════════════════

let _studentIdCol = "student_id";
let _classIdCol   = "class_id";

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 5 — SCHEMA SETUP
// ═════════════════════════════════════════════════════════════════════════════

const ensureSchema = (db) =>
  ensureTableSchema(
    "attendance",
    async (db) => {
      const attExists = await tableExists(db, "attendance");

      if (attExists) {
        const cols = await getTableColumns(db, "attendance");
        console.log("[attendance] Existing columns:", cols);

        _studentIdCol = cols.includes("student_id") ? "student_id" : "studentId";
        _classIdCol   = cols.includes("class_id")   ? "class_id"   : "classId";

        const needed = [
          ["schoolId",   "TEXT"],
          ["subjectId",  "TEXT"],
          ["periodId",   "TEXT"],
          ["note",       "TEXT"],
          ["_synced",    "INTEGER DEFAULT 0"],
          ["_synced_at", "TEXT"],
          ["created_at", "TEXT"],
          ["updated_at", "TEXT"],
        ];
        for (const [col, def] of needed) {
          await safeAddColumn(db, "attendance", col, def);
        }
      } else {
        _studentIdCol = "student_id";
        _classIdCol   = "class_id";

        await db.execAsync(
          `CREATE TABLE IF NOT EXISTS attendance (
             id          TEXT PRIMARY KEY,
             schoolId    TEXT,
             class_id    TEXT,
             subjectId   TEXT,
             periodId    TEXT,
             student_id  TEXT NOT NULL,
             date        TEXT NOT NULL,
             status      TEXT NOT NULL,
             note        TEXT,
             _synced     INTEGER DEFAULT 0,
             _synced_at  TEXT,
             created_at  TEXT,
             updated_at  TEXT
           )`
        );
      }

      await db.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_att_date ON attendance(date)`
      ).catch(() => {});
      await db.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_att_synced ON attendance(_synced)`
      ).catch(() => {});
      await db.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_att_class_date ON attendance(${_classIdCol}, date)`
      ).catch(() => {});
      await db.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_att_student_date ON attendance(${_studentIdCol}, date)`
      ).catch(() => {});

      const taExists = await tableExists(db, "teacher_attendance");

      if (taExists) {
        const cols  = await getTableColumns(db, "teacher_attendance");
        const needed = [
          ["schoolId",     "TEXT"],
          ["checkInTime",  "TEXT"],
          ["checkOutTime", "TEXT"],
          ["note",         "TEXT"],
          ["_synced",      "INTEGER DEFAULT 0"],
          ["_synced_at",   "TEXT"],
          ["created_at",   "TEXT"],
          ["updated_at",   "TEXT"],
        ];
        for (const [col, def] of needed) {
          await safeAddColumn(db, "teacher_attendance", col, def);
        }
      } else {
        await db.execAsync(
          `CREATE TABLE IF NOT EXISTS teacher_attendance (
             id           TEXT PRIMARY KEY,
             schoolId     TEXT,
             teacherId    TEXT NOT NULL,
             date         TEXT NOT NULL,
             status       TEXT NOT NULL,
             checkInTime  TEXT,
             checkOutTime TEXT,
             note         TEXT,
             _synced      INTEGER DEFAULT 0,
             _synced_at   TEXT,
             created_at   TEXT,
             updated_at   TEXT
           )`
        );
      }

      await db.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_ta_date ON teacher_attendance(date)`
      ).catch(() => {});
      await db.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_ta_teacher_date ON teacher_attendance(teacherId, date)`
      ).catch(() => {});
      await db.execAsync(
        // Its own name: idx_ta_synced already names teacher_assignments(_synced) in the core schema, so this index never existed.
        `CREATE INDEX IF NOT EXISTS idx_teacher_att_synced ON teacher_attendance(_synced)`
      ).catch(() => {});

      await db.execAsync(
        `CREATE TABLE IF NOT EXISTS teacher_profiles (
           id         TEXT PRIMARY KEY,
           schoolId   TEXT,
           name       TEXT,
           email      TEXT,
           updated_at TEXT
         )`
      ).catch(() => {});
      await db.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_tp_school ON teacher_profiles(schoolId)`
      ).catch(() => {});

      console.log(
        `[attendance] Schema verified` +
        ` (student_id="${_studentIdCol}", class_id="${_classIdCol}")`
      );
    },
    db
  );

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 6 — UPSERT HELPERS
// ═════════════════════════════════════════════════════════════════════════════

const upsertStudentAttendance = async (db, {
  id, schoolId, classId, subjectId, periodId,
  studentId, date, status, note, synced, now,
}) => {
  const sc = _studentIdCol;
  const cc = _classIdCol;

  // The natural key, as the server's unique index and pullRecent spell it:
  // pupil, class, subject, period, DAY. Matching on pupil/class/day alone let
  // period 2's register overwrite period 1's row for the same day, and a past
  // day's correction land on whichever period happened to be stored first.
  const existing = await db.getFirstAsync(
    `SELECT id FROM attendance
      WHERE ${sc} = ? AND ${cc} = ? AND date = ?
        AND IFNULL(subjectId, '') = ? AND IFNULL(periodId, '') = ?`,
    [studentId, classId ?? null, date, subjectId ? String(subjectId) : "", periodId ? String(periodId) : ""]
  ).catch(() => null);

  if (existing) {
    await db.runAsync(
      `UPDATE attendance
       SET status = ?, note = ?, _synced = ?, updated_at = ?
       WHERE id = ?`,
      [status, note ?? null, synced ? 1 : 0, now, existing.id]
    );
  } else {
    await db.runAsync(
      `INSERT INTO attendance
         (id, schoolId, ${cc}, subjectId, periodId,
          ${sc}, date, status, note,
          _synced, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        schoolId  ?? null,
        classId   ?? null,
        subjectId ?? null,
        periodId  ?? null,
        studentId,
        date, status,
        note      ?? null,
        synced ? 1 : 0,
        now, now,
      ]
    );
  }
  // The row actually written. A re-mark updates the existing row, whose id is
  // not the fresh one the caller generated, and the outbox's __local must name
  // the real row or the backfill cannot see it is already queued.
  return existing?.id ?? id;
};

const upsertTeacherAttendance = async (db, {
  id, schoolId, teacherId, date, status,
  checkInTime, checkOutTime, note, synced, now,
}) => {
  const existing = await db.getFirstAsync(
    `SELECT id FROM teacher_attendance WHERE teacherId = ? AND date = ?`,
    [teacherId, date]
  ).catch(() => null);

  if (existing) {
    await db.runAsync(
      `UPDATE teacher_attendance
       SET status = ?, checkInTime = ?, checkOutTime = ?,
           note = ?, _synced = ?, updated_at = ?
       WHERE teacherId = ? AND date = ?`,
      [status, checkInTime ?? null, checkOutTime ?? null,
       note ?? null, synced ? 1 : 0, now,
       teacherId, date]
    );
  } else {
    await db.runAsync(
      `INSERT INTO teacher_attendance
         (id, schoolId, teacherId, date, status,
          checkInTime, checkOutTime, note,
          _synced, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, schoolId ?? null, teacherId, date, status,
        checkInTime  ?? null,
        checkOutTime ?? null,
        note         ?? null,
        synced ? 1 : 0,
        now, now,
      ]
    );
  }
  return existing?.id ?? id;   // see upsertStudentAttendance
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 7 — PUSH UNSYNCED
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Queues any attendance row that has not reached the server, then lets the
 * shared outbox send it.
 *
 * This used to POST the rows itself. That made it a second sender beside the
 * outbox — which attendance also enqueues to — so a record whose queued
 * mutation was in backoff got sent anyway, without an Idempotency-Key, and
 * the backend had no way to recognise the duplicate. Now there is one
 * sender; this only produces work for it.
 */

/**
 * Mirror the register for a window of recent days.
 *
 * ── Why this is a merge and not an upsert ────────────────────────────────────
 *
 * The obvious version — insert every server row by its _id — would double every
 * register on the device. A row taken on this phone is written with a local
 * generateUUID(); the server's bulk endpoint derives its own id from
 * (school, class, subject, period, student, date) and ignores whatever the
 * client called it. So the same lesson's register comes back under a different
 * id and sits beside the one already there.
 *
 * The natural key is therefore what identifies a row here, not the id. Server
 * rows are matched against local ones on those six fields, and where a match
 * exists the local id is kept — anything already pointing at it stays pointing
 * at it.
 *
 * ── What must never be overwritten ───────────────────────────────────────────
 *
 * A row with _synced = 0 is a register somebody took on this device that has
 * not reached the server yet. The server's copy of that lesson is the OLD one,
 * by definition, so writing it over the local row would silently undo a
 * teacher's correction and there would be no trace of it. Those rows are left
 * exactly alone; the outbox pushes them, and the next mirror after that sees
 * them agree.
 *
 * ── Why a window ─────────────────────────────────────────────────────────────
 *
 * A school year of registers is tens of thousands of rows and nobody scrolls
 * back that far on a phone. Thirty days covers the month's reports and the
 * corrections anybody actually makes; older days are still reachable through
 * the report screens, which fetch on demand as they always did.
 */
/** Synced registers dated before `day` (YYYY-MM-DD), removed. */
export const trimBefore = async (db, day) => {
  const result = await db.runAsync(
    `DELETE FROM attendance WHERE _synced = 1 AND date < ?`, [day]
  ).catch(() => null);
  return result?.changes ?? 0;
};

export const pullRecent = async ({ schoolId, days = 30 } = {}) => {
  const db = await getDatabase();
  await ensureSchema(db);

  const end   = new Date();
  const start = new Date(end.getTime() - days * 86400000);
  // Local calendar days, as registers are now dated: a UTC window ended on
  // yesterday for the first hours of every day east of Greenwich.
  const iso   = (d) => toDateKey(d);

  const { data } = await api.get("/attendance/students", {
    params: { schoolId, startDate: iso(start), endDate: iso(end) },
  });

  // Registers before the window, already on the server, are no longer kept:
  // the phone only ever pulls these thirty days, so older synced rows were
  // never refreshed and only grew (decided 2026-10-16, docs/41 §7). The
  // report screens fetch older days on demand. An unsynced register stays,
  // whatever its date, until the outbox has sent it.
  await trimBefore(db, iso(start));

  const records = data?.records ?? data?.data ?? [];
  if (!Array.isArray(records) || !records.length) return { count: 0 };

  // The natural key, spelled the same way on both sides of the comparison.
  const keyOf = (r) => [
    String(r.classId  ?? r.class_id  ?? ""),
    String(r.subjectId ?? r.subject_id ?? ""),
    String(r.periodId ?? r.period_id ?? ""),
    String(r.studentId ?? r.student_id ?? ""),
    String(r.date ?? "").slice(0, 10),
  ].join("|");

  // One read for the window rather than a lookup per row: a class of forty over
  // thirty days is twelve hundred rows, and twelve hundred SELECTs is the shape
  // of slowness this app has been carrying elsewhere.
  const localRows = await db.getAllAsync(
    `SELECT id, class_id, subjectId, periodId, student_id, date, _synced
       FROM attendance WHERE date >= ? AND date <= ?`,
    [iso(start), iso(end)]
  ).catch(() => []);

  const localByKey = new Map(localRows.map((r) => [keyOf(r), r]));

  const now = new Date().toISOString();
  let written = 0;
  let kept    = 0;

  await withTransaction(db, async () => {
    for (const r of records) {
      const key   = keyOf(r);
      const local = localByKey.get(key);

      // Not ours to overwrite: this device holds a newer register that has not
      // been sent. Leave it, and let the outbox settle the argument.
      if (local && local._synced === 0) { kept++; continue; }

      if (local) {
        await db.runAsync(
          `UPDATE attendance
              SET status = ?, note = ?, _synced = 1, _synced_at = ?, updated_at = ?
            WHERE id = ?`,
          [r.status ?? null, r.note ?? null, now, r.updatedAt ?? now, local.id]
        );
      } else {
        await db.runAsync(
          `INSERT OR IGNORE INTO attendance
             (id, schoolId, class_id, subjectId, periodId, student_id, date,
              status, note, _synced, _synced_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
          [
            String(r._id ?? r.id),
            String(r.schoolId ?? schoolId ?? ""),
            r.classId ?? null,
            r.subjectId ?? null,
            r.periodId ?? null,
            String(r.studentId ?? ""),
            String(r.date ?? "").slice(0, 10),
            r.status ?? null,
            r.note ?? null,
            now,
            r.createdAt ?? now,
            r.updatedAt ?? now,
          ]
        );
      }
      written++;
    }
  });

  if (kept) {
    console.log(`[attendance] mirror: ${written} written, ${kept} local row(s) left alone`);
  }
  return { count: written, keptLocal: kept };
};

export const pushUnsyncedAttendance = async () => {
  const db = await getDatabase();
  await ensureSchema(db);

  if (!_isConnected) return;

  try {
    const { backfillOutbox } = require("./syncBackfill.service");
    const { MutationQueue }  = require("./mutationQueue.service");
    await backfillOutbox();
    await MutationQueue.drain({ includeUploads: false });
  } catch (err) {
    console.warn("[attendance] pushUnsyncedAttendance failed:", err?.message);
  }
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 8 — SERVICE OBJECT
// ═════════════════════════════════════════════════════════════════════════════

export const AttendanceService = {

  async getStudentAttendanceToday(classId, schoolId, periodId = null) {
    return this.getStudentAttendanceForDate(classId, schoolId, todayStr(), periodId);
  },

  /**
   * The register of one class for one date: the roster with each pupil's
   * mark, or without one.
   *
   * Online, the server builds it (and it may be asked for a day other than
   * today — a reminder tapped for a class whose date the phone knows). Offline,
   * the phone builds the same shape from its own students table and
   * attendance rows. The old offline answer was the attendance rows alone,
   * with no roster at all, so the register screen drew an empty class and
   * called it one with no pupils.
   *
   * `rosterKnown` tells the two apart: false means the phone holds no pupils
   * for this school at all, so an empty roster says nothing about the class.
   */
  async getStudentAttendanceForDate(classId, schoolId, date, periodId = null) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date ?? "")) ? String(date) : todayStr();

    if (_isConnected) {
      try {
        const params = { classId, schoolId, date: day };
        if (periodId) params.periodId = periodId;
        const response = await api.get("/attendance/students/today", { params });

        const records =
          response.data?.records ||
          response.data?.data    ||
          (Array.isArray(response.data) ? response.data : []);

        if (records.length) await this._cacheStudentAttendance(records, schoolId);
        return { ...response.data, source: "api", rosterKnown: true };
      } catch (err) {
        console.warn("[attendance] getStudentAttendanceForDate API failed:", err?.message);
      }
    }

    return this._getRosterLocal({ classId, schoolId, date: day, periodId });
  },

  /** The server's register shape, from the phone's own tables. */
  async _getRosterLocal({ classId, schoolId, date, periodId }) {
    const db = await getDatabase();
    await ensureSchema(db);

    const sid = schoolId ? String(schoolId) : null;
    const cid = String(classId);

    // Both spellings of the class and school columns have been written over
    // the table's life; a pupil is in the class under either.
    const students = await db.getAllAsync(
      `SELECT * FROM students
       WHERE (class_id = ? OR classId = ?)
         ${sid ? "AND (school_id = ? OR schoolId = ?)" : ""}
         AND (deleted_at IS NULL OR deleted_at = '')
         AND (is_active IS NULL OR is_active != 0)
         AND (status IS NULL OR status NOT IN ('rejected', 'pending'))
       ORDER BY studentName ASC`,
      sid ? [cid, cid, sid, sid] : [cid, cid]
    ).catch(() => []);

    const anyForSchool = sid
      ? await db.getFirstAsync(
          `SELECT 1 AS one FROM students WHERE (school_id = ? OR schoolId = ?) LIMIT 1`, [sid, sid]
        ).catch(() => null)
      : await db.getFirstAsync(`SELECT 1 AS one FROM students LIMIT 1`).catch(() => null);

    const { records } = await this._getStudentAttendanceLocal({ classId: cid, schoolId: sid, date, periodId });
    const bySid = new Map();
    for (const r of records ?? []) {
      const key = String(r[_studentIdCol] ?? r.student_id ?? r.studentId ?? "");
      if (key && !bySid.has(key)) bySid.set(key, { ...r, studentId: key, classId: r[_classIdCol] ?? r.classId ?? cid });
    }

    const roster = (students ?? []).map((s) => {
      const id = String(s.id ?? s._id ?? "");
      return {
        student: {
          _id:         id,
          studentName: s.studentName || s.name || [s.firstName, s.lastName].filter(Boolean).join(" ") || null,
          email:       s.email || null,
          admissionNo: s.admissionNo || s.admissionNumber || s.enrollmentNo || null,
        },
        attendance: bySid.get(id) || null,
      };
    });

    const marked = roster.filter((r) => r.attendance).length;
    const by = (status) => roster.filter((r) => r.attendance?.status === status).length;

    return {
      success:     true,
      date,
      periodId:    periodId || null,
      records:     records ?? [],
      roster,
      summary: {
        total: roster.length, marked,
        present: by("present"), absent: by("absent"), late: by("late"), excused: by("excused"),
      },
      source:      "local",
      rosterKnown: Boolean(anyForSchool),
    };
  },

  async getStudentAttendance(params = {}) {
    if (_isConnected) {
      try {
        const response = await api.get("/attendance/students", { params });

        const records =
          response.data?.records ||
          response.data?.data    ||
          (Array.isArray(response.data) ? response.data : []);

        if (records.length) await this._cacheStudentAttendance(records, params.schoolId);
        return response.data;
      } catch (err) {
        console.warn("[attendance] getStudentAttendance API failed:", err?.message);
      }
    }

    return this._getStudentAttendanceLocal(params);
  },

  async _getStudentAttendanceLocal({
    classId, schoolId, studentId, date, startDate, endDate, periodId,
  } = {}) {
    const db = await getDatabase();
    await ensureSchema(db);

    const sc     = _studentIdCol;
    const cc     = _classIdCol;
    const params = [];
    let   where  = "WHERE 1=1";

    if (classId)   { where += ` AND ${cc} = ?`;   params.push(classId);   }
    if (schoolId)  { where += " AND schoolId = ?"; params.push(schoolId);  }
    if (studentId) { where += ` AND ${sc} = ?`;   params.push(studentId); }
    if (date)      { where += " AND date = ?";     params.push(date);      }
    if (startDate) { where += " AND date >= ?";    params.push(startDate); }
    if (endDate)   { where += " AND date <= ?";    params.push(endDate);   }
    if (periodId)  { where += " AND periodId = ?"; params.push(periodId);  }

    const records = await db.getAllAsync(
      `SELECT * FROM attendance ${where} ORDER BY date DESC, created_at DESC`,
      params
    ).catch(() => []);

    return { records, source: "local" };
  },

  async _cacheStudentAttendance(records, schoolId) {
    if (!records?.length) return;

    const db  = await getDatabase();
    await ensureSchema(db);
    const now = nowStr();

    for (const r of records) {
      const studentId = resolveStudentId(
        r.studentId ?? r.student_id ?? r.student ?? null
      );
      if (!studentId) {
        console.warn("[attendance] _cacheStudentAttendance: no studentId — skipping");
        continue;
      }

      const id      = String(r._id || r.id || generateUUID());
      const classId = resolveClassId(r.classId ?? r.class_id ?? null);

      try {
        await upsertStudentAttendance(db, {
          id,
          schoolId:  r.schoolId  || schoolId || null,
          classId,
          subjectId: r.subjectId || r.subject_id || null,
          periodId:  r.periodId  || r.period_id  || null,
          studentId,
          date:      r.date,
          status:    r.status,
          note:      r.note || null,
          synced:    true,
          now,
        });
      } catch (err) {
        console.warn(`[attendance] Failed to cache ${id}:`, err?.message);
      }
    }
  },

  async markStudentAttendance({
    schoolId, classId, subjectId, periodId,
    studentId, date, status, note,
  }) {
    const resolvedStudentId = resolveStudentId(studentId);
    if (!resolvedStudentId) {
      throw new Error("[attendance] markStudentAttendance: studentId is required");
    }

    const db  = await getDatabase();
    await ensureSchema(db);

    const id  = generateUUID();
    const now = nowStr();

    const rowId = await upsertStudentAttendance(db, {
      id, schoolId, classId, subjectId, periodId,
      studentId: resolvedStudentId,
      date, status, note,
      synced: false, now,
    });

    await MutationQueue.enqueue({
      entityKey: `attendance:student:${schoolId}:${classId}:${subjectId || ""}:${resolvedStudentId}:${date}${periodId ? `:${periodId}` : ""}`,
      method: "POST",
      endpoint: "/attendance/students",
      payload: { schoolId, classId, subjectId, periodId, studentId: resolvedStudentId, date, status, note, __local: { table: "attendance", ids: [rowId] } },
    });

    return { id, studentId: resolvedStudentId, date, status, source: "local" };
  },

  async markClassAttendanceBulk({
    schoolId, classId, subjectId, periodId, date, records,
  }) {
    if (!Array.isArray(records) || !records.length) {
      return { classId, date, count: 0, source: "local" };
    }

    const db  = await getDatabase();
    await ensureSchema(db);
    const now = nowStr();

    let localSaved  = 0;
    let localFailed = 0;

    for (const r of records) {
      const studentId = resolveStudentId(
        r.studentId ?? r.student_id ?? r.student ?? r.id ?? null
      );
      if (!studentId) {
        console.warn("[attendance] markClassAttendanceBulk: no studentId — skipping");
        localFailed++;
        continue;
      }

      try {
        await upsertStudentAttendance(db, {
          id:       generateUUID(),
          schoolId, classId, subjectId, periodId,
          studentId,
          date,
          status: r.status || "present",
          note:   r.note   || null,
          synced: false, now,
        });
        localSaved++;
      } catch (err) {
        console.warn(`[attendance] Bulk local fail for ${studentId}:`, err?.message);
        localFailed++;
      }
    }

    console.log(
      `[attendance] Bulk local: ${localSaved} saved, ${localFailed} failed`
    );

    const serverRecords = records.map((r) => {
        const studentId = resolveStudentId(
          r.studentId ?? r.student_id ?? r.student ?? r.id ?? null
        );
        return studentId
          ? { studentId, status: r.status || "present", note: r.note || null }
          : null;
      }).filter(Boolean);

    // This register's rows only — its day AND its period. The whole class's
    // unsynced rows for the day included other periods' registers, which this
    // request does not carry, and its success would have marked them sent.
    const localIds = await db.getAllAsync(
      `SELECT id FROM attendance
        WHERE ${_classIdCol} = ? AND date = ? AND _synced = 0
          AND IFNULL(subjectId, '') = ? AND IFNULL(periodId, '') = ?`,
      [classId, date, subjectId ? String(subjectId) : "", periodId ? String(periodId) : ""]
    );
    // Keyed by the register's own day (the one the screen chose, not today)
    // and its period: an unsent register coalesces only with a later save of
    // the same class, day and period. Without the period, saving period 2
    // replaced period 1's queued payload and period 1 never reached the server.
    await MutationQueue.enqueue({
      entityKey: `attendance:class:${schoolId}:${classId}:${subjectId || ""}:${date}${periodId ? `:${periodId}` : ""}`,
      method: "POST",
      endpoint: "/attendance/students/bulk",
      payload: { schoolId, classId, subjectId, periodId, date, records: serverRecords, __local: { table: "attendance", ids: localIds.map((row) => row.id) } },
    });

    return { classId, date, count: localSaved, failed: localFailed, source: "local" };
  },

  async buildStudentMap(schoolId) {
    try {
      const db = await getDatabase();

      if (!(await tableExists(db, "students"))) {
        console.warn("[attendance] students table not found");
        return {};
      }

      const colNames = await getTableColumns(db, "students");

      const pick = (candidates) => candidates.find((c) => colNames.includes(c));

      const nameCol      = pick(["name", "studentName", "fullName", "full_name"]);
      const firstCol     = pick(["firstName", "first_name"]);
      const lastCol      = pick(["lastName",  "last_name"]);
      const emailCol     = pick(["email", "studentEmail"]);
      const classIdCol   = pick(["classId", "class_id"]);
      const classNameCol = pick(["class_name", "className"]);
      const admissionCol = pick(["admissionNo", "admissionNumber", "admission_no"]);

      const students = await db.getAllAsync(
        `SELECT * FROM students WHERE ${NOT_DELETED}`
      ).catch(() => []);

      const map = {};

      for (const s of students) {
        const id = s.id || s._id;
        if (!id) continue;

        const fromParts = [
          firstCol ? s[firstCol] : null,
          lastCol  ? s[lastCol]  : null,
        ].filter(Boolean).join(" ").trim();

        const entry = {
          name:        fromParts || (nameCol ? s[nameCol] : null) || "Unknown Student",
          email:       emailCol     ? (s[emailCol]     || null) : null,
          classId:     classIdCol   ? (s[classIdCol]   || null) : null,
          className:   classNameCol ? (s[classNameCol] || null) : null,
          admissionNo: admissionCol ? (s[admissionCol] || null) : null,
        };

        map[String(id)] = entry;
        if (s.user_id && String(s.user_id) !== String(id)) map[String(s.user_id)] = entry;
        if (s.userId  && String(s.userId)  !== String(id)) map[String(s.userId)]  = entry;
      }

      console.log(
        `[attendance] Student map: ${Object.keys(map).length} entries ` +
        `from ${students.length} rows`
      );
      return map;
    } catch (err) {
      console.warn("[attendance] buildStudentMap failed:", err?.message);
      return {};
    }
  },

  async getTeacherRoster(schoolId) {
    if (_isConnected) {
      try {
        const response = await api.get("/attendance/teachers/roster", {
          params: { schoolId },
        });

        const raw =
          response.data?.teachers ||
          response.data?.data     ||
          (Array.isArray(response.data) ? response.data : []);

        const mapped = raw
          .map((t) => ({
            id:    String(t._id || t.id || ""),
            name:  t.name || t.fullName || t.displayName || "",
            email: t.email || "",
          }))
          .filter((t) => !!t.id);

        await this._cacheTeacherProfiles(mapped, schoolId);
        return mapped;
      } catch (err) {
        console.warn("[attendance] getTeacherRoster API failed:", err?.message);
      }
    }

    return this._getLocalTeacherProfiles(schoolId);
  },

  async buildTeacherMap(schoolId) {
    const roster = await this.getTeacherRoster(schoolId);
    const map    = {};
    for (const t of roster) {
      if (t.id) map[t.id] = { name: t.name, email: t.email };
    }
    console.log(`[attendance] Teacher map: ${Object.keys(map).length} entries`);
    return map;
  },

  async _cacheTeacherProfiles(profiles, schoolId) {
    if (!profiles?.length) return;

    const db  = await getDatabase();
    await ensureSchema(db);
    const now = nowStr();

    for (const p of profiles) {
      try {
        const existing = await db.getFirstAsync(
          `SELECT id FROM teacher_profiles WHERE id = ?`,
          [p.id]
        ).catch(() => null);

        if (existing) {
          await db.runAsync(
            `UPDATE teacher_profiles SET name = ?, email = ?, updated_at = ? WHERE id = ?`,
            [p.name || null, p.email || null, now, p.id]
          );
        } else {
          await db.runAsync(
            `INSERT INTO teacher_profiles (id, schoolId, name, email, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
            [p.id, schoolId, p.name || null, p.email || null, now]
          );
        }
      } catch (err) {
        console.warn(`[attendance] Cache teacher profile ${p.id}:`, err?.message);
      }
    }

    console.log(`[attendance] Cached ${profiles.length} teacher profile(s)`);
  },

  async _getLocalTeacherProfiles(schoolId) {
    const db = await getDatabase();
    await ensureSchema(db);

    return await db.getAllAsync(
      `SELECT id, name, email FROM teacher_profiles WHERE schoolId = ?`,
      [schoolId]
    ).catch(() => []);
  },

  /**
   * The school's periods, for the staff register's period picker: the synced
   * table first, the server when the phone has none and is online.
   */
  async getPeriods(schoolId) {
    try {
      const db = await getDatabase();
      const rows = await db.getAllAsync(
        `SELECT id, name, starttime AS startTime, endtime AS endTime,
                COALESCE(sortorder, 0) AS sortOrder, COALESCE(isbreak, 0) AS isBreak
         FROM periods
         WHERE (schoolId = ? OR schoolId IS NULL)
           AND (isactive IS NULL OR isactive = 1)
           AND (deletedat IS NULL OR deletedat = '')
         ORDER BY sortOrder ASC, startTime ASC`,
        [schoolId],
      ).catch(() => []);
      const local = rows.filter((p) => !Number(p.isBreak)).map((p) => ({ ...p, id: String(p.id) }));
      if (local.length) return local;
    } catch (err) {
      console.warn("[attendance] local periods failed:", err?.message);
    }
    if (!_isConnected) return [];
    try {
      const response = await api.get("/admin/periods", { params: { schoolId } });
      const raw = response.data?.periods || response.data?.data || (Array.isArray(response.data) ? response.data : []);
      return raw
        .filter((p) => p.isActive !== false && !p.isBreak)
        .map((p) => ({
          id: String(p._id || p.id), name: p.name, startTime: p.startTime, endTime: p.endTime,
          sortOrder: Number(p.sortOrder ?? 0), isBreak: false,
        }))
        .sort((a, b) => a.sortOrder - b.sortOrder);
    } catch (err) {
      console.warn("[attendance] getPeriods API failed:", err?.message);
      return [];
    }
  },

  /**
   * The staff register for one date and period: who is timetabled to teach
   * then, each with their mark for the day or null.
   *
   * Online the server decides both halves — /attendance/teachers/roster with
   * the date and period lists the timetabled staff; /attendance/teachers with
   * the date gives the marks. Offline the phone applies the same rule to the
   * timetable it holds (fetchScheduledTeachersLocal), and says when it holds
   * none: `available: false` is "the timetable is not on this phone", which
   * is not "nobody is scheduled" and must never be shown as such.
   */
  async getTeacherRegister({ schoolId, date, periodId } = {}) {
    const day = date || todayStr();
    const params = { schoolId, date: day, ...(periodId ? { periodId } : {}) };

    if (_isConnected) {
      try {
        const [rosterRes, recordsRes] = await Promise.all([
          api.get("/attendance/teachers/roster", { params }),
          api.get("/attendance/teachers", { params: { schoolId, date: day } }),
        ]);
        const teachers = rosterRes.data?.teachers ?? [];
        const records  = recordsRes.data?.records ?? [];
        if (records.length) await this._cacheTeacherAttendance(records, schoolId);
        await this._cacheTeacherProfiles(
          teachers.map((t) => ({ id: String(t._id || t.id || ""), name: t.name || "", email: t.email || "" })).filter((t) => t.id),
          schoolId,
        );
        const byTeacher = new Map(records.map((r) => [String(r.teacherId), r]));
        return {
          source: "server", available: true, date: day, periodId: periodId || null,
          dayOfWeek: rosterRes.data?.dayOfWeek ?? null, period: rosterRes.data?.period ?? null,
          roster: teachers.map((t) => ({
            teacher:    { _id: String(t._id), name: t.name, email: t.email, slots: t.slots ?? [] },
            attendance: byTeacher.get(String(t._id)) ?? null,
          })),
        };
      } catch (err) {
        console.warn("[attendance] getTeacherRegister API failed:", err?.message);
      }
    }

    const db = await getDatabase();
    await ensureSchema(db);
    const local = await fetchScheduledTeachersLocal(db, { schoolId, date: day, periodId });
    const { records } = await this._getTeacherAttendanceLocal({ schoolId, date: day });
    const byTeacher = new Map((records ?? []).map((r) => [String(r.teacherId), r]));
    return {
      source: "local", available: local.available, date: day, periodId: periodId || null,
      roster: local.teachers.map((t) => ({
        teacher:    { _id: t._id, name: t.name, email: t.email, slots: t.slots },
        attendance: byTeacher.get(t._id) ?? null,
      })),
    };
  },

  async getTeacherAttendanceToday(schoolId) {
    if (_isConnected) {
      try {
        const response = await api.get("/attendance/teachers/today", {
          params: { schoolId },
        });

        const records =
          response.data?.records ||
          response.data?.data    ||
          (Array.isArray(response.data) ? response.data : []);

        if (records.length) await this._cacheTeacherAttendance(records, schoolId);
        return response.data;
      } catch (err) {
        console.warn("[attendance] getTeacherAttendanceToday API failed:", err?.message);
      }
    }

    return this._getTeacherAttendanceLocal({ schoolId, date: todayStr() });
  },

  async getTeacherAttendance(params = {}) {
    if (_isConnected) {
      try {
        const response = await api.get("/attendance/teachers", { params });

        const records =
          response.data?.records ||
          response.data?.data    ||
          (Array.isArray(response.data) ? response.data : []);

        if (records.length) await this._cacheTeacherAttendance(records, params.schoolId);
        return response.data;
      } catch (err) {
        console.warn("[attendance] getTeacherAttendance API failed:", err?.message);
      }
    }

    return this._getTeacherAttendanceLocal(params);
  },

  async _getTeacherAttendanceLocal({
    schoolId, teacherId, date, startDate, endDate,
  } = {}) {
    const db = await getDatabase();
    await ensureSchema(db);

    const params = [];
    let   where  = "WHERE 1=1";

    if (schoolId)  { where += " AND schoolId = ?";  params.push(schoolId);  }
    if (teacherId) { where += " AND teacherId = ?"; params.push(teacherId); }
    if (date)      { where += " AND date = ?";      params.push(date);      }
    if (startDate) { where += " AND date >= ?";     params.push(startDate); }
    if (endDate)   { where += " AND date <= ?";     params.push(endDate);   }

    const records = await db.getAllAsync(
      `SELECT * FROM teacher_attendance ${where} ORDER BY date DESC, created_at DESC`,
      params
    ).catch(() => []);

    return { records, source: "local" };
  },

  async _cacheTeacherAttendance(records, schoolId) {
    if (!records?.length) return;

    const db  = await getDatabase();
    await ensureSchema(db);
    const now = nowStr();

    for (const r of records) {
      const teacherId = String(r.teacherId || r.teacher_id || "").trim();
      if (!teacherId) {
        console.warn("[attendance] _cacheTeacherAttendance: no teacherId — skipping");
        continue;
      }

      try {
        await upsertTeacherAttendance(db, {
          id:           String(r._id || r.id || generateUUID()),
          schoolId:     r.schoolId     || schoolId || null,
          teacherId,
          date:         r.date,
          status:       r.status,
          checkInTime:  r.checkInTime  || r.check_in_time  || null,
          checkOutTime: r.checkOutTime || r.check_out_time || null,
          note:         r.note || null,
          synced:       true,
          now,
        });
      } catch (err) {
        console.warn(`[attendance] Cache teacher att failed:`, err?.message);
      }
    }
  },

  async markTeacherAttendance({
    schoolId, teacherId, date, status,
    checkInTime, checkOutTime, note,
  }) {
    if (!teacherId) {
      throw new Error("[attendance] markTeacherAttendance: teacherId is required");
    }

    const db  = await getDatabase();
    await ensureSchema(db);
    const id  = generateUUID();
    const now = nowStr();

    const rowId = await upsertTeacherAttendance(db, {
      id, schoolId, teacherId, date, status,
      checkInTime, checkOutTime, note,
      synced: false, now,
    });

    await MutationQueue.enqueue({
      entityKey: `attendance:teacher:${schoolId}:${teacherId}:${date}`,
      method: "POST",
      endpoint: "/attendance/teachers",
      payload: { schoolId, teacherId, date, status, checkInTime, checkOutTime, note, __local: { table: "teacher_attendance", ids: [rowId] } },
    });

    return { id, teacherId, date, status, source: "local" };
  },

  async markTeacherAttendanceBulk({ schoolId, date, records }) {
    if (!Array.isArray(records) || !records.length) {
      return { schoolId, date, count: 0, source: "local" };
    }

    const db  = await getDatabase();
    await ensureSchema(db);
    const now = nowStr();

    let localSaved  = 0;
    let localFailed = 0;

    for (const r of records) {
      const teacherId = String(r.teacherId || r.teacher_id || "").trim();
      if (!teacherId) {
        console.warn("[attendance] markTeacherAttendanceBulk: no teacherId — skipping");
        localFailed++;
        continue;
      }

      try {
        await upsertTeacherAttendance(db, {
          id:           generateUUID(),
          schoolId,
          teacherId,
          date,
          status:       r.status       || "present",
          checkInTime:  r.checkInTime  || null,
          checkOutTime: r.checkOutTime || null,
          note:         r.note         || null,
          synced:       false, now,
        });
        localSaved++;
      } catch (err) {
        console.warn(`[attendance] Bulk teacher fail for ${teacherId}:`, err?.message);
        localFailed++;
      }
    }

    const localIds = await db.getAllAsync(
      "SELECT id FROM teacher_attendance WHERE schoolId = ? AND date = ? AND _synced = 0", [schoolId, date]
    );
    await MutationQueue.enqueue({
      entityKey: `attendance:teachers:${schoolId}:${date}`,
      method: "POST",
      endpoint: "/attendance/teachers/bulk",
      payload: { schoolId, date, records, __local: { table: "teacher_attendance", ids: localIds.map((row) => row.id) } },
    });

    return { schoolId, date, count: localSaved, failed: localFailed, source: "local" };
  },

  async getOverviewReport(schoolId, date) {
    if (_isConnected) {
      try {
        const response = await api.get("/attendance/report/overview", {
          params: { schoolId, date },
        });
        return response.data;
      } catch (err) {
        console.error("[attendance] getOverviewReport failed:", err?.message);
        throw err;
      }
    }

    return this._buildLocalOverview(schoolId, date || todayStr());
  },

  async _buildLocalOverview(schoolId, date) {
    const db = await getDatabase();
    await ensureSchema(db);

    const rows = await db.getAllAsync(
      `SELECT status, COUNT(*) AS count
       FROM attendance
       WHERE date = ? AND (schoolId = ? OR schoolId IS NULL)
       GROUP BY status`,
      [date, schoolId]
    ).catch(() => []);

    const summary = { present: 0, absent: 0, late: 0, total: 0 };
    for (const r of rows) {
      const key = (r.status || "").toLowerCase();
      if (key in summary) summary[key] = r.count;
      summary.total += r.count;
    }

    return { date, summary, source: "local" };
  },

  async getWeeklyReport(schoolId) {
    if (!_isConnected) {
      return { message: "Weekly report requires an internet connection", source: "offline" };
    }

    const response = await api.get("/attendance/report/weekly", {
      params: { schoolId },
    });
    return response.data;
  },

  async getClassReport(classId, { schoolId, startDate, endDate } = {}) {
    if (_isConnected) {
      try {
        const response = await api.get(
          `/attendance/report/class/${classId}`,
          { params: { schoolId, startDate, endDate } }
        );
        return response.data;
      } catch (err) {
        console.warn("[attendance] getClassReport API failed:", err?.message);
      }
    }

    const local = await this._getStudentAttendanceLocal({
      classId, schoolId, startDate, endDate,
    });
    return { classId, records: local.records, source: "local" };
  },
};

export default AttendanceService;
