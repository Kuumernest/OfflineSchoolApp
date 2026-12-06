// backend/src/routes/admin.routes.js
"use strict";

const express        = require("express");
const router         = express.Router();
const { v4: uuidv4 } = require("uuid");

// ─── Models ──────────────────────────────────────────────────────────────────
const User              = require("../db/models/User");
const Class             = require("../db/models/Class");
const Subject           = require("../db/models/Subject");
const TeacherAssignment = require("../db/models/TeacherAssignment");
const { teachersFor, coverageFor } = require("../services/classSubjectTeacher.service");
const { currentAcademicYearOf } = require("../../../shared/academicYear");
const { checkAgeRanges } = require("../../../shared/studentValidation");
const { dayRate } = require("../../../shared/attendance");
const School            = require("../db/models/School");

// ─── Services ────────────────────────────────────────────────────────────────
const { sendEmail } = require("../services/email.service");
// The platform audit trail. Appointing or removing a school's administrator,
// and a super_admin rewriting a school's details, are recorded whoever does
// them; the rest of this router is a school's own business.
const { recordAudit, diff: auditDiff } = require("../services/audit.service");
const {
  applyActiveStructuresForStudent: billStudentForClass,
} = require("../services/fees.service");
const { cascadeCoefficient, coefficientOf } =
  require("../services/subjectCoefficient.service");
const {
  readIfMatch,
  filterForVersion,
  versionedUpdate,
  versionedOptions,
  sendVersionConflict,
  sendInvalidIfMatch,
} = require("../utils/optimisticWrite");

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 1 — SHARED UTILITIES
// ═════════════════════════════════════════════════════════════════════════════

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch((err) => next(err));

// Documents inside any payload leave as their presentation — title, type and
// a signed, short-lived link — exactly as the students router sends them.
// This router answered the console's and the phone's admissions screens with
// the stored record instead: a /uploads/applications URL that server.js
// closes to everyone, and the file's path on the server's disk. Opening either
// failed, so staff could not preview any document an applicant had sent.
const sendSuccess = (res, data, status = 200) =>
  res.status(status).json({
    success: true,
    ...require("../utils/applicationDocuments").redactDocumentsDeep(res.req, data),
  });

const sendError = (res, status, message, extra = {}) =>
  res.status(status).json({ success: false, message, ...extra });

/**
 * A rejected document is a 400, not a 500.
 *
 * ── Why the status code is load-bearing here ──────────────────────────────
 *
 * Mongoose raises ValidationError and CastError for input a person typed: a
 * class name that is blank, a mark that will not cast, a field over its
 * maxlength. Left uncaught they reach the error handler as 500s, and the caller
 * is told "Internal Server Error" with no idea which field was wrong.
 *
 * That was merely unhelpful until the desktop application existed. It queues
 * writes made with no connection and replays them, and desktop/src/main/db/
 * outbox.js treats 5xx as "the server is unwell, try again" and 4xx as "it
 * refused, stop and ask a person". A DETERMINISTIC 500 is the worst of both: the
 * request can never succeed, and the queue retries it on every cycle for ever
 * with nobody told.
 *
 * So this maps the two mongoose errors that mean "your input" onto a refusal.
 * Nothing about what is ACCEPTED changes.
 *
 * @returns {boolean} whether the error was handled
 */
const sentAsBadRequest = (res, err, code) => {
  if (err?.name !== "ValidationError" && err?.name !== "CastError") return false;
  sendError(res, 400, err.message, { code });
  return true;
};

const resolveSchoolId = (req, providedSchoolId) => {
  const provided = providedSchoolId || req.body?.schoolId || req.query?.schoolId;
  if (req.user?.role === "super_admin" && provided) {
    return String(provided).trim();
  }
  return req.user?.schoolId;
};

const getTenantQuery = (req, targetId) => {
  const query = { _id: String(targetId).trim() };
  if (req.user?.role !== "super_admin") {
    query.schoolId = req.user?.schoolId;
  }
  return query;
};

// ─── NOT_DELETED helpers ──────────────────────────────────────────────────────

const NOT_DELETED_FILTER = {
  $or: [
    { deletedAt: { $exists: false } },
    { deletedAt: null               },
    { deletedAt: ""                 },
  ],
};

const notDeletedClause = () => ({
  $or: [
    { deletedAt: { $exists: false } },
    { deletedAt: null               },
    { deletedAt: ""                 },
  ],
});

// Class and subject names compare case-insensitively, as their unique indexes
// do (db/nameCollation.js).
const { NAME_COLLATION } = require("../db/nameCollation");

/** Was this write refused by a unique index? (Two requests at once, past the check.) */
const isDuplicateKey = (err) => err?.code === 11000;

const addNotDeleted = (query) => {
  const ndClause = notDeletedClause();

  if (query.$or) {
    const existingOr = query.$or;
    const { $or: _removed, ...rest } = query;
    return {
      ...rest,
      $and: [
        ...(rest.$and || []),
        { $or: existingOr },
        ndClause,
      ],
    };
  }

  return { ...query, ...ndClause };
};

// Escapes user text before it goes into a $regex. Without it, a search for
// "a.b" or "50%" matches far more than it should — and a stray "(" throws,
// which turns a search box into a 500.
const escapeRegex = (str) =>
  String(str ?? "").replace(/\0/g, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ─── Lazy model loaders ──────────────────────────────────────────────────────

const lazyModel = (modulePath, label) => {
  let cached = null, attempted = false;
  return () => {
    if (!attempted) {
      attempted = true;
      try { cached = require(modulePath); }
      catch {
        console.warn(
          `⚠️  Optional model "${label}" not found at "${modulePath}"`
        );
      }
    }
    return cached;
  };
};

const getStudentApplication = lazyModel(
  "../db/models/StudentApplication", "StudentApplication"
);
const getStudent     = lazyModel("../db/models/Student",      "Student");
const getGradingConfig = lazyModel("../db/models/GradingConfig", "GradingConfig");

// ─── Field normalisers ────────────────────────────────────────────────────────

const normaliseSubject = (s) => {
  if (!s) return s;
  const classRef = s.class || s.classId || null;
  // Subjects created before the coefficient field existed have no value, so
  // default to 1 here rather than letting the clients each invent a fallback.
  const coefficient = Number(s.coefficient) > 0 ? Number(s.coefficient) : 1;
  return { ...s, class: classRef, classId: classRef, coefficient };
};

/**
 * Parse an optional subject coefficient from a request body.
 *
 * Returns { ok: true, value } when absent (value undefined, meaning
 * "leave alone") or valid, and { ok: false, error } when present but not a
 * positive number — a coefficient of 0 or "abc" would silently erase every
 * average in the class, so it is rejected rather than coerced.
 */
const parseCoefficient = (raw) => {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: undefined };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0.1 || n > 20) {
    return { ok: false, error: "coefficient must be a number between 0.1 and 20" };
  }
  return { ok: true, value: Math.round(n * 100) / 100 };
};

/**
 * Normalises a raw document from EITHER the Student collection OR the
 * StudentApplication collection into a consistent shape for the API response.
 *
 * Student fields:   firstName, lastName, admissionNo, userId …
 * Application fields: studentName, guardianName, className, rejectReason …
 *
 * Both shapes are handled transparently.
 */
// Shared with the desktop application, which answers these same requests from
// a local mirror when there is no connection and must return the identical
// shape. See OfflineSchoolApp/shared/students.js for why it is not copied.
const { normaliseStudentDoc } = require("../../../shared/students");
const { nextAdmissionNo } = require("../services/admissionNumber.service");
const staffNumbers = require("../services/staffNumber.service");

// ─── Multi-collection student helpers ────────────────────────────────────────

/**
 * Fetch pending records from BOTH Student and StudentApplication collections
 * and merge them by _id.
 *
 * PROBLEM THIS FIXES:
 * The old fetchAllStudents() checked Student first and returned early if it
 * got ANY results — so StudentApplication was never queried when Student had
 * pending records. This meant:
 *   - Seeded Student(status=pending) → shown  ✅
 *   - Applied StudentApplication(status=pending) → hidden ❌
 *
 * FIX: Always query BOTH in parallel, merge by _id.
 * Student record wins on _id collision (shouldn't happen across collections
 * but safe to handle). Application docs fill in the rest.
 *
 * @param {object} query - MongoDB query (already includes status/schoolId filter)
 * @returns {Promise<object[]>}
 */
const fetchPendingFromBothCollections = async (query = {}) => {
  const S   = getStudent();
  const App = getStudentApplication();

  const [studentDocs, appDocs] = await Promise.all([
    S   ? S.find(query).lean().catch(() => [])   : [],
    App ? App.find(query).lean().catch(() => []) : [],
  ]);

  console.log(
    `[pending] Student collection: ${studentDocs.length} | ` +
    `StudentApplication collection: ${appDocs.length}`
  );

  // Merge by _id string — Student wins on collision
  const merged = new Map();

  // Application docs first (lower priority)
  for (const doc of appDocs) {
    const key = String(doc._id);
    if (!merged.has(key)) {
      merged.set(key, { ...doc, _source: "application" });
    }
  }

  // Student docs second (higher priority — overwrites on collision)
  for (const doc of studentDocs) {
    const key = String(doc._id);
    merged.set(key, { ...doc, _source: "student" });
  }

  return [...merged.values()];
};

/**
 * Fetch students preferring the Student (canonical) collection.
 * Falls back to StudentApplication only when Student returns nothing.
 * Used for non-pending queries (approved, all, etc.) where the old
 * behaviour is correct.
 */
const fetchAllStudents = async (query = {}) => {
  const S   = getStudent();
  const App = getStudentApplication();

  if (S) {
    const docs = await S.find(query).lean().catch(() => []);
    if (docs.length > 0) return docs;
  }

  if (App) {
    return App.find(query).lean().catch(() => []);
  }

  return [];
};

/**
 * Fetch and merge from BOTH collections (used when you genuinely need both,
 * e.g. GET /students/:id). Student record wins on email collision.
 */
const fetchMergedStudents = async (query = {}) => {
  const App = getStudentApplication();
  const S   = getStudent();

  const [appDocs, studentDocs] = await Promise.all([
    App ? App.find(query).lean().catch(() => []) : [],
    S   ? S.find(query).lean().catch(() => [])   : [],
  ]);

  const merged = new Map();

  for (const doc of appDocs) {
    const key = doc.email?.toLowerCase().trim() || `id:${String(doc._id)}`;
    if (!merged.has(key)) merged.set(key, { ...doc, _source: "application" });
  }

  for (const doc of studentDocs) {
    const key = doc.email?.toLowerCase().trim() || `id:${String(doc._id)}`;
    merged.set(key, { ...doc, _source: "student" });
  }

  return [...merged.values()];
};

// ─── Misc helpers ─────────────────────────────────────────────────────────────

const generateTempPassword = () => {
  // crypto.randomInt, not Math.random: this output becomes a credential, and
  // Math.random() is not a cryptographic generator (its state is recoverable
  // from a handful of observed outputs). The Adjective+Noun+digits format is
  // unchanged — see src/utils/tempPassword.js for the same rule applied to the
  // student generator.
  const { randomInt } = require("crypto");
  const adjectives = [
    "Swift","Brave","Calm","Bold","Keen","Pure","Wise","Kind",
    "Fair","Glad","Firm","Safe","True","Warm","Neat",
  ];
  const nouns = [
    "River","Stone","Eagle","Cedar","Flame","Ocean","Tiger",
    "Haven","Pearl","Maple","Tower","Cloud","Frost","Spark","Grove",
  ];
  const adj    = adjectives[randomInt(adjectives.length)];
  const noun   = nouns[randomInt(nouns.length)];
  const digits = String(1000 + randomInt(9000));
  return `${adj}${noun}${digits}`;
};

// Same rule the User model enforces at save(), which it did not used to be:
// this one was the more permissive of the two, so an address accepted here
// could still throw on save and reach the caller as a 500. src/utils/email.js.
const { isValidEmail } = require("../utils/email");

const getSchoolName = async (schoolId) => {
  const fallback = process.env.SCHOOL_NAME || "Your School";
  if (!schoolId) return fallback;
  try {
    const school = await School.findById(schoolId).lean();
    return school?.name || fallback;
  } catch { return fallback; }
};

const sendEmailSafe = async ({ to, template, data, context = "" }) => {
  try {
    const result = await sendEmail({ to, template, data });
    return result ?? { success: true };
  } catch (err) {
    console.warn(
      `sendEmail failed${context ? ` [${context}]` : ""}:`, err.message
    );
    return { success: false };
  }
};

/**
 * ?status=active | inactive | all — default active.
 *
 * The default stays active-only deliberately. These lists also feed
 * subject-assignment pickers and dashboard counts, and a deactivated teacher
 * offered as somebody who could teach a class would be a worse bug than the one
 * this parameter fixes. A caller that wants dormant accounts asks for them.
 */
const statusFilter = (raw) => {
  const s = String(raw ?? "").toLowerCase();
  if (s === "all")      return {};
  if (s === "inactive") return { isActive: false };
  return { isActive: true };
};

/**
 * The email is taken. By whom, and may this caller have it back?
 *
 * ── The bug this replaces ─────────────────────────────────────────────────
 *
 * Both staff-create endpoints answered this with findOne({ email }) → 409
 * "Email already registered". But removal here is a DEACTIVATION, not a delete,
 * and both list endpoints hid inactive rows. So removing somebody and adding
 * them again — the most ordinary correction there is — failed with a message
 * about a duplicate, naming a row the screen no longer showed. There was no way
 * to resolve it from the UI at all; the only fix was a database edit.
 *
 * Deactivating rather than deleting is right, and stays: a bursar who recorded
 * payments and a teacher who entered marks are referenced by that history, and
 * removing the row would orphan an audit trail a school may need years later.
 * What was missing was the way back.
 *
 * Answers exactly one of:
 *   { free: true }             nobody holds it
 *   { restore: <doc> }         a dormant account this caller may reclaim
 *   { conflict: "<message>" }  held, and not by anything to reactivate
 */
const claimStaffEmail = async ({ email, schoolId, allowedRoles }) => {
  // Not a student: students share emails deliberately (siblings), and the
  // pre("save") uniqueness hook on User scopes itself the same way. Matching
  // that scope is what keeps this honest — anything the hook would refuse has
  // to be refused here with a message, or it reaches save() and surfaces as a
  // raw E11000 with no explanation attached.
  const existing = await User.findOne({ email, role: { $ne: ROLES.STUDENT } });
  if (!existing) return { free: true };

  if (existing.isActive) return { conflict: "Email already registered" };

  // Another school's dormant row. Same message as an active account on purpose:
  // this caller cannot act on it either way, and has no business learning which
  // school holds the address.
  if (String(existing.schoolId) !== String(schoolId)) {
    return { conflict: "Email already registered" };
  }

  // Dormant, but the wrong KIND of account. Reactivating it here would flip a
  // removed teacher into a bursar while their class and subject assignments
  // carried on pointing at them, so this says where the row actually lives
  // instead of quietly converting it.
  if (!allowedRoles.includes(existing.role)) {
    return {
      conflict:
        `That email belongs to a removed ${existing.role.replace(/_/g, " ")} ` +
        `account. Restore it from that screen rather than creating a new one.`,
    };
  }

  return { restore: existing };
};

/**
 * Bring a dormant staff account back, with a password somebody knows.
 *
 * A fresh temporary password every time: the old one has been unusable for as
 * long as the account was off, and nobody holds a record of it. Reusing the row
 * rather than inserting a new one is the whole point — the account keeps its
 * id, so every mark, payment and audit entry pointing at this person still
 * resolves to them.
 */
const restoreStaffAccount = async ({ doc, name, role }) => {
  const tempPassword = generateTempPassword();

  doc.isActive          = true;
  if (name?.trim()) doc.name = name.trim();
  if (role)         doc.role = role;
  doc.password          = tempPassword;
  doc.mustResetPassword = true;

  // save(), not an update: the pre("save") hook is what hashes the password.
  // A findOneAndUpdate here would store it in clear text.
  await doc.save();

  return { user: doc, tempPassword };
};

