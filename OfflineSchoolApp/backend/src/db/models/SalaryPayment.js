// backend/src/db/models/SalaryPayment.js
"use strict";

const mongoose       = require("mongoose");
const { v4: uuidv4 } = require("uuid");

/**
 * One payslip.
 *
 * The components are SNAPSHOTTED here, not looked up from SalaryStructure when
 * the payslip is read. When someone gets a raise next term, last term's payslip
 * must still show what was actually paid — a payslip that changes retroactively
 * because a structure was edited is worse than no payslip at all.
 *
 * Corrections follow the fee ledger: a reversal is a new row with the opposite
 * sign, never an edit.
 */

const lineSchema = new mongoose.Schema(
  {
    code:   { type: String, required: true, trim: true },
    label:  { type: String, required: true, trim: true },
    amount: { type: Number, required: true },
  },
  { _id: false }
);

const salaryPaymentSchema = new mongoose.Schema(
  {
    _id: { type: String, default: () => uuidv4() },

    schoolId: { type: String, required: true, index: true },
    userId:   { type: String, required: true, index: true },
    runId:    { type: String, default: null, index: true },

    periodMonth: { type: String, required: true, index: true },

    /** Which structure produced this, for tracing a query about the figure. */
    structureId: { type: String, default: null },

    // ── Snapshot ─────────────────────────────────────────────────────────────
    payType: {
      type:    String,
      enum:    ["monthly", "hourly"],
      default: "monthly",
    },
    baseAmount:      { type: Number, default: 0 },
    allowances:      { type: [lineSchema], default: [] },
    deductions:      { type: [lineSchema], default: [] },
    gross:           { type: Number, default: 0 },
    totalDeductions: { type: Number, default: 0 },

    /**
     * Hourly pay only — null on a monthly payslip. Both are snapshotted with
     * the amounts: the rate answers "what were they paid per hour", and the
     * hours answer "where did 162.5 come from" without re-reading attendance,
     * which could have been edited since.
     */
    hoursWorked: { type: Number, default: null },
    hourlyRate:  { type: Number, default: null },
    /**
     * Hourly pay from the timetable: the periods taught that month (each
     * timetabled period on a day marked present, or on a late day the periods
     * starting after check-in). One period is paid as one hour, so
     * hoursWorked equals it. Null on monthly payslips and on hourly payslips
     * issued before pay was counted in periods — those hours came from
     * check-in/check-out times.
     */
    periodsTaught: { type: Number, default: null },

    /**
     * What was actually paid. Negative on a reversal, so summing the column
     * nets corrections off without a special case.
     */
    net: {
      type:     Number,
      required: true,
      validate: {
        validator: Number.isInteger,
        message:   "Amounts are whole XAF — the currency has no minor unit",
      },
    },

    status: {
      type:    String,
      enum:    ["draft", "paid", "reversed"],
      default: "draft",
      index:   true,
    },

    method: {
      type:    String,
      enum:    ["cash", "mobile_money", "bank", "cheque", "other"],
      default: "bank",
    },
    reference: { type: String, default: null, trim: true },

    /** Assigned when the run is confirmed, never while it is a draft. */
    payslipNo: { type: String, default: null, index: true },

    paidAt: { type: Date,   default: null },
    paidBy: { type: String, default: null },

    // ── Draft review ─────────────────────────────────────────────────────────
    /**
     * Left off this run by the person reviewing it. Only possible while the
     * run is a draft; an excluded row is never paid, never numbered and never
     * counted in the run's totals, and it stays visible (status "draft") so a
     * confirmed run still shows who was deliberately left out.
     */
    excluded:   { type: Boolean, default: false },
    /**
     * Set when somebody changed the figures by hand (or added the row by
     * hand). The change lives on this payslip only — the staff member's
     * salary structure is never touched — and "regenerate" leaves edited rows
     * alone rather than overwrite a correction somebody made on purpose.
     */
    editedAt:   { type: Date,   default: null },
    editedBy:   { type: String, default: null },
    note:       { type: String, default: null, trim: true, maxlength: 500 },

    reversesId:     { type: String, default: null, index: true },
    reversedById:   { type: String, default: null },
    reversalReason: { type: String, default: null, trim: true },

    deletedAt: { type: Date, default: null, index: true },
  },
  {
    _id:        false,
    timestamps: true,
    toJSON:     { virtuals: true },
    toObject:   { virtuals: true },
  }
);

// A person is paid once per month per run. Drafts are included: generating the
// same month twice must not produce two payslips for the same person.
salaryPaymentSchema.index(
  { schoolId: 1, userId: 1, periodMonth: 1, runId: 1 },
  { unique: true, partialFilterExpression: { deletedAt: null } }
);
salaryPaymentSchema.index({ schoolId: 1, periodMonth: 1, status: 1 });
salaryPaymentSchema.index(
  { schoolId: 1, payslipNo: 1 },
  { unique: true, partialFilterExpression: { payslipNo: { $type: "string" } } }
);


// The change feed's page (GET /api/sync/changes, config/syncFeed.js): filtered
// on schoolId and a keyset of (updatedAt, _id), sorted the same way. Without
// this the planner walked the school's rows in full for every page and every
// idle poll, examining N documents to return none (docs/37). The mobile pull
// (updatedAt >= since) is served by the same prefix.
salaryPaymentSchema.index({ schoolId: 1, updatedAt: 1, _id: 1 });
module.exports =
  mongoose.models.SalaryPayment ||
  mongoose.model("SalaryPayment", salaryPaymentSchema);
