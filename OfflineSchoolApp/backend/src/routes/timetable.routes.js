// backend/src/routes/timetable.routes.js
"use strict";

const express       = require("express");
const router        = express.Router();
const TimetableSlot = require("../db/models/TimetableSlot");
const User          = require("../db/models/User");
const Subject       = require("../db/models/Subject");
const Period        = require("../db/models/Period");
const { teachersFor } = require("../services/classSubjectTeacher.service");
const { timetableSlotProblem } = require("../../../shared/timetableRules");
const {
  readIfMatch,
  filterForVersion,
  versionedUpdate,
  versionedOptions,
  sendVersionConflict,
  sendInvalidIfMatch,
} = require("../utils/optimisticWrite");

/**
 * A lesson in a break, or taught by a teacher the class-subject assignment
 * does not name, is refused (B1, shared/timetableRules.js). 422, with a code
 * the grid can show beside the cell.
 */
const slotRuleRefusal = async ({ schoolId, classId, subjectId, teacherId, periodId }) => {
  const [period, lookup] = await Promise.all([
    Period.findOne({ _id: String(periodId), schoolId: String(schoolId) }).lean(),
    teachersFor({ schoolId, classIds: [classId], subjectIds: [subjectId] }),
  ]);
  const problem = timetableSlotProblem({
    period, teacherId, assignedIds: lookup(classId, subjectId)?.teacherIds ?? [],
  });
  return problem ? { success: false, error: problem.message, code: problem.code } : null;
};

let Class = null;
try {
  Class = require("../db/models/Class");
} catch (err) {
  console.warn(
    "[timetable.routes] Class model not found — className will be null in " +
    "responses. If this is unexpected, check ../db/models/Class exists.",
    err.message
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────────────────────────────────────────

const { authenticate } = require("../../middleware/auth");

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const NOT_DELETED = {
  $or: [
    { deletedAt: { $exists: false }  },
    { deletedAt: { $in: [null, ""] } },
  ],
};

// ─────────────────────────────────────────────────────────────────────────────
// DAY NORMALISATION
//
// MUST match the TimetableSlot Mongoose schema enum exactly:
//   ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]
//
// The previous version mapped to "monday"/"tuesday" etc. which Mongoose
// correctly rejected because those values are not in the enum.
// ─────────────────────────────────────────────────────────────────────────────

const DAY_CANONICAL = {
  // ── full lowercase ─────────────────────────────────────────────────────────
  monday:    "MON",
  tuesday:   "TUE",
  wednesday: "WED",
  thursday:  "THU",
  friday:    "FRI",
  saturday:  "SAT",
  sunday:    "SUN",
  // ── 3-letter lowercase ─────────────────────────────────────────────────────
  mon:       "MON",
  tue:       "TUE",
  wed:       "WED",
  thu:       "THU",
  fri:       "FRI",
  sat:       "SAT",
  sun:       "SUN",
  // ── already-canonical UPPERCASE (idempotent) ───────────────────────────────
  MON:       "MON",
  TUE:       "TUE",
  WED:       "WED",
  THU:       "THU",
  FRI:       "FRI",
  SAT:       "SAT",
  SUN:       "SUN",
  // ── Title-case full names ──────────────────────────────────────────────────
  Monday:    "MON",
  Tuesday:   "TUE",
  Wednesday: "WED",
  Thursday:  "THU",
  Friday:    "FRI",
  Saturday:  "SAT",
  Sunday:    "SUN",
};

/** Values the Mongoose enum accepts — single source of truth. */
const VALID_DAYS = new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]);

/**
 * Converts any supported day string to its canonical uppercase 3-letter code.
 *
 * @param {string} raw
 * @param {{ strict?: boolean }} [opts]
 * @returns {string} e.g. "MON", "TUE" …
 * @throws {Error} name="ValidationError" when strict=true and value is unknown.
 */
const canonicalDay = (raw, { strict = false } = {}) => {
  if (!raw) {
    if (strict) {
      const err      = new Error(`dayOfWeek is required`);
      err.name       = "ValidationError";
      err.statusCode = 400;
      throw err;
    }
    return null;
  }

  const str      = raw.toString().trim();
  const canonical =
    DAY_CANONICAL[str] ||              // exact hit (covers UPPERCASE + Title-case)
    DAY_CANONICAL[str.toLowerCase()];  // case-insensitive fallback

  if (!canonical || !VALID_DAYS.has(canonical)) {
    if (strict) {
      const err      = new Error(`${raw} is not a valid day`);
      err.name       = "ValidationError";
      err.statusCode = 400;
      throw err;
    }
    return null;
  }

  return canonical;
};