const createStaffAccount = async ({
  name, email, role, schoolId, createdBy,
}) => {
  const tempPassword = generateTempPassword();
  const user = await User.create({
    name:              name.trim(),
    email:             email.toLowerCase().trim(),
    role,
    isActive:          true,
    schoolId,
    password:          tempPassword,
    mustResetPassword: true,
    createdBy,
  });
  return { user, tempPassword };
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 2 — GUARDS
// ═════════════════════════════════════════════════════════════════════════════

// OFFICE_ROLES is still needed further down: it is the set of roles the
// staff-account endpoints will create and list, which is a different question
// from who may reach them.
const {
  ROLES,
  OFFICE_ROLES,
  STAFF_ROLES,
  normalizeRole,
} = require("../config/roles");
const { authorize } = require("../../middleware/auth");
const { requirePermission } = require("../../middleware/permissions");

/**
 * Every route in this file carries its own capability.
 *
 * ── What this replaced ────────────────────────────────────────────────────
 *
 * One router-level guard requiring ADMIN_ROLES, plus a hand-maintained
 * allowlist of four GET paths the bursar was let through on. That worked, and
 * it did not scale: the whole school control panel — classes, subjects, staff
 * accounts, grading, settings — was a single locked block, so a school could
 * not delegate "may rename a class" without delegating everything, and the only
 * way to open one more path was to add a line to a bespoke Map.
 *
 * The allowlist is gone. classes.view, school.view and students.view now sit on
 * the routes that were in it, which is the same decision expressed where it can
 * be read next to the handler it governs.
 *
 * ── Why the file was not split instead ────────────────────────────────────
 *
 * Because its size was never the problem. Moving three thousand lines of
 * handlers and their shared helpers into per-module routers buys exactly what
 * the line below buys, and risks a great deal more. The one thing a split would
 * add is that a new route lands in a module with a guard already on it, and
 * scripts/check-role-matrix.js closes that gap instead: it fails if any route
 * in this file has no capability.
 *
 * ── The backstop ──────────────────────────────────────────────────────────
 *
 * STAFF_ROLES, not ADMIN_ROLES. It is deliberately NOT the authorisation — the
 * per-route capabilities are — and it exists so that the worst case of a route
 * added without a guard is exposure to staff rather than to a pupil. Students
 * and unrecognised roles never reach a handler here at all.
 */
router.use(authorize(STAFF_ROLES));


// ═════════════════════════════════════════════════════════════════════════════
// SECTION 3 — DASHBOARD STATS
// ═════════════════════════════════════════════════════════════════════════════

router.get("/stats", requirePermission("dashboard.view"), asyncHandler(async (req, res) => {
  const schoolId  = resolveSchoolId(req, req.query.schoolId);
  const baseQuery = schoolId ? { schoolId } : {};

  console.log(`📊 /stats — schoolId: ${schoolId}`);

  const [
    totalTeachers,
    assignedTeacherIds,
    totalClasses,
    totalSubjects,
    classesWithSubjectsNew,
    classesWithSubjectsLegacy,
    totalAssignments,
    pendingStudents,
    approvedStudents,
    stalePendingApps,
    activeAnnouncements,
    totalPeriods,
  ] = await Promise.all([

    User.countDocuments({ ...baseQuery, role: "teacher", isActive: true }),

    TeacherAssignment.distinct("teacher", baseQuery),

    Class.countDocuments(addNotDeleted({ ...baseQuery, isActive: true })),

    Subject.countDocuments(baseQuery),

    Subject.distinct("class", {
      ...baseQuery, class: { $exists: true, $ne: null },
    }),
    Subject.distinct("classId", {
      ...baseQuery, classId: { $exists: true, $ne: null },
    }),

    TeacherAssignment.countDocuments(baseQuery),

    // ── Pending: count from BOTH collections, deduplicate ─────────────────
    (async () => {
      try {
        const S   = getStudent();
        const App = getStudentApplication();
        const pendingQuery = addNotDeleted({ ...baseQuery, status: "pending" });

        const [studentIds, appIds] = await Promise.all([
          S   ? S.find(pendingQuery).distinct("_id").catch(() => [])   : [],
          App ? App.find(pendingQuery).distinct("_id").catch(() => []) : [],
        ]);

        const allIds = new Set([
          ...studentIds.map(String),
          ...appIds.map(String),
        ]);

        console.log(
          `[stats] pendingApplications — Student: ${studentIds.length}, ` +
          `App: ${appIds.length}, deduplicated: ${allIds.size}`
        );

        return allIds.size;
      } catch (err) {
        console.warn("[stats] pendingApplications count failed:", err.message);
        return 0;
      }
    })(),

    // ── Approved: Student collection primary, App fallback ────────────────
    (async () => {
      try {
        const S = getStudent();
        if (S) {
          return S.countDocuments(
            addNotDeleted({
              ...baseQuery,
              status: { $in: ["approved", "active"] },
            })
          );
        }
        const App = getStudentApplication();
        return App
          ? App.countDocuments({
              ...baseQuery,
              status: { $in: ["approved", "active"] },
            })
          : 0;
      } catch { return 0; }
    })(),

    // ── Stale pending (> 3 days): count from BOTH, deduplicate ────────────
    (async () => {
      try {
        const threeDaysAgo = new Date();
        threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);

        const S   = getStudent();
        const App = getStudentApplication();
        const staleQuery = addNotDeleted({
          ...baseQuery,
          status:    "pending",
          createdAt: { $lt: threeDaysAgo },
        });

        const [studentIds, appIds] = await Promise.all([
          S   ? S.find(staleQuery).distinct("_id").catch(() => [])   : [],
          App ? App.find(staleQuery).distinct("_id").catch(() => []) : [],
        ]);

        const allIds = new Set([
          ...studentIds.map(String),
          ...appIds.map(String),
        ]);

        return allIds.size;
      } catch { return 0; }
    })(),

    // ── Active announcements ──────────────────────────────────────────────
    (async () => {
      try {
        const Announcement = require("../db/models/Announcement");
        const now = new Date();
        // addNotDeleted mirrors the mobile local count, which applies
        // notDeletedClause — otherwise a deleted notice kept being tallied
        // here and the two dashboards disagreed.
        return Announcement.countDocuments(
          addNotDeleted({
            ...baseQuery,
            isActive: true,
            $or: [
              { expiresAt: { $exists: false } },
              { expiresAt: null               },
              { expiresAt: { $gt: now }       },
            ],
          })
        );
      } catch { return 0; }
    })(),

    // ── Total periods ─────────────────────────────────────────────────────
    (async () => {
      try {
        const Period = require("../db/models/Period");
        // addNotDeleted matters here: a period delete is SOFT — it only stamps
        // deletedAt and leaves isActive untouched — so without the clause every
        // retired period stayed in this count. The mobile local calculation
        // already excludes deleted rows, which made the two dashboards disagree.
        // Teaching periods only (B2): a Break is a row on the grid, not a
        // period a lesson can go in. Counting breaks said 9 where there were 8.
        return Period.countDocuments(
          addNotDeleted({ ...baseQuery, isActive: true, isBreak: { $ne: true } })
        );
      } catch { return 0; }
    })(),
  ]);

  const allClassesWithSubjects = [
    ...new Set([
      ...classesWithSubjectsNew.map(String),
      ...classesWithSubjectsLegacy.map(String),
    ]),
  ];

  const unassignedTeachers =
    Math.max(0, totalTeachers - assignedTeacherIds.length);
  const classesWithoutSubjects =
    Math.max(0, totalClasses - allClassesWithSubjects.length);

  // Class-subject coverage (B4): "Subjects" was the class-subject pairs, and
  // nothing said how many had no teacher.
  const coverage = schoolId
    ? await coverageFor(schoolId).catch(() => null)
    : null;

  const assignedSubjects =
    allClassesWithSubjects.length > 0
      ? await Subject.countDocuments({
          ...baseQuery,
          $or: [
            { class:   { $in: allClassesWithSubjects } },
            { classId: { $in: allClassesWithSubjects } },
          ],
        }).catch(() => 0)
      : 0;

  let incompleteTimetableSlots = 0;
  let timetableConflicts       = 0;

  try {
    const TimetableSlot = require("../db/models/TimetableSlot");
    const classesWithTimetable = await TimetableSlot.distinct(
      "classId",
      addNotDeleted({ ...baseQuery })
    );
    incompleteTimetableSlots =
      Math.max(0, totalClasses - classesWithTimetable.length);

    // The same detector the conflicts screen lists from, so the number on
    // the dashboard is always the length of the list the alert opens. It
    // used to count (teacher, day, period) groups only — blind to a class
    // booked twice, and unable to say which lessons it meant.
    const { listConflicts } = require("../services/timetableConflicts.service");
    const schools = schoolId
      ? [schoolId]
      : await TimetableSlot.distinct("schoolId", addNotDeleted({}));
    const lists = await Promise.all(schools.map((sid) => listConflicts(sid)));
    timetableConflicts = lists.reduce((n, l) => n + l.length, 0);
  } catch { /* TimetableSlot optional */ }

  const stats = {
    pendingApplications:     pendingStudents,
    approvedStudents,
    totalTeachers,
    unassignedTeachers,
    totalClasses,
    totalSubjects:           coverage ? coverage.classSubjects : totalSubjects,
    distinctSubjects:        coverage ? coverage.distinctSubjects : null,
    unassignedClassSubjects: coverage ? coverage.unassigned.length : 0,
    assignedSubjects,
    totalAssignments,
    incompleteTimetableSlots,
    activeAnnouncements,
    classesWithoutSubjects,
    timetableConflicts,
    stalePendingApps,
    totalPeriods,
  };

  console.log("📊 Stats calculated successfully");
  return sendSuccess(res, { stats, data: stats });
}));

/**
 * GET /api/admin/email/config — what the mail provider is, by shape.
 *
 * The question a head teacher's IT contact actually has when a fee reminder
 * does not arrive: is this thing configured, and as whom? Answered without
 * sending anything and without revealing a credential — describe() reports
 * the API key's LENGTH and whether it contains whitespace, because a pasted
 * key with a trailing newline is the common fault and both of those identify
 * it while neither exposes the value.
 *
 * settings.view, so it is the same people who can see the rest of the
 * school's configuration.
 */
router.get("/email/config", requirePermission("settings.view"), asyncHandler(async (req, res) => {
  const mail  = require("../services/email.transport");
  const shape = mail.describe();

  // Belt and braces. describe() is written not to include the key, and this
  // asserts it on the way out: a future edit to that function must not be
  // able to turn this endpoint into a credential leak.
  const serialised = JSON.stringify(shape);
  const key = (process.env.BREVO_API_KEY || "").trim();
  if (key && serialised.includes(key)) {
    console.error("[email/config] describe() leaked the API key — refusing to answer");
    return res.status(500).json({ success: false, message: "Configuration cannot be displayed" });
  }

  return res.json({ success: true, email: shape, configured: mail.isConfigured() });
}));

/**
 * POST /api/admin/email/test — send one test email, to a controlled address.
 *
 * ── What stops this being an open relay ───────────────────────────────────
 *
 * An endpoint that sends arbitrary mail from an authenticated school domain is
 * a spam cannon, and one that takes a recipient from the request body is
 * exactly that. So:
 *
 *   · settings.manage — the narrowest capability that already means "may
 *     change how this school is configured"
 *   · refused outright when NODE_ENV is production
 *   · the recipient is the CALLER'S OWN address, taken from the verified
 *     token and never from the body. A body that names someone else is
 *     refused rather than ignored, so nobody believes they tested delivery
 *     to a parent
 *   · the subject and body are fixed here; nothing from the request reaches
 *     the message
 *
 * It reports the provider's own outcome verbatim, because "did it leave" is
 * the entire question and a friendlier summary would hide the answer.
 */
router.post("/email/test", requirePermission("settings.manage"), asyncHandler(async (req, res) => {
  if (process.env.NODE_ENV === "production") {
    return res.status(403).json({
      success: false,
      message: "The email test endpoint is disabled in production. Send a real " +
               "notification to a test account instead, or check Brevo's " +
               "transactional log.",
    });
  }

  const mail = require("../services/email.transport");
  const to   = String(req.user?.email || "").trim();

  if (!to) {
    return res.status(400).json({
      success: false,
      message: "Your own account has no email address, and this endpoint will " +
               "only send to the signed-in user.",
    });
  }

  // A named recipient is refused, not silently replaced: somebody who asked
  // to test delivery to a parent must not be told it worked.
  const asked = String(req.body?.to || "").trim().toLowerCase();
  if (asked && asked !== to.toLowerCase()) {
    return res.status(400).json({
      success: false,
      message: "This endpoint only sends to the signed-in user's own address.",
    });
  }

  const issues = mail.problems();
  if (issues.length) {
    return res.status(400).json({ success: false, configured: false, problems: issues });
  }

  try {
    const info = await mail.transport().sendMail({
      from:    `"${process.env.BREVO_SENDER_NAME || "OfflineSchoolApp"}" <${mail.fromAddress()}>`,
      to,
      subject: "OfflineSchoolApp — email configuration test",
      text:
        "This is a test of this school's transactional email configuration.\n\n" +
        "If you are reading it, the provider accepted a message from the " +
        "configured sender and delivered it. Nothing else about the school " +
        "was sent.\n\nReply to this message to check the Reply-To address.",
    });

    console.log(`📧 Email test → ${to} — ID: ${info.messageId}`);
    return res.json({
      success:   true,
      to,
      messageId: info.messageId ?? null,
      provider:  mail.provider()?.label ?? null,
      from:      mail.fromAddress(),
      replyTo:   process.env.BREVO_REPLY_TO || null,
    });
  } catch (err) {
    // Message and code. Never the key, and never the provider's echoed
    // request, which contains the whole message.
    console.error("Brevo email failed", {
      recipient: to,
      operation: "admin email test",
      error:     err.message,
    });
    return res.status(502).json({
      success: false,
      error:   err.message,
      code:    err.code ?? null,
    });
  }
}));
router.get("/debug/counts", requirePermission("dashboard.view"), asyncHandler(async (req, res) => {
  const schoolId  = resolveSchoolId(req, req.query.schoolId);
  const baseQuery = schoolId ? { schoolId } : {};
  const teacherQuery = { ...baseQuery, role: "teacher", isActive: true };

  const counts = {
    teachers:    await User.countDocuments(teacherQuery),
    classes:     await Class.countDocuments(
      addNotDeleted({ ...baseQuery, isActive: true })
    ),
    subjects:    await Subject.countDocuments(baseQuery),
    assignments: await TeacherAssignment.countDocuments(baseQuery),
  };

  const [teachersList, classesList, rawSubjects, assignmentsList] =
    await Promise.all([
      User.find(teacherQuery).select("name email role").lean(),
      Class.find(
        addNotDeleted({ ...baseQuery, isActive: true })
      ).select("name level section").lean(),
      Subject.find(baseQuery).select("name code class classId").lean(),
      TeacherAssignment.find(baseQuery)
        .select("teacher class subject")
        .lean(),
    ]);

  const subjectsList = rawSubjects.map(normaliseSubject);

  const teacherIds = [
    ...new Set(assignmentsList.map((a) => a.teacher).filter(Boolean)),
  ];
  const classIds = [
    ...new Set(assignmentsList.map((a) => a.class).filter(Boolean)),
  ];
  const subjectIds = [
    ...new Set(assignmentsList.map((a) => a.subject).filter(Boolean)),
  ];

  const [tUsers, tClasses, tSubjects] = await Promise.all([
    User.find({ _id: { $in: teacherIds } }).select("name").lean(),
    Class.find({ _id: { $in: classIds } }).select("name").lean(),
    Subject.find({ _id: { $in: subjectIds } }).select("name").lean(),
  ]);

  const uMap = new Map(tUsers.map((u)   => [String(u._id), u]));
  const cMap = new Map(tClasses.map((c) => [String(c._id), c]));
  const sMap = new Map(tSubjects.map((s) => [String(s._id), s]));

  const assignmentsPopulated = assignmentsList.map((a) => ({
    ...a,
    teacher: uMap.get(String(a.teacher)) || a.teacher,
    class:   cMap.get(String(a.class))   || a.class,
    subject: sMap.get(String(a.subject)) || a.subject,
  }));

  return sendSuccess(res, {
    counts,
    teachersList,
    classesList,
    subjectsList,
    assignmentsList: assignmentsPopulated,
    schoolId,
  });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 4 — PER-ENTITY STATS
// ═════════════════════════════════════════════════════════════════════════════

router.get("/students/stats", requirePermission("dashboard.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const S   = getStudent();
  const App = getStudentApplication();

  let total = 0, active = 0, newCount = 0;

  if (S) {
    const baseFilter = addNotDeleted({
      schoolId,
      status: { $in: ["approved", "active"] },
    });
    [total, active, newCount] = await Promise.all([
      S.countDocuments(baseFilter),
      S.countDocuments({ ...baseFilter, isActive: true }),
      S.countDocuments({ ...baseFilter, createdAt: { $gte: since } }),
    ]);
  } else if (App) {
    const filter = { schoolId, status: { $in: ["approved", "active"] } };
    [total, active, newCount] = await Promise.all([
      App.countDocuments(filter),
      App.countDocuments({ ...filter, isActive: true }),
      App.countDocuments({ ...filter, createdAt: { $gte: since } }),
    ]);
  }

  return sendSuccess(res, { total, active, new: newCount });
}));

router.get("/teachers/stats", requirePermission("dashboard.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");

  const baseFilter = { schoolId, role: "teacher" };
  const [total, active] = await Promise.all([
    User.countDocuments(baseFilter),
    User.countDocuments({ ...baseFilter, isActive: true }),
  ]);

  return sendSuccess(res, { total, active });
}));

router.get("/classes/stats", requirePermission("dashboard.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");

  const [
    total,
    classIdsWithSubjectsNew,
    classIdsWithSubjectsLegacy,
  ] = await Promise.all([
    Class.countDocuments(addNotDeleted({ schoolId, isActive: true })),
    Subject.distinct("class",   {
      schoolId, class:   { $exists: true, $ne: null },
    }),
    Subject.distinct("classId", {
      schoolId, classId: { $exists: true, $ne: null },
    }),
  ]);

  const withSubjects = [
    ...new Set([
      ...classIdsWithSubjectsNew.map(String),
      ...classIdsWithSubjectsLegacy.map(String),
    ]),
  ].length;

  return sendSuccess(res, { total, withSubjects });
}));

router.get("/subjects/stats", requirePermission("dashboard.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");
  const total = await Subject.countDocuments({ schoolId });
  return sendSuccess(res, { total });
}));

router.get("/exams/stats", requirePermission("dashboard.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");

  // Every status, from the same count the exams page shows. This listed four
  // of the six, so published and archived exams were in the total and in no
  // segment.
  const { countExamsByStatus } = require("../services/examStatusCounts.service");
  return sendSuccess(res, await countExamsByStatus({ schoolId: String(schoolId), deletedAt: null }));
}));

router.get("/attendance/stats", requirePermission("dashboard.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");

  let StudentAttendance = null;
  try {
    const mod = require("../db/models/Attendance");
    StudentAttendance = mod?.StudentAttendance;
    if (
      !StudentAttendance ||
      typeof StudentAttendance.countDocuments !== "function"
    ) {
      throw new Error(
        `StudentAttendance not found. Available: ${Object.keys(mod || {}).join(", ")}`
      );
    }
  } catch (importErr) {
    console.warn(
      "⚠️  [attendance/stats] Model not available:", importErr.message
    );
    return sendSuccess(res, {
      todayPresent: 0, todayAbsent: 0, rate: 0,
      note: "Attendance module not configured",
    });
  }

  try {
    const { todayStr } = require("../../../shared/attendance");
    const Student      = require("../db/models/Student");

    const date       = todayStr();
    const baseFilter = { schoolId, date };

    // Counted the way /attendance/report/overview counts, because these are
    // the same figures on two screens and they used to disagree.
    //
    // A register has four states. This counted two of them and then divided
    // by their sum, so a pupil marked late or excused was missing from the
    // figures AND from the denominator: 30 present, 5 absent and 5 late in a
    // class of 40 reported 86% of 35 here, while the attendance report called
    // the same day 75% of 40. Five children were invisible on the dashboard
    // and the headline rate flattered the school.
    const [records, totalStudents] = await Promise.all([
      StudentAttendance.find(baseFilter).select("status").lean(),
      Student.countDocuments({ schoolId, isActive: { $ne: false } }),
    ]);

    const countOf = (status) => records.filter((r) => r.status === status).length;

    const todayPresent = countOf("present");
    const todayAbsent  = countOf("absent");
    const todayLate    = countOf("late");
    const todayExcused = countOf("excused");

    // The roster is the denominator. A day nobody marked has no rate (C3):
    // null, shown "–", rather than 0%, which reads as everyone absent.
    const rate = dayRate(todayPresent, records.length, totalStudents);

    return sendSuccess(res, {
      todayPresent,
      todayAbsent,
      todayLate,
      todayExcused,
      total:    totalStudents,
      marked:   records.length,
      unmarked: Math.max(0, totalStudents - records.length),
      rate,
    });
  } catch (queryErr) {
    console.error("❌ [attendance/stats] Query failed:", queryErr.message);
    return sendSuccess(res, {
      todayPresent: 0, todayAbsent: 0, rate: 0,
      note: "Attendance data temporarily unavailable",
    });
  }
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 5 — TEACHERS
// ═════════════════════════════════════════════════════════════════════════════

router.get("/teachers", requirePermission("teachers.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  // The web teachers screen has shipped an "Inactive only" filter since it was
  // written, and this line is why it could never return a row.
  const query = { role: "teacher", ...statusFilter(req.query.status) };
  if (schoolId)                query.schoolId = schoolId;
  if (req.query.email?.trim()) query.email    = req.query.email.toLowerCase().trim();

  const teachers = await User.find(query)
    .select("-password -tempPassword")
    .lean();

  console.log(
    `GET /teachers → ${teachers.length} results (schoolId=${schoolId ?? "all"})`
  );
  return sendSuccess(res, { data: teachers, teachers });
}));

