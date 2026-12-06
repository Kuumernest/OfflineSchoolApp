// backend/src/services/payroll.service.js
"use strict";

const { v4: uuidv4 }  = require("uuid");
const Counter         = require("../db/models/Counter");
const SalaryStructure = require("../db/models/SalaryStructure");
const SalaryPayment   = require("../db/models/SalaryPayment");
const PayrollRun      = require("../db/models/PayrollRun");
const mongoose        = require("mongoose");
const TeacherAttendance = require("../db/models/Attendance").TeacherAttendance;
const { dayCodeFor }  = require("../../../shared/timetable");
const ApprovalRequest = require("../db/models/ApprovalRequest");
const PayrollQuery    = require("../db/models/PayrollQuery");
const School          = require("../db/models/School");
const User            = require("../db/models/User");

/** An error the routes turn into a JSON response with this status and code. */
const fail = (message, code, status = 400) => {
  const err = new Error(message);
  err.code   = code;
  err.status = status;
  return err;
};

/**
 * Payroll arithmetic, in one place — the same reason fees.service exists.
 *
 * The rule this module enforces: generating payroll produces DRAFTS. Nothing
 * here writes a payment. Confirming a run is a separate, deliberate act.
 */

// ─────────────────────────────────────────────────────────────────────────────
// PERIODS
// ─────────────────────────────────────────────────────────────────────────────

/** Last instant of the month, which is when a monthly salary is considered due. */
const endOfMonth = (periodMonth) => {
  const [y, m] = periodMonth.split("-").map(Number);
  // Day 0 of the next month is the last day of this one.
  return new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
};

// ─────────────────────────────────────────────────────────────────────────────
// PAYSLIP NUMBERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Gapless payslip number, e.g. "PSL-2026-08-0007".
 *
 * Assigned only on confirmation. A draft has no number because a draft is not
 * a payslip — numbering one that is later discarded leaves a hole an auditor
 * will ask about.
 */
/**
 * Reserve a contiguous block of payslip numbers in one round trip.
 *
 * Bumping the counter once per payslip meant confirming a run of sixty paid
 * sixty round trips before a single row was written, and reversing one paid
 * them again. A single $inc of the whole count yields the same numbers in
 * the same order: the counter still only ever moves forward, and two runs
 * confirming at once cannot be handed overlapping blocks — which is the
 * property that mattered, and the reason this is a counter and not a
 * COUNT(*) + 1.
 */
const reservePayslipNos = async (schoolId, periodMonth, count) => {
  if (!count || count < 1) return [];
  const counter = await Counter.findOneAndUpdate(
    { _id: `payslipNo:${schoolId}:${periodMonth}` },
    { $inc: { seq: count }, $setOnInsert: { schoolId } },
    { upsert: true, returnDocument: 'after' }
  );
  // After the increment seq is the LAST number of the block.
  const first = counter.seq - count + 1;
  return Array.from(
    { length: count },
    (_, i) => `PSL-${periodMonth}-${String(first + i).padStart(4, "0")}`
  );
};

const nextPayslipNo = async (schoolId, periodMonth) =>
  (await reservePayslipNos(schoolId, periodMonth, 1))[0];

// ─────────────────────────────────────────────────────────────────────────────
// PERIODS TAUGHT: TIMETABLE × ATTENDANCE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * "HH:MM" or "HH:MM:SS" → minutes since midnight, or null when unparseable.
 *
 * Attendance times are free strings from the marking screen; a blank or a
 * malformed value is "no time recorded", never midnight.
 */
const timeToMinutes = (value) => {
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
};

/**
 * The timetabled periods one attendance record pays for. Pure.
 *
 *   present   every period on that weekday's timetable
 *   late      only the periods that START at or after the recorded check-in;
 *             with no readable check-in, every period (the register said they
 *             came, and nothing says when)
 *   anything else (absent, on_leave) — none; the caller filters these out
 *
 * @param {{ status: string, checkInTime?: string|null }} record
 * @param {Array<{ periodId: string, startTime: string }>} dayPeriods  the
 *   teacher's distinct timetabled periods on that weekday
 * @returns {number}
 */
const periodsForDay = (record, dayPeriods) => {
  if (record.status !== "present" && record.status !== "late") return 0;
  if (record.status === "late") {
    const arrived = timeToMinutes(record.checkInTime);
    if (arrived !== null) {
      return dayPeriods.filter((p) => {
        const start = timeToMinutes(p.startTime);
        return start !== null && start >= arrived;
      }).length;
    }
  }
  return dayPeriods.length;
};

/**
 * Periods each teacher actually taught in a month: their timetabled periods on
 * every day the staff register marks them present or late.
 *
 * A period counts as one hour of pay (the school's rule: "a period is an
 * hour"), so an hourly teacher's base is rate × periods. Hours between
 * check-in and check-out no longer matter — a teacher with a free afternoon
 * in the staff room is not paid for it, and one who forgot to check out still
 * is for the periods they taught.
 *
 * "Timetabled" is the staff register's rule (utils/teacherSchedule.js): an
 * undeleted slot whose period is active, undeleted and not a break, and whose
 * class is active and undeleted. One period with two slots (never allowed by
 * the timetable's own index, but cheap to be sure of) counts once.
 *
 * Known limits, recorded so nobody discovers them on a payslip:
 *   • the timetable has no history — a month is counted against the
 *     timetable as it stands when the run is generated (or regenerated);
 *   • substitutions are not recorded anywhere, so a cover lesson pays the
 *     timetabled teacher's line only if they were present; extra periods
 *     are added by editing the draft line.
 *
 * @returns {Promise<Map<string, { periods: number, days: number }>>} keyed by
 *   teacherId; `days` counts the days that contributed at least one period.
 */