// ─────────────────────────────────────────────────────────────────────────────
// SLOT NORMALISATION
// ─────────────────────────────────────────────────────────────────────────────

const normalizeSlot = (s) => ({
  _id:       s._id       ? String(s._id) : undefined,
  schoolId:  s.schoolId  || null,
  classId:   s.classId   || null,
  subjectId: s.subjectId || null,
  teacherId: s.teacherId || null,
  periodId:  s.periodId  || null,
  dayOfWeek: s.dayOfWeek ? canonicalDay(s.dayOfWeek) : null,
  room:      s.room      || null,
  version:   s.version   || 1,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});

// ─────────────────────────────────────────────────────────────────────────────
// ROLE GUARDS
// ─────────────────────────────────────────────────────────────────────────────

// timetable.view defaults to TEACHING_ROLES, not STAFF_ROLES: a timetable is an
// academic artefact and the bursar has no stake in it. Nothing here is financial.
const { isAdmin } = require("../config/roles");
const { requirePermission } = require("../../middleware/permissions");

// The school a request may touch is the caller’s, never the caller’s choice.
// These two reads took schoolId from the query string and filtered on it as
// given, so a staff member of one school could read another’s timetable.
const { resolveSchoolId } = require("../utils/tenant");

const staffOnly = requirePermission("timetable.view");
const adminOnly = requirePermission("timetable.manage");

/**
 * Deliberately still a ROLE check and not a permission one.
 *
 * This does not decide whether the caller may see the timetable — staffOnly has
 * already said yes. It decides WHOSE timetable they are asking for: an admin
 * gets the query they typed, and anybody else is narrowed to their own rows.
 * That is a question about identity, not capability, and no permission grant
 * should ever turn "my timetable" into "everyone's".
 */
const isAdminRole = (user) => isAdmin(user?.role);

// ─────────────────────────────────────────────────────────────────────────────
// CONFLICTS
//
// One detector (shared/timetableConflicts.js) answers the dashboard count, the
// conflicts screen and the check before every save, so a slot this endpoint
// accepts is never one the dashboard then reports.
// ─────────────────────────────────────────────────────────────────────────────

const TT = require("../services/timetableConflicts.service");

const langOf = (req) =>
  String(req.query.lang || req.headers["accept-language"] || "").toLowerCase().startsWith("fr")
    ? "fr" : "en";

/**
 * The 409 a conflicting save gets. `conflict` and `error` keep the one-word
 * kind and sentence the clients already read (the outbox parks on them);
 * `conflicts` carries the full detail and `canForce` tells the screen whether
 * to offer "Save anyway".
 */
const conflictResponse = (req, res, found) => {
  const list  = TT.localise(found, langOf(req));
  const first = list[0];
  return res.status(409).json({
    success:   false,
    error:     first.message,
    conflict:  TT.LEGACY_KIND[first.conflict_type],
    conflicts: list,
    canForce:  isAdminRole(req.user),
  });
};

/**
 * "Save anyway" is an admin's decision, never a default. A forced save that
 * the database's own unique index still refuses (where that index has been
 * built) is reported as the conflict it is rather than a 500.
 */
const wantsForce = (req) => req.body?.force === true && isAdminRole(req.user);

const isDuplicateKey = (err) => err?.code === 11000 || /E11000/.test(String(err?.message));

