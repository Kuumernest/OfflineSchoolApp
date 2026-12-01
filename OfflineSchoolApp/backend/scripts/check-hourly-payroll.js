// backend/scripts/check-hourly-payroll.js
"use strict";

/**
 * Assert hourly pay, end to end from the timetable and the staff register to
 * reversal.
 *
 * Hourly staff are paid by PERIODS TAUGHT: each timetabled period on a day
 * the register marks them present counts as one hour at their rate; on a day
 * marked late, only the periods starting at or after check-in. Check-in and
 * check-out hours no longer decide pay.
 *
 * Spins up mongodb-memory-server like check-approvals.js, so it needs no
 * external MongoDB and touches nothing real.
 *
 * What it proves:
 *   • the time parser accepts what the marking screen writes and refuses
 *     what it cannot mean                                     (no DB needed)
 *   • one record pays: present → every period; late → periods from check-in;
 *     late with no check-in → every period; absent → none     (no DB needed)
 *   • over a month: breaks, inactive or deleted periods, deleted slots and
 *     deleted classes pay nothing; a present day with no timetable pays
 *     nothing; another month's days do not leak in
 *   • a monthly structure ignores all of it
 *   • the payslip snapshots payType, periodsTaught, hoursWorked and the rate,
 *     and a reversal mirrors them without recomputing
 *
 *   node scripts/check-hourly-payroll.js
 */

const { stopQuietly } = require("./stopQuietly");

const mongoose = require("mongoose");

require("../src/db/models");
const payroll = require("../src/services/payroll.service");

const SalaryStructure = require("../src/db/models/SalaryStructure");
const SalaryPayment   = require("../src/db/models/SalaryPayment");
const {
  TeacherAttendance,
} = require("../src/db/models/Attendance");

let pass = 0, fail = 0;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; }
  else { fail++; console.log(`  FAIL ${label}: got ${a}, expected ${e}`); }
};

const SCHOOL   = "school-hourly";
const TEACHER  = "user-hourly-teacher";
const FIXED    = "user-fixed-teacher";
const MONTH    = "2026-08";

const att = (id, teacherId, date, status, checkIn, checkOut) => ({
  _id: id, schoolId: SCHOOL, teacherId, date, status,
  checkInTime: checkIn, checkOutTime: checkOut,
});

