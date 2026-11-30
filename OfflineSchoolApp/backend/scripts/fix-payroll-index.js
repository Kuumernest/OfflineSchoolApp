// backend/scripts/fix-payroll-index.js
"use strict";

/**
 * Bring the "one live payroll run per month" index up to date, by hand.
 *
 * History:
 *   v0  "schoolId_1_periodMonth_1"   (auto-named; draft + confirmed only)
 *   v1  "payroll_live_per_month"      (adds "approved")
 *   v2  "payroll_live_per_month_v2"   (adds adjustmentNo to the key, so a
 *                                      confirmed month can carry numbered
 *                                      adjustment runs beside it)
 *
 * The server does this itself at every boot (src/db/ensurePayrollIndexes.js);
 * this script is the same routine with a --dry-run and a duplicate report in
 * front, for an operator who wants to see it first.
 *
 * Safe to run more than once.
 *
 *   node scripts/fix-payroll-index.js --dry-run
 *   node scripts/fix-payroll-index.js
 */

require("dotenv").config();

const mongoose        = require("mongoose");
const connectDatabase = require("../src/config/database");
const PayrollRun      = require("../src/db/models/PayrollRun");
const { ensurePayrollIndexes } = require("../src/db/ensurePayrollIndexes");

const DRY_RUN = process.argv.includes("--dry-run");

const main = async () => {
  await connectDatabase();
  console.log(DRY_RUN ? "\nDRY RUN — nothing will change\n" : "\nApplying\n");

  // Before building the wider constraint, check the data satisfies it, so a
  // failure is reported with the offending runs rather than as a bare E11000.
  const dupes = await PayrollRun.aggregate([
    { $match: { deletedAt: null, status: { $in: ["draft", "approved", "confirmed"] } } },
    {
      $group: {
        _id: {
          schoolId:     "$schoolId",
          periodMonth:  "$periodMonth",
          adjustmentNo: { $ifNull: ["$adjustmentNo", 0] },
        },
        n:      { $sum: 1 },
        ids:    { $push: "$_id" },
        states: { $push: "$status" },
      },
    },
    { $match: { n: { $gt: 1 } } },
    { $limit: 20 },
  ]);

  if (dupes.length) {
    console.error(
      `Refusing to continue: ${dupes.length} school/month pair(s) already have ` +
      "more than one live payroll run. Reverse or discard the extras first.\n"
    );
    for (const d of dupes) {
      console.error(
        `  ${d._id.schoolId} ${d._id.periodMonth} #${d._id.adjustmentNo} -> ` +
        `${d.ids.map((id, n) => `${id} (${d.states[n]})`).join(", ")}`
      );
    }
    process.exitCode = 1;
    await mongoose.disconnect();
    return;
  }

  const ready = await ensurePayrollIndexes({ dryRun: DRY_RUN });
  if (!DRY_RUN && !ready) process.exitCode = 1;
  console.log("");
  await mongoose.disconnect();
};

main().catch(async (err) => {
  console.error("\nFailed:", err.message);
  process.exitCode = 1;
  try { await mongoose.disconnect(); } catch { /* already closed */ }
});