const periodsTaughtInMonth = async (schoolId, teacherIds, periodMonth) => {
  const result = new Map();
  if (!teacherIds.length) return result;
  const ids = teacherIds.map(String);

  const TimetableSlot = mongoose.model("TimetableSlot");
  const Period        = mongoose.model("Period");
  const Class         = mongoose.model("Class");

  const [slots, periods] = await Promise.all([
    TimetableSlot.find({ schoolId, teacherId: { $in: ids }, deletedAt: null })
      .select("teacherId classId periodId dayOfWeek").lean(),
    Period.find({ schoolId, isActive: { $ne: false }, deletedAt: null, isBreak: { $ne: true } })
      .select("_id startTime").lean(),
  ]);
  const periodById = new Map(periods.map((p) => [String(p._id), p]));
  const classIds = [...new Set(slots.map((s) => String(s.classId)))];
  const liveClasses = new Set(
    (await Class.find({ _id: { $in: classIds }, schoolId, isActive: { $ne: false }, deletedAt: null })
      .select("_id").lean()).map((c) => String(c._id))
  );

  // teacherId → dayOfWeek → periodId → { periodId, startTime }
  const week = new Map();
  for (const s of slots) {
    const period = periodById.get(String(s.periodId));
    if (!period || !liveClasses.has(String(s.classId))) continue;
    const t = String(s.teacherId);
    if (!week.has(t)) week.set(t, new Map());
    const days = week.get(t);
    if (!days.has(s.dayOfWeek)) days.set(s.dayOfWeek, new Map());
    days.get(s.dayOfWeek).set(String(s.periodId), {
      periodId: String(s.periodId), startTime: period.startTime,
    });
  }

  // Date is a "YYYY-MM-DD" string, so a prefix match is the whole month. The
  // month arrives from a request, so it is escaped before meeting the regex.
  const monthPrefix = String(periodMonth).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const records = await TeacherAttendance.find({
    schoolId,
    teacherId: { $in: ids },
    date:      { $regex: `^${monthPrefix}-` },
    status:    { $in: ["present", "late"] },
  }).select("teacherId date status checkInTime").lean();

  for (const rec of records) {
    const t = String(rec.teacherId);
    const dayPeriods = [...(week.get(t)?.get(dayCodeFor(rec.date))?.values() ?? [])];
    const n = periodsForDay(rec, dayPeriods);
    if (!n) continue;
    const slot = result.get(t) ?? { periods: 0, days: 0 };
    slot.periods += n;
    slot.days    += 1;
    result.set(t, slot);
  }
  return result;
};

/**
 * A structure's figures for the month, given what periodsTaughtInMonth found.
 * Hourly: one period = one hour, and the count is snapshotted on the payslip.
 */
