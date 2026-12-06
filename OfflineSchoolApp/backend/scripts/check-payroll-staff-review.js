// backend/scripts/check-payroll-staff-review.js
"use strict";

/**
 * Payroll review by staff, end to end.
 *
 * What it proves:
 *   • the review period is a school setting (1–14 days, default 3) and sets
 *     the deadline
 *   • a draft never sent is invisible to staff; once sent, each person sees
 *     only their own line — never a colleague's, never the bursar's note
 *   • queries: only on one's own line, only while the review is open, period
 *     kinds need a day inside the month, a replacement names a colleague, an
 *     offline resend with the same clientId never makes a second query
 *   • approval and payment are refused while the window is open or any query
 *     is unanswered; closing early is refused while a query is open
 *   • accepting a period query on an hourly line adds the periods at the
 *     rate; rejecting needs a reason; a monthly line's pay is untouched
 *   • over HTTP: a pupil is refused, and another teacher's line answers 404
 *
 *   node scripts/check-payroll-staff-review.js
 */

const { stopQuietly } = require("./stopQuietly");
const mongoose = require("mongoose");
const express  = require("express");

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

const SCHOOL = "6650a1b2c3d4e5f601234567";
const MONTH  = "2026-11";

(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-secret";
  const { MongoMemoryServer } = require("mongodb-memory-server");
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 180000 } });
  await mongoose.connect(mongo.getUri(), { dbName: "payroll-staff-review-check" });

  require("../src/db/models");
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  const payroll = require("../src/services/payroll.service");
  const User = mongoose.model("User"), School = mongoose.model("School");
  const SalaryStructure = mongoose.model("SalaryStructure");
  const SalaryPayment = mongoose.model("SalaryPayment");
  const PayrollRun = mongoose.model("PayrollRun");
  const PayrollQuery = mongoose.model("PayrollQuery");

  await School.collection.insertOne({ _id: new mongoose.Types.ObjectId(SCHOOL), name: "Review School", settings: {} });
  for (const [id, name, role] of [["t-hour", "Hana", "teacher"], ["t-month", "Musa", "teacher"],
                                   ["t-other", "Oti", "teacher"], ["u-bursar", "Bea", "bursar"],
                                   ["s-pupil", "Pupil", "student"]]) {
    await User.collection.insertOne({ _id: id, name, email: `${id}@example.test`, role, schoolId: SCHOOL, isActive: true });
  }
  await mongoose.model("Period").collection.insertOne({
    _id: "p3", schoolId: SCHOOL, name: "Period 3", startTime: "09:30", endTime: "10:30",
    isActive: true, isBreak: false, deletedAt: null,
  });
  const from = new Date(Date.UTC(2026, 0, 1));
  await SalaryStructure.create([
    { schoolId: SCHOOL, userId: "t-hour", payType: "hourly", baseAmount: 2000, effectiveFrom: from },
    { schoolId: SCHOOL, userId: "t-month", baseAmount: 100000, effectiveFrom: from },
  ]);

  // ── Setting ───────────────────────────────────────────────────────────────
  console.log("--- review period setting ---");
  check("default is 3 days", await payroll.reviewDaysFor(SCHOOL), 3);
  await School.updateOne({ _id: SCHOOL }, { $set: { "settings.payroll.reviewDays": 5 } });
  check("school setting is read", await payroll.reviewDaysFor(SCHOOL), 5);

  // ── Generate, then visibility before sending ──────────────────────────────
  const { run } = await payroll.generateRun({ schoolId: SCHOOL, periodMonth: MONTH });
  const runId = String(run._id);
  const hourLine  = await SalaryPayment.findOne({ runId, userId: "t-hour" }).lean();
  const monthLine = await SalaryPayment.findOne({ runId, userId: "t-month" }).lean();
  await SalaryPayment.updateOne({ _id: monthLine._id }, { $set: { note: "internal bursar note" } });

  console.log("--- visibility ---");
  check("an unsent draft is invisible to staff",
    (await payroll.listMyPayroll({ schoolId: SCHOOL, userId: "t-hour" })).length, 0);

  const t0 = new Date("2026-11-30T08:00:00Z");
  const sent = await payroll.sendForReview({ schoolId: SCHOOL, runId, sentBy: "u-bursar", now: t0 });
  check("deadline is the setting's days after sending",
    new Date(sent.run.reviewDeadline).toISOString(), "2026-12-05T08:00:00.000Z");
  check("review is open", payroll.reviewState(sent.run, t0), "open");
  await rejects("sending twice while open is refused",
    payroll.sendForReview({ schoolId: SCHOOL, runId, now: t0 }), "REVIEW_OPEN");

  const mine = await payroll.listMyPayroll({ schoolId: SCHOOL, userId: "t-month", now: t0 });
  check("staff see exactly their own line", mine.map((m) => m.line._id), [String(monthLine._id)]);
  check("the bursar's note is never shown", "note" in mine[0].line, false);
  check("the run's review state travels with it", mine[0].run.reviewState, "open");
  check("someone with no line sees nothing",
    (await payroll.listMyPayroll({ schoolId: SCHOOL, userId: "t-other", now: t0 })).length, 0);

  // ── Queries ───────────────────────────────────────────────────────────────
  console.log("--- raising queries ---");
  const raise = (userId, lineId, body, now = t0) =>
    payroll.raiseQuery({ schoolId: SCHOOL, userId, lineId, body, now });

  await rejects("a query on a colleague's line answers not found",
    raise("t-other", hourLine._id, { kind: "other", message: "x" }), "NOT_FOUND");
  await rejects("a period query needs a day in the month",
    raise("t-hour", hourLine._id, { kind: "marked_absent", date: "2026-10-12" }), "VALIDATION_ERROR");
  await rejects("a replacement must name a colleague",
    raise("t-hour", hourLine._id, { kind: "replacement", date: "2026-11-14" }), "VALIDATION_ERROR");
  await rejects("'other' needs a description",
    raise("t-hour", hourLine._id, { kind: "other" }), "VALIDATION_ERROR");

  const q1 = (await raise("t-hour", hourLine._id,
    { kind: "marked_absent", date: "2026-11-12", periodId: "p3", clientId: "phone-1" })).query;
  check("period name snapshotted, message composed",
    [q1.periodName, q1.message], ["Period 3", "I was marked absent but taught (2026-11-12, Period 3)"]);
  const again = await raise("t-hour", hourLine._id,
    { kind: "marked_absent", date: "2026-11-12", clientId: "phone-1" });
  check("an offline resend returns the same query", [again.duplicate, String(again.query._id)], [true, String(q1._id)]);
  const q2 = (await raise("t-hour", hourLine._id,
    { kind: "replacement", date: "2026-11-14", replacedUserId: "t-other", periods: 2 })).query;
  check("replacement snapshots the colleague", q2.replacedUserName, "Oti");
  const q3 = (await raise("t-month", monthLine._id,
    { kind: "marked_absent", date: "2026-11-03" })).query;

  // ── The gate ──────────────────────────────────────────────────────────────
  console.log("--- approval and payment wait ---");
  const fresh = async () => PayrollRun.findById(runId).lean();
  await rejects("payment refused while the window is open",
    payroll.confirmRun({ schoolId: SCHOOL, runId, checkAt: t0 }), "REVIEW_OPEN");
  await rejects("closing early refused while queries are open",
    payroll.closeReview({ schoolId: SCHOOL, runId, now: t0 }), "QUERIES_OPEN");

  // ── Answers ───────────────────────────────────────────────────────────────
  console.log("--- answering ---");
  await rejects("rejecting needs a reason",
    payroll.respondToQuery({ schoolId: SCHOOL, runId, queryId: q2._id, decision: "reject" }), "REASON_REQUIRED");
  const before = (await SalaryPayment.findById(hourLine._id).lean());
  const acc = await payroll.respondToQuery({ schoolId: SCHOOL, runId, queryId: q1._id, decision: "accept", respondedBy: "u-bursar" });
  check("accepting adds the period at the rate",
    [acc.line.periodsTaught - before.periodsTaught, acc.line.baseAmount - before.baseAmount], [1, 2000]);
  check("the line is marked edited with a note", [!!acc.line.editedAt, /Query accepted: \+1 period/.test(acc.line.note)], [true, true]);
  const acc2 = await payroll.respondToQuery({ schoolId: SCHOOL, runId, queryId: q2._id, decision: "accept", periods: 1 });
  check("the bursar can accept fewer periods than claimed", acc2.query.periodsAdded, 1);
  const acc3 = await payroll.respondToQuery({ schoolId: SCHOOL, runId, queryId: q3._id, decision: "reject", response: "Register shows you absent" });
  check("a rejected query keeps the reason", [acc3.query.status, acc3.query.response], ["rejected", "Register shows you absent"]);
  check("run total follows accepted queries", (await fresh()).totalNet, 100000 + 2000 * 2);
  await rejects("an answered query cannot be answered again",
    payroll.respondToQuery({ schoolId: SCHOOL, runId, queryId: q1._id, decision: "reject", response: "x" }), "ALREADY_ANSWERED");

  const q4 = (await raise("t-month", monthLine._id, { kind: "other", message: "Transport allowance missing" })).query;
  const wd = await payroll.withdrawQuery({ schoolId: SCHOOL, userId: "t-month", queryId: q4._id });
  check("staff can withdraw their own open query", wd.query.status, "withdrawn");
  await rejects("but not someone else's",
    payroll.withdrawQuery({ schoolId: SCHOOL, userId: "t-hour", queryId: q3._id }), "NOT_FOUND");

  await payroll.closeReview({ schoolId: SCHOOL, runId, closedBy: "u-bursar", now: t0 });
  check("closed early", payroll.reviewState(await fresh()), "closed");
  await rejects("no queries once the review is closed",
    raise("t-hour", hourLine._id, { kind: "other", message: "late" }), "REVIEW_CLOSED");

  const paid = await payroll.confirmRun({ schoolId: SCHOOL, runId });
  check("payment goes through once settled", paid.paid, 2);
  const after = await payroll.listMyPayroll({ schoolId: SCHOOL, userId: "t-hour" });
  check("staff see the confirmed payslip with its number and their answered queries",
    [after[0].run.status, !!after[0].line.payslipNo, after[0].queries.map((q) => q.status)],
    ["confirmed", true, ["accepted", "accepted"]]);

  // A deadline that passes with a query still open: payment still waits.
  const { run: adj } = await payroll.createAdjustment({ schoolId: SCHOOL, runId });
  await payroll.addLine({ schoolId: SCHOOL, runId: String(adj._id), userId: "t-month", patch: { baseAmount: 500 } });
  const adjLine = await SalaryPayment.findOne({ runId: String(adj._id) }).lean();
  await payroll.sendForReview({ schoolId: SCHOOL, runId: String(adj._id), now: t0 });
  await raise("t-month", adjLine._id, { kind: "other", message: "should be 1000" });
  await PayrollRun.updateOne({ _id: adj._id }, { $set: { reviewDeadline: new Date(Date.now() - 1000) } });
  await rejects("deadline passed but a query is open: payment still refused",
    payroll.confirmRun({ schoolId: SCHOOL, runId: String(adj._id) }), "QUERIES_OPEN");

  // ── HTTP ──────────────────────────────────────────────────────────────────
  console.log("--- over HTTP ---");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.get("x-user");
    req.user = { _id: id, schoolId: SCHOOL, role: id === "s-pupil" ? "student" : "teacher" };
    next();
  });
  app.use("/api/my-payroll", require("../src/routes/myPayroll.routes"));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/my-payroll`;
  const call = (user, path, init = {}) => fetch(base + path, {
    ...init, headers: { "content-type": "application/json", "x-user": user, ...(init.headers ?? {}) },
  });

  check("a pupil is refused", (await call("s-pupil", "/")).status, 403);
  const list = await (await call("t-hour", "/")).json();
  check("a teacher lists their own lines", list.data.every((d) => d.line && d.run), true);
  const r404 = await call("t-other", `/lines/${adjLine._id}/queries`, {
    method: "POST", body: JSON.stringify({ kind: "other", message: "x" }),
  });
  check("another teacher's line answers 404", r404.status, 404);
  const opts = await (await call("t-hour", "/form-options")).json();
  check("form options list periods and colleagues, not oneself",
    [opts.data.periods.map((p) => p.name), opts.data.colleagues.some((c) => c._id === "t-hour")],
    [["Period 3"], false]);
  server.close();

  check("five queries stored — the resend made none", await PayrollQuery.countDocuments({ schoolId: SCHOOL }), 5);

  await mongoose.disconnect();
  await stopQuietly(mongo);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
