// backend/src/db/models/PayrollQuery.js
"use strict";

const mongoose       = require("mongoose");
const { v4: uuidv4 } = require("uuid");

/**
 * A staff member's query about their own line on a payroll run that was sent
 * to them for review — "I was marked absent in period 3 on 12 Nov", "I
 * replaced Mr X in period 2 on 14 Nov", or anything else.
 *
 * Raised only while the run's review window is open; answered by the bursar
 * or admin. Accepting a period query on an hourly line adds the claimed
 * periods to that line (payroll.service respondToQuery), so the answer and the
 * money move together. Never deleted: a withdrawn or rejected query stays as
 * the record of what was asked.
 *
 * While any query on a run is open, the run cannot be put up for approval or
 * paid.
 */
const KINDS    = ["marked_absent", "replacement", "other"];
const STATUSES = ["open", "accepted", "rejected", "withdrawn"];

const payrollQuerySchema = new mongoose.Schema(
  {
    _id: { type: String, default: () => uuidv4() },

    schoolId: { type: String, required: true, index: true },
    runId:    { type: String, required: true, index: true },
    /** The SalaryPayment (draft line) the query is about. */
    lineId:   { type: String, required: true, index: true },
    /** Who raised it — always the line's own staff member. */
    userId:   { type: String, required: true, index: true },

    kind: { type: String, enum: KINDS, required: true },

    /** "YYYY-MM-DD" — the day the query is about, for period kinds. */
    date:       { type: String, default: null, match: [/^\d{4}-\d{2}-\d{2}$/, "date must look like 2026-11-12"] },
    periodId:   { type: String, default: null },
    /** Snapshotted, so the query still reads right if the period is renamed. */
    periodName: { type: String, default: null, trim: true },
    /** How many periods the query claims (default 1). */
    periods:    { type: Number, default: 1, min: 1, max: 20,
                  validate: { validator: Number.isInteger, message: "periods must be a whole number" } },

    /** For "replacement": the colleague whose period was covered. */
    replacedUserId:   { type: String, default: null },
    replacedUserName: { type: String, default: null, trim: true },

    message: { type: String, required: true, trim: true, maxlength: 1000 },

    status: { type: String, enum: STATUSES, default: "open", index: true },

    response:     { type: String, default: null, trim: true, maxlength: 1000 },
    respondedBy:  { type: String, default: null },
    respondedAt:  { type: Date,   default: null },
    /** Periods actually added to the line when accepted (0 when none). */
    periodsAdded: { type: Number, default: 0 },

    /** Client-generated id from an offline phone, so a resend never duplicates. */
    clientId: { type: String, default: null },
  },
  { _id: false, timestamps: true }
);

payrollQuerySchema.index({ schoolId: 1, runId: 1, status: 1 });
payrollQuerySchema.index(
  { schoolId: 1, userId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: "string" } } }
);

payrollQuerySchema.statics.KINDS    = KINDS;
payrollQuerySchema.statics.STATUSES = STATUSES;

module.exports =
  mongoose.models.PayrollQuery ||
  mongoose.model("PayrollQuery", payrollQuerySchema);