const figuresForStructure = (structure, taught) => {
  const hourly = (structure.payType ?? "monthly") === "hourly";
  const periods = hourly ? (taught?.periods ?? 0) : null;
  return {
    ...computeFromStructure(structure, periods),
    periodsTaught: periods,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// COMPUTING A PAYSLIP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Turn a structure into the figures for one month.
 *
 * Pure — no database, no clock. That is what makes payroll testable and what
 * lets the same function serve both the preview and the saved snapshot.
 *
 * `hoursWorked` only matters for an hourly structure: base becomes rate ×
 * hours, rounded to whole XAF. The caller passes the periods taught (one
 * period = one hour, see periodsTaughtInMonth); an hourly teacher who taught
 * nothing that month is owed no base — a fixed monthly salary is the
 * structure that means "paid regardless".
 */
const computeFromStructure = (structure, hoursWorked = null) => {
  const allowances = (structure.allowances ?? []).map((a) => ({
    code: a.code, label: a.label, amount: a.amount ?? 0,
  }));
  const deductions = (structure.deductions ?? []).map((d) => ({
    code: d.code, label: d.label, amount: d.amount ?? 0,
  }));

  const hourly = (structure.payType ?? "monthly") === "hourly";
  const base = hourly
    ? Math.round((structure.baseAmount ?? 0) * (hoursWorked ?? 0))
    : structure.baseAmount ?? 0;

  const gross           = base + allowances.reduce((s, a) => s + a.amount, 0);
  const totalDeductions = deductions.reduce((s, d) => s + d.amount, 0);

  return {
    payType:     hourly ? "hourly" : "monthly",
    hoursWorked: hourly ? hoursWorked : null,
    hourlyRate:  hourly ? (structure.baseAmount ?? 0) : null,
    baseAmount: base,
    allowances,
    deductions,
    gross,
    totalDeductions,
    net: gross - totalDeductions,
  };
};

/**
 * The structure in force for a person at the end of a given month.
 *
 * "In force" means it had started and had not yet been closed. Asking by date
 * rather than taking the latest row is what makes a payslip for March still
 * reproduce March's figures after a June raise.
 */
const structuresInForce = async (schoolId, periodMonth) => {
  const asOf = endOfMonth(periodMonth);
  return SalaryStructure.find({
    schoolId,
    deletedAt:     null,
    effectiveFrom: { $lte: asOf },
    $or: [{ effectiveTo: null }, { effectiveTo: { $gte: asOf } }],
  }).lean();
};

// ─────────────────────────────────────────────────────────────────────────────
// GENERATE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build a draft run for a month.
 *
 * Idempotent: the unique index on (schoolId, userId, periodMonth, runId) means
 * re-running against the same run cannot produce a second payslip for anyone.
 *
 * @returns {Promise<{run: object, payslips: object[]}>}
 */
const generateRun = async ({ schoolId, periodMonth, generatedBy }) => {
  const structures = await structuresInForce(schoolId, periodMonth);
  if (!structures.length) {
    const err = new Error("No salary structures are in force for that month");
    err.code = "NO_STRUCTURES";
    throw err;
  }

  // A fixed number of queries for every hourly teacher, whatever their
  // number. Monthly structures keep the periods question out of their payslip.
  const hourlyIds = structures
    .filter((s) => (s.payType ?? "monthly") === "hourly")
    .map((s) => String(s.userId));
  const taughtByTeacher = await periodsTaughtInMonth(schoolId, hourlyIds, periodMonth);

  const run = await PayrollRun.create({
    schoolId,
    periodMonth,
    adjustmentNo: 0,
    status:      "draft",
    generatedBy: generatedBy ?? null,
    staffCount:  structures.length,
  });

  const rows = structures.map((s) => {
    const figures = figuresForStructure(s, taughtByTeacher.get(String(s.userId)));
    return {
      schoolId,
      userId:      String(s.userId),
      runId:       String(run._id),
      periodMonth,
      structureId: String(s._id),
      ...figures,
      status:      "draft",
    };
  });

  const payslips = await SalaryPayment.insertMany(rows, { ordered: false });

  const totals = payslips.reduce(
    (acc, p) => ({
      gross:      acc.gross + (p.gross ?? 0),
      deductions: acc.deductions + (p.totalDeductions ?? 0),
      net:        acc.net + (p.net ?? 0),
    }),
    { gross: 0, deductions: 0, net: 0 }
  );

  const summary = {
    staffCount:      payslips.length,
    totalGross:      totals.gross,
    totalDeductions: totals.deductions,
    totalNet:        totals.net,
  };

  await PayrollRun.updateOne({ _id: run._id }, summary);

  // Spread the SAME keys the document uses. Spreading `totals` — whose keys are
  // gross/deductions/net — left totalGross/totalNet at their zero defaults, so
  // the response said the run was worth nothing while the payslips beneath it
  // were correct. The stored row was right; only what the caller saw was wrong,
  // which is the kind of mismatch nobody notices until a total is queried.
  return {
    run: { ...run.toObject(), ...summary },
    payslips,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// TOTALS
// ─────────────────────────────────────────────────────────────────────────────

/** Gross, deductions and net from the three parts of a payslip. Pure. */
const figuresFrom = ({ baseAmount, allowances, deductions }) => {
  const gross           = baseAmount + allowances.reduce((s, a) => s + a.amount, 0);
  const totalDeductions = deductions.reduce((s, d) => s + d.amount, 0);
  return { gross, totalDeductions, net: gross - totalDeductions };
};

/**
 * Re-derive a run's snapshot totals from its live, included lines.
 * Called after every change to a draft, so the list never disagrees with the
 * lines beneath it.
 */
const recomputeTotals = async (run) => {
  const lines = await SalaryPayment.find({
    schoolId: run.schoolId, runId: String(run._id),
    deletedAt: null, excluded: { $ne: true },
  }).select("gross totalDeductions net").lean();
  const summary = {
    staffCount:      lines.length,
    totalGross:      lines.reduce((s, l) => s + (l.gross ?? 0), 0),
    totalDeductions: lines.reduce((s, l) => s + (l.totalDeductions ?? 0), 0),
    totalNet:        lines.reduce((s, l) => s + (l.net ?? 0), 0),
  };
  await PayrollRun.updateOne({ _id: run._id }, { $set: summary });
  Object.assign(run, summary);
  return summary;
};

// ─────────────────────────────────────────────────────────────────────────────
// REVIEWING A DRAFT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The run, if it may still be changed.
 *
 * Only a draft is editable. An approved run was signed off as it stands, and a
 * draft with an approval request pending is being looked at by somebody who
 * would otherwise approve figures that have since moved — so that request has
 * to be withdrawn first.
 */
const loadEditableRun = async (schoolId, runId, { allow = ["draft"] } = {}) => {
  const run = await PayrollRun.findOne({ _id: runId, schoolId, deletedAt: null });
  if (!run) throw fail("Payroll run not found", "NOT_FOUND", 404);
  if (!allow.includes(run.status)) {
    throw fail(`This run is already ${run.status} and can no longer be changed`, "NOT_DRAFT", 409);
  }
  const pending = await ApprovalRequest.exists({
    schoolId, kind: "payroll", targetId: String(run._id), status: "pending", deletedAt: null,
  });
  if (pending) {
    throw fail(
      "This run is waiting for approval. Withdraw the approval request before changing it.",
      "APPROVAL_PENDING", 409
    );
  }
  return run;
};

/**
 * Validate allowance / deduction lines from a request.
 * Whole XAF; negative only on an adjustment run, where a line is a delta.
 */
const cleanLines = (lines, { allowNegative, what }) => {
  if (lines === undefined) return undefined;
  if (!Array.isArray(lines)) throw fail(`${what} must be a list`, "VALIDATION_ERROR");
  return lines.map((l, i) => {
    const label  = String(l?.label ?? "").trim();
    const amount = Number(l?.amount);
    if (!label) throw fail(`${what} line ${i + 1} needs a label`, "VALIDATION_ERROR");
    if (!Number.isInteger(amount)) {
      throw fail(`${what} "${label}" must be a whole amount`, "VALIDATION_ERROR");
    }
    if (amount < 0 && !allowNegative) {
      throw fail(`${what} "${label}" cannot be negative`, "VALIDATION_ERROR");
    }
    const code = String(l?.code ?? "").trim() ||
      label.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 32) ||
      `LINE_${i + 1}`;
    return { code, label, amount };
  });
};

const cleanAmount = (value, { allowNegative, what }) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (value === null || value === "" || !Number.isInteger(n)) {
    throw fail(`${what} must be a whole amount`, "VALIDATION_ERROR");
  }
  if (n < 0 && !allowNegative) throw fail(`${what} cannot be negative`, "VALIDATION_ERROR");
  return n;
};

/**
 * Change one draft line by hand.
 *
 * Stored on the payslip only — the staff member's salary structure is not
 * touched, so next month starts from the structure again. The row is marked
 * edited, which is what keeps "regenerate" from overwriting it.
 *
 * An hourly line may be corrected by its hours instead of its base; the base is
 * then rate × hours, the way generation computed it.
 */
const editLine = async ({ schoolId, runId, lineId, patch = {}, editedBy }) => {
  const run  = await loadEditableRun(schoolId, runId);
  const line = await SalaryPayment.findOne({
    _id: lineId, schoolId, runId: String(run._id), deletedAt: null,
  });
  if (!line) throw fail("Payslip line not found", "NOT_FOUND", 404);

  const allowNegative = run.adjustmentNo > 0;
  const allowances = cleanLines(patch.allowances, { allowNegative, what: "Allowance" });
  const deductions = cleanLines(patch.deductions, { allowNegative, what: "Deduction" });
  let baseAmount   = cleanAmount(patch.baseAmount, { allowNegative, what: "Base pay" });

  if (patch.hoursWorked !== undefined && line.payType === "hourly") {
    const hours = Number(patch.hoursWorked);
    if (!Number.isFinite(hours) || hours < 0) {
      throw fail("Hours must be zero or more", "VALIDATION_ERROR");
    }
    line.hoursWorked = Math.round(hours * 100) / 100;
    // A payslip paid by periods shows its count as periods; one period is an
    // hour, so the corrected figure is both.
    if (line.periodsTaught != null) line.periodsTaught = line.hoursWorked;
    if (baseAmount === undefined) {
      baseAmount = Math.round((line.hourlyRate ?? 0) * line.hoursWorked);
    }
  }

  if (baseAmount !== undefined) line.baseAmount = baseAmount;
  if (allowances !== undefined) line.allowances = allowances;
  if (deductions !== undefined) line.deductions = deductions;
  if (patch.note !== undefined) {
    line.note = patch.note === null ? null : String(patch.note).trim().slice(0, 500) || null;
  }

  Object.assign(line, figuresFrom({
    baseAmount: line.baseAmount,
    allowances: line.allowances,
    deductions: line.deductions,
  }));
  line.editedAt = new Date();
  line.editedBy = editedBy ?? null;
  await line.save();

  await recomputeTotals(run);
  return { run, line };
};

/** Leave a line off this run, or put it back. Draft only. */
const setLineExcluded = async ({ schoolId, runId, lineId, excluded, by }) => {
  const run = await loadEditableRun(schoolId, runId);
  const line = await SalaryPayment.findOne({
    _id: lineId, schoolId, runId: String(run._id), deletedAt: null,
  });
  if (!line) throw fail("Payslip line not found", "NOT_FOUND", 404);
  line.excluded = Boolean(excluded);
  await line.save();
  await recomputeTotals(run);
  return { run, line, by };
};

/**
 * Add a line by hand — on an adjustment run this is how every delta gets in,
 * and on a month run it covers somebody who has no salary structure yet.
 * Counts as edited, so regenerating keeps it.
 */
const addLine = async ({ schoolId, runId, userId, patch = {}, addedBy }) => {
  const run = await loadEditableRun(schoolId, runId);
  if (!userId) throw fail("Choose the member of staff", "VALIDATION_ERROR");

  const staff = await User.findOne({ _id: String(userId), schoolId }).select("_id").lean();
  if (!staff) throw fail("That member of staff is not in this school", "VALIDATION_ERROR");

  const allowNegative = run.adjustmentNo > 0;
  const baseAmount = cleanAmount(patch.baseAmount ?? 0, { allowNegative, what: "Base pay" });
  const allowances = cleanLines(patch.allowances ?? [], { allowNegative, what: "Allowance" });
  const deductions = cleanLines(patch.deductions ?? [], { allowNegative, what: "Deduction" });

  // Checked here, not left to the unique index alone: production runs with
  // autoIndex off, and an index still building (or never built) would let a
  // second line for the same person through — paid twice in one run.
  const already = await SalaryPayment.exists({
    schoolId, runId: String(run._id), userId: String(userId), deletedAt: null,
  });
  if (already) {
    throw fail("That person already has a line on this run — edit it instead", "LINE_EXISTS", 409);
  }

  let line;
  try {
    line = await SalaryPayment.create({
      schoolId,
      userId:      String(userId),
      runId:       String(run._id),
      periodMonth: run.periodMonth,
      structureId: null,
      payType:     "monthly",
      baseAmount,
      allowances,
      deductions,
      ...figuresFrom({ baseAmount, allowances, deductions }),
      status:      "draft",
      note:        patch.note ? String(patch.note).trim().slice(0, 500) : null,
      editedAt:    new Date(),
      editedBy:    addedBy ?? null,
    });
  } catch (err) {
    if (err?.code === 11000) {
      throw fail("That person already has a line on this run — edit it instead", "LINE_EXISTS", 409);
    }
    throw err;
  }
  await recomputeTotals(run);
  return { run, line };
};

/**
 * Rebuild a month's draft from the salary structures as they stand now — for
 * when a salary was wrong in the staff record and has since been fixed.
 *
 *   • a line nobody edited is recomputed (its exclusion, if any, is kept —
 *     that was somebody's decision too);
 *   • an edited line is left exactly as it is;
 *   • somebody newly in force gets a line;
 *   • an unedited line whose structure is no longer in force is removed.
 *
 * Month runs only: an adjustment has no structures behind it, only deltas.
 */
const regenerateRun = async ({ schoolId, runId }) => {
  const run = await loadEditableRun(schoolId, runId);
  if (run.adjustmentNo > 0) {
    throw fail("An adjustment run is entered by hand and cannot be regenerated", "IS_ADJUSTMENT", 409);
  }

  const structures = await structuresInForce(schoolId, run.periodMonth);
  const hourlyIds = structures
    .filter((s) => (s.payType ?? "monthly") === "hourly")
    .map((s) => String(s.userId));
  const taughtByTeacher = await periodsTaughtInMonth(schoolId, hourlyIds, run.periodMonth);

  const existing = await SalaryPayment.find({
    schoolId, runId: String(run._id), deletedAt: null,
  }).lean();
  const byUser = new Map(existing.map((l) => [String(l.userId), l]));

  const ops = [];
  const inserts = [];
  const seen = new Set();
  let recomputed = 0, kept = 0, added = 0, removed = 0;

  for (const s of structures) {
    const uid = String(s.userId);
    if (seen.has(uid)) continue;
    seen.add(uid);
    const figures = figuresForStructure(s, taughtByTeacher.get(uid));
    const current = byUser.get(uid);

    if (current?.editedAt) { kept++; continue; }
    if (current) {
      ops.push({
        updateOne: {
          filter: { _id: current._id },
          update: { $set: { structureId: String(s._id), ...figures } },
        },
      });
      recomputed++;
    } else {
      inserts.push({
        schoolId, userId: uid, runId: String(run._id), periodMonth: run.periodMonth,
        structureId: String(s._id), ...figures, status: "draft",
      });
      added++;
    }
  }

  const now = new Date();
  for (const l of existing) {
    if (seen.has(String(l.userId))) continue;
    if (l.editedAt) { kept++; continue; }
    ops.push({ updateOne: { filter: { _id: l._id }, update: { $set: { deletedAt: now } } } });
    removed++;
  }

  if (ops.length)     await SalaryPayment.bulkWrite(ops, { ordered: false });
  if (inserts.length) await SalaryPayment.insertMany(inserts, { ordered: false });

  run.generatedAt = now;
  await run.save();
  await recomputeTotals(run);
  return { run, recomputed, kept, added, removed };
};

/**
 * Throw a draft away so the month (or the adjustment) can be done again.
 *
 * Soft: the run and its lines get deletedAt, which takes them out of every
 * listing, total and the one-live-run index. Nothing was numbered or paid, so
 * nothing needs reversing. An approved-but-unpaid run may be discarded too —
 * nobody has been paid from it either.
 */
const discardRun = async ({ schoolId, runId, discardedBy }) => {
  const run = await loadEditableRun(schoolId, runId, { allow: ["draft", "approved"] });
  const now = new Date();
  await SalaryPayment.updateMany(
    { schoolId, runId: String(run._id), deletedAt: null, status: "draft" },
    { $set: { deletedAt: now } }
  );
  run.deletedAt   = now;
  run.discardedBy = discardedBy ?? null;
  await run.save();
  return { run };
};

// ─────────────────────────────────────────────────────────────────────────────
// ADJUSTMENTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Open a supplementary run against a confirmed month: "Adjustment n".
 *
 * Starts empty; the deltas are added line by line and may be negative (an
 * overpayment clawed back). It then goes through the same draft → (approved)
 * → confirmed path as any run, with its own payslip numbers from the month's
 * sequence, and can itself be reversed. One open adjustment at a time per
 * month, so two people do not each correct the same teacher.
 */
const createAdjustment = async ({ schoolId, runId, generatedBy }) => {
  const base = await PayrollRun.findOne({ _id: runId, schoolId, deletedAt: null });
  if (!base) throw fail("Payroll run not found", "NOT_FOUND", 404);
  if (base.adjustmentNo > 0) {
    throw fail("Adjust the month's own run, not an adjustment", "IS_ADJUSTMENT", 409);
  }
  if (base.status !== "confirmed") {
    throw fail(
      "Only a confirmed run can be adjusted — a draft can simply be edited",
      "NOT_CONFIRMED", 409
    );
  }

  const open = await PayrollRun.findOne({
    schoolId, adjustsRunId: String(base._id), deletedAt: null,
    status: { $in: ["draft", "approved"] },
  }).lean();
  if (open) {
    throw fail(
      `Adjustment ${open.adjustmentNo} for this month is still open. Confirm or discard it first.`,
      "ADJUSTMENT_OPEN", 409
    );
  }

  // Numbered over every adjustment ever made for the month, reversed and
  // discarded included, so "Adjustment 2" always means the same run.
  const last = await PayrollRun.findOne({ schoolId, adjustsRunId: String(base._id) })
    .sort({ adjustmentNo: -1 }).select("adjustmentNo").lean();

  try {
    const run = await PayrollRun.create({
      schoolId,
      periodMonth:  base.periodMonth,
      adjustmentNo: (last?.adjustmentNo ?? 0) + 1,
      adjustsRunId: String(base._id),
      status:       "draft",
      generatedBy:  generatedBy ?? null,
      staffCount:   0,
    });
    return { run };
  } catch (err) {
    if (err?.code === 11000) {
      throw fail(
        "Another adjustment for this month was just opened. Refresh and try again.",
        "ADJUSTMENT_OPEN", 409
      );
    }
    throw err;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// STAFF REVIEW
// ─────────────────────────────────────────────────────────────────────────────

const REVIEW_DAYS_DEFAULT = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The school's review window in whole days, 1–14 (default 3). */
const reviewDaysFor = async (schoolId) => {
  if (!mongoose.isValidObjectId(schoolId)) return REVIEW_DAYS_DEFAULT;
  const school = await School.findById(schoolId).select("settings.payroll").lean();
  const n = Number(school?.settings?.payroll?.reviewDays);
  return Number.isInteger(n) && n >= 1 && n <= 14 ? n : REVIEW_DAYS_DEFAULT;
};

/**
 * Where a run stands with its staff review. Pure.
 *   "none"    never sent
 *   "open"    sent, deadline in the future, not closed early
 *   "closed"  deadline passed, or closed early by the bursar
 */
const reviewState = (run, now = new Date()) => {
  if (!run?.reviewSentAt) return "none";
  if (run.reviewClosedAt) return "closed";
  return run.reviewDeadline && now < new Date(run.reviewDeadline) ? "open" : "closed";
};

const openQueryCount = (schoolId, runId) =>
  PayrollQuery.countDocuments({ schoolId, runId: String(runId), status: "open" });

/**
 * Refuse approval or payment while a staff review is still running.
 * Called by confirmRun and by the request-approval route.
 */
const assertReviewSettled = async (run, now = new Date()) => {
  if (reviewState(run, now) === "open") {
    throw fail(
      `This run is with staff for review until ${new Date(run.reviewDeadline).toISOString()}. ` +
      "Wait for the deadline or close the review early.",
      "REVIEW_OPEN", 409
    );
  }
  if (run.reviewSentAt) {
    const open = await openQueryCount(run.schoolId, run._id);
    if (open) {
      throw fail(
        `${open} staff quer${open === 1 ? "y is" : "ies are"} still unanswered on this run. ` +
        "Answer every query first.",
        "QUERIES_OPEN", 409
      );
    }
  }
};

/**
 * Send a draft to the staff on it. Each sees only their own line and may
 * query it until the deadline. Lines stay editable throughout; staff always
 * see the current figures. Sending again after a review closed reopens it
 * with a fresh deadline.
 */
const sendForReview = async ({ schoolId, runId, sentBy, now = new Date() }) => {
  const run = await loadEditableRun(schoolId, runId);
  if (reviewState(run, now) === "open") {
    throw fail("This run is already with staff for review", "REVIEW_OPEN", 409);
  }
  const included = await SalaryPayment.countDocuments({
    schoolId, runId: String(run._id), deletedAt: null, excluded: { $ne: true },
  });
  if (!included) throw fail("There is nobody on this run to review it", "NO_LINES", 409);

  const days = await reviewDaysFor(schoolId);
  run.reviewSentAt   = now;
  run.reviewSentBy   = sentBy ?? null;
  run.reviewDeadline = new Date(now.getTime() + days * DAY_MS);
  run.reviewClosedAt = null;
  run.reviewClosedBy = null;
  await run.save();
  return { run, days, staff: included };
};

/** End the review before its deadline. Never with a query unanswered. */
const closeReview = async ({ schoolId, runId, closedBy, now = new Date() }) => {
  const run = await PayrollRun.findOne({ _id: runId, schoolId, deletedAt: null });
  if (!run) throw fail("Payroll run not found", "NOT_FOUND", 404);
  if (reviewState(run, now) !== "open") {
    throw fail("This run's review is not open", "REVIEW_NOT_OPEN", 409);
  }
  const open = await openQueryCount(schoolId, run._id);
  if (open) {
    throw fail(`Answer the ${open} open quer${open === 1 ? "y" : "ies"} before closing the review`, "QUERIES_OPEN", 409);
  }
  run.reviewClosedAt = now;
  run.reviewClosedBy = closedBy ?? null;
  await run.save();
  return { run };
};

const PERIOD_KINDS = new Set(["marked_absent", "replacement"]);

/**
 * Answer a staff query.
 *
 * Accepting a period query (marked absent / replaced a colleague) on an hourly
 * line adds the periods to it — one period is one hour — and recomputes the
 * base as rate × hours, with a note saying why. `periods` overrides what was
 * claimed (0 = accept without changing pay). Monthly lines and "other" queries
 * change nothing automatically; the bursar edits the line if needed.
 * Rejecting needs a reason, which the staff member sees.
 */
const respondToQuery = async ({ schoolId, runId, queryId, decision, response, periods, respondedBy }) => {
  const run = await loadEditableRun(schoolId, runId);
  const query = await PayrollQuery.findOne({ _id: queryId, schoolId, runId: String(run._id) });
  if (!query) throw fail("Query not found", "NOT_FOUND", 404);
  if (query.status !== "open") throw fail(`This query was already ${query.status}`, "ALREADY_ANSWERED", 409);

  const text = response == null ? "" : String(response).trim().slice(0, 1000);
  if (decision !== "accept" && decision !== "reject") {
    throw fail('decision must be "accept" or "reject"', "VALIDATION_ERROR");
  }
  if (decision === "reject" && !text) {
    throw fail("Say why the query is rejected — the staff member will see it", "REASON_REQUIRED");
  }

  let line = null;
  let added = 0;
  if (decision === "accept") {
    const n = periods === undefined || periods === null ? query.periods : Number(periods);
    if (!Number.isInteger(n) || n < 0 || n > 20) {
      throw fail("Periods to add must be a whole number from 0 to 20", "VALIDATION_ERROR");
    }
    line = await SalaryPayment.findOne({ _id: query.lineId, schoolId, runId: String(run._id), deletedAt: null });
    if (line && PERIOD_KINDS.has(query.kind) && line.payType === "hourly" && n > 0) {
      line.hoursWorked = (line.hoursWorked ?? 0) + n;
      if (line.periodsTaught != null) line.periodsTaught += n;
      line.baseAmount = Math.round((line.hourlyRate ?? 0) * line.hoursWorked);
      Object.assign(line, figuresFrom({
        baseAmount: line.baseAmount, allowances: line.allowances, deductions: line.deductions,
      }));
      const what = query.kind === "replacement"
        ? `replaced ${query.replacedUserName ?? "a colleague"}`
        : "marked absent in error";
      const when = [query.date, query.periodName].filter(Boolean).join(" ");
      const note = `Query accepted: +${n} period${n === 1 ? "" : "s"} (${what}${when ? `, ${when}` : ""})`;
      line.note = [line.note, note].filter(Boolean).join("; ").slice(0, 500);
      line.editedAt = new Date();
      line.editedBy = respondedBy ?? null;
      await line.save();
      added = n;
    }
  }

  query.status       = decision === "accept" ? "accepted" : "rejected";
  query.response     = text || null;
  query.respondedBy  = respondedBy ?? null;
  query.respondedAt  = new Date();
  query.periodsAdded = added;
  await query.save();

  if (added) await recomputeTotals(run);
  return { run, query, line };
};

// ── The staff member's side ──────────────────────────────────────────────────

/** What a staff member may see of their own payslip line. Never the bursar's note. */
const ownLineView = (l) => ({
  _id: l._id, payType: l.payType, baseAmount: l.baseAmount,
  hoursWorked: l.hoursWorked ?? null, hourlyRate: l.hourlyRate ?? null,
  periodsTaught: l.periodsTaught ?? null,
  allowances: l.allowances ?? [], deductions: l.deductions ?? [],
  gross: l.gross, totalDeductions: l.totalDeductions, net: l.net,
  status: l.status, excluded: Boolean(l.excluded),
  payslipNo: l.payslipNo ?? null, paidAt: l.paidAt ?? null,
});

const runView = (r, now) => ({
  _id: r._id, periodMonth: r.periodMonth, adjustmentNo: r.adjustmentNo ?? 0,
  status: r.status, reviewState: reviewState(r, now),
  reviewSentAt: r.reviewSentAt ?? null, reviewDeadline: r.reviewDeadline ?? null,
});

/**
 * A staff member's own payroll lines: runs sent to them for review (whatever
 * their state since) and confirmed or reversed runs. A draft never sent for
 * review is invisible — it is the bursar's working copy. Most recent first.
 */
const listMyPayroll = async ({ schoolId, userId, now = new Date(), limit = 24 }) => {
  const lines = await SalaryPayment.find({
    schoolId, userId: String(userId), deletedAt: null,
    runId: { $type: "string", $not: /^reversal:/ },
  }).sort({ periodMonth: -1 }).limit(limit * 2).lean();
  if (!lines.length) return [];

  const runs = await PayrollRun.find({
    _id: { $in: [...new Set(lines.map((l) => l.runId))] }, schoolId, deletedAt: null,
  }).lean();
  const runById = new Map(runs.map((r) => [String(r._id), r]));

  const visible = lines.filter((l) => {
    const r = runById.get(String(l.runId));
    if (!r) return false;
    return ["confirmed", "reversed"].includes(r.status) || Boolean(r.reviewSentAt);
  }).slice(0, limit);

  const queries = await PayrollQuery.find({
    schoolId, userId: String(userId), lineId: { $in: visible.map((l) => String(l._id)) },
  }).sort({ createdAt: 1 }).lean();

  return visible
    .map((l) => ({
      run:     runView(runById.get(String(l.runId)), now),
      line:    ownLineView(l),
      queries: queries.filter((q) => q.lineId === String(l._id)).map((q) => ({
        _id: q._id, kind: q.kind, date: q.date, periodName: q.periodName, periods: q.periods,
        replacedUserName: q.replacedUserName, message: q.message, status: q.status,
        response: q.response, respondedAt: q.respondedAt, periodsAdded: q.periodsAdded,
        createdAt: q.createdAt, clientId: q.clientId,
      })),
    }))
    .sort((a, b) =>
      a.run.periodMonth === b.run.periodMonth
        ? a.run.adjustmentNo - b.run.adjustmentNo
        : a.run.periodMonth < b.run.periodMonth ? 1 : -1);
};

/** Periods and colleagues for the query form. */
const myQueryFormOptions = async ({ schoolId, userId }) => {
  const Period = mongoose.model("Period");
  const [periods, colleagues] = await Promise.all([
    Period.find({ schoolId, isActive: { $ne: false }, deletedAt: null, isBreak: { $ne: true } })
      .select("_id name startTime endTime sortOrder").sort({ sortOrder: 1, startTime: 1 }).lean(),
    User.find({ schoolId, role: "teacher", isActive: true, _id: { $ne: String(userId) } })
      .select("_id name").sort({ name: 1 }).lean(),
  ]);
  return {
    periods: periods.map((p) => ({ _id: String(p._id), name: p.name, startTime: p.startTime, endTime: p.endTime })),
    colleagues: colleagues.map((c) => ({ _id: String(c._id), name: c.name })),
  };
};

/**
 * Raise a query on one's own line, while the run's review is open.
 * A `clientId` already used by this person returns the query it created — a
 * phone resending after a lost answer never makes a second one.
 */
const raiseQuery = async ({ schoolId, userId, lineId, body = {}, now = new Date() }) => {
  const uid = String(userId);
  const clientId = body.clientId ? String(body.clientId).slice(0, 100) : null;
  if (clientId) {
    const existing = await PayrollQuery.findOne({ schoolId, userId: uid, clientId });
    if (existing) return { query: existing, duplicate: true };
  }

  // Someone else's line answers exactly like a missing one.
  const line = await SalaryPayment.findOne({ _id: String(lineId), schoolId, userId: uid, deletedAt: null }).lean();
  if (!line) throw fail("Payslip line not found", "NOT_FOUND", 404);
  const run = await PayrollRun.findOne({ _id: line.runId, schoolId, deletedAt: null }).lean();
  if (!run || run.status !== "draft" || reviewState(run, now) !== "open") {
    throw fail("This payroll is not open for review", "REVIEW_CLOSED", 409);
  }

  const kind = String(body.kind ?? "");
  if (!PayrollQuery.KINDS.includes(kind)) throw fail("Choose what the query is about", "VALIDATION_ERROR");

  const doc = { schoolId, runId: String(run._id), lineId: String(line._id), userId: uid, kind, clientId };

  if (PERIOD_KINDS.has(kind)) {
    const date = String(body.date ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !date.startsWith(`${run.periodMonth}-`)) {
      throw fail(`Give the day, within ${run.periodMonth}`, "VALIDATION_ERROR");
    }
    doc.date = date;
    const periods = body.periods === undefined || body.periods === null || body.periods === "" ? 1 : Number(body.periods);
    if (!Number.isInteger(periods) || periods < 1 || periods > 20) {
      throw fail("Periods must be a whole number from 1 to 20", "VALIDATION_ERROR");
    }
    doc.periods = periods;
    if (body.periodId) {
      const period = await mongoose.model("Period")
        .findOne({ _id: String(body.periodId), schoolId, deletedAt: null }).select("name").lean();
      if (!period) throw fail("That period is not in this school's timetable", "VALIDATION_ERROR");
      doc.periodId = String(period._id);
      doc.periodName = period.name;
    }
    if (kind === "replacement") {
      const other = body.replacedUserId
        ? await User.findOne({ _id: String(body.replacedUserId), schoolId }).select("name").lean()
        : null;
      if (!other || String(other._id) === uid) {
        throw fail("Choose the colleague you replaced", "VALIDATION_ERROR");
      }
      doc.replacedUserId = String(other._id);
      doc.replacedUserName = other.name;
    }
  }

  let message = String(body.message ?? "").trim().slice(0, 1000);
  if (!message) {
    if (kind === "other") throw fail("Describe the problem", "VALIDATION_ERROR");
    const when = [doc.date, doc.periodName].filter(Boolean).join(", ");
    message = kind === "replacement"
      ? `I replaced ${doc.replacedUserName} (${when})`
      : `I was marked absent but taught (${when})`;
  }
  doc.message = message;

  try {
    return { query: await PayrollQuery.create(doc), duplicate: false };
  } catch (err) {
    if (err?.code === 11000 && clientId) {
      return { query: await PayrollQuery.findOne({ schoolId, userId: uid, clientId }), duplicate: true };
    }
    throw err;
  }
};

/** Take back one's own open query. */
const withdrawQuery = async ({ schoolId, userId, queryId }) => {
  const query = await PayrollQuery.findOne({ _id: String(queryId), schoolId, userId: String(userId) });
  if (!query) throw fail("Query not found", "NOT_FOUND", 404);
  if (query.status !== "open") throw fail(`This query was already ${query.status}`, "ALREADY_ANSWERED", 409);
  query.status = "withdrawn";
  query.respondedAt = new Date();
  await query.save();
  return { query };
};

// ─────────────────────────────────────────────────────────────────────────────
// CONFIRM
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Turn a reviewed draft into payments.
 *
 * Payslip numbers are minted here, one per row, so the sequence contains only
 * payslips that were really issued.
 */
// `checkAt`: the moment the review window is judged at (checks pass a fixed
// clock, as they do to sendForReview/closeReview). Payment times stay real.
const confirmRun = async ({ schoolId, runId, method, confirmedBy, checkAt = new Date() }) => {
  const run = await PayrollRun.findOne({ _id: runId, schoolId, deletedAt: null });
  if (!run) {
    const err = new Error("Payroll run not found");
    err.status = 404;
    throw err;
  }
  // "approved" is confirmable as well as "draft". A school with payroll
  // approval on moves the run draft → approved → confirmed, and this check
  // named only "draft" — which would have refused every run that had just been
  // signed off, the one path the approval step exists to create.
  //
  // Whether approval was REQUIRED is decided at the route, not here: this
  // service is also reachable from a script, and the state machine's job is
  // only to refuse a run that has already been paid or reversed.
  if (!["draft", "approved"].includes(run.status)) {
    const err = new Error(`This run is already ${run.status}`);
    err.code   = "NOT_DRAFT";
    err.status = 409;
    throw err;
  }

  // Sent to staff for review: not payable until the window is over (or was
  // closed early) and every query has an answer.
  await assertReviewSettled(run, checkAt);

  // Excluded rows stay drafts: never paid, never numbered.
  const drafts = await SalaryPayment.find({
    schoolId, runId, status: "draft", deletedAt: null, excluded: { $ne: true },
  });
  if (!drafts.length) {
    throw fail(
      "There is nobody to pay on this run — every line is excluded or it has no lines",
      "NO_LINES", 409
    );
  }

  // The totals the payer saw are the ones the run keeps.
  await recomputeTotals(run);

  const now     = new Date();
  const numbers = await reservePayslipNos(schoolId, run.periodMonth, drafts.length);

  // Two round trips for the run, whatever its size: the block above, and
  // this. It used to be two per payslip.
  const ops = drafts.map((p, i) => ({
    updateOne: {
      filter: { _id: p._id },
      update: {
        $set: {
          payslipNo: numbers[i],
          status:    "paid",
          method:    method ?? p.method,
          paidAt:    now,
          paidBy:    confirmedBy ?? null,
        },
      },
    },
  }));
  if (ops.length) await SalaryPayment.bulkWrite(ops, { ordered: true });

  run.status      = "confirmed";
  run.confirmedBy = confirmedBy ?? null;
  run.confirmedAt = now;
  await run.save();

  return { run, paid: drafts.length };
};

// ─────────────────────────────────────────────────────────────────────────────
// REVERSE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Undo a confirmed run by appending a mirror payslip for each row.
 *
 * The originals stay exactly as issued; the negatives cancel them in every sum.
 */
const reverseRun = async ({ schoolId, runId, reason, reversedBy }) => {
  const run = await PayrollRun.findOne({ _id: runId, schoolId, deletedAt: null });
  if (!run) {
    const err = new Error("Payroll run not found");
    err.status = 404;
    throw err;
  }
  if (run.status !== "confirmed") {
    const err = new Error("Only a confirmed run can be reversed");
    err.code   = "NOT_CONFIRMED";
    err.status = 409;
    throw err;
  }

  // A month's run with adjustments still standing against it: reversing the
  // run alone would leave the deltas paid against a month that no longer
  // exists. The adjustments go first (or are discarded, while drafts).
  if (!run.adjustmentNo) {
    const open = await PayrollRun.countDocuments({
      schoolId, adjustsRunId: String(run._id), deletedAt: null,
      status: { $in: ["draft", "approved", "confirmed"] },
    });
    if (open) {
      throw fail(
        `This month has ${open} adjustment run(s) still standing. ` +
        "Reverse or discard them first, then reverse the month.",
        "HAS_ADJUSTMENTS", 409
      );
    }
  }

  const paid = await SalaryPayment.find({
    schoolId, runId, status: "paid", reversesId: null, deletedAt: null,
  });

  const now      = new Date();
  const revNos   = await reservePayslipNos(schoolId, run.periodMonth, paid.length);
  // The reversal ids are settled here rather than by the schema default,
  // because each original has to be pointed at its reversal in the same
  // batch that creates them.
  const revIds   = paid.map(() => uuidv4());
  const reversals = [];
  const originalOps = [];

  paid.forEach((original, i) => {
    reversals.push({
      _id:             revIds[i],
      schoolId,
      userId:          original.userId,
      // Not the run's own id: a reversal sharing it would trip the
      // one-payslip-per-(person, month, runId) unique index against the
      // original. Nor null, which it used to be — then the SECOND time a month
      // was paid and reversed, its mirrors collided with the first reversal's
      // on (person, month, null) and the reversal failed half-written. A tag
      // per run is unique by construction.
      runId:           `reversal:${run._id}`,
      periodMonth:     original.periodMonth,
      structureId:     original.structureId,
      payType:         original.payType,
      // Snapshotted as they were, so the reversal reads as the mirror of the
      // same month's facts rather than a second computation of them.
      hoursWorked:     original.hoursWorked ?? null,
      periodsTaught:   original.periodsTaught ?? null,
      hourlyRate:      original.hourlyRate  ?? null,
      baseAmount:      -original.baseAmount,
      allowances:      original.allowances.map((a) => ({ ...a.toObject?.() ?? a, amount: -a.amount })),
      deductions:      original.deductions.map((d) => ({ ...d.toObject?.() ?? d, amount: -d.amount })),
      gross:           -original.gross,
      totalDeductions: -original.totalDeductions,
      net:             -original.net,
      status:          "paid",
      method:          original.method,
      payslipNo:       revNos[i],
      paidAt:          now,
      paidBy:          reversedBy ?? null,
      reversesId:      String(original._id),
      reversalReason:  reason,
    });

    originalOps.push({
      updateOne: {
        filter: { _id: original._id },
        update: {
          $set: {
            reversedById:   revIds[i],
            status:         "reversed",
            reversalReason: reason,
          },
        },
      },
    });
  });

  // The reversals first: an original pointing at a row that does not exist
  // yet is the one ordering that would be wrong to leave behind if the
  // second write failed.
  if (reversals.length)   await SalaryPayment.insertMany(reversals, { ordered: true });
  if (originalOps.length) await SalaryPayment.bulkWrite(originalOps, { ordered: false });

  run.status         = "reversed";
  run.reversedBy     = reversedBy ?? null;
  run.reversedAt     = now;
  run.reversalReason = reason;
  await run.save();

  return { run, reversed: paid.length };
};

module.exports = {
  endOfMonth,
  nextPayslipNo,
  timeToMinutes,
  periodsForDay,
  periodsTaughtInMonth,
  figuresForStructure,
  computeFromStructure,
  structuresInForce,
  generateRun,
  confirmRun,
  reverseRun,
  figuresFrom,
  recomputeTotals,
  editLine,
  setLineExcluded,
  addLine,
  regenerateRun,
  discardRun,
  createAdjustment,
  REVIEW_DAYS_DEFAULT,
  reviewDaysFor,
  reviewState,
  assertReviewSettled,
  sendForReview,
  closeReview,
  respondToQuery,
  listMyPayroll,
  myQueryFormOptions,
  raiseQuery,
  withdrawQuery,
};
