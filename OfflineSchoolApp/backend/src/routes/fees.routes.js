// backend/src/routes/fees.routes.js
"use strict";

const express        = require("express");
const router         = express.Router();
const { v4: uuidv4 } = require("uuid");
// Shared with the desktop application, which issues the offline ones. See
// OfflineSchoolApp/shared/receipts.js for why a client may name its own.
const { parseDeviceReceipt, rejectedDeviceReceipt } = require("../../../shared/receipts");

const { requirePermission } = require("../../middleware/permissions");

const FeeStructure = require("../db/models/FeeStructure");
const PaymentPlan  = require("../db/models/PaymentPlan");
const FeeCharge    = require("../db/models/FeeCharge");
const FeePayment   = require("../db/models/FeePayment");
const Student      = require("../db/models/Student");
const School       = require("../db/models/School");
const Class        = require("../db/models/Class");

const {
  nextReceiptNo,
  balanceFor,
  applyStructure,
  voidReplacedCharges,
} = require("../services/fees.service");
const { arrearsFor } = require("../services/arrears.service");
const { displayName } = require("../utils/studentName");
const approvals = require("../services/approvals.service");
const reminders = require("../services/feeReminders.service");
const agreements = require("../services/agreements.service");
const { isPlanApplicable } = require("../../../shared/arrears");
const { getStore } = require("../storage/fileStore");
const { buildReceiptHtml } = require("../print/receipt");
const { labelsFor, formatPrintDate } = require("../print/labels");
const {
  readIfMatch,
  filterForVersion,
  versionedUpdate,
  versionedOptions,
  sendVersionConflict,
  sendInvalidIfMatch,
} = require("../utils/optimisticWrite");

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

/**
 * A super admin may act on another school; everyone else is pinned to theirs.
 * Every query below goes through this — the markAllRead bug in this codebase
 * ran find({ schoolId: undefined }), which drops the filter and matches every
 * school on the server. In a fee ledger that is a cross-tenant money leak.
 */
const resolveSchoolId = (req, provided) => {
  if (req.user?.role === "super_admin" && provided) return String(provided).trim();
  return req.user?.schoolId;
};

const bad = (res, message, code) =>
  res.status(400).json({ success: false, code: code ?? "BAD_REQUEST", message });

const duplicateKeyFor = (err, field) =>
  err?.code === 11000 && (
    Object.prototype.hasOwnProperty.call(err.keyPattern ?? {}, field) ||
    Object.prototype.hasOwnProperty.call(err.keyValue ?? {}, field)
  );

/**
 * ── These live in shared/feeStructures.js now ─────────────────────────────
 *
 * Because the desktop application has to validate a fee structure identically,
 * and not for tidiness: a write queued while offline is replayed later, and a
 * REFUSED write stops the whole outbox and waits for a person. A structure that
 * passed on the desktop and failed here would hold up every payment queued
 * behind it. One definition, so the two answers cannot drift apart.
 */
const {
  asWholeAmount,
  asDueDate,
  cleanPenalty,
  cleanItems,
  normaliseClassIds,
  clashesWith,
} = require("../../../shared/feeStructures");

// The ledger. Teachers never touch it; the bursar owns it.
//
// This guard was once the admin guard under a variable named "bursar" — the
// role did not exist, so the only way to run a fee desk was to hand somebody
// school_admin, and with it every grade and account in the school.
//
// Now split in two, which the single role set could not express: reading the
// ledger and writing to it are different rights. Both default to the same
// accounts as before — fees.view and fees.manage are FINANCE_ROLES in
// config/permissions.js — so nothing changes until a school decides it should.
// What it buys is a front-desk clerk who can look up what a parent owes and
// take no money, which is a real job and previously unexpressable.
const canRead   = requirePermission("fees.view");
const canWrite  = requirePermission("fees.manage");
const canRefund   = requirePermission("fees.refund");
const canWaive    = requirePermission("fees.waive");
const canPlan     = requirePermission("fees.plan");
const canRemind   = requirePermission("fees.remind");
const canPenalize = requirePermission("fees.penalize");

// asDueDate, cleanPenalty, cleanItems, normaliseClassIds and clashesWith all
// come from shared/feeStructures.js — see the note on the require above.

router.use(canRead);

// ─────────────────────────────────────────────────────────────────────────────
// STRUCTURES
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/fees/structures?academicYear=&classId=
router.get("/structures", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const filter = { schoolId, deletedAt: null };
  if (req.query.academicYear) filter.academicYear = req.query.academicYear;
  // Matches a structure that bills this class among others.
  if (req.query.classId)      filter.classIds     = req.query.classId;

  const rows = await FeeStructure.find(filter).sort({ academicYear: -1, term: 1 }).lean();
  return res.json({ success: true, count: rows.length, data: rows });
}));