const main = async () => {
  // ── The pure pieces, no database ──────────────────────────────────────────
  console.log("--- the time parser ---");

  check("a plain HH:MM",          payroll.timeToMinutes("07:30"),    450);
  check("seconds are tolerated",  payroll.timeToMinutes("07:30:15"), 450);
  check("single-digit hour",      payroll.timeToMinutes("7:05"),     425);
  check("empty is not zero",      payroll.timeToMinutes(""),         null);
  check("garbage is null",        payroll.timeToMinutes("morning"),  null);
  check("25:00 is not a time",    payroll.timeToMinutes("25:00"),    null);
  check("missing is null",        payroll.timeToMinutes(null),       null);

  console.log("--- one attendance record ---");

  const day = [
    { periodId: "p1", startTime: "07:30" },
    { periodId: "p2", startTime: "08:30" },
    { periodId: "p3", startTime: "09:30" },
  ];
  check("present pays every timetabled period",
    payroll.periodsForDay({ status: "present", checkInTime: "10:00" }, day), 3);
  check("late pays only periods starting at or after check-in",
    payroll.periodsForDay({ status: "late", checkInTime: "08:30" }, day), 2);
  check("late after the last period started pays nothing",
    payroll.periodsForDay({ status: "late", checkInTime: "11:00" }, day), 0);
  check("late with no readable check-in pays every period",
    payroll.periodsForDay({ status: "late", checkInTime: null }, day), 3);
  check("absent pays nothing",
    payroll.periodsForDay({ status: "absent" }, day), 0);
  check("on leave pays nothing",
    payroll.periodsForDay({ status: "on_leave" }, day), 0);
  check("a day with no timetable pays nothing",
    payroll.periodsForDay({ status: "present" }, []), 0);

  console.log("--- computing a payslip from a structure ---");

  const monthly = {
    payType: "monthly", baseAmount: 100_000,
    allowances: [{ code: "TR", label: "Transport", amount: 10_000 }],
    deductions: [{ code: "TX", label: "Tax", amount: 5_000 }],
  };
  const m = payroll.computeFromStructure(monthly);
  check("monthly keeps its fixed base", m.baseAmount, 100_000);
  check("monthly carries no hours", [m.hoursWorked, m.hourlyRate, m.payType],
    [null, null, "monthly"]);
  check("monthly arithmetic is unchanged", [m.gross, m.net], [110_000, 105_000]);

  const hourly = {
    payType: "hourly", baseAmount: 2_500,
    allowances: [], deductions: [{ code: "TX", label: "Tax", amount: 1_000 }],
  };
  const h = payroll.computeFromStructure(hourly, 16.5);
  check("hourly base is rate × hours", h.baseAmount, 41_250);
  check("hourly snapshots both facts", [h.payType, h.hoursWorked, h.hourlyRate],
    ["hourly", 16.5, 2_500]);
  check("hourly net", h.net, 40_250);
  check("hourly with no attendance at all earns no base",
    payroll.computeFromStructure(hourly, null).baseAmount, 0);
  check("a structure written before payType existed is monthly",
    payroll.computeFromStructure({ baseAmount: 50_000 }).payType, "monthly");

  console.log("--- database pieces follow ---");

  // ── The database pieces ───────────────────────────────────────────────────
  const { MongoMemoryServer } = require("mongodb-memory-server");
  const mongo = await MongoMemoryServer.create({
    instance: { launchTimeout: 180_000 },
  });
  await mongoose.connect(mongo.getUri(), { dbName: "hourly-payroll-check" });

  console.log("--- periods read from the timetable and the register ---");

  const Period        = mongoose.model("Period");
  const Class         = mongoose.model("Class");
  const TimetableSlot = mongoose.model("TimetableSlot");

  const period = (id, startTime, extra = {}) => ({
    _id: id, schoolId: SCHOOL, name: id, startTime, endTime: "23:00",
    isActive: true, isBreak: false, deletedAt: null, ...extra,
  });
  await Period.collection.insertMany([
    period("p1", "07:30"),
    period("p2", "08:30"),
    period("p3", "09:30"),
    period("brk", "10:30", { isBreak: true }),
    period("p4", "11:00"),
    period("p-off", "13:00", { isActive: false }),
    period("p-gone", "14:00", { deletedAt: new Date() }),
  ]);
  await Class.collection.insertMany([
    { _id: "c-a", schoolId: SCHOOL, name: "Form 1", isActive: true,  deletedAt: null },
    { _id: "c-b", schoolId: SCHOOL, name: "Form 2", isActive: true,  deletedAt: new Date() },
  ]);
  const slot = (id, dayOfWeek, periodId, extra = {}) => ({
    _id: id, schoolId: SCHOOL, teacherId: TEACHER, classId: "c-a", subjectId: "s",
    dayOfWeek, periodId, deletedAt: null, ...extra,
  });
  await TimetableSlot.collection.insertMany([
    slot("m1", "MON", "p1"), slot("m2", "MON", "p2"), slot("m3", "MON", "p3"),
    slot("m-brk", "MON", "brk"),                               // a break: never paid
    slot("m-off", "MON", "p-off"),                             // inactive period
    slot("m-gone", "MON", "p-gone"),                           // deleted period
    slot("t1", "TUE", "p1", { classId: "c-b" }),               // deleted class
    slot("t4", "TUE", "p4"),
    slot("t-del", "TUE", "p2", { deletedAt: new Date() }),     // deleted slot
    slot("w2", "WED", "p2"), slot("w4", "WED", "p4"),
  ]);

  // 2026-08-03 and -10 and -17 are Mondays; -04 Tuesday; -05 Wednesday;
  // -06 Thursday (nothing timetabled); 2026-07-27 a Monday in July.
  await TeacherAttendance.collection.insertMany([
    att("a1", TEACHER, `${MONTH}-03`, "present", "07:00", null),    // 3
    att("a2", TEACHER, `${MONTH}-04`, "present", null,    null),    // 1
    att("a3", TEACHER, `${MONTH}-05`, "late",    "09:00", "12:00"), // 1 (p4)
    att("a4", TEACHER, `${MONTH}-06`, "present", "07:30", "15:30"), // 0, no timetable
    att("a5", TEACHER, `${MONTH}-10`, "late",    null,    null),    // 3
    att("a6", TEACHER, `${MONTH}-17`, "absent",  "07:30", "15:30"), // 0
    att("a7", TEACHER, "2026-07-27",  "present", "07:30", "15:30"), // other month
  ]);

  const taught = await payroll.periodsTaughtInMonth(SCHOOL, [TEACHER], MONTH);
  check("only timetabled, live periods on attended days count",
    taught.get(TEACHER), { periods: 8, days: 4 });

  const none = await payroll.periodsTaughtInMonth(SCHOOL, [FIXED], MONTH);
  check("a teacher with no records at all is absent from the map",
    none.has(FIXED), false);

  console.log("--- a mixed run, generated ---");

  await SalaryStructure.collection.insertMany([
    {
      _id: "st-fixed", schoolId: SCHOOL, userId: FIXED,
      payType: "monthly", baseAmount: 100_000,
      allowances: [], deductions: [],
      effectiveFrom: new Date("2026-01-01"), effectiveTo: null, deletedAt: null,
    },
    {
      _id: "st-hourly", schoolId: SCHOOL, userId: TEACHER,
      payType: "hourly", baseAmount: 2_500,
      allowances: [], deductions: [],
      effectiveFrom: new Date("2026-01-01"), effectiveTo: null, deletedAt: null,
    },
  ]);

  const { run, payslips } = await payroll.generateRun({
    schoolId: SCHOOL, periodMonth: MONTH, generatedBy: "user-head",
  });

  check("both staff made the run", payslips.length, 2);

  const fixedSlip = payslips.find((p) => p.userId === FIXED);
  check("the monthly teacher is paid their fixed base",
    [fixedSlip.baseAmount, fixedSlip.payType, fixedSlip.hoursWorked],
    [100_000, "monthly", null]);

  const hourlySlip = payslips.find((p) => p.userId === TEACHER);
  check("the hourly teacher's base is 8 periods at 2500 per period-hour",
    hourlySlip.baseAmount, 20_000);
  check("the hourly slip answers where the figure came from",
    [hourlySlip.periodsTaught, hourlySlip.hoursWorked, hourlySlip.hourlyRate], [8, 8, 2_500]);

  const fixedTaught = payslips.find((p) => p.userId === FIXED);
  check("a monthly slip carries no periods", fixedTaught.periodsTaught, null);

  check("the run totals add up",
    [run.totalGross, run.totalNet], [120_000, 120_000]);

  console.log("--- confirming, then reversing ---");

  await payroll.confirmRun({
    schoolId: SCHOOL, runId: String(run._id),
    method: "cash", confirmedBy: "user-bursar",
  });

  const { reversed } = await payroll.reverseRun({
    schoolId: SCHOOL, runId: String(run._id),
    reason: "Register was wrong — hours were double-marked", reversedBy: "user-bursar",
  });
  check("one row reversed", reversed, 2);

  const rev = await SalaryPayment.findOne({
    schoolId: SCHOOL, reversesId: hourlySlip._id,
  }).lean();
  check("the reversal mirrors the hourly facts without recomputing them",
    [rev.payType, rev.periodsTaught, rev.hoursWorked, rev.hourlyRate], ["hourly", 8, 8, 2_500]);
  // The fixtures carry no deductions, so the mirror of net is the mirror of
  // base. Deduction arithmetic is covered by the pure section above.
  check("the reversal's amounts are the originals negated",
    [rev.baseAmount, rev.net], [-20_000, -20_000]);

  console.log("--- and the route module still loads ---");
  // The hours-preview endpoint lives in the router; requiring it proves the
  // wiring (imports, destructuring) at least resolves.
  require("../src/routes/finance.routes");
  check("finance routes load", true, true);

  await mongoose.disconnect();
  await stopQuietly(mongo);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