const duplicateKeyResponse = (res) =>
  res.status(409).json({
    success:  false,
    error:    "This database enforces one lesson per class and per teacher in a period, " +
              "so this conflict cannot be saved even by an administrator.",
    conflict: "index",
  });

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/admin/timetable
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/",
  authenticate,
  staffOnly,
  asyncHandler(async (req, res) => {
    const { classId } = req.query;
    const schoolId    = resolveSchoolId(req);
    let   { teacherId }         = req.query;

    if (!isAdminRole(req.user)) {
      teacherId = String(req.user._id || req.user.id || "").trim();
    }

    const filter = { ...NOT_DELETED };
    if (schoolId)  filter.schoolId  = String(schoolId).trim();
    if (classId)   filter.classId   = String(classId).trim();
    if (teacherId) filter.teacherId = String(teacherId).trim();

    const slots = await TimetableSlot
      .find(filter)
      .sort({ dayOfWeek: 1, periodId: 1 })
      .lean();

    const subjectIds = [...new Set(slots.map((s) => s.subjectId).filter(Boolean))];
    const teacherIds = [...new Set(slots.map((s) => s.teacherId).filter(Boolean))];

    const [subjectDocs, teacherDocs] = await Promise.all([
      subjectIds.length > 0
        ? Subject.find({ _id: { $in: subjectIds } }).select("name code").lean()
        : [],
      teacherIds.length > 0
        ? User.find({ _id: { $in: teacherIds } }).select("name email").lean()
        : [],
    ]);

    const subjectMap = new Map(subjectDocs.map((s) => [String(s._id), s]));
    const teacherMap = new Map(teacherDocs.map((t) => [String(t._id), t]));

    const populated = slots.map((s) => ({
      ...normalizeSlot(s),
      subject: subjectMap.get(String(s.subjectId)) || null,
      teacher: teacherMap.get(String(s.teacherId)) || null,
    }));

    res.json({ success: true, slots: populated, count: populated.length });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/admin/timetable/my-schedule
// Registered BEFORE /:id to prevent "my-schedule" matching as a Mongo ObjectId
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/my-schedule",
  authenticate,
  staffOnly,
  asyncHandler(async (req, res) => {
    const teacherId = String(req.user._id || req.user.id || "").trim();
    const schoolId  = req.user.schoolId || req.query.schoolId || null;

    if (!teacherId) {
      return res.status(400).json({
        success: false,
        error:   "Could not resolve teacher identity from token",
      });
    }

    const filter = { teacherId, ...NOT_DELETED };
    if (schoolId) filter.schoolId = String(schoolId).trim();

    const slots = await TimetableSlot
      .find(filter)
      .sort({ dayOfWeek: 1, periodId: 1 })
      .lean();

    const subjectIds = [...new Set(slots.map((s) => s.subjectId).filter(Boolean))];
    const classIds   = [...new Set(slots.map((s) => s.classId).filter(Boolean))];

    const [subjectDocs, classDocs] = await Promise.all([
      subjectIds.length > 0
        ? Subject.find({ _id: { $in: subjectIds } }).select("name code").lean()
        : [],
      classIds.length > 0 && Class
        ? Class.find({ _id: { $in: classIds } }).select("name section").lean()
        : [],
    ]);

    const subjectMap = new Map(subjectDocs.map((s) => [String(s._id), s]));
    const classMap   = new Map(classDocs.map((c)   => [String(c._id), c]));

    const populated = slots.map((s) => {
      const sub = subjectMap.get(String(s.subjectId));
      const cls = classMap.get(String(s.classId));
      return {
        ...normalizeSlot(s),
        subjectName: sub?.name || null,
        subjectCode: sub?.code || null,
        className:   cls
          ? [cls.name, cls.section].filter(Boolean).join(" ")
          : null,
        subject: sub || null,
        class:   cls || null,
      };
    });

    res.json({ success: true, slots: populated, count: populated.length });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/admin/timetable/conflicts
//
// Every conflict in the caller's school, in full: type, day, period and time,
// each entry involved, and a plain-language message (?lang=fr for French).
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/conflicts",
  authenticate,
  adminOnly,
  asyncHandler(async (req, res) => {
    const conflicts = await TT.listConflicts(resolveSchoolId(req), langOf(req));
    res.json({ success: true, conflicts, count: conflicts.length });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/admin/timetable/conflicts/options/:id
//
// The fixes on offer for one entry: free periods (class AND teacher free),
// free teachers of the subject, and swaps that leave nothing in conflict.
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/conflicts/options/:id",
  authenticate,
  adminOnly,
  asyncHandler(async (req, res) => {
    const ctx = await TT.loadContext(resolveSchoolId(req));
    if (!ctx.slots.some((s) => s._id === String(req.params.id))) {
      return res.status(404).json({ success: false, error: "Timetable slot not found" });
    }
    res.json({ success: true, ...TT.resolutionOptions(ctx, req.params.id) });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/admin/timetable/check
//
// The pre-save check on its own, for the editor to show inline before the
// user presses Save. Body: the slot as it would be saved (with _id when
// editing). Answers 200 either way; `conflicts` is empty when it is clean.
// ─────────────────────────────────────────────────────────────────────────────

router.post(
  "/check",
  authenticate,
  adminOnly,
  asyncHandler(async (req, res) => {
    const ctx = await TT.loadContext(resolveSchoolId(req));
    const candidate = { ...req.body, dayOfWeek: canonicalDay(req.body?.dayOfWeek) };
    const conflicts = TT.localise(TT.checkSlot(ctx, candidate), langOf(req));
    res.json({ success: true, conflicts, canForce: isAdminRole(req.user) });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/admin/timetable
// ─────────────────────────────────────────────────────────────────────────────

router.post(
  "/",
  authenticate,
  adminOnly,
  asyncHandler(async (req, res) => {
    const {
      _id,
      schoolId, classId, subjectId,
      teacherId, dayOfWeek, periodId, room,
    } = req.body;

    const missing = [];
    if (!schoolId)  missing.push("schoolId");
    if (!classId)   missing.push("classId");
    if (!subjectId) missing.push("subjectId");
    if (!teacherId) missing.push("teacherId");
    if (!dayOfWeek) missing.push("dayOfWeek");
    if (!periodId)  missing.push("periodId");

    if (missing.length) {
      return res.status(400).json({
        success: false,
        error:   "Validation Error",
        details: [`Missing required fields: ${missing.join(", ")}`],
      });
    }

    // ── Client-supplied _id for offline-first ────────────────────────────
    //
    // POST /api/exams and POST /api/fees/payments already accept a client id
    // so a queued request from an offline machine can be replayed without
    // creating a duplicate. The desktop writes layer needs the same for
    // timetable slots: without it a create would orphan a row the mirror
    // wrote under an id the server never saw.
    //
    // Idempotent: if the id already exists in this school, return the
    // existing slot — the request already succeeded.
    if (_id) {
      const existing = await TimetableSlot.findOne({
        _id: String(_id).trim(),
        schoolId,
      }).lean();
      if (existing) {
        return res.status(200).json({
          success: true,
          replay:  true,
          slot:    normalizeSlot(existing),
        });
      }
    }

    // ✅ strict=true — rejects anything not in the Mongoose enum
    const day = canonicalDay(dayOfWeek, { strict: true });

    const refusal = await slotRuleRefusal({ schoolId, classId, subjectId, teacherId, periodId });
    if (refusal) return res.status(422).json(refusal);

    // The B1 rule above is a refusal, never overridable; double-booking and
    // the other timetable conflicts below can be forced by an administrator.
    if (!wantsForce(req)) {
      const ctx   = await TT.loadContext(schoolId);
      const found = TT.checkSlot(ctx, { classId, subjectId, teacherId, dayOfWeek: day, periodId, room });
      if (found.length) return conflictResponse(req, res, found);
    }

    const slotData = {
      schoolId, classId, subjectId, teacherId,
      dayOfWeek: day,
      periodId,
      room: room?.trim() || null,
    };
    if (_id) slotData._id = String(_id).trim();

    let created;
    try {
      created = await TimetableSlot.create(slotData);
    } catch (err) {
      if (isDuplicateKey(err)) return duplicateKeyResponse(res);
      throw err;
    }

    res.status(201).json({
      success: true,
      slot:    normalizeSlot(created.toObject()),
    });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// PUT /api/admin/timetable/:id
// ─────────────────────────────────────────────────────────────────────────────

router.put(
  "/:id",
  authenticate,
  adminOnly,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const precondition = readIfMatch(req);
    if (precondition.invalid) return sendInvalidIfMatch(res);

    const slot = await TimetableSlot.findOne({ _id: id, ...NOT_DELETED });
    if (!slot) {
      if (precondition.provided) return sendVersionConflict(res, null);
      return res.status(404).json({
        success: false,
        error:   "Timetable slot not found",
      });
    }

    const {
      subjectId,
      teacherId,
      room,
      dayOfWeek,
      periodId,
      classId,
      version: clientVersion,
    } = req.body;

    // Optimistic concurrency check
    if (clientVersion !== undefined && slot.version !== Number(clientVersion)) {
      return res.status(409).json({
        success:  false,
        code:     "VERSION_CONFLICT",
        error:    "Conflict: slot was modified by another user since you last loaded it",
        conflict: "version",
        current:  normalizeSlot(slot.toObject()),
      });
    }
    if (precondition.provided &&
        new Date(slot.updatedAt).getTime() !== precondition.updatedAt.getTime()) {
      return sendVersionConflict(res, normalizeSlot(slot.toObject()));
    }

    // ✅ strict=true — rejects anything not in the Mongoose enum
    const newDay     = dayOfWeek
      ? canonicalDay(dayOfWeek, { strict: true })
      : slot.dayOfWeek;
    const newPeriod  = periodId  || slot.periodId;
    const newClass   = classId   || slot.classId;
    const newTeacher = teacherId || slot.teacherId;
    const newSubject = subjectId || slot.subjectId;

    const refusal = await slotRuleRefusal({
      schoolId: slot.schoolId, classId: newClass, subjectId: newSubject, teacherId: newTeacher, periodId: newPeriod,
    });
    if (refusal) return res.status(422).json(refusal);

    if (!wantsForce(req)) {
      const ctx   = await TT.loadContext(slot.schoolId);
      const found = TT.checkSlot(ctx, {
        _id:       id,
        classId:   newClass,
        subjectId: subjectId || slot.subjectId,
        teacherId: newTeacher,
        dayOfWeek: newDay,
        periodId:  newPeriod,
        room:      room !== undefined ? room : slot.room,
      });
      if (found.length) return conflictResponse(req, res, found);
    }

    const updates = {
      subjectId: newSubject,
      teacherId: newTeacher,
      dayOfWeek: newDay,
      periodId: newPeriod,
      classId: newClass,
      room: room !== undefined ? room?.trim() || null : slot.room,
      updatedAt: new Date(),
    };

    try {
      const updated = await TimetableSlot.findOneAndUpdate(
        filterForVersion({ _id: id, ...NOT_DELETED }, precondition),
        versionedUpdate({ $set: updates, $inc: { version: 1 } }, precondition),
        versionedOptions({ returnDocument: "after", runValidators: true }, precondition)
      );
      if (!updated) {
        if (precondition.provided) {
          const current = await TimetableSlot.findOne({ _id: id, ...NOT_DELETED }).lean();
          return sendVersionConflict(res, current ? normalizeSlot(current) : null);
        }
        return res.status(404).json({ success: false, error: "Timetable slot not found" });
      }
      return res.json({ success: true, slot: normalizeSlot(updated.toObject()) });
    } catch (err) {
      if (isDuplicateKey(err)) return duplicateKeyResponse(res);
      throw err;
    }
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /api/admin/timetable/:id  (soft delete)
// ─────────────────────────────────────────────────────────────────────────────

router.delete(
  "/:id",
  authenticate,
  adminOnly,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const precondition = readIfMatch(req);
    if (precondition.invalid) return sendInvalidIfMatch(res);

    const slot = await TimetableSlot.findOne({ _id: id, ...NOT_DELETED });
    if (!slot) {
      if (precondition.provided) return sendVersionConflict(res, null);
      return res.status(404).json({
        success: false,
        error:   "Timetable slot not found",
      });
    }

    if (precondition.provided) {
      const updated = await TimetableSlot.findOneAndUpdate(
        filterForVersion({ _id: id, ...NOT_DELETED }, precondition),
        versionedUpdate({ $set: { deletedAt: new Date() }, $inc: { version: 1 } }, precondition),
        versionedOptions({ returnDocument: "after", runValidators: true }, precondition)
      );
      if (!updated) {
        return sendVersionConflict(
          res,
          await TimetableSlot.findOne({ _id: id, ...NOT_DELETED }).lean()
        );
      }
    } else {
      slot.deletedAt = new Date();
      slot.updatedAt = new Date();
      slot.version  += 1;
      await slot.save();
    }

    res.json({ success: true, message: "Slot removed from timetable" });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/admin/timetable/teacher/:teacherId
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  "/teacher/:teacherId",
  authenticate,
  adminOnly,
  asyncHandler(async (req, res) => {
    const { teacherId }         = req.params;
    const { weekDay } = req.query;
    const schoolId    = resolveSchoolId(req);

    const filter = { teacherId, ...NOT_DELETED };
    if (schoolId) filter.schoolId  = String(schoolId).trim();
    if (weekDay)  filter.dayOfWeek = canonicalDay(weekDay, { strict: true });

    const slots = await TimetableSlot
      .find(filter)
      .sort({ dayOfWeek: 1, periodId: 1 })
      .lean();

    res.json({ success: true, slots: slots.map(normalizeSlot) });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// ERROR HANDLER
// ─────────────────────────────────────────────────────────────────────────────

// eslint-disable-next-line no-unused-vars
router.use((err, req, res, _next) => {
  console.error("[timetable.routes]", err.name, "—", err.message);

  if (err.name === "ValidationError") {
    return res.status(err.statusCode || 400).json({
      success: false,
      error:   "Validation Error",
      details: err.errors
        ? Object.values(err.errors).map((e) => e.message)
        : [err.message],
    });
  }

  if (err.name === "CastError") {
    return res.status(400).json({
      success: false,
      error:   "Invalid ID format",
      details: [err.message],
    });
  }

  res.status(500).json({
    success: false,
    error:   "Internal Server Error",
    message: err.message,
  });
});

module.exports = router;