// POST /api/fees/structures
router.post("/structures", canWrite, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const { academicYear, term = null, items } = req.body;
  if (!academicYear) return bad(res, "academicYear is required");

  // Required, and this is the one new obligation on this endpoint.
  //
  // Everything downstream — which families to remind, who has earned a late
  // fee — is derived from this date, and a structure published without one is
  // a bill nobody can ever be chased for. Asked for at setup, when the person
  // entering the price list knows the answer, rather than inferred later from
  // a term calendar the school may not keep.
  //
  // Old structures have none and stay valid; only new ones must say.
  const dueDate = asDueDate(req.body.dueDate);
  if (dueDate === undefined) {
    return bad(res, "dueDate must be a calendar date like 2026-09-15", "INVALID_DATE");
  }
  if (dueDate === null) {
    return bad(
      res,
      "A due date is required: it is what fee reminders and late fees are " +
      "calculated from.",
      "DUE_DATE_REQUIRED"
    );
  }

  const penalty = cleanPenalty(req.body.penalty);
  if (penalty.error) return bad(res, penalty.error, "INVALID_PENALTY");

  // A structure may bill several classes; an empty list means every class in the
  // school. Both spellings and the item validation come from shared/, so the
  // desktop cannot queue a structure this endpoint would refuse.
  const classIds = normaliseClassIds(req.body);

  const cleaned = cleanItems(items);
  if (cleaned.error) return bad(res, cleaned.error, cleaned.code ?? undefined);
  const clean = cleaned.value;

  try {
    const structure = await FeeStructure.create({
      _id: req.body._id || uuidv4(),
      schoolId, academicYear, classIds, term,
      items:     clean,
      dueDate,
      penalty:   penalty.value,
      createdBy: req.user?._id ? String(req.user._id) : null,
    });
    return res.status(201).json({ success: true, data: structure });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({
        success: false,
        code:    "STRUCTURE_EXISTS",
        message: "One of those classes is already billed by an active structure for that year and term. Deactivate it before publishing a replacement.",
      });
    }
    throw err;
  }
}));

// PATCH /api/fees/structures/:id/deactivate
router.patch("/structures/:id/deactivate", canWrite, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);
  const updated = await FeeStructure.findOneAndUpdate(
    filterForVersion({ _id: req.params.id, schoolId }, precondition),
    versionedUpdate({ isActive: false }, precondition),
    versionedOptions({ returnDocument: 'after' }, precondition)
  );
  if (!updated) {
    if (precondition.provided) {
      return sendVersionConflict(res, await FeeStructure.findOne({
        _id: req.params.id, schoolId,
      }).lean());
    }
    return res.status(404).json({ success: false, message: "Structure not found" });
  }
  return res.json({ success: true, data: updated });
}));

// PATCH /api/fees/structures/:id/activate
//
// Reactivate a previously deactivated structure. Before flipping the flag,
// check that no other active structure already covers the same classes for the
// same year and term — the partial unique index would reject the write, but a
// clear error message is kinder than a MongoDB duplicate key error.
router.patch("/structures/:id/activate", canWrite, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);

  const structure = await FeeStructure.findOne({
    _id: req.params.id, schoolId, deletedAt: null,
  });
  if (!structure) {
    if (precondition.provided) return sendVersionConflict(res, null);
    return res.status(404).json({ success: false, message: "Structure not found" });
  }
  if (precondition.provided &&
      new Date(structure.updatedAt).getTime() !== precondition.updatedAt.getTime()) {
    return sendVersionConflict(res, structure.toObject());
  }
  if (structure.isActive) {
    return res.json({ success: true, data: structure });
  }

  // Check for conflicts: another active structure covering the same classes.
  const conflictFilter = {
    schoolId,
    academicYear: structure.academicYear,
    term:         structure.term ?? null,
    isActive:     true,
    deletedAt:    null,
    _id:          { $ne: structure._id },
  };

  // An empty classIds means school-wide — any other active structure conflicts.
  // A non-empty classIds conflicts if any class overlaps.
  if (!structure.classIds?.length) {
    // This structure is school-wide. Any other active structure for the same
    // year/term would conflict.
    conflictFilter.classIds = { $exists: true };
  } else {
    conflictFilter.$or = [
      { classIds: { $size: 0 } },
      { classIds: { $in: structure.classIds } },
    ];
  }

  const conflict = await FeeStructure.findOne(conflictFilter).lean();
  if (conflict) {
    const conflictingClasses = !conflict.classIds?.length
      ? "all classes (school-wide)"
      : (conflict.classIds || []).join(", ");
    return res.status(409).json({
      success: false,
      code:    "STRUCTURE_CONFLICT",
      message: `Cannot reactivate: an active structure already covers ${conflictingClasses} for ${conflict.academicYear}${conflict.term ? ` (${conflict.term})` : ""}. Deactivate it first.`,
    });
  }

  const updated = await FeeStructure.findOneAndUpdate(
    filterForVersion({ _id: req.params.id, schoolId }, precondition),
    versionedUpdate({ isActive: true }, precondition),
    versionedOptions({ returnDocument: 'after' }, precondition)
  );
  if (!updated && precondition.provided) {
    return sendVersionConflict(res, await FeeStructure.findOne({
      _id: req.params.id, schoolId, deletedAt: null,
    }).lean());
  }
  return res.json({ success: true, data: updated });
}));

// ─────────────────────────────────────────────────────────────────────────────
// APPLYING A STRUCTURE — raises the charges
// ─────────────────────────────────────────────────────────────────────────────

