// backend/src/db/ensurePayrollIndexes.js
"use strict";

/**
 * The one-live-payroll-run-per-month index, at boot.
 *
 * Payroll adjustments ("November 2026 – Adjustment 1") are a second live run
 * for a month that already has one, so the index that enforced "one live run
 * per month" had to grow a third key: (schoolId, periodMonth, adjustmentNo).
 * The month's own run has adjustmentNo 0 and is still unique.
 *
 * Steps, each a no-op once done:
 *
 *   1. backfill adjustmentNo: 0 onto runs written before the field existed —
 *      otherwise they index as null, and a null and a 0 for the same month
 *      would not collide, letting a second month run through;
 *   2. build "payroll_live_per_month_v2" (autoIndex is off in production);
 *   3. only once (2) is in place, drop the two predecessors, which would
 *      otherwise refuse every adjustment run.
 *
 * Never fatal: if the build fails (two live runs for a month already stored),
 * the server still starts with the old indexes intact — month runs stay
 * protected, adjustments are refused until the duplicate is resolved — and the
 * failure is said loudly. scripts/fix-payroll-index.js runs the same thing by
 * hand with a --dry-run.
 */

const mongoose = require("mongoose");
require("./models/PayrollQuery");

const KEY = { schoolId: 1, periodMonth: 1, adjustmentNo: 1 };

const isRight = (ix, name) =>
  ix?.name === name &&
  Boolean(ix.unique) &&
  JSON.stringify(ix.key) === JSON.stringify(KEY);

/**
 * @param {{ dryRun?: boolean, log?: Function, error?: Function }} [opts]
 * @returns {Promise<boolean>} whether the v2 index is in place afterwards
 */
async function ensurePayrollIndexes({ dryRun = false, log = console.log, error = console.error } = {}) {
  const PayrollRun = mongoose.model("PayrollRun");
  const coll = PayrollRun.collection;
  const NAME = PayrollRun.LIVE_INDEX_NAME;

  // Staff payroll queries: a new collection, so its indexes (including the
  // unique one that stops an offline phone's resend creating a second query)
  // can be built without meeting conflicting data.
  if (!dryRun) {
    await mongoose.model("PayrollQuery").createIndexes()
      .catch((err) => error(`[indexes] payrollqueries: ${err.message}`));
  }

  const missing = await coll.countDocuments({ adjustmentNo: { $exists: false } });
  if (missing) {
    log(`[indexes] payrollruns: ${missing} run(s) without adjustmentNo${dryRun ? " (would backfill 0)" : " → 0"}`);
    if (!dryRun) await coll.updateMany({ adjustmentNo: { $exists: false } }, { $set: { adjustmentNo: 0 } });
  }

  let live = await coll.indexes().catch(() => []);
  let ready = live.some((ix) => isRight(ix, NAME));

  if (!ready) {
    if (dryRun) {
      log(`[indexes] payrollruns: would build ${NAME}`);
    } else {
      try {
        await PayrollRun.collection.createIndex(KEY, {
          unique: true,
          name:   NAME,
          partialFilterExpression: {
            status:    { $in: ["draft", "approved", "confirmed"] },
            deletedAt: null,
          },
        });
        ready = true;
        log(`[indexes] payrollruns: built ${NAME} ✅`);
      } catch (err) {
        error(
          `[indexes] payrollruns: could not build ${NAME} — ${err.message}. ` +
          "The previous index stays, so payroll adjustments will be refused " +
          "until two live runs for the same month are resolved."
        );
        return false;
      }
    }
  }

  live = await coll.indexes().catch(() => []);
  for (const old of PayrollRun.OLD_LIVE_INDEX_NAMES) {
    if (!live.some((ix) => ix.name === old)) continue;
    if (dryRun || !ready) {
      log(`[indexes] payrollruns: would drop ${old}`);
      continue;
    }
    try {
      await coll.dropIndex(old);
      log(`[indexes] payrollruns: dropped ${old}`);
    } catch (err) {
      error(`[indexes] payrollruns: could not drop ${old} — ${err.message}`);
    }
  }
  return ready;
}

module.exports = { ensurePayrollIndexes };