router.post("/teachers", requirePermission("teachers.manage"), asyncHandler(async (req, res) => {
  const { name, email, schoolId } = req.body;
  const id = req.body.id ?? req.body._id;

  // A create carrying an id that already names an account is a REPLAY, never a
  // create. Phones keep the id they made offline and send it here; an old build
  // could still POST a teacher it had already synced (pulled without
  // _synced_at, then edited). Before this guard that POST fell through to the
  // email claim below and, for a removed teacher, reactivated them with a new
  // password and a welcome email — a removal undone by a retry nobody saw.
  //
  // Answered before validation on purpose: a replay must settle whatever the
  // body says, and it changes NOTHING — not isActive, not the password, not
  // the name or email, and no mail. Only an id that is new (or absent) may go
  // on to the email claim, so the console's deliberate re-add by email of a
  // removed teacher — which sends no id, or a fresh one — works as before.
  const clientId = id == null ? "" : String(id).trim();
  if (clientId) {
    const already = await User.findById(clientId)
      .select("-password -tempPassword").lean();
    if (already) {
      const ownSchool = resolveSchoolId(req, schoolId);
      const sameTenant = String(already.schoolId ?? "") === String(ownSchool ?? "");
      if (already.role !== "teacher" || !sameTenant) {
        // Another school's account, or a pupil/bursar/admin: refused with
        // nothing changed and nothing about the row disclosed.
        return sendError(res, 409, "An account with this id already exists");
      }
      console.log(`↩️  Teacher create replayed: ${already._id} (unchanged)`);
      return sendSuccess(res, {
        data:         already,
        teacher:      already,
        serverId:     String(already._id),
        clientId,
        replay:       true,
        deduplicated: true,
        message:      "This teacher already exists",
      });
    }
  }

  if (!name?.trim() || !email) {
    return sendError(res, 400, "name and email are required");
  }

  const emailClean = email.toLowerCase().trim();
  if (!isValidEmail(emailClean)) {
    return sendError(res, 400, "A valid email is required");
  }

  // Resolved before the email check, which needs to know the school to tell a
  // reclaimable row from another tenant's.
  const resolvedSchoolId = resolveSchoolId(req, schoolId);
  const schoolName       = await getSchoolName(resolvedSchoolId);

  const claim = await claimStaffEmail({
    email:        emailClean,
    schoolId:     resolvedSchoolId,
    allowedRoles: ["teacher"],
  });
  if (claim.conflict) return sendError(res, 409, claim.conflict);

  if (claim.restore) {
    const { user, tempPassword: restoredPassword } = await restoreStaffAccount({
      doc: claim.restore, name,
    });
    // A teacher coming back keeps the number on their old paperwork; one who
    // somehow never had one is given one now, as a new teacher would be.
    if (!user.staffNo) user.staffNo = await staffNumbers.ensureStaffNo(user._id);

    const restoreEmail = await sendEmailSafe({
      to:       emailClean,
      template: "teacherWelcome",
      data: {
        teacherName: user.name, email: emailClean,
        tempPassword: restoredPassword, schoolName,
        loginUrl: process.env.APP_LOGIN_URL || null,
      },
      context: "teacherWelcome (restore)",
    });

    const restoredObj = user.toObject();
    delete restoredObj.password;
    delete restoredObj.tempPassword;

    console.log(`♻️  Teacher restored: ${user.name} (${user._id})`);
    return sendSuccess(res, {
      data:      restoredObj,
      teacher:   restoredObj,
      restored:  true,
      emailSent: restoreEmail.success,
      // Returned whether or not the email went, unlike the create branch below.
      // On a restore the caller is usually looking straight at the person they
      // brought back and needs to read it out to them.
      tempPassword: restoredPassword,
      message: "Teacher restored with their previous records. New password issued.",
    });
  }

  const tempPassword     = generateTempPassword();

  const userData = {
    name:              name.trim(),
    email:             emailClean,
    role:              "teacher",
    isActive:          true,
    schoolId:          resolvedSchoolId,
    password:          tempPassword,
    mustResetPassword: true,
    createdBy:         req.user?._id,
  };
  if (id) userData._id = String(id).trim();

  // Numbered in the same request, by the server: a phone's offline create
  // gets its number here, when it syncs, never on the device. The number is
  // taken first; if the create then fails it is a gap, never a duplicate, and
  // a clash with the unique index takes the next one (staffNumber.service).
  const teacher = await staffNumbers.withStaffNo(
    resolvedSchoolId,
    (staffNo) => User.create({ ...userData, staffNo })
  );

  const emailResult = await sendEmailSafe({
    to:       emailClean,
    template: "teacherWelcome",
    data: {
      teacherName: name.trim(), email: emailClean,
      tempPassword, schoolName,
      loginUrl: process.env.APP_LOGIN_URL || null,
    },
    context: "teacherWelcome",
  });

  const teacherObj = teacher.toObject();
  delete teacherObj.password;
  delete teacherObj.tempPassword;

  console.log(`✅ Teacher created: ${teacher.name} (${teacher._id})`);
  return sendSuccess(res, {
    data:      teacherObj,
    teacher:   teacherObj,
    emailSent: emailResult.success,
    message:   emailResult.success
      ? `Teacher created. Login details sent to ${emailClean}.`
      : `Teacher created. Email failed — share credentials manually.`,
    ...(emailResult.success ? {} : { tempPassword }),
  }, 201);
}));

router.get("/teachers/:id", requirePermission("teachers.view"), asyncHandler(async (req, res) => {
  const teacher = await User.findOne({
    ...getTenantQuery(req, req.params.id),
    role: "teacher",
  }).select("-password -tempPassword").lean();

  if (!teacher) return sendError(res, 404, "Teacher not found");
  return sendSuccess(res, { data: teacher });
}));

router.put("/teachers/:id", requirePermission("teachers.manage"), asyncHandler(async (req, res) => {
  const { name, email, isActive, schoolId } = req.body;
  const updateFields = {
    ...(name                   && { name: name.trim() }),
    ...(isActive !== undefined && { isActive }),
  };

  if (email) {
    const emailClean = email.toLowerCase().trim();
    if (!isValidEmail(emailClean)) {
      return sendError(res, 400, "A valid email is required");
    }
    // findOneAndUpdate skips the pre("save") uniqueness hook, so the rule is
    // applied here: one active staff account per address, platform-wide.
    // Without it a teacher could be given another school's staff address and
    // that account's sign-in became a coin toss.
    const holder = await User.findOne({
      email: emailClean, role: { $ne: ROLES.STUDENT }, _id: { $ne: String(req.params.id) },
    }).select("_id").lean();
    if (holder) return sendError(res, 409, "Email already registered");
    updateFields.email = emailClean;
  }
  if (req.user?.role === "super_admin" && schoolId) {
    updateFields.schoolId = String(schoolId).trim();
  }

  // The staff number, overridden by an administrator (this route is
  // teachers.manage, which only administrators hold and cannot be delegated).
  // Only when the body names it: a phone's queued edit sends name and email
  // alone and must never touch it. It cannot be cleared — every teacher has
  // one — and must be free within the school. One in the generated shape
  // moves the sequence past it, so the next generated number does not clash.
  let staffNoChange = null;
  if (Object.prototype.hasOwnProperty.call(req.body ?? {}, "staffNo")) {
    const parsed = staffNumbers.normaliseStaffNo(req.body.staffNo);
    if (parsed.error) return sendError(res, 400, parsed.error, { code: "STAFF_NO_INVALID" });
    const current = await User.findOne({ ...getTenantQuery(req, req.params.id), role: "teacher" })
      .select("schoolId staffNo").lean();
    if (!current) return sendError(res, 404, "Teacher not found");
    const school = updateFields.schoolId ?? current.schoolId;
    if (parsed.value !== current.staffNo || updateFields.schoolId) {
      const holder = await User.findOne({
        schoolId: school, staffNo: parsed.value, _id: { $ne: String(current._id) },
      }).select("name").lean();
      if (holder) {
        return sendError(res, 409,
          `Staff number ${parsed.value} is already used by ${holder.name || "another member of staff"}`,
          { code: "STAFF_NO_TAKEN" });
      }
      updateFields.staffNo = parsed.value;
      staffNoChange = { school, before: current.staffNo ?? null, after: parsed.value };
    }
  }

  let teacher;
  try {
    teacher = await User.findOneAndUpdate(
      { ...getTenantQuery(req, req.params.id), role: "teacher" },
      updateFields,
      { returnDocument: 'after', runValidators: true, select: "-password -tempPassword" }
    );
  } catch (err) {
    // Taken between the check above and this write.
    if (staffNumbers.isStaffNoClash(err)) {
      return sendError(res, 409, `Staff number ${updateFields.staffNo} is already used`,
        { code: "STAFF_NO_TAKEN" });
    }
    throw err;
  }
  if (!teacher) return sendError(res, 404, "Teacher not found");

  if (staffNoChange && staffNoChange.before !== staffNoChange.after) {
    await staffNumbers.noteStaffNo(staffNoChange.school, staffNoChange.after);
    await recordAudit(req, {
      action: "teacher.staffNoChanged", schoolId: staffNoChange.school,
      resource: { type: "user", id: teacher._id, label: teacher.email },
      before: { staffNo: staffNoChange.before }, after: { staffNo: staffNoChange.after },
    });
  }

  console.log(`✅ Teacher updated: ${teacher.name}`);
  return sendSuccess(res, { data: teacher.toObject() });
}));

router.delete("/teachers/:id", requirePermission("teachers.manage"), asyncHandler(async (req, res) => {
  const teacher = await User.findOneAndUpdate(
    { ...getTenantQuery(req, req.params.id), role: "teacher" },
    { isActive: false },
    { returnDocument: 'after' }
  );
  if (!teacher) return sendError(res, 404, "Teacher not found");

  console.log(`🗑️  Teacher deactivated: ${teacher._id}`);
  return sendSuccess(res, { message: "Teacher deactivated" });
}));