// POST /api/fees/structures/:id/apply   { classId? }
router.post("/structures/:id/apply", canWrite, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const structure = await FeeStructure.findOne({
    _id: req.params.id, schoolId, deletedAt: null,
  }).lean();
  if (!structure) {
    return res.status(404).json({ success: false, message: "Structure not found" });
  }

  // Bill every class the structure covers, unless the caller narrows it to one.
  // An empty classIds means the structure applies school-wide.
  const only     = req.body.classId ? [String(req.body.classId)] : null;
  const classIds = only ?? (structure.classIds ?? []);

  const filter = { schoolId, deletedAt: null, status: "approved" };
  if (classIds.length) filter.classId = { $in: classIds };

  const students = await Student.find(filter).select("_id classId").lean();
  if (!students.length) {
    return bad(res, "No approved students match those classes", "NO_STUDENTS");
  }

  const raisedBy = req.user?._id ? String(req.user._id) : null;
  const result = await applyStructure({ structure, students, raisedBy });

  // A replacement: what the deactivated structure it replaces charged these
  // students for the same year and term is voided, so the class does not owe
  // both price lists. Payments stay and count against the new charges.
  const voided = await voidReplacedCharges({ structure, students, by: raisedBy });

  return res.status(201).json({
    success:  true,
    students: students.length,
    ...result,
    voided,
    message: (result.skipped
      ? `${result.raised} charge(s) raised; ${result.skipped} already existed and were left alone.`
      : `${result.raised} charge(s) raised.`) +
      (voided ? ` ${voided} charge(s) from the structure it replaces were voided.` : ""),
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// A STUDENT'S ACCOUNT
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/fees/students/:studentId?academicYear=
router.get("/students/:studentId", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const { studentId }    = req.params;
  const { academicYear } = req.query;

  const scope = { schoolId, studentId, deletedAt: null };
  if (academicYear) scope.academicYear = academicYear;

  const [charges, payments, totals, plan, pupil] = await Promise.all([
    FeeCharge.find(scope).sort({ createdAt: 1 }).lean(),
    FeePayment.find(scope).sort({ receivedAt: 1 }).lean(),
    balanceFor({ schoolId, studentId, academicYear }),
    // The active plan, if there is one. Returned with the ledger rather than
    // from a second call because the two are read together every time: what a
    // family owes is meaningless on this screen without knowing what they
    // agreed to pay and when.
    PaymentPlan.findOne({
      schoolId, studentId, status: "active", deletedAt: null,
      ...(academicYear ? { academicYear } : {}),
    }).lean(),
    // C1: whose account this is, for the page header.
    Student.findOne({ _id: studentId, schoolId })
      .select("firstName lastName studentName name enrollmentNo admissionNo classId className").lean(),
  ]);
  const cls = pupil?.classId ? await Class.findOne({ _id: pupil.classId }).select("name").lean() : null;
  const student = pupil ? {
    _id:         String(pupil._id),
    name:        displayName(pupil) || null,
    admissionNo: pupil.admissionNo || pupil.enrollmentNo || null,
    className:   cls?.name || pupil.className || null,
  } : null;

  // Where they stand against it, computed here so the browser never has to do
  // the cumulative arithmetic — and so the ledger screen and the arrears list
  // cannot disagree about whether a family is behind.
  //
  // Only an agreement that GOVERNS today (approved, in its dates) has a
  // status: a pending one is shown with its approval state and measured
  // against nothing — the structure's dates still apply (planApplies false).
  const planApplies = isPlanApplicable(plan, new Date());
  const planStatus = plan && planApplies
    ? reminders.planStatus(plan, totals.paid, new Date())
    : null;

  return res.json({
    success: true,
    data: { student, charges, payments, totals, plan, planStatus, planApplies },
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// PAYMENTS
// ─────────────────────────────────────────────────────────────────────────────

/** FeePayment.source values a client may claim. "import" is the server's own. */
const PAYMENT_SOURCES = ["web", "mobile", "desktop"];
const DEVICE_SOURCES  = ["mobile", "desktop"];

// POST /api/fees/payments
//
// The phone generates _id before it ever reaches the network, so a retry
// upserts the same row instead of taking the money twice.
router.post("/payments", canWrite, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const {
    _id, studentId, academicYear, term = null,
    method = "cash", reference = null, note = null,
    receivedAt,
  } = req.body;

  // Where the row was made. The phone and the desktop say so; the browser sends
  // nothing and is "web", as it always was. Anything unrecognised is "web" too,
  // rather than a validation error on money that has already changed hands.
  const source = PAYMENT_SOURCES.includes(req.body.source) ? req.body.source : "web";

  if (!studentId)    return bad(res, "studentId is required");
  if (!academicYear) return bad(res, "academicYear is required");

  const amount = asWholeAmount(req.body.amount);
  if (amount === null) {
    return bad(res, "amount must be a whole number of XAF", "INVALID_AMOUNT");
  }
  if (amount <= 0) {
    return bad(res, "A payment must be greater than zero. Use the reversal endpoint to undo one.", "INVALID_AMOUNT");
  }

  // The student must exist and belong to this school. Without this a typo in a
  // studentId creates a payment nobody can find, and money that reconciles
  // against nothing.
  const student = await Student.findOne({ _id: studentId, schoolId, deletedAt: null })
    .select("_id classId").lean();
  if (!student) {
    return res.status(404).json({
      success: false, code: "STUDENT_NOT_FOUND",
      message: "No student with that id in this school",
    });
  }

  const paymentId = _id || uuidv4();

  // A replay of the same offline row: return the row already stored rather
  // than a duplicate-key error, so the outbox can mark it done.
  const existing = await FeePayment.findById(paymentId).lean();
  if (existing) {
    return res.status(200).json({ success: true, replay: true, data: existing });
  }

  /**
   * A receipt number the client already issued, kept.
   *
   * The counter this endpoint normally draws from is precisely what a machine
   * with no connection cannot reach, and a bursar taking money at the counter
   * cannot hand a parent a blank receipt. So the desktop application issues one
   * carrying its own installation code — RCT-2026-2027-CB6F-0041 — and this
   * endpoint honours it rather than replacing it. If it replaced it, the paper
   * the parent walked away with would not match the school's record, and the
   * parent's copy is the one produced in an argument six months later.
   *
   * Accepted only in the exact device format, and only for the academic year
   * this payment is actually for. If another installation already used the
   * same number, the server issues its own and keeps the claim for reconciliation.
   */
  const claimed   = parseDeviceReceipt(req.body.receiptNo, academicYear);
  let receiptNo = claimed
    ? String(req.body.receiptNo).trim()
    : await nextReceiptNo(schoolId, academicYear);

  // A device number this endpoint refused is still the number on the paper the
  // parent may be holding. Kept beside the server's, so the official receipt
  // can say which provisional receipt it replaces. Written only here, at
  // creation — the replay above returns the stored row untouched, and the
  // field is immutable on the model.
  let claimedReceiptNo = claimed ? null : rejectedDeviceReceipt(req.body.receiptNo, academicYear);

  let payment;
  try {
    payment = await FeePayment.create({
      _id:        paymentId,
      schoolId, studentId, academicYear, term,
      classId:    student.classId ?? null,
      amount, method, reference, note,
      receiptNo,
      claimedReceiptNo,
      receivedAt: receivedAt ? new Date(receivedAt) : new Date(),
      receivedBy: req.user?._id ? String(req.user._id) : null,
      source,
    });
  } catch (err) {
    if (!duplicateKeyFor(err, "receiptNo") || !claimed) throw err;
    claimedReceiptNo = String(req.body.receiptNo).trim();
    receiptNo = await nextReceiptNo(schoolId, academicYear);
    payment = await FeePayment.create({
      _id:        paymentId,
      schoolId, studentId, academicYear, term,
      classId:    student.classId ?? null,
      amount, method, reference, note,
      receiptNo,
      claimedReceiptNo,
      receivedAt: receivedAt ? new Date(receivedAt) : new Date(),
      receivedBy: req.user?._id ? String(req.user._id) : null,
      source,
    });
  }

  const totals = await balanceFor({ schoolId, studentId, academicYear });

  return res.status(201).json({ success: true, data: payment, totals });
}));

// POST /api/fees/payments/:id/reverse   { reason }
router.post("/payments/:id/reverse", canWrite, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  const reason   = (req.body.reason || "").trim();
  if (!reason) {
    return bad(res, "A reason is required to reverse a payment", "REASON_REQUIRED");
  }

  const original = await FeePayment.findOne({ _id: req.params.id, schoolId });
  if (!original) {
    return res.status(404).json({ success: false, message: "Payment not found" });
  }

  /**
   * ── A replay, and why this check comes FIRST ─────────────────────────────
   *
   * The desktop writes both rows into its own mirror and queues this request, so
   * the reversal needs an id the client chose — otherwise the reply describes a
   * row this machine has never heard of.
   *
   * The order matters more here than anywhere else so far. A reversal that
   * SUCCEEDED sets original.reversedById, which is exactly the condition the
   * ALREADY_REVERSED check below refuses. So a replay of a request that worked
   * would be answered 409, and a 409 stops the offline queue and waits for a
   * person — on work that had already been done, with every payment behind it
   * held up in the meantime.
   *
   * Looking for the reversal by its own id distinguishes the two cases that are
   * otherwise identical from here: "this payment was reversed by the request I
   * am now replaying" and "this payment was already reversed by somebody else".
   * The first is a success; the second is a genuine conflict.
   */
  const reversalId    = req.body._id || uuidv4();
  const priorReversal = await FeePayment.findById(reversalId).lean();
  if (priorReversal) {
    if (String(priorReversal.schoolId) !== String(schoolId)) {
      return res.status(409).json({
        success: false, code: "REVERSAL_ID_TAKEN",
        message: "That reversal id already belongs to another school",
      });
    }
    if (String(priorReversal.reversesId) !== String(original._id)) {
      return res.status(409).json({
        success: false, code: "REVERSAL_ID_TAKEN",
        message: "That reversal id already belongs to another payment",
      });
    }
    if (original.reversedById && String(original.reversedById) !== String(priorReversal._id)) {
      return res.status(409).json({
        success: false, code: "ALREADY_REVERSED",
        message: "That payment has already been reversed",
      });
    }
    if (!original.reversedById) {
      original.reversedById = String(priorReversal._id);
      original.reversalReason = priorReversal.reversalReason ?? null;
      await original.save();
    }
    const already = await balanceFor({
      schoolId,
      studentId:    priorReversal.studentId,
      academicYear: priorReversal.academicYear,
    });
    return res.status(200).json({
      success: true, replay: true, data: priorReversal, totals: already,
    });
  }

  if (original.reversedById) {
    return res.status(409).json({
      success: false, code: "ALREADY_REVERSED",
      message: "That payment has already been reversed",
    });
  }
  if (original.reversesId) {
    return res.status(409).json({
      success: false, code: "IS_REVERSAL",
      message: "That row is itself a reversal and cannot be reversed",
    });
  }
  const existingReversal = await FeePayment.findOne({
    schoolId, reversesId: String(original._id),
  }).lean();
  if (existingReversal) {
    return res.status(409).json({
      success: false, code: "ALREADY_REVERSED",
      message: "That payment has already been reversed",
    });
  }

  /**
   * The number on the credit note, which may already be printed. A device
   * number is kept unless it is already taken; in that case its claim is stored
   * beside a new server-issued number.
   */
  const claimedReceipt = parseDeviceReceipt(req.body.receiptNo, original.academicYear);

  // The correction is a new row with the opposite sign — the original stays
  // exactly as it was written.
  const reversalFields = {
    _id:          reversalId,
    schoolId,
    studentId:    original.studentId,
    academicYear: original.academicYear,
    term:         original.term,
    classId:      original.classId,
    amount:       -original.amount,
    method:       original.method,
    reference:    original.reference,
    receiptNo:    claimedReceipt
      ? String(req.body.receiptNo).trim()
      : await nextReceiptNo(schoolId, original.academicYear),
    // As a payment: the refused device number, for the credit note to name.
    claimedReceiptNo: claimedReceipt
      ? null
      : rejectedDeviceReceipt(req.body.receiptNo, original.academicYear),
    receivedAt:   new Date(),
    receivedBy:   req.user?._id ? String(req.user._id) : null,
    reversesId:   String(original._id),
    reversalReason: reason,
    // A device that took the reversal offline says so; the browser does not.
    source:       DEVICE_SOURCES.includes(req.body.source) ? req.body.source : "web",
  };
  let reversal;
  try {
    reversal = await FeePayment.create(reversalFields);
  } catch (err) {
    if (duplicateKeyFor(err, "reversesId")) {
      return res.status(409).json({
        success: false, code: "ALREADY_REVERSED",
        message: "That payment has already been reversed",
      });
    }
    if (!duplicateKeyFor(err, "receiptNo") || !claimedReceipt) throw err;
    const claimedReceiptNo = String(req.body.receiptNo).trim();
    const receiptNo = await nextReceiptNo(schoolId, original.academicYear);
    reversal = await FeePayment.create({
      ...reversalFields,
      receiptNo,
      claimedReceiptNo,
    });
  }

  original.reversedById   = String(reversal._id);
  original.reversalReason = reason;
  await original.save();

  const totals = await balanceFor({
    schoolId,
    studentId:    original.studentId,
    academicYear: original.academicYear,
  });

  return res.status(201).json({ success: true, data: reversal, totals });
}));

// ═════════════════════════════════════════════════════════════════════════════
// INSTALMENT PLANS
//
// An arrangement with ONE family: they cannot pay the term in one go, so the
// school agrees a schedule of dated amounts instead.
//
// Not a school-wide payment schedule — a school billing in three tranches
// already has that in three fee structures, one per term, each with its own due
// date. Two mechanisms for the same thing would give one deadline two homes.
//
// A plan changes WHEN, never HOW MUCH. Nothing here writes to the ledger, and
// balanceFor() does not know this collection exists. A school that wants to
// reduce a bill uses a waiver, which is a different act with an approval behind
// it. What a plan changes is the date reminders and late fees measure against.
// ═════════════════════════════════════════════════════════════════════════════

// GET /api/fees/plans?academicYear=&studentId=&status=
router.get("/plans", canPlan, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const filter = { schoolId, deletedAt: null };
  if (req.query.studentId)    filter.studentId    = req.query.studentId;
  if (req.query.academicYear) filter.academicYear = req.query.academicYear;
  filter.status = req.query.status && req.query.status !== "all"
    ? req.query.status
    : { $in: ["active", "completed", "cancelled"] };

  const rows = await PaymentPlan.find(filter)
    .sort({ createdAt: -1 })
    .limit(500)
    .lean();

  return res.json({ success: true, count: rows.length, data: rows });
}));

