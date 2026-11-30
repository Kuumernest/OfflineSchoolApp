// backend/scripts/check-payroll-review.js
"use strict";

/**
 * Payroll review, correction and reversal, end to end.
 *
 * What it proves:
 *   • a draft line can be edited (base, allowances, deductions, note) and the
 *     staff member's salary structure is not touched
 *   • a line can be excluded and put back; excluded lines leave the totals and
 *     are never paid or numbered
 *   • regenerate recomputes unedited lines from the structures as they stand
 *     now, keeps edited lines, adds newcomers
 *   • discard frees the month to be generated again
 *   • a draft waiting for approval cannot be changed
 *   • a confirmed run gets "Adjustment 1" holding only deltas (negative allowed),
 *     numbered from the month's sequence; the month cannot be reversed while it
 *     stands; reversing the adjustment, then the month, works
 *   • a month can be paid and reversed TWICE — the second reversal used to
 *     collide with the first on the payslip unique index
 *   • the boot index migration replaces the per-month index, so adjustments
 *     are accepted while a second month run still is not
 *
 *   node scripts/check-payroll-review.js
 */

const { stopQuietly } = require("./stopQuietly");
const mongoose = require("mongoose");

let pass = 0, fail = 0;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}: got ${a}, expected ${e}`); }
};
const rejects = async (label, promise, code) => {
  try { await promise; fail++; console.log(`  FAIL ${label}: did not throw`); }
  catch (err) {
    if (err.code === code) { pass++; console.log(`  ok   ${label}`); }
    else { fail++; console.log(`  FAIL ${label}: threw ${err.code} ${err.message}`); }
  }
};

const SCHOOL = "school-review";
const MONTH  = "2026-11";

(async () => {
  const { MongoMemoryServer } = require("mongodb-memory-server");
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 180000 } });
  await mongoose.connect(mongo.getUri(), { dbName: "payroll-review-check" });

  require("../src/db/models");
  const payroll         = require("../src/services/payroll.service");
  const { ensurePayrollIndexes } = require("../src/db/ensurePayrollIndexes");
  const User            = mongoose.model("User");
  const SalaryStructure = mongoose.model("SalaryStructure");
  const SalaryPayment   = mongoose.model("SalaryPayment");
  const PayrollRun      = mongoose.model("PayrollRun");
  const ApprovalRequest = mongoose.model("ApprovalRequest");

  // ── The index migration, from the v1 index a deployment has today ────────
  console.log("--- index migration ---");
  await PayrollRun.createCollection().catch(() => {});
  await PayrollRun.collection.dropIndexes().catch(() => {});
  await PayrollRun.collection.createIndex(
    { schoolId: 1, periodMonth: 1 },
    { unique: true, name: "payroll_live_per_month",
      partialFilterExpression: { status: { $in: ["draft", "approved", "confirmed"] }, deletedAt: null } }
  );
  await PayrollRun.collection.insertOne({
    _id: "legacy-run", schoolId: "school-legacy", periodMonth: "2026-01",
    status: "confirmed", deletedAt: null,
  });
  const quiet = { log: () => {}, error: (m) => console.log("       " + m) };
  check("migration succeeds", await ensurePayrollIndexes(quiet), true);
  const names = (await PayrollRun.collection.indexes()).map((i) => i.name);
  check("v2 index present", names.includes("payroll_live_per_month_v2"), true);
  check("v1 index dropped", names.includes("payroll_live_per_month"), false);
  check("legacy run backfilled", (await PayrollRun.findById("legacy-run").lean()).adjustmentNo, 0);
  check("migration is idempotent", await ensurePayrollIndexes(quiet), true);

  // ── Fixture: three staff ──────────────────────────────────────────────────
  for (const [id, name] of [["u-a", "Ada"], ["u-b", "Ben"], ["u-c", "Cy"], ["u-d", "Dee"]]) {
    await User.create({
      _id: id, name, email: `${id}@example.test`, password: "check-only-password",
      role: "teacher", schoolId: SCHOOL, isActive: true,
    });
  }
  const from = new Date(Date.UTC(2026, 0, 1));
  await SalaryStructure.create([
    { schoolId: SCHOOL, userId: "u-a", baseAmount: 100000, effectiveFrom: from,
      allowances: [{ code: "TRANSPORT", label: "Transport", amount: 10000 }] },
    { schoolId: SCHOOL, userId: "u-b", baseAmount: 0, effectiveFrom: from },
    { schoolId: SCHOOL, userId: "u-c", baseAmount: 80000, effectiveFrom: from,
      deductions: [{ code: "CNPS", label: "CNPS", amount: 3000 }] },
  ]);

  // ── Draft review ──────────────────────────────────────────────────────────
  console.log("--- draft review ---");
  let { run } = await payroll.generateRun({ schoolId: SCHOOL, periodMonth: MONTH, generatedBy: "u-admin" });
  const runId = String(run._id);
  check("generated net", run.totalNet, 110000 + 0 + 77000);

  const lineOf = async (uid, rid = runId) =>
    SalaryPayment.findOne({ runId: rid, userId: uid, deletedAt: null }).lean();

  const ben = await lineOf("u-b");
  const edited = await payroll.editLine({
    schoolId: SCHOOL, runId, lineId: ben._id, editedBy: "u-admin",
    patch: { baseAmount: 90000, deductions: [{ label: "Advance", amount: 5000 }], note: "Salary missing in record" },
  });
  check("edited line net", edited.line.net, 85000);
  check("edited line marked", !!edited.line.editedAt, true);
  check("run total follows edit", edited.run.totalNet, 110000 + 85000 + 77000);
  const benStructure = await SalaryStructure.findOne({ userId: "u-b" }).lean();
  check("structure untouched", benStructure.baseAmount, 0);
  await rejects("negative base refused on a month run",
    payroll.editLine({ schoolId: SCHOOL, runId, lineId: ben._id, patch: { baseAmount: -1 } }), "VALIDATION_ERROR");
  await rejects("fractional amount refused",
    payroll.editLine({ schoolId: SCHOOL, runId, lineId: ben._id, patch: { baseAmount: 10.5 } }), "VALIDATION_ERROR");

  const cy = await lineOf("u-c");
  let ex = await payroll.setLineExcluded({ schoolId: SCHOOL, runId, lineId: cy._id, excluded: true });
  check("exclude drops from totals", [ex.run.staffCount, ex.run.totalNet], [2, 195000]);
  ex = await payroll.setLineExcluded({ schoolId: SCHOOL, runId, lineId: cy._id, excluded: false });
  check("include restores totals", [ex.run.staffCount, ex.run.totalNet], [3, 272000]);
  await payroll.setLineExcluded({ schoolId: SCHOOL, runId, lineId: cy._id, excluded: true });

  // Fix Ada's salary in the record, add Dee, regenerate.
  await SalaryStructure.updateOne({ userId: "u-a" }, { $set: { baseAmount: 120000 } });
  await SalaryStructure.create({ schoolId: SCHOOL, userId: "u-d", baseAmount: 50000, effectiveFrom: from });
  const regen = await payroll.regenerateRun({ schoolId: SCHOOL, runId });
  check("regenerate counts", [regen.recomputed, regen.kept, regen.added, regen.removed], [2, 1, 1, 0]);
  check("unedited line recomputed", (await lineOf("u-a")).net, 130000);
  check("edited line kept", (await lineOf("u-b")).net, 85000);
  check("exclusion kept through regenerate", (await lineOf("u-c")).excluded, true);
  check("regenerated totals", [regen.run.staffCount, regen.run.totalNet], [3, 130000 + 85000 + 50000]);

  // Approval pending → frozen.
  await ApprovalRequest.create({
    schoolId: SCHOOL, kind: "payroll", targetId: runId, amount: 1, status: "pending",
    requestedBy: "u-admin", summary: "check",
  });
  await rejects("edit refused while approval pending",
    payroll.editLine({ schoolId: SCHOOL, runId, lineId: ben._id, patch: { baseAmount: 1 } }), "APPROVAL_PENDING");
  await rejects("discard refused while approval pending",
    payroll.discardRun({ schoolId: SCHOOL, runId }), "APPROVAL_PENDING");
  await ApprovalRequest.collection.updateMany({}, { $set: { status: "cancelled" } });

  // Discard → month free again.
  await payroll.discardRun({ schoolId: SCHOOL, runId, discardedBy: "u-admin" });
  check("discarded run hidden", await PayrollRun.countDocuments({ _id: runId, deletedAt: null }), 0);
  check("discarded lines hidden", await SalaryPayment.countDocuments({ runId, deletedAt: null }), 0);
  ({ run } = await payroll.generateRun({ schoolId: SCHOOL, periodMonth: MONTH }));
  const run2 = String(run._id);
  check("month generatable after discard", run.staffCount, 4);
  await rejects("second live month run still refused",
    payroll.generateRun({ schoolId: SCHOOL, periodMonth: MONTH }).catch((e) => { throw Object.assign(e, { code: e.code === 11000 ? "DUP" : e.code }); }),
    "DUP");

  // ── Confirm with an exclusion ─────────────────────────────────────────────
  console.log("--- confirm ---");
  await payroll.setLineExcluded({ schoolId: SCHOOL, runId: run2, lineId: (await lineOf("u-b", run2))._id, excluded: true });
  const conf = await payroll.confirmRun({ schoolId: SCHOOL, runId: run2, method: "bank", confirmedBy: "u-admin" });
  check("excluded line not paid", conf.paid, 3);
  const benAfter = await lineOf("u-b", run2);
  check("excluded line has no number", [benAfter.status, benAfter.payslipNo], ["draft", null]);
  await rejects("confirmed line not editable",
    payroll.editLine({ schoolId: SCHOOL, runId: run2, lineId: benAfter._id, patch: { baseAmount: 1 } }), "NOT_DRAFT");
  await rejects("confirmed run not discardable",
    payroll.discardRun({ schoolId: SCHOOL, runId: run2 }), "NOT_DRAFT");

  // ── Adjustment ────────────────────────────────────────────────────────────
  console.log("--- adjustment ---");
  const { run: adj } = await payroll.createAdjustment({ schoolId: SCHOOL, runId: run2 });
  const adjId = String(adj._id);
  check("adjustment numbered 1", [adj.adjustmentNo, adj.periodMonth, adj.adjustsRunId], [1, MONTH, run2]);
  await rejects("second open adjustment refused",
    payroll.createAdjustment({ schoolId: SCHOOL, runId: run2 }), "ADJUSTMENT_OPEN");
  await rejects("confirming an empty adjustment refused",
    payroll.confirmRun({ schoolId: SCHOOL, runId: adjId }), "NO_LINES");
  await payroll.addLine({ schoolId: SCHOOL, runId: adjId, userId: "u-b",
    patch: { baseAmount: 90000, note: "Excluded in error" } });
  const add2 = await payroll.addLine({ schoolId: SCHOOL, runId: adjId, userId: "u-a",
    patch: { allowances: [{ label: "Transport overpaid", amount: -2000 }] } });
  check("negative delta allowed", add2.line.net, -2000);
  check("adjustment totals", [add2.run.staffCount, add2.run.totalNet], [2, 88000]);
  await rejects("duplicate person refused",
    payroll.addLine({ schoolId: SCHOOL, runId: adjId, userId: "u-a" }), "LINE_EXISTS");
  await rejects("staff from another school refused",
    payroll.addLine({ schoolId: SCHOOL, runId: adjId, userId: "nobody" }), "VALIDATION_ERROR");
  await rejects("adjustment cannot be regenerated",
    payroll.regenerateRun({ schoolId: SCHOOL, runId: adjId }), "IS_ADJUSTMENT");
  const adjConf = await payroll.confirmRun({ schoolId: SCHOOL, runId: adjId, confirmedBy: "u-admin" });
  check("adjustment paid", adjConf.paid, 2);
  const adjNos = (await SalaryPayment.find({ runId: adjId }).lean()).map((p) => p.payslipNo).sort();
  check("adjustment continues the month's numbering", adjNos, [`PSL-${MONTH}-0004`, `PSL-${MONTH}-0005`]);

  await rejects("month not reversible while adjustment stands",
    payroll.reverseRun({ schoolId: SCHOOL, runId: run2, reason: "x" }), "HAS_ADJUSTMENTS");

  // ── Reversal, twice over ──────────────────────────────────────────────────
  console.log("--- reversal ---");
  await payroll.reverseRun({ schoolId: SCHOOL, runId: adjId, reason: "wrong", reversedBy: "u-admin" });
  const rev = await payroll.reverseRun({ schoolId: SCHOOL, runId: run2, reason: "redo", reversedBy: "u-admin" });
  check("month reversed", [rev.run.status, rev.reversed, rev.run.reversalReason], ["reversed", 3, "redo"]);
  const reversedRun = await PayrollRun.findById(run2).lean();
  check("reversed run kept for audit", [reversedRun.deletedAt, !!reversedRun.reversedAt, reversedRun.reversedBy], [null, true, "u-admin"]);

  const sumNet = async () => (await SalaryPayment.aggregate([
    { $match: { schoolId: SCHOOL, deletedAt: null, status: { $ne: "draft" } } },
    { $group: { _id: null, t: { $sum: "$net" } } },
  ]))[0]?.t ?? 0;
  check("payroll nets to zero after both reversals", await sumNet(), 0);

  // Again: generate, confirm, reverse the same month.
  ({ run } = await payroll.generateRun({ schoolId: SCHOOL, periodMonth: MONTH }));
  await payroll.confirmRun({ schoolId: SCHOOL, runId: String(run._id) });
  const again = await payroll.reverseRun({ schoolId: SCHOOL, runId: String(run._id), reason: "again" });
  check("second reversal of the same month succeeds", again.run.status, "reversed");
  check("still nets to zero", await sumNet(), 0);

  const adj2 = await PayrollRun.find({ adjustsRunId: run2 }).lean();
  check("reversed adjustment still listed", adj2.map((r) => r.status), ["reversed"]);

  await mongoose.disconnect();
  await stopQuietly(mongo);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