router.post("/teachers/:id/reset-password", requirePermission("teachers.manage"), asyncHandler(async (req, res) => {
  const teacher = await User.findOne({
    ...getTenantQuery(req, req.params.id),
    role: "teacher",
  });
  if (!teacher) return sendError(res, 404, "Teacher not found");

  const tempPassword        = generateTempPassword();
  teacher.password          = tempPassword;
  teacher.mustResetPassword = true;
  await teacher.save();

  const schoolName  = await getSchoolName(teacher.schoolId);
  const emailResult = await sendEmailSafe({
    to:       teacher.email,
    template: "passwordResetByAdmin",
    data: {
      teacherName: teacher.name, email: teacher.email,
      tempPassword, schoolName,
    },
    context: "passwordResetByAdmin",
  });

  console.log(`🔑 Password reset: ${teacher.name}`);
  return sendSuccess(res, {
    emailSent: emailResult.success,
    message:   emailResult.success
      ? "Password reset. New credentials emailed to teacher."
      : "Password reset. Email failed — share credentials manually.",
    ...(emailResult.success ? {} : { tempPassword }),
  });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 6 — CLASSES
// ═════════════════════════════════════════════════════════════════════════════

router.get("/classes", requirePermission("classes.view"), asyncHandler(async (req, res) => {
  const schoolId        = resolveSchoolId(req, req.query.schoolId);
  const includeInactive = req.query.includeInactive === "true";
  // An operator who has named no school is not asking about every school; the
  // sibling handlers below say the same. A school administrator always has one.
  if (!schoolId) return sendError(res, 400, "schoolId is required");

  let query = {};
  if (schoolId) query.schoolId = schoolId;

  if (!includeInactive) {
    query.isActive = true;
    query = addNotDeleted(query);
  }

  const classes = await Class.find(query).sort({ name: 1 }).lean();
  return sendSuccess(res, { classes });
}));

/**
 * The class teacher's id AND their name, resolved together.
 *
 * The name is denormalised onto the class on purpose: a report card prints the
 * teacher who held the class when it was issued, and a teacher who leaves has
 * their User row deactivated. Looking the name up at print time would blank
 * the signature on every card that pupil has ever been given.
 *
 * Returns `{}` when the caller said nothing about the teacher — the difference
 * between "not mentioned" and "cleared" is the whole reason this is a helper
 * and not an inline spread.
 *
 * @returns {Promise<{classTeacherId?: string|null, classTeacherName?: string|null}>}
 */
const classTeacherFields = async (req, classTeacherId) => {
  if (classTeacherId === undefined) return {};

  const id = String(classTeacherId ?? "").trim();
  if (!id) return { classTeacherId: null, classTeacherName: null };

  // Under the tenant query: another school's teacher is not a candidate.
  const teacher = await User.findOne(getTenantQuery(req, id))
    .select("name role").lean().catch(() => null);
  if (!teacher) {
    const err = new Error("Selected teacher does not exist or access denied");
    err.status = 403;
    throw err;
  }

  return { classTeacherId: id, classTeacherName: teacher.name || null };
};

router.post("/classes", requirePermission("classes.manage"), asyncHandler(async (req, res) => {
  const { id, name, level, section, schoolId, classTeacherId } = req.body;
  if (!name?.trim()) return sendError(res, 400, "name is required");

  // Class._id is a String UUID, so a client that created this class offline can
  // supply the id it already stored locally — the same contract POST /exams
  // offers. Until this existed the desktop mirror could not answer the create
  // at all: it would have stored a row under an id the server then replaced,
  // leaving the reply describing a class that machine had never heard of.
  //
  // Re-POSTing an id that already exists returns it rather than failing, which
  // is what makes the offline outbox safe to retry.
  if (id) {
    // Scoped: the unscoped findById answered another school's class to whoever
    // supplied its id. A foreign id is a conflict, not a row.
    const dedupSchool = resolveSchoolId(req, schoolId);
    const already = await Class.findOne({
      _id: String(id).trim(), ...(dedupSchool ? { schoolId: dedupSchool } : {}),
    }).lean();
    if (!already && await Class.exists({ _id: String(id).trim() })) {
      return sendError(res, 409, "A class with this id already exists");
    }
    if (already) {
      return sendSuccess(res, {
        class:        already,
        serverId:     String(already._id),
        clientId:     String(id).trim(),
        deduplicated: true,
      });
    }
  }

  const resolvedSchoolId = resolveSchoolId(req, schoolId);

  // Any class not deleted holds its name — active or not — compared without
  // case, exactly as class_name_unique_per_school does.
  const existing = await Class.findOne(
    addNotDeleted({
      name:     name.trim(),
      schoolId: resolvedSchoolId,
    })
  ).collation(NAME_COLLATION).lean();

  if (existing) {
    return sendError(res, 409, "Class already exists", {
      class:    existing,
      serverId: String(existing._id),
      clientId: id ? String(id).trim() : null,
    });
  }

  let cls;
  try {
    cls = await Class.create({
      ...(id ? { _id: String(id).trim() } : {}),
      name:      name.trim(),
      level:     level || null,
      section:   section?.trim() || "",
      schoolId:  resolvedSchoolId,
      isActive:  true,
      deletedAt: null,
      ...(await classTeacherFields(req, classTeacherId)),
    });
  } catch (err) {
    // Another request created the name between the check above and this.
    if (isDuplicateKey(err)) {
      return sendError(res, 409, "Class already exists", { code: "DUPLICATE_NAME", clientId: id ? String(id).trim() : null });
    }
    throw err;
  }

  console.log(`✅ Class created: ${cls.name} [${cls._id}]`);
  return sendSuccess(res, {
    class:    cls.toObject(),
    serverId: String(cls._id),
    clientId: id ? String(id).trim() : null,
  }, 201);
}));

router.put("/classes/:id", requirePermission("classes.manage"), asyncHandler(async (req, res) => {
  const { name, level, section, isActive, classTeacherId } = req.body;
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);

  // A non-string name reached .trim() and threw a TypeError, which is a 500 the
  // offline queue would retry for ever. Refused as the input error it is.
  if (name !== undefined && typeof name !== "string") {
    return sendError(res, 400, "name must be a string", { code: "INVALID_NAME" });
  }

  // A rename onto a name another class holds (any case) is refused here, as
  // a create is, rather than by the index as a raw duplicate-key error.
  if (name && name.trim()) {
    const current = await Class.findOne(getTenantQuery(req, req.params.id)).select("_id schoolId").lean();
    if (!current) {
      if (precondition.provided) return sendVersionConflict(res, null);
      return sendError(res, 404, "Class not found");
    }
    const clash = await Class.findOne(addNotDeleted({
      schoolId: current.schoolId, name: name.trim(), _id: { $ne: current._id },
    })).collation(NAME_COLLATION).select("_id name").lean();
    if (clash) {
      return sendError(res, 409, `Another class is already called "${clash.name}"`, {
        code: "DUPLICATE_NAME", serverId: String(clash._id),
      });
    }
  }

  let cls;
  try {
    cls = await Class.findOneAndUpdate(
      filterForVersion(getTenantQuery(req, req.params.id), precondition),
      versionedUpdate({
        ...(name                   && { name: name.trim() }),
        ...(level   !== undefined  && { level }),
        ...(section !== undefined  && { section }),
        ...(isActive !== undefined && { isActive }),
        ...(await classTeacherFields(req, classTeacherId)),
      }, precondition),
      versionedOptions({ returnDocument: 'after', runValidators: true }, precondition)
    );
  } catch (err) {
    // A blank name trims to "" and fails required; an over-long one fails
    // maxlength. Both are the caller's to fix, not the server's to retry.
    if (sentAsBadRequest(res, err, "INVALID_CLASS")) return;
    if (isDuplicateKey(err)) {
      return sendError(res, 409, "Another class already has this name", { code: "DUPLICATE_NAME" });
    }
    throw err;
  }
  if (!cls) {
    if (precondition.provided) {
      const current = await Class.findOne(getTenantQuery(req, req.params.id)).lean();
      return sendVersionConflict(res, current);
    }
    return sendError(res, 404, "Class not found");
  }

  console.log(`✅ Class updated: ${cls.name}`);
  return sendSuccess(res, { class: cls.toObject() });
}));

router.delete("/classes/:id", requirePermission("classes.manage"), asyncHandler(async (req, res) => {
  const classId = req.params.id;
  const cls     = await Class.findOne(getTenantQuery(req, classId)).lean();
  if (!cls) return sendError(res, 404, "Class not found");

  const schoolId = cls.schoolId;
  const S        = getStudent();
  const App      = getStudentApplication();
  let studentCount = 0;

  if (S) {
    studentCount = await S.countDocuments(addNotDeleted({ classId, schoolId }));
  } else if (App) {
    studentCount = await App.countDocuments({ classId, schoolId });
  }

  if (studentCount > 0) {
    return sendError(
      res, 409,
      "Cannot delete a class that has students enrolled. " +
      "Move or remove students first."
    );
  }

  const subjectResult = await Subject.deleteMany({
    schoolId,
    $or: [{ class: classId }, { classId }],
  }).catch(() => ({ deletedCount: 0 }));

  console.log(
    `🗑️  Deleted ${subjectResult.deletedCount} subject(s) for class ${classId}`
  );

  await TeacherAssignment.deleteMany({
    schoolId,
    $or: [{ class: classId }, { classId }],
  }).catch(() => {});

  const deleted = await Class.findOneAndUpdate(
    getTenantQuery(req, classId),
    { isActive: false, deletedAt: new Date() },
    { returnDocument: 'after' }
  );
  if (!deleted) return sendError(res, 404, "Class not found");

  console.log(`🗑️  Class soft-deleted: ${classId}`);
  return sendSuccess(res, {
    message: `Class and ${subjectResult.deletedCount} subject(s) deleted successfully`,
    deletedSubjects: subjectResult.deletedCount,
  });
}));

router.get("/classes/:classId/subjects", requirePermission("subjects.view"), asyncHandler(async (req, res) => {
  const classIdStr  = String(req.params.classId).trim();
  const classRecord = await Class.findOne(
    getTenantQuery(req, classIdStr)
  ).lean();
  if (!classRecord) return sendError(res, 404, "Class not found or access denied");

  const subjects = (
    await Subject.find({
      $or: [{ class: classIdStr }, { classId: classIdStr }],
    }).lean()
  ).map(normaliseSubject);

  return sendSuccess(res, { subjects });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 7 — SUBJECTS
// ═════════════════════════════════════════════════════════════════════════════

// The class-subjects no active assignment covers, for the Teachers page (B4).
router.get("/class-subjects/unassigned", requirePermission("subjects.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");
  const cov = await coverageFor(schoolId);
  return sendSuccess(res, {
    classSubjects: cov.classSubjects, distinctSubjects: cov.distinctSubjects,
    unassigned: cov.unassigned, total: cov.unassigned.length,
  });
}));

router.get("/subjects", requirePermission("subjects.view"), asyncHandler(async (req, res) => {
  const schoolId    = resolveSchoolId(req, req.query.schoolId);
  const { classId } = req.query;

  const query = {};
  if (schoolId) query.schoolId = schoolId;
  if (classId) {
    const cid = String(classId).trim();
    query.$or = [{ class: cid }, { classId: cid }];
  }

  const rawSubjects = await Subject.find(query).sort({ name: 1 }).lean();
  if (!rawSubjects.length) return sendSuccess(res, { subjects: [] });

  const allClassIds = [
    ...new Set(
      rawSubjects
        .map((s) => s.class || s.classId)
        .filter(Boolean)
        .map(String)
    ),
  ];
  const allSubjectIds = rawSubjects.map((s) => String(s._id));

  // The teacher is the class-subject assignment's, read the one way every
  // screen reads it (services/classSubjectTeacher.service.js, A8): the active
  // assignments of this subject in this class. It took the first assignment
  // found for the subject — active or not — and fell back to a stored name.
  const [classRecords, teacherOf] = await Promise.all([
    allClassIds.length > 0
      ? Class.find({ _id: { $in: allClassIds } })
          .select("name section level")
          .lean()
      : [],
    teachersFor({ schoolId: schoolId || rawSubjects[0]?.schoolId, subjectIds: allSubjectIds }),
  ]);

  const classMap = new Map(classRecords.map((c) => [String(c._id), c]));

  const subjects = rawSubjects.map((s) => {
    const canonicalClassId = s.class || s.classId || null;
    const classRecord      = canonicalClassId
      ? classMap.get(String(canonicalClassId)) || null
      : null;
    const assigned = teacherOf(canonicalClassId, s._id);
    const teacher  = assigned ? { ...assigned.teachers[0], name: assigned.teacherName } : null;

    return {
      // normaliseSubject, so a subject from before the coefficient field lists
      // as 1 here as it does on every other read, rather than as nothing.
      ...normaliseSubject(s),
      class:    canonicalClassId,
      classId:  canonicalClassId,
      classObj: classRecord
        ? { _id: String(classRecord._id), ...classRecord }
        : null,
      teacherId:   teacher?._id  || null,
      teacher_id:  teacher?._id  || null,
      teacherIds:  assigned?.teacherIds ?? [],
      teacherName: teacher?.name || null,
      teacher:     teacher       || null,
    };
  });

  const seen    = new Set();
  const deduped = subjects.filter((s) => {
    const key = `${(s.name || "").toLowerCase().trim()}|${s.class || s.classId || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return sendSuccess(res, { subjects: deduped });
}));

router.post("/subjects", requirePermission("subjects.manage"), asyncHandler(async (req, res) => {
  const { id, name, code, classId, schoolId, coefficient } = req.body;
  if (!name?.trim()) return sendError(res, 400, "name is required");
  if (!classId)      return sendError(res, 400, "classId is required");

  // A non-string code used to reach code?.trim() below and throw
  // "code?.trim is not a function" — a 500 for a body a client could plausibly
  // send, and a 500 stalls the offline outbox exactly as a 409 does.
  if (code !== undefined && code !== null && typeof code !== "string") {
    return sendError(res, 400, "code must be a string");
  }

  const coeff = parseCoefficient(coefficient);
  if (!coeff.ok) return sendError(res, 400, coeff.error);

  // Subject._id is a String UUID, so a client that created this subject offline
  // can supply the id it already stored — see POST /classes above for why the
  // mirror needs this, and POST /exams for the original of the pattern.
  if (id) {
    // Scoped, as for POST /classes.
    const dedupSchool = resolveSchoolId(req, schoolId);
    const already = await Subject.findOne({
      _id: String(id).trim(), ...(dedupSchool ? { schoolId: dedupSchool } : {}),
    }).lean();
    if (!already && await Subject.exists({ _id: String(id).trim() })) {
      return sendError(res, 409, "A subject with this id already exists");
    }
    if (already) {
      return sendSuccess(res, {
        subject:      normaliseSubject(already),
        serverId:     String(already._id),
        clientId:     String(id).trim(),
        deduplicated: true,
      });
    }
  }

  const resolvedSchoolId = resolveSchoolId(req, schoolId);
  const classIdStr       = String(classId).trim();

  const classExists = await Class.findOne(
    getTenantQuery(req, classIdStr)
  ).lean();
  if (!classExists) {
    return sendError(res, 422,
      "Class not found on server or permission denied. Sync classes first.",
      { code: "CLASS_NOT_SYNCED", classId: classIdStr }
    );
  }

  // Compared without case, as subject_name_unique_per_class does.
  const existing = await Subject.findOne({
    name:     name.trim(),
    schoolId: resolvedSchoolId,
    $or: [{ class: classIdStr }, { classId: classIdStr }],
  }).collation(NAME_COLLATION).lean();

  if (existing) {
    return sendError(res, 409, "Subject already exists in this class", {
      subject:  normaliseSubject(existing),
      serverId: String(existing._id),
      clientId: id ? String(id).trim() : null,
    });
  }

  let subject;
  try {
    subject = await Subject.create({
      ...(id ? { _id: String(id).trim() } : {}),
      name:     name.trim(),
      code:     code?.trim() || "",
      class:    classIdStr,
      classId:  classIdStr,
      schoolId: resolvedSchoolId,
      // Optional — the schema default (1) applies when the admin leaves it blank.
      ...(coeff.value !== undefined && { coefficient: coeff.value }),
    });
  } catch (err) {
    // Another request created the name between the check above and this.
    if (isDuplicateKey(err)) {
      return sendError(res, 409, "Subject already exists in this class", { code: "DUPLICATE_NAME", clientId: id ? String(id).trim() : null });
    }
    throw err;
  }

  const populated = {
    ...normaliseSubject(subject.toObject()),
    classObj: {
      _id:     String(classExists._id),
      name:    classExists.name,
      section: classExists.section,
    },
    teacherId: null, teacher_id: null, teacherName: null, teacher: null,
  };

  console.log(`✅ Subject created: ${subject.name} [${subject._id}]`);
  return sendSuccess(res, {
    subject:  populated,
    serverId: String(subject._id),
    clientId: id ? String(id).trim() : null,
  }, 201);
}));

router.put("/subjects/:id", requirePermission("subjects.manage"), asyncHandler(async (req, res) => {
  const { name, code, classId, coefficient } = req.body;
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);

  // Two bodies a client can plausibly send used to arrive as unhandled 500s
  // rather than 400s: a non-string code reached code?.trim(), and a name of
  // only spaces trimmed to "" and failed the schema's `required`. Both matter
  // beyond tidiness — the offline outbox stops on any non-2xx, and a 500 stops
  // it exactly as a 409 does, taking the rest of the school's queued work with
  // it. Refusing them here keeps the failure local to the one request.
  if (code !== undefined && code !== null && typeof code !== "string") {
    return sendError(res, 400, "code must be a string");
  }
  if (name !== undefined && (typeof name !== "string" || !name.trim())) {
    return sendError(res, 400, "name cannot be empty");
  }

  const coeff = parseCoefficient(coefficient);
  if (!coeff.ok) return sendError(res, 400, coeff.error);

  if (classId) {
    const classExists = await Class.findOne(
      getTenantQuery(req, classId)
    ).lean();
    if (!classExists) {
      return sendError(res, 403, "Selected class does not exist or access denied");
    }
  }

  const classIdStr = classId ? String(classId).trim() : undefined;

  // Read before writing, for the coefficient the exams were following. Without
  // it there is no way to tell an exam that had simply inherited the old value
  // from one a head had deliberately weighted differently.
  const before = await Subject.findOne(getTenantQuery(req, req.params.id)).lean();
  if (!before) {
    if (precondition.provided) return sendVersionConflict(res, null);
    return sendError(res, 404, "Subject not found");
  }
  if (precondition.provided &&
      new Date(before.updatedAt).getTime() !== precondition.updatedAt.getTime()) {
    return sendVersionConflict(res, before);
  }

  // A rename, or a move to another class, onto a name that class already has
  // (any case) is refused here, as a create is.
  if ((name && name.trim()) || classIdStr) {
    const targetClass = classIdStr || before.classId || before.class;
    const targetName  = name ? name.trim() : before.name;
    if (targetClass) {
      const clash = await Subject.findOne({
        _id: { $ne: before._id }, schoolId: before.schoolId, name: targetName,
        $or: [{ class: targetClass }, { classId: targetClass }],
      }).collation(NAME_COLLATION).select("_id name").lean();
      if (clash) {
        return sendError(res, 409, `This class already has a subject called "${clash.name}"`, {
          code: "DUPLICATE_NAME", serverId: String(clash._id),
        });
      }
    }
  }

  let subject;
  try {
    subject = await Subject.findOneAndUpdate(
      filterForVersion(getTenantQuery(req, req.params.id), precondition),
      versionedUpdate({
        ...(name               && { name: name.trim()        }),
        ...(code !== undefined && { code: code?.trim() || "" }),
        ...(classIdStr         && { class: classIdStr, classId: classIdStr }),
        ...(coeff.value !== undefined && { coefficient: coeff.value }),
      }, precondition),
      versionedOptions({ returnDocument: 'after', runValidators: true }, precondition)
    ).lean();
  } catch (err) {
    if (isDuplicateKey(err)) {
      return sendError(res, 409, "This class already has a subject with this name", { code: "DUPLICATE_NAME" });
    }
    throw err;
  }

  if (!subject) {
    if (precondition.provided) {
      return sendVersionConflict(res, await Subject.findOne(getTenantQuery(req, req.params.id)).lean());
    }
    return sendError(res, 404, "Subject not found");
  }

  /*
   * The coefficient into the exams that were following it.
   *
   * This route used to write the subject and stop. Every ExamSubject already
   * attached kept the weight it was seeded with, and both the grading service
   * and the mark-entry screen read the weight — so a head could set a subject
   * to 4, open the marks screen, and find it still counting as 1, with nothing
   * to say the change had gone nowhere.
   *
   * Exams whose results are published, locked or archived are left alone, and
   * nothing is recomputed: the caller is told a reprocess is needed and decides
   * when, exactly as the per-exam route does.
   */
  const cascade = await cascadeCoefficient({
    schoolId:  subject.schoolId,
    subjectId: String(subject._id),
    from:      coefficientOf(before),
    to:        coefficientOf(subject),
  });

  // The class-subject assignment, as the Subjects list reads it (A8).
  const subjectClassId = subject.classId || subject.class || null;
  const assigned = (await teachersFor({ schoolId: subject.schoolId, subjectIds: [String(subject._id)] }))(subjectClassId, subject._id);
  const teacher  = assigned ? { ...assigned.teachers[0], name: assigned.teacherName } : null;

  console.log(`✅ Subject updated: ${subject.name}`);
  return sendSuccess(res, {
    subject: {
      ...normaliseSubject(subject),
      teacherId:   teacher?._id  || null,
      teacher_id:  teacher?._id  || null,
      teacherName: teacher?.name || null,
      teacher:     teacher       || null,
    },
    // What the coefficient change did beyond this row, so the screen can say
    // so rather than leaving the head to discover it at the marks sheet.
    coefficientCascade: {
      examSubjectsUpdated: cascade.updated,
      examsAffected:       cascade.examIds.length,
      skippedFinalised:    cascade.skippedFinalised,
      skippedOverridden:   cascade.skippedOverridden,
      reprocessRequired:   cascade.reprocessRequired,
    },
  });
}));

router.delete("/subjects/:id", requirePermission("subjects.manage"), asyncHandler(async (req, res) => {
  const inUse = await TeacherAssignment.findOne({
    subject: req.params.id,
  }).lean();
  if (inUse) {
    return sendError(res, 409,
      "Cannot delete — subject has teacher assignments. Remove them first."
    );
  }

  const subject = await Subject.findOneAndDelete(
    getTenantQuery(req, req.params.id)
  );
  if (!subject) return sendError(res, 404, "Subject not found");

  console.log(`🗑️  Subject deleted: ${req.params.id}`);
  return sendSuccess(res, { message: "Subject deleted" });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 8 — STUDENTS
// ═════════════════════════════════════════════════════════════════════════════

/**
 * GET /admin/students/pending
 *
 * FIXED: Queries BOTH Student and StudentApplication collections so that:
 *  - Students seeded directly into Student(status=pending) appear   ✅
 *  - Students who applied via StudentApplication(status=pending) appear ✅
 *
 * Old behaviour: fetchAllStudents() returned Student results early and
 * never reached StudentApplication — Ken (the applicant) was invisible.
 */
// ─────────────────────────────────────────────────────────────────────────────
// CLASS NAMES COME FROM THE CLASS, NOT FROM A COPY ON THE STUDENT
//
// normaliseStudentDoc carries className across from the record and no
// further. A student holding a classId but no className string therefore
// read as "Unassigned" wherever a screen trusted that field, while every page
// that resolves the id itself — the class pages, the approved roster — showed
// the same student in the right form. Three of this school's seventy-one have
// been in that state since the day they were enrolled; nothing had detached
// them from a class, and no amount of re-assigning one would have fixed it.
//
// The id is the fact; the name is a convenience copy that can be stale or
// absent. So the name is looked up whenever there is an id to look it up by,
// and the stored string only stands in when there is not.
//
// A failed lookup falls back to the stored strings rather than failing the
// request — but it says so. A silent fallback here is what let a roster go
// three students short of the truth with nothing anywhere to read about it.
// ─────────────────────────────────────────────────────────────────────────────

const withClassNames = async (docs) => {
  const many = Array.isArray(docs);
  const list = (many ? docs : [docs]).filter(Boolean);

  const ids = [...new Set(
    list.map((d) => d.classId || d.class_id).filter(Boolean).map(String)
  )];
  if (!ids.length) return docs;

  let names;
  try {
    const classes = await Class.find({ _id: { $in: ids } })
      .select("_id name section")
      .lean();
    names = new Map(classes.map((c) => [
      String(c._id),
      [c.name, c.section].filter(Boolean).join(" "),
    ]));
  } catch (err) {
    console.warn(
      `[students] class name lookup failed, falling back to stored names: ${err.message}`
    );
    return docs;
  }

  const fill = (d) => {
    if (!d) return d;
    const raw = d.classId || d.class_id || null;
    const cid = raw ? String(raw) : null;
    return {
      ...d,
      classId:   cid,
      class_id:  cid,
      className: (cid && names.get(cid)) || d.className || d.class_name || null,
    };
  };

  return many ? docs.map(fill) : fill(docs);
};

router.get("/students/pending", requirePermission("students.admit"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  const query = addNotDeleted({
    status: "pending",
    ...(schoolId ? { schoolId } : {}),
  });

  // Always query BOTH collections and merge
  const students = await fetchPendingFromBothCollections(query);

  const sorted = students.sort(
    (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
  );

  const normalised = await withClassNames(
    sorted.map(normaliseStudentDoc).filter(Boolean)
  );

  console.log(
    `[/students/pending] Returning ${normalised.length} pending ` +
    `record(s) for schoolId=${schoolId}`
  );

  return sendSuccess(res, {
    students: normalised,
    data:     normalised,
    total:    normalised.length,
  });
}));

router.get("/students/approved", requirePermission("students.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  let query = { status: { $in: ["approved", "active"] } };
  if (schoolId)          query.schoolId = schoolId;
  if (req.query.classId) query.classId  = String(req.query.classId).trim();
  if (req.query.since) {
    const d = new Date(req.query.since);
    if (!isNaN(d.getTime())) query.updatedAt = { $gte: d };
  }
  query = addNotDeleted(query);

  const students = await fetchAllStudents(query);
  const sorted   = students.sort((a, b) => {
    const nameA =
      (a.studentName || a.name || a.firstName || "").toLowerCase();
    const nameB =
      (b.studentName || b.name || b.firstName || "").toLowerCase();
    return nameA.localeCompare(nameB);
  });

  // This roster already resolved the id, and so was never the page reading
  // "Unassigned". It now shares the one implementation, so the two cannot
  // drift apart again.
  const normalised = await withClassNames(
    sorted.map(normaliseStudentDoc).filter(Boolean)
  );

  return sendSuccess(res, {
    count:    normalised.length,
    total:    normalised.length,
    students: normalised,
    data:     normalised,
  });
}));

router.get("/students", requirePermission("students.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  let query = {};
  if (schoolId) query.schoolId = schoolId;

  const statusParam = req.query.status;
  if (statusParam && statusParam !== "all") {
    query.status = statusParam.trim();
  }

  if (req.query.classId) query.classId = String(req.query.classId).trim();

  // ── Search ─────────────────────────────────────────────────────────────────
  // The web students page and the mobile roster both send ?search=… and both
  // used to get the same unfiltered list back — this handler read only
  // schoolId/status/classId, so the search box did nothing. The field set
  // mirrors buildStudentFilter() in students.routes.js (the /api/students
  // list), which has always matched on these names, plus admissionNumber
  // which the approve flow writes alongside admissionNo.
  //
  // addNotDeleted() folds this $or into $and alongside its own not-deleted
  // $or, so the two clauses don't clobber each other.
  const searchParam = String(req.query.search ?? "").trim();
  if (searchParam) {
    const rx = new RegExp(escapeRegex(searchParam), "i");
    query.$or = [
      { name:            rx },
      { studentName:     rx },
      { firstName:       rx },
      { lastName:        rx },
      { email:           rx },
      { admissionNo:     rx },
      { admissionNumber: rx },
      { enrollmentNo:    rx },
      { guardianName:    rx },
    ];
  }

  query = addNotDeleted(query);

  // ── Pagination, in the database when a page is asked for ─────────────────
  //
  // Measured (scripts/perf-critical-paths.js, 1,200 pupils, 8 concurrent): the
  // list answered a 50-row page in 1.1 s median and 6.2 s at p95, because it
  // fetched every pupil of the school, sorted them in memory and sliced. That
  // cost grows with the school, and this is the console's most-opened list.
  //
  // A paged caller now gets a pipeline: the same filter, the same order (the
  // name the roster shows, lower-cased, under an English collation so accents
  // sort as localeCompare did) and a skip/limit, with the total counted
  // alongside. The unpaged path below is unchanged for callers that send no
  // limit — the parity script and older clients want the whole list. The
  // application-collection fallback only applies when the school has no
  // Student rows at all, so a zero total hands the request to that path.
  const pageNo  = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageLim = Math.min(Math.max(parseInt(req.query.limit, 10) || 0, 0), 200);
  if (pageLim > 0) {
    const S = getStudent();
    if (S) {
      const sortName = {
        $toLower: { $ifNull: ["$studentName", { $ifNull: ["$name", { $ifNull: ["$firstName", ""] }] }] },
      };
      const [pageDocs, total] = await Promise.all([
        S.aggregate([
          { $match: query },
          { $addFields: { _sortName: sortName } },
          { $sort: { _sortName: 1, _id: 1 } },
          { $skip: (pageNo - 1) * pageLim },
          { $limit: pageLim },
          { $project: { _sortName: 0 } },
        ]).collation({ locale: "en", strength: 2 }),
        S.countDocuments(query),
      ]);
      if (total > 0) {
        const slice = await withClassNames(pageDocs.map(normaliseStudentDoc).filter(Boolean));
        return sendSuccess(res, {
          count:    slice.length,
          total,
          page:     pageNo,
          pages:    Math.max(1, Math.ceil(total / pageLim)),
          students: slice,
          data:     slice,
        });
      }
    }
  }

  const students   = await fetchAllStudents(query);
  const sorted     = students.sort((a, b) => {
    const nameA =
      (a.studentName || a.name || a.firstName || "").toLowerCase();
    const nameB =
      (b.studentName || b.name || b.firstName || "").toLowerCase();
    return nameA.localeCompare(nameB);
  });
  const normalised = sorted.map(normaliseStudentDoc).filter(Boolean);

  // ── Pagination ─────────────────────────────────────────────────────────────
  // Only paginates when the caller asks for it (the web sends page/limit; the
  // mobile roster pages through with the same contract). Callers that send
  // neither — the parity script, older clients — still get the full list.
  const page   = Math.max(1, parseInt(req.query.page, 10) || 1);
  const rawLim = parseInt(req.query.limit, 10) || 0;
  const limit  = Math.min(Math.max(rawLim, 0), 200);   // cap: no unbounded pages
  const total  = normalised.length;
  const pages  = limit > 0 ? Math.max(1, Math.ceil(total / limit)) : 1;
  // Resolved after the slice, so a paged roster looks up only the classes on
  // the page it is answering with.
  const slice  = await withClassNames(limit > 0
    ? normalised.slice((page - 1) * limit, (page - 1) * limit + limit)
    : normalised);

  return sendSuccess(res, {
    count:    slice.length,
    total,
    page,
    pages,
    students: slice,
    data:     slice,
  });
}));

// ─── Student approve / reject ─────────────────────────────────────────────────


router.put("/students/:id/approve", requirePermission("students.admit"), asyncHandler(async (req, res) => {
  const { classId } = req.body;
  if (!classId) return sendError(res, 400, "classId is required");

  const studentId        = String(req.params.id).trim();
  const schoolId         = resolveSchoolId(req, req.body.schoolId);

  // ── Find record in Student first, then StudentApplication ─────────────────
  const S   = getStudent();
  const App = getStudentApplication();

  let student = null;
  let source  = null;

  if (S) {
    student = await S.findOne(getTenantQuery(req, studentId)).lean().catch(() => null);
    if (student) source = "student";
  }
  if (!student && App) {
    student = await App.findOne(getTenantQuery(req, studentId)).lean().catch(() => null);
    if (student) source = "application";
  }

  if (!student) return sendError(res, 404, "Student application not found");

  // Already approved is the end state this request asked for, so it answers 200
  // rather than 409.
  //
  // A phone queues an approval offline. The send lands, the response is lost on
  // a bad connection, and the outbox replays it — or a second member of staff
  // approves the same application first. Either way the replay used to get a
  // bare 409, which the outbox classifies as a CONFLICT and parks for a human
  // to resolve. The work was done; the queue just could not tell, so the row sat
  // there reporting `conflicts: 1` on every sync for ever.
  //
  // Only "approved" is treated this way. A rejected or suspended record really
  // is a conflict — approving it is not what the caller asked for and a person
  // should look at it.
  if (student.status === "approved") {
    return sendSuccess(res, {
      replay:  true,
      message: "This application was already approved",
      student: { ...student, id: student._id },
    });
  }

  if (student.status !== "pending") {
    return sendError(res, 409, "Only pending applications can be approved");
  }

  // ── Validate class ────────────────────────────────────────────────────────
  // Tenant query, as PATCH /students/:id/move already does: findById let an
  // approval bind a pupil to another school's class and copy its name.
  const cls = await Class.findOne(getTenantQuery(req, classId)).lean();
  if (!cls) return sendError(res, 400, "Class not found");

  const now              = new Date();
  const tempPassword     = generateTempPassword();
  const resolvedSchoolId = student.schoolId || schoolId;

  // ── Resolve student name ──────────────────────────────────────────────────
  const studentName =
    [student.firstName, student.lastName].filter(Boolean).join(" ").trim() ||
    student.studentName ||
    student.name        ||
    "Student";

  // ── Contact email (parent/guardian notification address only) ─────────────
  // This is NOT used as the student's login credential.
  // Siblings share this email — each gets their own enrollmentNo for login.
  const contactEmail =
    student.email        ||
    student.studentEmail ||
    student.parentEmail  ||
    null;

  // ── Resolve or generate enrollment number ─────────────────────────────────
  // enrollmentNo is the student's unique login username — NEVER shared.
  const existingEnrollmentNo =
    student.admissionNo     ||
    student.admissionNumber ||
    student.enrollmentNo    ||
    student.enrollment_no   ||
    null;

  let enrollmentNo = existingEnrollmentNo;

  if (!enrollmentNo) {
    // The same generator as every other admission path, so an applicant and a
    // pupil added directly get numbers of one shape from one sequence.
    enrollmentNo = await nextAdmissionNo(resolvedSchoolId);
    console.log(`[approve] Generated enrollment number: ${enrollmentNo}`);
  }

  // ── Detect email context for notification purposes ────────────────────────
  const parentIsStaff = contactEmail
    ? !!(await User.findOne({
        email:    contactEmail.toLowerCase().trim(),
        role:     { $in: ["teacher", "school_admin", "super_admin"] },
        isActive: true,
      }).lean().catch(() => null))
    : false;

  const siblingCount = contactEmail
    ? await (async () => {
        const q = {
          _id:    { $ne: studentId },
          status: { $in: ["approved", "active"] },
          email:  contactEmail.toLowerCase().trim(),
        };
        const [sc, ac] = await Promise.all([
          S   ? S.countDocuments(q).catch(() => 0)   : 0,
          App ? App.countDocuments(q).catch(() => 0) : 0,
        ]);
        return sc + ac;
      })()
    : 0;
  const isSibling = siblingCount > 0;

  // ── Create or update User account ─────────────────────────────────────────
  //
  // SIBLING-SAFE lookup order:
  //   1. student.userId  — most reliable, set on previous approval attempt
  //   2. enrollmentNo    — idempotent re-approval of same student
  //   3. Create new      — first approval, always creates a NEW user
  //
  // We deliberately do NOT look up by email here.
  // Siblings share a parent email — looking up by email would cause
  // sibling 2's approval to reuse sibling 1's User account.
  //
  let user = null;

  // 1. By linked userId (handles re-approval / retry)
  if (student.userId) {
    user = await User.findById(student.userId).catch(() => null);
    if (user) {
      console.log(`[approve] Found user by student.userId: ${user._id}`);
    }
  }

  // 2. By enrollmentNo (handles idempotent re-approval of same student)
  if (!user && enrollmentNo) {
    // Within this school: enrolment numbers are prefixed by school code and
    // codes are not guaranteed unique, so an unscoped match could adopt —
    // rename, re-password and re-home — another school's pupil account.
    user = await User.findOne({ enrollmentNo, schoolId: resolvedSchoolId }).catch(() => null);
    if (user) {
      console.log(`[approve] Found user by enrollmentNo: ${user._id}`);
    }
  }

  if (user) {
    // Existing user found — update credentials only.
    //
    // save(), not findByIdAndUpdate: the pre("save") hook is what hashes the
    // password. The update form stored the temporary password in clear text
    // on every re-approval — and, since bcrypt then rejected it, locked the
    // pupil out until the next reset.
    try {
      user.name              = studentName;
      user.enrollmentNo      = enrollmentNo;
      user.password          = tempPassword;
      user.mustResetPassword = true;
      user.isActive          = true;
      user.schoolId          = resolvedSchoolId;
      user.classId           = classId;
      await user.save();
    } catch (err) {
      console.warn("[approve] User update failed:", err.message);
    }
    console.log(`[approve] Updated existing student user: ${user._id}`);

  } else {
    // No existing user — create a brand new one.
    // Each student (including siblings) gets their OWN User document.
    // contactEmail is stored for reference but is NOT the login credential.
    // enrollmentNo is the login username.
    user = await User.create({
      name:              studentName,
      email:             contactEmail ? contactEmail.toLowerCase().trim() : null,
      enrollmentNo,
      role:              "student",
      isActive:          true,
      schoolId:          resolvedSchoolId,
      classId,
      password:          tempPassword,
      mustResetPassword: true,
    });
    console.log(`[approve] Created new student user: ${user._id}`);
  }

  // ── Common approved-student fields ────────────────────────────────────────
  const approvedFields = {
    name:            studentName,
    studentName,
    firstName:       student.firstName || null,
    lastName:        student.lastName  || null,
    email:           contactEmail      || null,
    phone:
      student.phone         ||
      student.phoneNumber   ||
      student.guardianPhone ||
      null,
    gender:          student.gender      || null,
    address:         student.address     || student.homeAddress || null,
    dateOfBirth:     student.dateOfBirth || null,
    guardianName:
      student.guardianName  ||
      student.guardian_name ||
      student.parentName    ||
      null,
    guardianPhone:
      student.guardianPhone  ||
      student.guardian_phone ||
      student.parentPhone    ||
      null,
    classId,
    class_id:        classId,
    className:       cls.name,
    schoolId:        resolvedSchoolId,
    admissionNo:     enrollmentNo,
    admissionNumber: enrollmentNo,
    enrollmentNo,
    enrollment_no:   enrollmentNo,
    status:          "approved",
    isActive:        true,
    approvedAt:      now,
    reviewedAt:      now,
    enrolledAt:      now,
    deletedAt:       null,
    userId:          String(user._id),
    applicationId:
      source === "application"
        ? studentId
        : (student.applicationId || null),
  };

  // ── Promote ApplicationStudent → Student collection ───────────────────────
  let canonicalStudentId = studentId;

  if (source === "application") {
    if (!S) {
      // No Student model — update application in place
      await App.findByIdAndUpdate(studentId, approvedFields).catch((err) => {
        console.warn("[approve] App update failed:", err.message);
      });
      console.log(`[approve] No Student model — updated application in place`);

    } else {
      // Check if a Student record already exists for THIS specific student
      // (not by email — that would match siblings)
      const existingStudent = await S.findOne({
        schoolId: resolvedSchoolId,
        $or: [
          { applicationId: studentId        },
          { userId:        String(user._id) },
          { enrollmentNo                    },
        ],
      }).lean().catch(() => null);

      if (existingStudent) {
        // Update existing Student record
        await S.findByIdAndUpdate(existingStudent._id, approvedFields)
          .catch((err) => {
            console.warn("[approve] Existing student update:", err.message);
          });
        canonicalStudentId = String(existingStudent._id);
        console.log(
          `[approve] Updated existing Student record: ${canonicalStudentId}`
        );

      } else {
        // CREATE new Student record — promotion from application
        let newStudent = null;

        try {
          // Try to reuse the application _id for cache consistency
          newStudent = await S.create({ _id: studentId, ...approvedFields });
          canonicalStudentId = String(newStudent._id);
          console.log(
            `[approve] ✅ Promoted to Student collection: ${canonicalStudentId}`
          );
        } catch (createErr) {
          // _id type mismatch (UUID vs ObjectId) — create with new _id
          if (
            createErr.code === 11000 ||
            createErr.message?.includes("Cast to ObjectId failed") ||
            createErr.message?.includes("_id")
          ) {
            console.warn(
              `[approve] _id reuse failed — creating with new _id`
            );
            newStudent = await S.create({
              ...approvedFields,
              applicationId: studentId,
            });
            canonicalStudentId = String(newStudent._id);
            console.log(
              `[approve] ✅ Promoted with new _id: ${canonicalStudentId}`
            );
          } else {
            throw createErr;
          }
        }
      }

      // Mark application as approved (audit trail — keep the record)
      await App.findByIdAndUpdate(studentId, {
        status:          "approved",
        approvedAt:      now,
        reviewedAt:      now,
        userId:          String(user._id),
        enrollmentNo,
        admissionNo:     enrollmentNo,
        admissionNumber: enrollmentNo,
      }).catch((err) => {
        console.warn("[approve] Application status update:", err.message);
      });
    }

  } else {
    // source === "student" — already in correct collection, update in place
    await S.findByIdAndUpdate(studentId, approvedFields).catch((err) => {
      console.warn("[approve] Student update failed:", err.message);
    });
    console.log(`[approve] ✅ Updated Student in place: ${studentId}`);
  }

  // ── Bill the newcomer ─────────────────────────────────────────────────────
  // The student has just joined a class. Every active structure covering that
  // class applies to them now — not the next time a bursar remembers to press
  // "Apply" again. Idempotent: charges that already exist are skipped, so
  // re-approvals and replays raise nothing twice. Never throws.
  const billing = await billStudentForClass({
    schoolId: resolvedSchoolId,
    student:  { _id: canonicalStudentId, classId },
    raisedBy: req.user?._id ? String(req.user._id) : null,
  });
  if (billing.raised > 0) {
    console.log(
      `[approve] Billed ${billing.raised} fee charge(s) from ${billing.structures} structure(s)`
    );
  }

  // ── Send approval email to parent/guardian ────────────────────────────────
  const schoolName = await getSchoolName(resolvedSchoolId);

  const emailResult = contactEmail
    ? await sendEmailSafe({
        to:       contactEmail,
        template: "studentApproved",
        data: {
          studentName,
          enrollmentNo,   // student's login username — unique per student
          tempPassword,
          className:    cls.name,
          schoolName,
          loginUrl:     process.env.APP_LOGIN_URL || null,
          parentIsStaff,
          isSibling,
        },
        context: "studentApproved",
      })
    : { success: false };

  if (!contactEmail) {
    console.log(`[approve] No contact email for ${studentId} — skipping email`);
  }

  console.log(
    `✅ Approved: ${studentId} → Student._id: ${canonicalStudentId} ` +
    `| enrollment: ${enrollmentNo} | emailSent: ${emailResult.success}`
  );

  return sendSuccess(res, {
    message:      "Application approved successfully",
    enrollmentNo,
    tempPassword,
    emailSent:    emailResult.success,
    userId:       String(user._id),
    studentId:    canonicalStudentId,
    student:      normaliseStudentDoc({
      ...student,
      ...approvedFields,
      _id:     canonicalStudentId,
      _source: "student",
    }),
  });
}));

router.put("/students/:id/reject", requirePermission("students.admit"), asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const studentId  = String(req.params.id).trim();

  const S   = getStudent();
  const App = getStudentApplication();

  let student = null;
  let source  = null;

  if (S) {
    student = await S.findOne(getTenantQuery(req, studentId)).lean().catch(() => null);
    if (student) source = "student";
  }
  if (!student && App) {
    student = await App.findOne(getTenantQuery(req, studentId)).lean().catch(() => null);
    if (student) source = "application";
  }

  if (!student) return sendError(res, 404, "Student application not found");

  // Same reasoning as approve above: already rejected is the outcome this
  // request wanted, so a replayed send settles rather than parking as a
  // conflict a human has to clear by hand.
  if (student.status === "rejected") {
    return sendSuccess(res, {
      replay:  true,
      message: "This application was already rejected",
      student: { ...student, id: student._id },
    });
  }

  if (student.status !== "pending") {
    return sendError(res, 409, "Only pending applications can be rejected");
  }

  const now          = new Date();
  const updateFields = {
    status:          "rejected",
    isActive:        false,
    rejectedAt:      now,
    reviewedAt:      now,
    rejectionReason: reason?.trim() || null,
    rejectReason:    reason?.trim() || null,
  };

  if (source === "student" && S) {
    await S.findByIdAndUpdate(studentId, updateFields);
  } else if (source === "application" && App) {
    await App.findByIdAndUpdate(studentId, updateFields);
  }

  const email = student.email || student.studentEmail || null;
  if (email) {
    const schoolName = await getSchoolName(student.schoolId);
    await sendEmailSafe({
      to:       email,
      template: "studentRejected",
      data: {
        studentName: student.studentName || student.name || "Applicant",
        reason:      reason?.trim() || "No reason provided",
        schoolName,
      },
      context: "studentRejected",
    });
  }

  console.log(`❌ Student rejected: ${studentId}`);
  return sendSuccess(res, { message: "Application rejected", success: true });
}));

// ─── Student suspend / restore / delete / move ────────────────────────────────

router.patch("/students/:id/suspend", requirePermission("students.manage"), asyncHandler(async (req, res) => {
  const S = getStudent();
  if (!S) return sendError(res, 503, "Student model not available");

  // getTenantQuery, not a bare _id: this route had no school check at all, so a
  // students.manage holder could suspend another school's pupil by id. The
  // parallel implementation in students.routes.js has always checked.
  const student = await S.findOneAndUpdate(
    getTenantQuery(req, req.params.id),
    { status: "suspended", isActive: false },
    { returnDocument: 'after' }
  );
  if (!student) return sendError(res, 404, "Student not found");

  return sendSuccess(res, {
    message: "Student suspended",
    data:    await withClassNames(normaliseStudentDoc(student.toObject())),
  });
}));

router.patch("/students/:id/restore", requirePermission("students.manage"), asyncHandler(async (req, res) => {
  const S = getStudent();
  if (!S) return sendError(res, 503, "Student model not available");

  const student = await S.findOneAndUpdate(
    getTenantQuery(req, req.params.id),
    { status: "approved", isActive: true },
    { returnDocument: 'after' }
  );
  if (!student) return sendError(res, 404, "Student not found");

  // Back in their class, so back on its fees: anything applied to the class
  // while they were suspended is raised now. Never throws.
  const billing = await billStudentForClass({
    schoolId: String(student.schoolId || resolveSchoolId(req) || ""),
    student:  { _id: student._id, classId: student.classId },
    raisedBy: req.user?._id ? String(req.user._id) : null,
  });

  return sendSuccess(res, {
    feesRaised: billing.raised,
    message: "Student restored",
    data:    await withClassNames(normaliseStudentDoc(student.toObject())),
  });
}));

router.delete("/students/:id", requirePermission("students.delete"), asyncHandler(async (req, res) => {
  const S   = getStudent();
  const App = getStudentApplication();
  const id  = req.params.id;

  let deleted = false;

  if (S) {
    const result = await S.findOneAndUpdate(
      getTenantQuery(req, id),
      { deletedAt: new Date(), isActive: false }, { returnDocument: 'after' }
    ).catch(() => null);
    if (result) deleted = true;
  }

  if (!deleted && App) {
    const result = await App.findOneAndUpdate(
      getTenantQuery(req, id), { deletedAt: new Date(), isActive: false }, { returnDocument: 'after' }
    ).catch(() => null);
    if (result) deleted = true;
  }

  if (!deleted) return sendError(res, 404, "Student not found");

  return sendSuccess(res, { message: "Student deleted" });
}));

router.patch("/students/:id/move", requirePermission("students.manage"), asyncHandler(async (req, res) => {
  const { classId } = req.body;
  if (!classId) return sendError(res, 400, "classId is required");

  // Scoped to the caller's school. Unscoped, this moved a pupil into ANOTHER
  // school's class — corrupting the register at both ends, and reading as a
  // successful move on the screen that did it.
  const cls = await Class.findOne(getTenantQuery(req, classId)).lean();
  if (!cls)  return sendError(res, 400, "Class not found");

  const S  = getStudent();
  if (!S)  return sendError(res, 503, "Student model not available");

  const student = await S.findOneAndUpdate(
    getTenantQuery(req, req.params.id),
    { classId, class_id: classId },
    { returnDocument: 'after' }
  );
  if (!student) return sendError(res, 404, "Student not found");

  // ── Bill the new class ─────────────────────────────────────────────────────
  // Joining a class mid-year is joining its fees. The old class's charges for
  // the year are voided (payments stay with the student and count against the
  // new ones), and active structures covering the destination class apply
  // now; anything the student was already billed for (including by a
  // structure that covers both old and new class) is skipped by the unique
  // index. Never throws.
  const billing = await billStudentForClass({
    schoolId: String(student.schoolId || resolveSchoolId(req) || ""),
    student:  { _id: student._id, classId },
    raisedBy: req.user?._id ? String(req.user._id) : null,
    leavingOtherClasses: true,
  });
  if (billing.raised > 0) {
    console.log(
      `[move] Billed ${billing.raised} fee charge(s) from ${billing.structures} structure(s)`
    );
  }

  return sendSuccess(res, {
    // A move changes the classId, so the copy on the record is stale here by
    // definition and the reply has to carry the new class's name.
    message: "Student moved to new class",
    feesRaised: billing.raised,
    feesVoided: billing.voided,
    data:    await withClassNames(normaliseStudentDoc(student.toObject())),
  });
}));

// backend/src/routes/admin.routes.js
// Add this route BEFORE router.get("/students/:id", ...)
// Place it right after the router.patch("/students/:id/move", ...) handler

router.post("/students/:id/enrollment-number", requirePermission("students.manage"), asyncHandler(async (req, res) => {
  const studentId        = String(req.params.id).trim();
  const resolvedSchoolId = resolveSchoolId(req, req.body.schoolId || req.query.schoolId);

  const S   = getStudent();
  const App = getStudentApplication();

  // Find the student in either collection
  let student = null;

  if (S) {
    student = await S.findOne(getTenantQuery(req, studentId)).lean().catch(() => null);
  }
  if (!student && App) {
    student = await App.findOne(getTenantQuery(req, studentId)).lean().catch(() => null);
  }

  if (!student) {
    return sendError(res, 404, "Student not found");
  }

  // Return existing enrollment number if already assigned
  const existing =
    student.enrollmentNo    ||
    student.enrollment_no   ||
    student.admissionNo     ||
    student.admissionNumber ||
    null;

  if (existing) {
    console.log(
      `[enrollment-number] Returning existing: ${existing} for ${studentId}`
    );
    return sendSuccess(res, { enrollmentNo: existing });
  }

  // Generate a new one — services/admissionNumber.service.js, as everywhere.
  const enrollmentNo = await nextAdmissionNo(resolvedSchoolId);

  // Persist it to whichever collection the student is in
  const updateFields = {
    enrollmentNo,
    enrollment_no:   enrollmentNo,
    admissionNo:     enrollmentNo,
    admissionNumber: enrollmentNo,
  };

  if (S) {
    await S.findByIdAndUpdate(studentId, updateFields).catch(() => {});
  }
  if (App) {
    await App.findByIdAndUpdate(studentId, updateFields).catch(() => {});
  }

  // Also update the User record if linked
  if (student.userId) {
    await User.findByIdAndUpdate(student.userId, { enrollmentNo }).catch(() => {});
  }

  console.log(
    `[enrollment-number] Generated: ${enrollmentNo} for ${studentId}`
  );

  return sendSuccess(res, { enrollmentNo });
}));

// GET /admin/action-items — what is waiting on this reader (C11): marks to
// approve, results to publish, overdue fees. Each only for a role that can act.
// Gated on fees.view: every holder of any item's capability holds it (admins
// hold all three, frozen; exams.manage and results.publish cannot be
// delegated; a bursar has fees.view), and a teacher does not — no admin route
// is reachable by a teacher (check:admin). Each item still checks its own.
router.get("/action-items", requirePermission("fees.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendSuccess(res, { items: [] });
  const permissions = require("../services/permissions.service");
  const [marks, publish, fees] = await Promise.all([
    permissions.can(req.user, "exams.manage"),
    permissions.can(req.user, "results.publish"),
    permissions.can(req.user, "fees.view"),
  ]);
  const items = await require("../services/actionItems.service")
    .actionItemsFor({ schoolId: String(schoolId), can: { marks, publish, fees } });
  return sendSuccess(res, { items });
}));

// GET /admin/students/:id/overview — the profile's results, attendance, fee
// balance and guardian contact in one read (C10). Fees only for a caller who
// may see fees; the rest is what students.viewFull already shows.
router.get("/students/:id/overview", requirePermission("students.viewFull"), asyncHandler(async (req, res) => {
  const S = getStudent();
  const student = S && await S.findOne(getTenantQuery(req, req.params.id))
    .select("schoolId guardianName guardianPhone guardianEmail").lean();
  if (!student) return sendError(res, 404, "Student not found");

  const withFees = await require("../services/permissions.service").can(req.user, "fees.view");
  const data = await require("../services/studentOverview.service").overviewFor({
    schoolId: String(student.schoolId), student, withFees,
  });
  return sendSuccess(res, { overview: data });
}));

router.get("/students/:id", requirePermission("students.viewFull"), asyncHandler(async (req, res) => {
  const id = String(req.params.id).trim();
  const S   = getStudent();
  const App = getStudentApplication();

  let student = null;

  if (S) {
    student = await S.findOne(getTenantQuery(req, id)).lean().catch(() => null);
  }
  if (!student && App) {
    student = await App.findOne(getTenantQuery(req, id)).lean().catch(() => null);
  }

  if (!student) return sendError(res, 404, "Student not found");

  const doc = await withClassNames(normaliseStudentDoc(student));
  return sendSuccess(res, { student: doc });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 9 — TEACHER ASSIGNMENTS
// ═════════════════════════════════════════════════════════════════════════════

const handleGetAssignments = asyncHandler(async (req, res) => {
  const { schoolId: qSchool, teacherId, classId, subjectId } = req.query;
  const filter = {};
  if (teacherId) filter.teacher = String(teacherId).trim();
  if (classId)   filter.class   = String(classId).trim();
  if (subjectId) filter.subject = String(subjectId).trim();

  const schoolId = resolveSchoolId(req, qSchool);
  if (schoolId) filter.schoolId = schoolId;

  const assignments = await TeacherAssignment
    .find(filter)
    .sort({ createdAt: -1 })
    .lean()
    .maxTimeMS(8000);

  if (!assignments.length) {
    return sendSuccess(res, { assignments: [], data: [], count: 0 });
  }

  const teacherIds    = [...new Set(assignments.map((a) => a.teacher).filter(Boolean))];
  const classIds      = [...new Set(assignments.map((a) => a.class).filter(Boolean))];
  const subjectIds    = [...new Set(assignments.map((a) => a.subject).filter(Boolean))];
  const assignedByIds = [...new Set(assignments.map((a) => a.assignedBy).filter(Boolean))];

  const [teachers, classes, subjects, assignedByUsers] = await Promise.all([
    teacherIds.length > 0
      ? User.find({ _id: { $in: teacherIds } })
          .select("name email role").lean().catch(() => [])
      : [],
    classIds.length > 0
      ? Class.find({ _id: { $in: classIds } })
          .select("name level section").lean().catch(() => [])
      : [],
    subjectIds.length > 0
      ? Subject.find({ _id: { $in: subjectIds } })
          .select("name code class classId").lean().catch(() => [])
      : [],
    assignedByIds.length > 0
      ? User.find({ _id: { $in: assignedByIds } })
          .select("name").lean().catch(() => [])
      : [],
  ]);

  const teacherMap    = new Map(teachers.map((t)        => [String(t._id), t]));
  const classMap      = new Map(classes.map((c)         => [String(c._id), c]));
  const subjectMap    = new Map(subjects.map((s)        => [String(s._id), normaliseSubject(s)]));
  const assignedByMap = new Map(assignedByUsers.map((u) => [String(u._id), u]));

  const seen       = new Set();
  const normalized = [];

  for (const a of assignments) {
    const tId  = a.teacher    ? String(a.teacher)    : null;
    const cId  = a.class      ? String(a.class)      : null;
    const sId  = a.subject    ? String(a.subject)    : null;
    const abId = a.assignedBy ? String(a.assignedBy) : null;
    const key  = `${tId}|${cId}|${sId}`;

    if (seen.has(key)) continue;
    seen.add(key);

    normalized.push({
      _id: a._id, id: a._id,
      schoolId:   a.schoolId   || null,
      isActive:   a.isActive   ?? true,
      validFrom:  a.validFrom  || null,
      validUntil: a.validUntil || null,
      createdAt:  a.createdAt,
      updatedAt:  a.updatedAt,
      teacher:    tId  ? { _id: tId,  ...(teacherMap.get(tId)     || {}) } : null,
      class:      cId  ? { _id: cId,  ...(classMap.get(cId)       || {}) } : null,
      subject:    sId  ? { _id: sId,  ...(subjectMap.get(sId)     || {}) } : null,
      assignedBy: abId ? { _id: abId, ...(assignedByMap.get(abId) || {}) } : null,
      teacherId: tId, classId: cId, subjectId: sId,
    });
  }

  return sendSuccess(res, {
    assignments: normalized, data: normalized, count: normalized.length,
  });
});

const handleCreateAssignment = asyncHandler(async (req, res) => {
  const { id, teacherId, classId, subjectId, schoolId: bodySchool } = req.body;
  if (!teacherId || !classId || !subjectId) {
    return sendError(res, 400, "teacherId, classId, and subjectId are required");
  }

  // As with POST /classes and POST /subjects: a client that made this
  // assignment offline supplies the id it already stored, and replaying it
  // returns the existing row instead of a second one.
  const schoolId = resolveSchoolId(req, bodySchool);

  if (id) {
    // Tenancy: the replay guard is scoped to the caller's school. The old
    // unscoped findById answered another school's assignment row — its
    // teacher, class and subject ids — to whoever supplied the id. A dedup
    // hit carries only what an outbox needs to reconcile.
    const already = await TeacherAssignment.findOne({
      _id: String(id).trim(),
      ...(schoolId ? { schoolId } : {}),
    }).lean();
    if (already) {
      return sendSuccess(res, {
        assignment: {
          _id:       String(already._id),
          id:        String(already._id),
          schoolId:  already.schoolId ?? null,
          teacherId: already.teacher ? String(already.teacher) : null,
          classId:   already.class   ? String(already.class)   : null,
          subjectId: already.subject ? String(already.subject) : null,
        },
        serverId:     String(already._id),
        clientId:     String(id).trim(),
        deduplicated: true,
      });
    }
  }

  const [teacher, cls, subject] = await Promise.all([
    User.findOne({
      _id: String(teacherId).trim(), schoolId, isActive: true,
    }).lean(),
    Class.findOne({ _id: String(classId).trim(), schoolId }).lean(),
    Subject.findOne({ _id: String(subjectId).trim(), schoolId })
      .lean()
      .then((s) =>
        s || Subject.findOne({
          _id: String(subjectId).trim(),
          $or: [
            { schoolId: { $exists: false } },
            { schoolId: null               },
            { schoolId: ""                 },
          ],
        }).lean()
      ),
  ]);

  if (!teacher) {
    return sendError(res, 404, "Teacher not found or belongs to another school");
  }
  if (!cls) {
    return sendError(res, 404, "Class not found or belongs to another school");
  }
  if (!subject) {
    return sendError(res, 404, "Subject not found or belongs to another school");
  }

  const existing = await TeacherAssignment.findOne({
    teacher: String(teacherId).trim(),
    class:   String(classId).trim(),
    subject: String(subjectId).trim(),
  }).lean();

  if (existing) {
    return sendError(res, 409, "Assignment already exists", {
      assignment: existing,
      serverId:   String(existing._id),
    });
  }

  const assignment = await TeacherAssignment.create({
    _id:        id ? String(id).trim() : uuidv4(),
    schoolId,
    teacher:    String(teacherId).trim(),
    class:      String(classId).trim(),
    subject:    String(subjectId).trim(),
    assignedBy: req.user?._id || req.user?.id || null,
  });

  const response = {
    _id: assignment._id, id: assignment._id,
    schoolId: assignment.schoolId,
    teacherId: String(teacherId),
    classId:   String(classId),
    subjectId: String(subjectId),
    teacher: {
      _id:   String(teacher._id),
      name:  teacher.name,
      email: teacher.email,
      role:  teacher.role,
    },
    class: {
      _id:     String(cls._id),
      name:    cls.name,
      level:   cls.level,
      section: cls.section,
    },
    subject: {
      _id:  String(subject._id),
      name: subject.name,
      code: subject.code,
    },
    assignedBy: null,
    createdAt:  assignment.createdAt,
    updatedAt:  assignment.updatedAt,
  };

  return sendSuccess(res, {
    assignment: response, data: response,
    serverId: String(assignment._id),
  }, 201);
});

const handleBulkCreate = asyncHandler(async (req, res) => {
  const { teacherId, assignments, schoolId: bodySchool } = req.body;
  const schoolId = resolveSchoolId(req, bodySchool);

  if (!teacherId || !Array.isArray(assignments) || !assignments.length) {
    return sendError(res, 400, "teacherId and assignments[] are required");
  }

  const teacher = await User.findOne({
    _id: String(teacherId).trim(), schoolId,
  }).lean();
  if (!teacher) {
    return sendError(res, 404, "Teacher not found or belongs to another school");
  }

  const classIds   = [
    ...new Set(assignments.map((a) => a.classId).filter(Boolean).map(String)),
  ];
  const subjectIds = [
    ...new Set(assignments.map((a) => a.subjectId).filter(Boolean).map(String)),
  ];

  const [classes, subjects, existingAssignments] = await Promise.all([
    Class.find({ _id: { $in: classIds }, schoolId }).lean(),
    Subject.find({ _id: { $in: subjectIds }, schoolId }).lean(),
    TeacherAssignment.find({
      teacher: String(teacher._id),
      class:   { $in: classIds },
      subject: { $in: subjectIds },
    }).lean(),
  ]);

  const classMap    = new Map(classes.map((c)  => [String(c._id), c]));
  const subjectMap  = new Map(subjects.map((s) => [String(s._id), s]));
  const existingSet = new Set(
    existingAssignments.map(
      (a) => `${String(a.class)}::${String(a.subject)}`
    )
  );

  const created = [], skipped = [], failed = [];

  for (const a of assignments) {
    const classIdStr   = a.classId   ? String(a.classId).trim()   : null;
    const subjectIdStr = a.subjectId ? String(a.subjectId).trim() : null;

    if (!classIdStr || !subjectIdStr) {
      failed.push({ ...a, reason: "Missing classId or subjectId" });
      continue;
    }
    if (!classMap.has(classIdStr)) {
      failed.push({ ...a, reason: "Class not found" });
      continue;
    }
    if (!subjectMap.has(subjectIdStr)) {
      failed.push({ ...a, reason: "Subject not found" });
      continue;
    }

    const key = `${classIdStr}::${subjectIdStr}`;
    if (existingSet.has(key)) {
      skipped.push({ ...a, reason: "Already exists" });
      continue;
    }

    try {
      const doc = await TeacherAssignment.create({
        _id:        uuidv4(),
        schoolId,
        teacher:    String(teacher._id),
        class:      classIdStr,
        subject:    subjectIdStr,
        assignedBy: req.user?._id || null,
      });
      existingSet.add(key);
      created.push({
        id: String(doc._id), _id: String(doc._id),
        classId: classIdStr, subjectId: subjectIdStr,
      });
    } catch (e) {
      if (e.code === 11000) skipped.push({ ...a, reason: "Duplicate" });
      else                  failed.push({ ...a, reason: e.message });
    }
  }

  return sendSuccess(res, {
    message: `Created ${created.length}, skipped ${skipped.length}, failed ${failed.length}`,
    created, skipped, failed,
  }, 201);
});

const handleDeleteAssignment = asyncHandler(async (req, res) => {
  const deleted = await TeacherAssignment.findOneAndDelete(
    getTenantQuery(req, req.params.id)
  );
  if (!deleted) return sendError(res, 404, "Assignment not found");
  return sendSuccess(res, { message: "Assignment removed" });
});

router.get("/teacher-assignments", requirePermission("teachers.manage"),        handleGetAssignments);
router.post("/teacher-assignments/bulk", requirePermission("teachers.manage"),  handleBulkCreate);
router.post("/teacher-assignments", requirePermission("teachers.manage"),       handleCreateAssignment);
router.delete("/teacher-assignments/:id", requirePermission("teachers.manage"), handleDeleteAssignment);

router.get("/assignments", requirePermission("teachers.manage"),        handleGetAssignments);
router.post("/assignments/bulk", requirePermission("teachers.manage"),  handleBulkCreate);
router.post("/assignments", requirePermission("teachers.manage"),       handleCreateAssignment);
router.delete("/assignments/:id", requirePermission("teachers.manage"), handleDeleteAssignment);

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 10 — SETTINGS: GRADING
// ═════════════════════════════════════════════════════════════════════════════

// The scale itself lives in shared/ so the desktop mirror cannot drift from
// it — the two copies already had, on /20 versus /100.
const { DEFAULT_GRADES } = require("../../../shared/gradeScale");

const { defaultGradingConfig: getDefaultGradingConfig } = require("../../../shared/gradeScale");

// The CA rules, from the one place that holds them — the settings screens, the
// desktop mirror and the grading engine all validate against this same module.
const CA = require("../../../shared/caAssessment");

router.get("/settings/grading", requirePermission("settings.view"), asyncHandler(async (req, res) => {
  const schoolId      = resolveSchoolId(req, req.query.schoolId);
  const GradingConfig = getGradingConfig();
  if (!GradingConfig) {
    return sendSuccess(res, { grading: getDefaultGradingConfig(schoolId) });
  }
  const config =
    (await GradingConfig.findOne({ schoolId }).lean()) ||
    getDefaultGradingConfig(schoolId);

  /**
   * ── A stored gradingType the schema no longer accepts never reaches a save ─
   *
   * Every settings screen loads this document and puts the whole thing straight
   * back on save — gradingType included. So one stale value sitting in the
   * database (written under an earlier schema, when the enum accepted more
   * values) would make every save a 400 forever: the client cannot change a
   * field the screen does not even render.
   *
   * Healing the read — falling back to the schema's default for anything outside
   * the enum — means the bad value is never offered again, and the next save
   * persists the repair. The write endpoint stays strict (runValidators still
   * refuses genuinely invalid submissions); this only keeps the GET from
   * producing a document the schema itself would reject on resave.
   */
  if (!GradingConfig.GRADING_TYPES.includes(config.gradingType)) {
    config.gradingType = "percentage";
  }

  /*
   * A config saved before continuous assessment existed carries none of its
   * three fields, and every settings screen loads this document and puts the
   * whole thing straight back on save. Undefined in, undefined out, and the
   * next save would write caEnabled as absent — which the endpoint reads as
   * the default anyway, but the SCREEN would have rendered an unchecked box
   * and told an administrator CA was off when it was not.
   *
   * Filled with the shipped defaults, which is what the engine grades by for
   * exactly the same document — so the screen and the report card cannot
   * disagree about what the school is doing.
   */
  config.caEnabled  = config.caEnabled  ?? CA.DEFAULT_CA_ENABLED;
  // The STORED split, not the effective one. caSettings() answers 0/100 for a
  // school with CA off — correct for grading, wrong here, because the screen
  // writes back what it was given and the school's own percentages would be
  // gone the moment somebody saved with CA off.
  config.caWeight   = config.caWeight   ?? CA.DEFAULT_CA_WEIGHT;
  config.testWeight = config.testWeight ?? CA.DEFAULT_TEST_WEIGHT;

  return sendSuccess(res, { grading: config });
}));

router.put("/settings/grading", requirePermission("settings.manage"), asyncHandler(async (req, res) => {
  const schoolId      = resolveSchoolId(req, req.body.schoolId);
  const GradingConfig = getGradingConfig();
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);
  const {
    grades, passMark, useGpa, gpaScale, gradingType, showGrades,
    caEnabled, caWeight, testWeight,
  } = req.body;

  /*
   * ── CA and Test must add up before anything is written ──────────────────
   *
   * The schema carries the same rule, but a document pre-validate hook does
   * not run on findOneAndUpdate — update validators are per-field, and "these
   * two add to 100" cannot be expressed on either field alone. So a 30/60
   * split would have been saved by the very call this endpoint makes, and the
   * first thing anybody would have noticed is a report card whose sequence
   * marks were 10 % short.
   *
   * 400 rather than 500, for the reason the note below gives: the desktop
   * queues writes made offline and retries 5xx for ever.
   */
  //
  // An omitted field means "unchanged", so the stored document is read once
  // and supplies the fallback for all three. Falling back to the shipped
  // defaults instead would quietly reset a school's own 30/70 split every time
  // somebody saved the grade bands from a screen that does not show it.
  const storedConfig = GradingConfig
    ? await GradingConfig.findOne({ schoolId }).lean().catch(() => null)
    : null;
  if (precondition.provided &&
      (!storedConfig || new Date(storedConfig.updatedAt).getTime() !== precondition.updatedAt.getTime())) {
    return sendVersionConflict(res, storedConfig);
  }

  const resolvedCa = {
    caEnabled:  caEnabled  ?? storedConfig?.caEnabled  ?? CA.DEFAULT_CA_ENABLED,
    caWeight:   caWeight   ?? storedConfig?.caWeight   ?? CA.DEFAULT_CA_WEIGHT,
    testWeight: testWeight ?? storedConfig?.testWeight ?? CA.DEFAULT_TEST_WEIGHT,
  };

  const caVerdict = CA.validateCaWeights(resolvedCa);
  if (!caVerdict.ok) {
    return sendError(res, 400, caVerdict.error, { code: caVerdict.code });
  }

  // Coerce stale gradingType values written under an earlier schema so the
  // admin is not stuck behind a validator they cannot otherwise clear.
  const GradingConfigTypes = GradingConfig?.GRADING_TYPES || ["percentage", "gpa", "points"];
  if (gradingType && !GradingConfigTypes.includes(gradingType)) {
    req.body.gradingType = "percentage";
  }

  if (!GradingConfig) {
    return sendSuccess(res, {
      message: "Grading config saved locally (model not available)",
      grading: req.body,
    });
  }

  /**
   * ── A rejected marking scheme is a 400, not a 500 ────────────────────────
   *
   * runValidators does its job here: gradingType's enum and each band's required
   * grade, minMark and maxMark are all enforced. What was missing was catching
   * the result, so a school typing a grade band with no name got "Internal
   * Server Error" and no idea which field was wrong.
   *
   * The status code matters more than the wording. The desktop application
   * queues writes made with no connection and replays them, and it treats 5xx as
   * "the server is unwell, try again" — so an invalid marking scheme became a
   * queue entry that retried for ever instead of stopping once with a reason.
   * A 4xx stops it and asks a person, which is what this is.
   *
   * Nothing about what the endpoint ACCEPTS changes here.
   */
  let config;
  try {
    config = await GradingConfig.findOneAndUpdate(
      filterForVersion({ schoolId }, precondition),
      versionedUpdate({
        schoolId,
        grades:      grades      || DEFAULT_GRADES,
        passMark:    passMark    ?? 10,
        showGrades:  showGrades  ?? true,
        useGpa:      useGpa      ?? false,
        gpaScale:    gpaScale    ?? 4.0,
        gradingType: gradingType || "percentage",
        // Continuous assessment, resolved above against what is already
        // stored so that an omitted field means "leave it alone" rather than
        // "reset it".
        caEnabled:   resolvedCa.caEnabled,
        caWeight:    resolvedCa.caWeight,
        testWeight:  resolvedCa.testWeight,
        updatedBy:   req.user?._id,
      }, precondition),
      versionedOptions(
        { upsert: !precondition.provided, returnDocument: 'after', runValidators: true },
        precondition
      )
    );
  } catch (err) {
    if (err?.name === "ValidationError" || err?.name === "CastError") {
      return sendError(res, 400, err.message, { code: "INVALID_GRADING" });
    }
    throw err;
  }
  if (!config && precondition.provided) {
    return sendVersionConflict(res, await GradingConfig.findOne({ schoolId }).lean());
  }

  return sendSuccess(res, { grading: config });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 11 — SETTINGS: ADMIN MANAGEMENT
// ═════════════════════════════════════════════════════════════════════════════

// The office accounts: admins and the bursar.
//
// The bursar is listed here rather than on a screen of its own because this is
// where an account with school-wide authority is created, suspended and reset,
// and a bursar is one of those. A role the settings screen cannot create is a
// role no school will ever use.
router.get("/settings/admins", requirePermission("users.manage"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  const admins   = await User.find({
    schoolId,
    role: { $in: OFFICE_ROLES },
    ...statusFilter(req.query.status),
  }).select("-password -tempPassword").lean();
  return sendSuccess(res, { admins });
}));

router.post("/settings/admins", requirePermission("users.manage"), asyncHandler(async (req, res) => {
  const { name, email, role, schoolId } = req.body;
  if (!name?.trim() || !email?.trim()) {
    return sendError(res, 400, "name and email are required");
  }

  const emailClean = email.toLowerCase().trim();
  if (!isValidEmail(emailClean)) {
    return sendError(res, 400, "A valid email is required");
  }

// The local { admin: "school_admin" } alias table lived here; it is in
  // config/roles.js now, so the one place that translates a role name is the
  // one place every guard reads its names from.
  // An omitted role still defaults to school_admin, but an unrecognised one
  // must NOT: normalizeRole answers null for a name outside the enum, and
  // falling back would quietly hand out an admin account to a caller who
  // asked for something else entirely. null fails the ALLOWED_ROLES check
  // below and comes back as a 400 naming what was asked for.
  const normalizedRole = role ? normalizeRole(role) : ROLES.SCHOOL_ADMIN;

  if (normalizedRole === ROLES.SUPER_ADMIN && req.user?.role !== ROLES.SUPER_ADMIN) {
    return sendError(res, 403, "Only super admins can create super admins");
  }

  // A school admin may appoint a bursar. That is the point: the person who
  // runs the school decides who handles its money, and does not have to hand
  // out their own account to do it.
  const ALLOWED_ROLES = OFFICE_ROLES;
  if (!ALLOWED_ROLES.includes(normalizedRole)) {
    return sendError(
      res, 400,
      `Invalid role "${role}". Allowed: ${ALLOWED_ROLES.join(", ")}`
    );
  }

  const resolvedSchoolId = resolveSchoolId(req, schoolId);
  if (!resolvedSchoolId) {
    return sendError(res, 400, "schoolId is required to create an admin");
  }

  const schoolName = await getSchoolName(resolvedSchoolId);

  const claim = await claimStaffEmail({
    email:    emailClean,
    schoolId: resolvedSchoolId,
    // OFFICE_ROLES includes super_admin, and a dormant super_admin is not a row
    // a school admin may reclaim. Nothing is escalated if they did — the account
    // comes back as whatever role was requested, and requesting super_admin is
    // already refused above — but it would let them resurrect a platform account
    // as their own bursar. Same rule as creation, applied to reactivation.
    allowedRoles: req.user?.role === ROLES.SUPER_ADMIN
      ? OFFICE_ROLES
      : OFFICE_ROLES.filter((r) => r !== ROLES.SUPER_ADMIN),
  });
  if (claim.conflict) return sendError(res, 409, claim.conflict);

  if (claim.restore) {
    // The role comes along: a removed school_admin may legitimately be brought
    // back as the bursar, and both are office accounts, so nothing else has to
    // move for that to be true.
    const { user, tempPassword: restoredPassword } = await restoreStaffAccount({
      doc: claim.restore, name, role: normalizedRole,
    });

    const restoreEmail = await sendEmailSafe({
      to:       emailClean,
      template: "adminWelcome",
      data: {
        adminName: user.name, email: emailClean,
        tempPassword: restoredPassword, role: user.role, schoolName,
        loginUrl: process.env.APP_LOGIN_URL || null,
      },
      context: "adminWelcome (restore)",
    });

    const restoredObj = user.toObject();
    delete restoredObj.password;
    delete restoredObj.tempPassword;

    await recordAudit(req, {
      action: "admin.restored", schoolId: resolvedSchoolId, schoolName,
      resource: { type: "user", id: user._id, label: emailClean },
      after: { role: user.role, name: user.name },
    });

    console.log(`♻️  Staff account restored: ${user.name} (${user._id})`);
    return sendSuccess(res, {
      admin:        restoredObj,
      restored:     true,
      emailSent:    restoreEmail.success,
      tempPassword: restoredPassword,
      message:      "Account restored with its previous records. New password issued.",
    });
  }

  const { user: admin, tempPassword } = await createStaffAccount({
    name:      name.trim(),
    email:     emailClean,
    role:      normalizedRole,
    schoolId:  resolvedSchoolId,
    createdBy: req.user?._id,
  });

  const emailResult = await sendEmailSafe({
    to:       emailClean,
    template: "adminWelcome",
    data: {
      adminName: name.trim(), email: emailClean,
      tempPassword, role: normalizedRole, schoolName,
      loginUrl: process.env.APP_LOGIN_URL || null,
    },
    context: "adminWelcome",
  });

  const adminObj = admin.toObject();
  delete adminObj.password;
  delete adminObj.tempPassword;

  await recordAudit(req, {
    action: "admin.created", schoolId: resolvedSchoolId, schoolName,
    resource: { type: "user", id: admin._id, label: emailClean },
    after: { role: normalizedRole, name: name.trim() },
  });

  return sendSuccess(res, {
    admin:     adminObj,
    restored:  false,
    emailSent: emailResult.success,
    tempPassword,
    message:   emailResult.success
      ? `Admin created. Login details sent to ${emailClean}.`
      : `Admin created. Email failed — share credentials manually.`,
  }, 201);
}));

router.post("/settings/admins/:id/reset-password", requirePermission("users.manage"), asyncHandler(async (req, res) => {
  const admin = await User.findOne(getTenantQuery(req, req.params.id));
  if (!admin) return sendError(res, 404, "Admin not found");

  const tempPassword      = generateTempPassword();
  admin.password          = tempPassword;
  admin.mustResetPassword = true;
  await admin.save();

  const schoolName  = await getSchoolName(admin.schoolId);
  const emailResult = await sendEmailSafe({
    to:       admin.email,
    template: "adminWelcome",
    data: {
      adminName: admin.name, email: admin.email, tempPassword,
      role: admin.role, schoolName,
      loginUrl: process.env.APP_LOGIN_URL || null,
    },
    context: "adminWelcome (reset)",
  });

  await recordAudit(req, {
    action: "admin.passwordReset", schoolId: admin.schoolId, schoolName,
    resource: { type: "user", id: admin._id, label: admin.email },
  });

  return sendSuccess(res, {
    emailSent:    emailResult.success,
    tempPassword,
    message:      emailResult.success
      ? `Password reset. New credentials emailed to ${admin.email}.`
      : `Password reset. Email failed. Share manually: ${tempPassword}`,
  });
}));

router.delete("/settings/admins/:id", requirePermission("users.manage"), asyncHandler(async (req, res) => {
  if (String(req.params.id) === String(req.user?._id)) {
    return sendError(res, 400, "You cannot remove yourself as admin");
  }

  const admin = await User.findOneAndUpdate(
    getTenantQuery(req, req.params.id),
    { isActive: false },
    { returnDocument: 'after' }
  );
  if (!admin) return sendError(res, 404, "Admin not found");

  await recordAudit(req, {
    action: "admin.removed", schoolId: admin.schoolId,
    schoolName: await getSchoolName(admin.schoolId),
    resource: { type: "user", id: admin._id, label: admin.email },
    before: { isActive: true, role: admin.role }, after: { isActive: false },
  });

  return sendSuccess(res, { message: "Admin removed" });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 12 — SETTINGS: PROFILE
// ═════════════════════════════════════════════════════════════════════════════

router.get("/settings/profile", requirePermission("settings.view"), asyncHandler(async (req, res) => {
  const user = await User.findById(req.user?._id).select("-password").lean();
  if (!user) return sendError(res, 404, "User not found");
  return sendSuccess(res, { profile: user });
}));

router.put("/settings/profile", requirePermission("settings.manage"), asyncHandler(async (req, res) => {
  const { name, email } = req.body;
  const userId          = req.user?._id;
  if (!name?.trim()) return sendError(res, 400, "Name is required");

  const updates = { name: name.trim() };
  if (email) {
    const emailClean = email.toLowerCase().trim();
    if (!isValidEmail(emailClean)) {
      return sendError(res, 400, "A valid email is required");
    }
    // Staff addresses only, as claimStaffEmail: a pupil account may carry it
    // because this member of staff is also a parent at the school.
    const taken = await User.findOne({
      email: emailClean, _id: { $ne: userId }, role: { $ne: ROLES.STUDENT },
    }).lean();
    if (taken) return sendError(res, 409, "Email already in use");
    updates.email = emailClean;
  }

  const user = await User.findByIdAndUpdate(userId, updates, {
    returnDocument: 'after', runValidators: true, select: "-password",
  });
  if (!user) return sendError(res, 404, "User not found");
  return sendSuccess(res, { profile: user.toObject() });
}));

router.put("/settings/profile/password", requirePermission("settings.manage"), asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const userId = req.user?._id;

  if (!currentPassword || !newPassword) {
    return sendError(res, 400, "currentPassword and newPassword are required");
  }
  if (newPassword.length < 8) {
    return sendError(res, 400, "New password must be at least 8 characters");
  }

  const user = await User.findById(userId).select("+password");
  if (!user) return sendError(res, 404, "User not found");

  const isMatch = await user.comparePassword(currentPassword);
  if (!isMatch) return sendError(res, 401, "Current password is incorrect");

  user.password          = newPassword;
  user.mustResetPassword = false;
  await user.save();

  return sendSuccess(res, { message: "Password changed successfully" });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 13 — SETTINGS: ANALYTICS
// ═════════════════════════════════════════════════════════════════════════════

router.get("/settings/analytics", requirePermission("settings.view"), asyncHandler(async (req, res) => {
  const schoolId  = resolveSchoolId(req, req.query.schoolId);
  const baseQuery = schoolId ? { schoolId } : {};

  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

  let enrollmentTrend = [], teachersBySubject = [], classLoad = [];

  try {
    const S = getStudent();
    if (S) {
      enrollmentTrend = await S.aggregate([
        {
          $match: {
            ...baseQuery,
            status:    "approved",
            createdAt: { $gte: sixMonthsAgo },
          },
        },
        {
          $group: {
            _id:   {
              year:  { $year:  "$createdAt" },
              month: { $month: "$createdAt" },
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { "_id.year": 1, "_id.month": 1 } },
        {
          $project: {
            _id: 0, year: "$_id.year", month: "$_id.month", count: 1,
          },
        },
      ]);
    }
  } catch { /* ignore */ }

  try {
    teachersBySubject = await TeacherAssignment.aggregate([
      { $match: baseQuery },
      { $group: { _id: "$subject", count: { $sum: 1 } } },
      {
        $lookup: {
          from:         "subjects",
          localField:   "_id",
          foreignField: "_id",
          as:           "subject",
        },
      },
      { $unwind: { path: "$subject", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          _id:         0,
          subjectName: { $ifNull: ["$subject.name", "Unknown"] },
          count:       1,
        },
      },
      // Ties broken by name so the order is defined. Without it two
      // identical requests could return these rows in different orders, and
      // the $limit below could keep different ones each time.
      { $sort: { count: -1, subjectName: 1 } },
      { $limit: 10 },
    ]);
  } catch { /* ignore */ }

  try {
    const S = getStudent();
    if (S) {
      classLoad = await S.aggregate([
        { $match: { ...baseQuery, status: "approved" } },
        { $group: { _id: "$classId", count: { $sum: 1 } } },
        {
          $lookup: {
            from:         "classes",
            localField:   "_id",
            foreignField: "_id",
            as:           "class",
          },
        },
        { $unwind: { path: "$class", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            _id:       0,
            className: { $ifNull: ["$class.name", "Unknown"] },
            count:     1,
          },
        },
        // Ties broken by name, as above.
        { $sort: { count: -1, className: 1 } },
      ]);
    }
  } catch { /* ignore */ }

  const S = getStudent();
  const [totalTeachers, totalStudents, totalClasses, totalSubjects, totalAssignments] =
    await Promise.all([
      User.countDocuments({ ...baseQuery, role: "teacher", isActive: true }),
      S ? S.countDocuments({ ...baseQuery, status: "approved" }) : 0,
      Class.countDocuments(addNotDeleted({ ...baseQuery, isActive: true })),
      Subject.countDocuments(baseQuery),
      TeacherAssignment.countDocuments(baseQuery),
    ]);

  return sendSuccess(res, {
    analytics: {
      summary: { totalTeachers, totalStudents, totalClasses, totalSubjects, totalAssignments },
      enrollmentTrend,
      teachersBySubject,
      classLoad,
    },
  });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 14 — SCHOOL INFO
// ═════════════════════════════════════════════════════════════════════════════

const logoStorage = require("../utils/logoStorage");

/**
 * Byte length of the *trimmed* logo — the fingerprint clients compare against
 * their cached copy. Only meaningful for legacy inline logos; once a school is
 * migrated the field holds a short URL, which the client compares directly.
 *
 * Trimming matters: the mobile cache trims on write, so fingerprinting the
 * untrimmed value would differ by any stray whitespace and make the client
 * re-download a 160 KB logo on every check, forever.
 */
const LOGO_LEN_EXPR = {
  $strLenBytes: { $trim: { input: { $ifNull: ["$logo", ""] } } },
};

const logoFingerprint = (logo) =>
  logo ? Buffer.byteLength(String(logo).trim()) : 0;

/** Longest logo value we are willing to return on the light path. */
const LOGO_HEAD_BYTES = 512;

/**
 * Reads what a school's logo *is* without transferring the image.
 *
 * One aggregation returns its byte length plus the leading bytes. When the
 * value is short enough, that head IS the whole value — which is how a
 * migrated school's URL comes back on the light path for free, while a
 * legacy 160 KB base64 blob stays in the database where it belongs.
 *
 * @returns {Promise<{ logoLen: number, logoHead: string, isReference: boolean }|null>}
 */
const probeLogo = async (objectId) => {
  try {
    const rows = await School.aggregate([
      { $match: { _id: objectId } },
      {
        $project: {
          logoLen:  LOGO_LEN_EXPR,
          logoHead: {
            $substrBytes: [{ $trim: { input: { $ifNull: ["$logo", ""] } } }, 0, LOGO_HEAD_BYTES],
          },
        },
      },
    ]);
    const row = rows[0];
    if (!row) return null;

    const head = String(row.logoHead || "");
    return {
      logoLen:  row.logoLen ?? 0,
      logoHead: head,
      // Only trust the head as a complete value if nothing was truncated.
      isReference: row.logoLen <= LOGO_HEAD_BYTES && logoStorage.isLogoReference(head),
    };
  } catch (err) {
    console.warn("[school-info] logo probe failed:", err.message);
    return null;
  }
};

/**
 * GET /admin/school-info
 *
 * The logo is stored inline as a base64 data string and is routinely ~160 KB
 * — 99% of this document. Fetching it from the remote cluster took ~8 s per
 * call, and the mobile client polls school info on every sync cycle, so a
 * static logo was re-read every 30 s and regularly blew the client's 8 s
 * timeout ("No response ← /admin/school-info").
 *
 * So the logo is opt-in. By default we return the small fields plus a
 * fingerprint (`logoLen`, computed in the database via $strLenBytes so the
 * bytes never leave it) that lets a client tell whether the copy it already
 * cached is current. Pass ?includeLogo=1 to actually download it.
 */
router.get("/school-info", requirePermission("school.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");

  const includeLogo =
    req.query.includeLogo === "1" || req.query.includeLogo === "true";

  const LIGHT_FIELDS =
    "name code address city state country phone email " +
    "motto website applicationsOpen isActive updatedAt " +
    "postalCode schoolType termSystem registrationNumber foundedYear " +
    "region division nextTermResumption " +
    "principalName description academicYearStart academicYearEnd " +
    "schoolDays schoolStartTime schoolEndTime defaultLanguage settings.academicYear settings.studentAgeRanges";

  // By the id as the account holds it, whatever the school's _id type
  // (utils/schoolById.js): findById threw for a string _id.
  const { findSchoolById, matchId } = require("../utils/schoolById");

  if (includeLogo) {
    const school = await findSchoolById(schoolId, `${LIGHT_FIELDS} logo`);
    if (!school) return sendError(res, 404, "School not found");
    // The school's current year, by the one rule (B5): its own setting, else
    // the calendar's — what every year picker opens on.
    school.currentAcademicYear = currentAcademicYearOf(school);
    return sendSuccess(res, {
      school: { ...school, logoLen: logoFingerprint(school.logo) },
    });
  }

  // aggregate() does not cast, so the logo is probed on the _id exactly as
  // the found document holds it (an ObjectId, or a string) — a cast guessed
  // from the account's id made $match find nothing for a string _id, and a
  // client read that as "no logo".
  const school = await findSchoolById(schoolId, LIGHT_FIELDS);
  if (!school) return sendError(res, 404, "School not found");
  const meta = await probeLogo(matchId(school));
  school.currentAcademicYear = currentAcademicYearOf(school);

  // A migrated school stores a short URL, so the probe already carries the
  // whole value and there is nothing to withhold. A legacy inline logo stays
  // opt-in, with logoLen as the fingerprint.
  //
  // A null logoLen means "unknown", not "no logo" — the client must not read
  // it as a reason to drop a logo it already has cached.
  if (meta?.isReference) {
    return sendSuccess(res, {
      school: { ...school, logo: meta.logoHead, logoLen: null, logoIsUrl: true },
    });
  }

  return sendSuccess(res, {
    school: { ...school, logo: null, logoLen: meta?.logoLen ?? null },
    logoOmitted: true,
  });
}));

router.put("/school-info", requirePermission("settings.manage"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(
    req, req.body.schoolId || req.query.schoolId
  );
  if (!schoolId) return sendError(res, 400, "schoolId is required");
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);

  if (precondition.provided) {
    const current = await School.findById(schoolId).select("updatedAt").lean();
    if (!current || new Date(current.updatedAt).getTime() !== precondition.updatedAt.getTime()) {
      return sendVersionConflict(res, current);
    }
  }

  const {
    name, code, address, city, state, country,
    phone, email, website, applicationsOpen, logoBase64,
    motto, postalCode, schoolType, termSystem, schoolCode,
    registrationNumber, foundedYear, principalName, description,
    region, division,
    academicYearStart, academicYearEnd, nextTermResumption, schoolDays,
    schoolStartTime, schoolEndTime, removeLogo, defaultLanguage,
    studentAgeRanges,
  } = req.body;

  // B3: the school's own age range per class level, or null for the defaults.
  let ageRanges;
  if (studentAgeRanges !== undefined) {
    const r = checkAgeRanges(studentAgeRanges);
    if (r.error) return sendError(res, 400, r.error);
    ageRanges = r.value;
  }

  // The language every report card of the school prints in (docs/41 §7).
  if (defaultLanguage !== undefined && !["en", "fr"].includes(defaultLanguage)) {
    return sendError(res, 400, "defaultLanguage must be en or fr");
  }

  // The screens send `schoolCode` (what the form field is called) but the
  // schema stores `code`. Accept either — `code` stays for clients (the
  // desktop) that already send the stored name.
  const codeValue = code !== undefined ? code : schoolCode;

  const updateFields = {
    ...(name             !== undefined && { name: name.trim()                     }),
    ...(codeValue        !== undefined && { code: String(codeValue ?? "").trim() || null }),
    ...(address          !== undefined && { address                               }),
    ...(city             !== undefined && { city                                  }),
    ...(state            !== undefined && { state                                 }),
    ...(country          !== undefined && { country                               }),
    ...(postalCode       !== undefined && { postalCode: postalCode?.trim()        }),
    ...(phone            !== undefined && { phone                                 }),
    ...(email            !== undefined && { email: email?.toLowerCase().trim()    }),
    ...(website          !== undefined && { website                               }),
    ...(motto            !== undefined && { motto: motto?.trim()                  }),
    ...(schoolType       !== undefined && { schoolType                            }),
    ...(termSystem       !== undefined && { termSystem                            }),
    ...(registrationNumber !== undefined && { registrationNumber: registrationNumber?.trim() }),
    // The delegations printed in the report-card header. Blank clears the
    // field rather than storing "", so the header falls back to the address.
    ...(region   !== undefined && { region:   region?.trim()   || null }),
    ...(division !== undefined && { division: division?.trim() || null }),
    ...(foundedYear      !== undefined && { foundedYear                           }),
    ...(principalName    !== undefined && { principalName: principalName?.trim()  }),
    ...(description      !== undefined && { description: description?.trim()      }),
    ...(academicYearStart !== undefined && { academicYearStart                    }),
    ...(academicYearEnd  !== undefined && { academicYearEnd                       }),
    // Printed at the foot of every report card. Blank clears it, so a
    // school between terms is not left advertising last term's date.
    ...(nextTermResumption !== undefined && {
      nextTermResumption: String(nextTermResumption ?? "").trim() || null }),
    ...(schoolDays       !== undefined && { schoolDays                            }),
    ...(schoolStartTime  !== undefined && { schoolStartTime                       }),
    ...(schoolEndTime    !== undefined && { schoolEndTime                         }),
    ...(ageRanges        !== undefined && { "settings.studentAgeRanges": ageRanges }),
    ...(applicationsOpen !== undefined && { applicationsOpen                      }),
    ...(defaultLanguage  !== undefined && { defaultLanguage                       }),
  };

  // The logo arrives as base64 (the mobile picker posts JSON), but it is
  // stored as a file — the document keeps only a short public path. Writing
  // the bytes into Mongo is what made every school read cost ~160 KB.
  let previousLogo = null;
  if (logoBase64) {
    try {
      const saved = await logoStorage.saveLogoFromBase64(schoolId, logoBase64);
      const current = await School.findById(schoolId).select("logo").lean();
      previousLogo = current?.logo || null;
      updateFields.logo = saved.publicPath;
      console.log(
        `[school-info] Logo stored as ${saved.filename} ` +
        `(${(saved.bytes / 1024).toFixed(0)} KB, ${saved.mime})`
      );
    } catch (err) {
      return sendError(res, 400, `Logo rejected: ${err.message}`);
    }
  } else if (removeLogo === true) {
    // A plain removal was requested and no replacement was uploaded. Drop the
    // file first, then the reference — the cleanup block below cannot run
    // because previousLogo is null.
    const current = await School.findById(schoolId).select("logo").lean();
    if (current?.logo && logoStorage.isLogoReference(current.logo)) {
      await logoStorage.deleteLogoFile(current.logo);
    }
    updateFields.logo = null;
  }

  // A super_admin rewriting a school's details from the platform is recorded
  // with what changed. A school editing itself is its own affair. The logo is
  // left out of the comparison: it is a file, not a fact.
  const auditKeys = req.user?.role === ROLES.SUPER_ADMIN
    ? Object.keys(updateFields).filter((k) => k !== "logo")
    : [];
  const previous = auditKeys.length
    ? await School.findById(schoolId).select(auditKeys.join(" ")).lean()
    : null;

  const school = await School.findOneAndUpdate(
    filterForVersion({ _id: schoolId }, precondition),
    versionedUpdate(updateFields, precondition),
    versionedOptions({ returnDocument: 'after', runValidators: true }, precondition)
  );
  if (!school) {
    if (precondition.provided) {
      return sendVersionConflict(res, await School.findById(schoolId).lean());
    }
    return sendError(res, 404, "School not found");
  }

  if (previous) {
    const d = auditDiff(previous, school.toObject(), auditKeys);
    if (d.changed.length) {
      await recordAudit(req, {
        action: "school.updated", schoolId, schoolName: school.name,
        resource: { type: "school", id: schoolId, label: school.name },
        before: d.before, after: d.after,
      });
    }
  }

  // Only remove the old file once the document points at the new one, and
  // only if it is genuinely a different file.
  if (previousLogo && previousLogo !== updateFields.logo &&
      logoStorage.isLogoReference(previousLogo)) {
    await logoStorage.deleteLogoFile(previousLogo);
  }

  return sendSuccess(res, { school });
}));

// ═════════════════════════════════════════════════════════════════════════════
// ID CARDS AND THE GATE
// ═════════════════════════════════════════════════════════════════════════════

const { expiryFor, academicYearEnd, parseDay, toDayString } =
  require("../utils/idCardExpiry");

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * GET /admin/settings/id-card
 *
 * One screen, because it is one decision from the office's point of view: what
 * the card says, and what happens when somebody scans it.
 *
 * `defaultValidUntil` is returned alongside the school's own setting so the
 * screen can show what an empty field actually means — "leave blank and cards
 * expire 31 August 2026" is an answer; an empty box is a guess.
 */
router.get("/settings/id-card", requirePermission("settings.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");

  const school = await School.findById(schoolId)
    .select("academicYear settings").lean();
  if (!school) return sendError(res, 404, "School not found");

  const settings = school.settings ?? {};

  return sendSuccess(res, {
    idCard: {
      validUntil:        settings.idCardValidUntil || "",
      defaultValidUntil: toDayString(academicYearEnd(school.academicYear
                                                     ?? settings.academicYear)),
      effectiveValidUntil: toDayString(expiryFor(school)),
    },
    gate: {
      notify:      settings.gateNotify      ?? "exceptions",
      lateAfter:   settings.gateLateAfter   ?? "07:45",
      earlyBefore: settings.gateEarlyBefore ?? "14:00",
    },
  });
}));

/**
 * PUT /admin/settings/id-card
 *
 * Every field is optional, and each is written only when it is present in the
 * body — so a screen that edits one setting cannot blank the others by omitting
 * them. An empty string for validUntil is meaningful and IS accepted: it means
 * "go back to the academic-year default".
 */
router.put("/settings/id-card", requirePermission("settings.manage"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return sendError(res, 400, "schoolId is required");
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);

  if (precondition.provided) {
    const current = await School.findById(schoolId).select("updatedAt").lean();
    if (!current || new Date(current.updatedAt).getTime() !== precondition.updatedAt.getTime()) {
      return sendVersionConflict(res, current);
    }
  }

  const { validUntil, gateNotify, gateLateAfter, gateEarlyBefore } = req.body;
  const update = {};

  if (validUntil !== undefined) {
    const trimmed = String(validUntil ?? "").trim();
    if (trimmed && !parseDay(trimmed)) {
      // Caught here rather than left to the schema's regex, because that would
      // accept 2026-02-30 and Mongo would then store a day that does not exist.
      return sendError(res, 400, "validUntil must be a real date, as 2026-08-31");
    }
    update["settings.idCardValidUntil"] = trimmed;
  }

  if (gateNotify !== undefined) {
    if (!["off", "exceptions", "all"].includes(gateNotify)) {
      return sendError(res, 400, "gateNotify must be off, exceptions or all");
    }
    update["settings.gateNotify"] = gateNotify;
  }

  for (const [key, value] of [
    ["gateLateAfter", gateLateAfter], ["gateEarlyBefore", gateEarlyBefore],
  ]) {
    if (value === undefined) continue;
    const trimmed = String(value ?? "").trim();
    if (trimmed && !HHMM.test(trimmed)) {
      return sendError(res, 400, `${key} must be a 24-hour time, as 07:45`);
    }
    update[`settings.${key}`] = trimmed;
  }

  if (Object.keys(update).length === 0) {
    return sendError(res, 400, "Nothing to update");
  }

  // Dotted paths with $set, not a whole settings object: replacing settings
  // wholesale would drop currency, timezone and the academic year along with
  // everything else this screen does not know about.
  const school = await School.findOneAndUpdate(
    filterForVersion({ _id: schoolId }, precondition),
    versionedUpdate({ $set: update }, precondition),
    versionedOptions({ returnDocument: 'after', runValidators: true }, precondition)
  ).select("academicYear settings updatedAt").lean();
  if (!school) {
    if (precondition.provided) {
      return sendVersionConflict(res, await School.findById(schoolId).lean());
    }
    return sendError(res, 404, "School not found");
  }

  const settings = school.settings ?? {};

  return sendSuccess(res, {
    // The school's new version: a desktop with a second edit queued behind this
    // one rebases its If-Match onto it (sync/engine.js findVersionedDocument).
    // Without it that edit — this machine's own — came back 412.
    school: { _id: String(school._id), updatedAt: school.updatedAt },
    idCard: {
      validUntil:          settings.idCardValidUntil || "",
      defaultValidUntil:   toDayString(academicYearEnd(school.academicYear
                                                       ?? settings.academicYear)),
      effectiveValidUntil: toDayString(expiryFor(school)),
    },
    gate: {
      notify:      settings.gateNotify      ?? "exceptions",
      lateAfter:   settings.gateLateAfter   ?? "07:45",
      earlyBefore: settings.gateEarlyBefore ?? "14:00",
    },
    // Said plainly, because it is the thing an admin gets wrong: this changes
    // cards printed from now on and nothing already laminated.
    reprintRequired: validUntil !== undefined,
  });
}));

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 15 — ERROR HANDLING
// ═════════════════════════════════════════════════════════════════════════════

router.use((req, res) => {
  res.status(404).json({
    success:   false,
    message:   `Admin route not found: ${req.method} ${req.originalUrl}`,
    timestamp: new Date().toISOString(),
  });
});

router.use((err, req, res, next) => {
  console.error("❌ Admin routes error:", err.message);
  console.error(err.stack);
  const status  = err.status || err.statusCode || 500;
  const message = err.message || "Internal server error";
  return res.status(status).json({
    success: false,
    message,
    // A refusal's own code, so a client can act on it (410 RECORD_DELETED
    // from db/plugins/syncTombstones.js). Only for 4xx: never a driver's code.
    ...(status >= 400 && status < 500 && typeof err.code === "string" ? { code: err.code } : {}),
    ...(process.env.NODE_ENV === "development" && {
      error: err.message,
      stack: err.stack,
    }),
  });
});

module.exports = router;