// POST /api/fees/plans — propose an individual fee agreement.
//
// Created PENDING and sent to the approvals queue: it does not govern the
// pupil until an administrator other than the proposer approves it
// (services/agreements.service.js). Replay-safe on _id, as before.
router.post("/plans", canPlan, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  try {
    const { plan, replay } = await agreements.propose({
      schoolId,
      studentId:     req.body.studentId,
      academicYear:  req.body.academicYear,
      term:          req.body.term ?? null,
      instalments:   req.body.instalments,
      reason:        req.body.reason,
      notes:         req.body.notes,
      attachments:   req.body.attachments,
      effectiveFrom: req.body.effectiveFrom,
      expiresAt:     req.body.expiresAt,
      planId:        req.body._id ? String(req.body._id).trim() : null,
      userId:        req.user?._id ? String(req.user._id) : null,
    });
    return res.status(replay ? 200 : 201).json({ success: true, ...(replay ? { replay: true } : {}), data: plan });
  } catch (err) {
    if (!err.status) throw err;
    return res.status(err.status).json({ success: false, code: err.code, message: err.message });
  }
}));

// PATCH /api/fees/plans/:id — propose a change to an agreement.
//
// A pending agreement's proposal is replaced; an approved one keeps governing
// while the change waits for approval. Either way the history records who
// changed what, with the instalments before and after.
router.patch("/plans/:id", canPlan, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  try {
    const plan = await agreements.proposeChange({
      schoolId,
      planId:        req.params.id,
      instalments:   req.body.instalments,
      effectiveFrom: req.body.effectiveFrom,
      expiresAt:     req.body.expiresAt,
      notes:         req.body.notes,
      attachments:   req.body.attachments,
      reason:        req.body.reason,
      userId:        req.user?._id ? String(req.user._id) : null,
    });
    return res.json({ success: true, data: plan });
  } catch (err) {
    if (!err.status) throw err;
    return res.status(err.status).json({ success: false, code: err.code, message: err.message });
  }
}));

