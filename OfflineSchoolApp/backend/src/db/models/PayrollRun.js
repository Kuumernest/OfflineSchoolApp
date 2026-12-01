// backend/src/db/models/PayrollRun.js
"use strict";

const mongoose       = require("mongoose");
const { v4: uuidv4 } = require("uuid");

/**
 * One month's payroll, as a reviewable batch.
 *
 * Generating never pays anyone. It produces DRAFT payslip rows the admin reads,
 * corrects and then confirms — because a generator that writes payments
 * directly turns a wrong allowance into money that has already left, and the
 * only remedy left is a reversal.
 *
 * ── The states ────────────────────────────────────────────────────────────
 *
 *   draft     → rows exist, nothing is owed, everything is editable
 *   approved  → a second person has signed it off; still not paid
 *   confirmed → the rows are payments and count in the accounts
 *   reversed  → the whole batch was undone by reversing entries
 *
 * "approved" only appears in schools that have turned payroll approval on. The
 * step it adds is the §12 separation: the bursar prepares the run and carries
 * out the payment, and somebody else agrees to it in between. With approval off
 * a run goes draft → confirmed exactly as before, because a school that has not
 * asked for a second signature should not have its month blocked waiting for
 * one.
 */
const payrollRunSchema = new mongoose.Schema(
  {
    _id: { type: String, default: () => uuidv4() },

    schoolId: { type: String, required: true, index: true },

    /** "2026-08". A month, not a date range — payroll is monthly here. */
    periodMonth: {
      type:     String,
      required: true,
      index:    true,
      match:    [/^\d{4}-(0[1-9]|1[0-2])$/, "periodMonth must look like 2026-08"],
    },

    status: {
      type:    String,
      enum:    ["draft", "approved", "confirmed", "reversed"],
      default: "draft",
      index:   true,
    },

    /**
     * 0 for the month's payroll itself; 1, 2, … for the supplementary runs
     * that correct a confirmed month without reversing it ("November 2026 –
     * Adjustment 1"). An adjustment holds only the delta lines, positive or
     * negative, so one underpaid teacher does not cost every colleague their
     * payslip. Part of the one-live-run-per-month key below.
     */
    adjustmentNo: { type: Number, default: 0, min: 0 },
    /** The confirmed month run an adjustment corrects; null on the run itself. */
    adjustsRunId: { type: String, default: null, index: true },

    /** Snapshot of the batch, so the list does not have to re-aggregate. */
    staffCount:      { type: Number, default: 0 },
    totalGross:      { type: Number, default: 0 },
    totalDeductions: { type: Number, default: 0 },
    totalNet:        { type: Number, default: 0 },

    generatedBy: { type: String, default: null },
    generatedAt: { type: Date,   default: Date.now },
    /**
     * Who agreed to it, and never the same person who confirms it — that pair
     * is checked in payroll.service.js, not here, because a schema cannot see
     * who is making the request.
     */
    approvedBy:  { type: String, default: null },
    approvedAt:  { type: Date,   default: null },
    approvalId:  { type: String, default: null },
    confirmedBy: { type: String, default: null },
    confirmedAt: { type: Date,   default: null },
    reversedBy:  { type: String, default: null },
    reversedAt:  { type: Date,   default: null },
    reversalReason: { type: String, default: null, trim: true },

    /**
     * A draft that was thrown away rather than paid. Soft-deleted (deletedAt)
     * so the month can be generated again, with who and when kept for the
     * record. A discarded draft never had payslip numbers, so it leaves no gap.
     */
    discardedBy: { type: String, default: null },

    // ── Staff review ─────────────────────────────────────────────────────────
    /**
     * Sent to the staff on it for checking before it is approved or paid.
     * Each person sees only their own line and may raise queries until the
     * deadline (the school's settings.payroll.reviewDays after sending), or
     * until the bursar closes the review early. While the window is open, or
     * any query is unanswered, the run cannot be put up for approval or paid
     * (payroll.service assertReviewSettled). Status stays "draft" throughout,
     * so the lines remain editable — catching and fixing errors is the point.
     */
    reviewSentAt:   { type: Date,   default: null },
    reviewSentBy:   { type: String, default: null },
    reviewDeadline: { type: Date,   default: null },
    /** Closed early by the bursar; null when it simply ran to its deadline. */
    reviewClosedAt: { type: Date,   default: null },
    reviewClosedBy: { type: String, default: null },

    deletedAt: { type: Date, default: null, index: true },
  },
  {
    _id:        false,
    timestamps: true,
    toJSON:     { virtuals: true },
    toObject:   { virtuals: true },
  }
);

// One live run per month — per (month, adjustmentNo), so the month's own run
// (adjustmentNo 0) is still unique while its numbered adjustments sit beside
// it. A reversed or discarded run does not block a fresh attempt.
//
// History: the first version had no name (auto-named
// "schoolId_1_periodMonth_1"), the second was "payroll_live_per_month" keyed on
// (schoolId, periodMonth) alone. Both would refuse an adjustment run, so
// db/ensurePayrollIndexes.js builds this one at boot (autoIndex is off in
// production), backfills adjustmentNo: 0 onto older runs first, and only then
// drops the two predecessors. A NEW NAME again, for the same reason as before:
// redefining an existing name with different options raises
// IndexOptionsConflict on connect.
payrollRunSchema.index(
  { schoolId: 1, periodMonth: 1, adjustmentNo: 1 },
  {
    unique: true,
    name:   "payroll_live_per_month_v2",
    partialFilterExpression: {
      status:    { $in: ["draft", "approved", "confirmed"] },
      deletedAt: null,
    },
  }
);

payrollRunSchema.statics.LIVE_INDEX_NAME = "payroll_live_per_month_v2";
payrollRunSchema.statics.OLD_LIVE_INDEX_NAMES = [
  "schoolId_1_periodMonth_1",
  "payroll_live_per_month",
];

module.exports =
  mongoose.models.PayrollRun ||
  mongoose.model("PayrollRun", payrollRunSchema);