// POST /api/fees/plans/:id/cancel
router.post("/plans/:id/cancel", canPlan, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const reason = req.body.reason ? String(req.body.reason).trim() : null;
  if (!reason) {
    return bad(res, "A reason is required to cancel a plan", "REASON_REQUIRED");
  }

  const plan = await PaymentPlan.findOne({
    _id: req.params.id, schoolId, deletedAt: null,
  });
  if (!plan) {
    return res.status(404).json({
      success: false, code: "NOT_FOUND", message: "Plan not found",
    });
  }
  if (plan.status !== "active") {
    return bad(res, `This plan is already ${plan.status}`, "NOT_ACTIVE");
  }

  // Cancelled, never deleted. "We gave them a plan and they broke it" is
  // something a school needs to be able to see next year — and from the moment
  // it is cancelled the family is measured against the original due date again.
  plan.status          = "cancelled";
  plan.cancelledBy     = req.user?._id ? String(req.user._id) : null;
  plan.cancelledAt     = new Date();
  plan.cancelledReason = reason;
  plan.history.push({ by: plan.cancelledBy, action: "cancelled", note: reason });
  await plan.save();
  // Nothing left in the approvals queue for an agreement that no longer exists.
  await agreements.closeOpenRequests(plan, { by: plan.cancelledBy });

  return res.json({ success: true, data: plan });
}));

// ═════════════════════════════════════════════════════════════════════════════
// REMINDERS
//
// Built entirely on the due date entered when the structure was set up. A
// charge with no due date is invisible here, which is the right reading of a
// bill with no deadline and is what every charge raised before this feature
// existed looks like — no school gets a surprise batch of reminders for last
// year on the day it upgrades.
//
// Preview and send are separate calls on purpose. These are messages to
// families about money, and the bursar should see the list, including who has
// no phone number on file, before any of them go out.
// ═════════════════════════════════════════════════════════════════════════════

// GET /api/fees/reminders?academicYear=&classId=&mode=overdue|dueSoon|all
router.get("/reminders", canRemind, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const mode = ["overdue", "dueSoon", "all"].includes(req.query.mode)
    ? req.query.mode
    : "overdue";

  const rows = await reminders.candidates({
    schoolId,
    academicYear: req.query.academicYear || null,
    classId:      req.query.classId || null,
    mode,
  });

  // Who was reminded lately, so the preview can grey them out rather than the
  // bursar pressing send and being told afterwards that nothing happened.
  const recent = await reminders.recentlyReminded(
    schoolId, rows.map((r) => r.studentId)
  );

  return res.json({
    success: true,
    count:   rows.length,
    mode,
    cooldownDays: reminders.REMINDER_COOLDOWN_DAYS,
    data: rows.map((r) => ({ ...r, recentlyReminded: recent.has(r.studentId) })),
  });
}));

// POST /api/fees/reminders   { academicYear?, classId?, mode?, studentIds?, force? }
router.post("/reminders", canRemind, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const mode = ["overdue", "dueSoon", "all"].includes(req.body.mode)
    ? req.body.mode
    : "overdue";

  try {
    const result = await reminders.sendReminders({
      schoolId,
      academicYear: req.body.academicYear || null,
      classId:      req.body.classId || null,
      studentIds:   Array.isArray(req.body.studentIds) ? req.body.studentIds : null,
      mode,
      force:        req.body.force === true,
      requestedBy:  req.user?._id ? String(req.user._id) : null,
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(err.status ?? 500).json({
      success: false, code: err.code ?? "ERROR", message: err.message,
    });
  }
}));

// ═════════════════════════════════════════════════════════════════════════════
// LATE FEES
//
// The penalty rule lives on the structure next to the due date, so two classes
// on different price lists can have different late fees and different grace
// periods.
//
// Never automatic. A late fee is money added to a family's bill, and it is
// raised by the bursar from a preview. Applying twice is harmless: the unique
// index on FeeCharge means a second run can only collide with the row the first
// one wrote.
// ═════════════════════════════════════════════════════════════════════════════

// GET /api/fees/penalties?academicYear=&structureId=
router.get("/penalties", canPenalize, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const rows = await reminders.penaltyPreview({
    schoolId,
    academicYear: req.query.academicYear || null,
    structureId:  req.query.structureId || null,
  });

  return res.json({
    success: true,
    count:   rows.length,
    total:   rows.reduce((s, r) => s + r.amount, 0),
    data:    rows,
  });
}));

// POST /api/fees/penalties   { academicYear?, structureId?, studentIds? }
router.post("/penalties", canPenalize, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  try {
    const result = await reminders.applyPenalties({
      schoolId,
      academicYear: req.body.academicYear || null,
      structureId:  req.body.structureId || null,
      studentIds:   Array.isArray(req.body.studentIds) ? req.body.studentIds : null,
      raisedBy:     req.user?._id ? String(req.user._id) : null,
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(err.status ?? 500).json({
      success: false, code: err.code ?? "ERROR", message: err.message,
    });
  }
}));

// ═════════════════════════════════════════════════════════════════════════════
// REFUNDS
//
// Money going back to a family, and NOT the same thing as a reversal.
//
//   A reversal says the payment should never have been recorded — a mistyped
//   amount, the wrong student — and appends a row pointing at the original with
//   reversesId. Both rows stay, and they cancel.
//
//   A refund says the payment was real and the money is being returned. It
//   stands alone as a negative payment, and the student's balance rises by what
//   went back, which is exactly right: they no longer have that credit.
//
// Above the school's refund threshold, nothing is written until somebody else
// agrees. The intent is held on the approval request and the payment row is
// created when it is approved — see approvals.service.js, which explains why
// the refund defers creation where the expense does not.
// ═════════════════════════════════════════════════════════════════════════════

// POST /api/fees/refunds
router.post("/refunds", canRefund, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const { studentId, academicYear, term = null, method = "cash", reference = null } = req.body;

  if (!studentId)    return bad(res, "studentId is required");
  if (!academicYear) return bad(res, "academicYear is required");

  const amount = asWholeAmount(req.body.amount);
  if (amount === null || amount <= 0) {
    return bad(res, "amount must be a whole number of XAF greater than zero", "INVALID_AMOUNT");
  }

  const reason = req.body.reason ? String(req.body.reason).trim() : null;
  if (!reason) {
    // Required, unlike on a payment. Money leaving the school towards a family
    // is the transaction most likely to be asked about a year later, and "why"
    // is not reconstructable from the ledger afterwards.
    return bad(res, "A reason is required for a refund", "REASON_REQUIRED");
  }

  const student = await Student.findOne({ _id: studentId, schoolId, deletedAt: null })
    .select("_id studentName name firstName lastName classId enrollmentNo")
    .lean();
  if (!student) {
    return res.status(404).json({
      success: false, code: "STUDENT_NOT_FOUND",
      message: "No student with that id in this school",
    });
  }

  // Refunding more than the family has actually paid would put the account into
  // a credit that never existed. Checked against the ledger as it stands now.
  const totals = await balanceFor({ schoolId, studentId, academicYear });
  if (amount > totals.paid) {
    return bad(
      res,
      `Cannot refund ${amount} — only ${totals.paid} has been paid this year`,
      "REFUND_EXCEEDS_PAID"
    );
  }

  const { required, threshold } = await approvals.requiresApproval({
    schoolId, kind: "refund", amount,
  });

  if (required) {
    try {
      const approval = await approvals.raise({
        schoolId,
        kind:    "refund",
        amount,
        threshold,
        reason,
        summary: `Refund to ${displayName(student) ?? "student"} — ${academicYear}`,
        payload: { studentId, academicYear, term, amount, method, reference, note: reason },
        requestedBy: req.user?._id ? String(req.user._id) : null,
      });
      return res.status(202).json({
        success: true,
        pendingApproval: true,
        data: approval,
        message: "The refund needs approval before the money can go back.",
      });
    } catch (err) {
      return res.status(err.status ?? 500).json({
        success: false, code: err.code ?? "ERROR", message: err.message,
      });
    }
  }

  // Under the threshold, or no threshold set: written immediately, exactly as a
  // payment is.
  const payment = await FeePayment.create({
    schoolId,
    studentId,
    academicYear,
    term,
    classId:    student.classId ?? null,
    amount:     -amount,
    method,
    reference,
    receiptNo:  await nextReceiptNo(schoolId, academicYear),
    receivedAt: new Date(),
    receivedBy: req.user?._id ? String(req.user._id) : null,
    note:       reason,
    source:     "web",
  });

  return res.status(201).json({
    success: true,
    data:    payment,
    totals:  await balanceFor({ schoolId, studentId, academicYear }),
  });
}));

// ═════════════════════════════════════════════════════════════════════════════
// WAIVERS
//
// Reducing or writing off a charge — a scholarship, a hardship case, a sibling
// discount. The FeeCharge has carried waivedAmount and waiverReason since it
// was written, and until now NO ROUTE COULD SET THEM: every screen read the
// field and nothing wrote it, so the reduction had to be done by editing the
// database. This is that missing endpoint, gated from the start.
//
// Discounts and scholarships are not separate concepts here on purpose. Both
// are "this family owes less than the structure says, for a stated reason",
// which is precisely a waiver with the reason filled in. A parallel model would
// duplicate the arithmetic in balancesFor and give the same number two names.
// ═════════════════════════════════════════════════════════════════════════════

// POST /api/fees/charges/:chargeId/waive
router.post("/charges/:chargeId/waive", canWaive, asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const waived = asWholeAmount(req.body.waivedAmount);
  if (waived === null || waived <= 0) {
    return bad(res, "waivedAmount must be a whole number of XAF greater than zero", "INVALID_AMOUNT");
  }

  const reason = req.body.reason ? String(req.body.reason).trim() : null;
  if (!reason) return bad(res, "A reason is required for a waiver", "REASON_REQUIRED");

  const charge = await FeeCharge.findOne({
    _id: req.params.chargeId, schoolId, deletedAt: null,
  });
  if (!charge) {
    return res.status(404).json({
      success: false, code: "CHARGE_NOT_FOUND",
      message: "No fee charge with that id in this school",
    });
  }
  if (charge.voidedAt) {
    return bad(res, "That charge has been voided", "CHARGE_VOID");
  }
  if (waived > charge.amount) {
    return bad(
      res,
      `A waiver of ${waived} exceeds the charge of ${charge.amount}`,
      "WAIVER_TOO_LARGE"
    );
  }

  const { required, threshold } = await approvals.requiresApproval({
    schoolId, kind: "waiver", amount: waived,
  });

  if (required) {
    try {
      const approval = await approvals.raise({
        schoolId,
        kind:     "waiver",
        targetId: charge._id,
        amount:   waived,
        threshold,
        reason,
        summary:  `Waive ${waived} of ${charge.label} (${charge.academicYear})`,
        payload:  { waivedAmount: waived, waiverReason: reason },
        requestedBy: req.user?._id ? String(req.user._id) : null,
      });
      return res.status(202).json({
        success: true,
        pendingApproval: true,
        data: approval,
        message: "The waiver needs approval before it reduces the bill.",
      });
    } catch (err) {
      return res.status(err.status ?? 500).json({
        success: false, code: err.code ?? "ERROR", message: err.message,
      });
    }
  }

  charge.waivedAmount = waived;
  charge.waiverReason = reason;
  await charge.save();

  return res.json({
    success: true,
    data:    charge,
    totals:  await balanceFor({
      schoolId, studentId: charge.studentId, academicYear: charge.academicYear,
    }),
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// ARREARS
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/fees/outstanding?academicYear=&classId=
router.get("/outstanding", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return bad(res, "schoolId is required");

  const { academicYear, classId } = req.query;

  // The one owed / overdue pair (arrears.service): the school's current
  // students, one year — the one asked for, else the school's current year.
  // Owed is outstandingFor's figure, unchanged; overdue is the part of it
  // past its due date, the same figure the bell and Fee reminders show.
  const result = await arrearsFor({
    schoolId, academicYear: academicYear || null, classId: classId || null,
  });
  const rows = result.rows.map((r) => ({
    studentId: r.studentId, enrollmentNo: r.enrollmentNo, classId: r.classId,
    name: displayName(r.student) || null,
    charged: r.charged, waived: r.waived, paid: r.paid,
    balance: r.owed, overdue: r.overdue, isOverdue: r.isOverdue,
    overdueSince: r.overdueSince, nextDue: r.nextDue, onPlan: r.onPlan,
  }));

  return res.json({
    success: true,
    count:   rows.length,
    totalOutstanding: result.totals.owed,
    overdueTotal:     result.totals.overdue,
    overdueCount:     result.totals.overdueStudents,
    overdueFamilies:  result.totals.overdueFamilies,
    academicYear: result.academicYear,
    data:    rows,
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// RECEIPT — printable HTML for one payment
// ─────────────────────────────────────────────────────────────────────────────

const originOf = (req) => {
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "http";
  const host  = req.headers["x-forwarded-host"]  || req.get("host");
  return host ? `${proto}://${host}` : null;
};

const schoolHeading = async (schoolId) => {
  const school = await School.findOne({ _id: schoolId }).lean();
  return {
    name:    school?.name ?? null,
    logo:    school?.logo ?? null,
    address: school?.address ?? null,
    phone:   school?.phone ?? null,
    email:   school?.email ?? null,
    motto:   school?.motto ?? null,
    academicYear: school?.settings?.academicYear ?? null,
    currentTerm:  school?.settings?.currentTerm ?? null,
  };
};

/**
 * GET /api/fees/receipt/:paymentId
 *
 * Staff-only printable receipt. The bursar prints this from the student's
 * fee account page. Same HTML the guardian portal produces, but with staff
 * authentication (no portal token required).
 */
router.get("/receipt/:paymentId", requirePermission("fees.view"), asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  const payment = await FeePayment.findOne({
    _id: req.params.paymentId, schoolId, deletedAt: null,
  }).lean();

  if (!payment) {
    return res.status(404).json({ success: false, message: "Receipt not found" });
  }

  const student = await Student.findOne({
    _id: payment.studentId, schoolId, deletedAt: null,
  }).lean();

  if (!student) {
    return res.status(404).json({ success: false, message: "Student not found" });
  }

  const [charges, payments, klass] = await Promise.all([
    FeeCharge.find({ schoolId, studentId: payment.studentId, deletedAt: null, voidedAt: null }).lean(),
    FeePayment.find({ schoolId, studentId: payment.studentId, deletedAt: null }).lean(),
    student.classId
      ? Class.findOne({ _id: student.classId, schoolId }).select("name").lean()
      : null,
  ]);

  const charged = charges.reduce((s, c) => s + (c.amount ?? 0), 0);
  const waived  = charges.reduce((s, c) => s + (c.waivedAmount ?? 0), 0);
  const paid    = payments.reduce((s, p) => s + (p.amount ?? 0), 0);

  const lang = req.query.lang || "en";

  const data = {
    school: await schoolHeading(schoolId),
    student: {
      name:         displayName(student) || null,
      enrollmentNo: student.enrollmentNo ?? null,
      className:    klass?.name ?? null,
    },
    payment,
    totals: { charged, waived, paid, balance: charged - waived - paid },
  };

  // The receipt embeds the school logo; with a bucket it is fetched first.
  await getStore().warmImages([data.school?.logo]);
  const html = buildReceiptHtml({
    data,
    labels:    labelsFor(lang),
    lang,
    printedOn: formatPrintDate(new Date(payment.receivedAt ?? Date.now()), lang),
    origin:    originOf(req),
  });

  res.type("html");
  return res.send(html);
}));

// ─────────────────────────────────────────────────────────────────────────────
// ERROR HANDLER
// ─────────────────────────────────────────────────────────────────────────────

router.use((err, req, res, _next) => {
  console.error("fees.routes error:", err.message);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || "Internal server error",
  });
});

module.exports = router;
