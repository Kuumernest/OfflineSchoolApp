"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const { DEFAULTS_BY_ROLE } = require("../../backend/src/config/permissions");

const db = open(":memory:");
const docs = documents(db);
let pass = 0;
let fail = 0;
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    pass++;
    console.log(`  ok   ${label}`);
  } else {
    fail++;
    console.log(`  FAIL ${label}\n       got      ${JSON.stringify(actual)}\n       expected ${JSON.stringify(expected)}`);
  }
};

const yearStart = new Date().getMonth() >= 8 ? new Date().getFullYear() : new Date().getFullYear() - 1;
const year = `${yearStart}/${yearStart + 1}`;
const previousYear = `${yearStart - 1}/${yearStart}`;
const daysAgo = (count) => new Date(Date.now() - count * 86_400_000).toISOString().slice(0, 10);
const schoolId = "school-1";
const session = {
  userId: "bursar-1", schoolId, role: "bursar",
  permissions: DEFAULTS_BY_ROLE.bursar,
};

docs.put("school", { _id: schoolId, settings: { academicYear: year, notificationChannel: "email" } });
docs.putMany("student", [
  { _id: "owing", schoolId, studentName: "Ada", status: "approved", isActive: true,
    guardianEmail: "guardian@example.test", guardianPhone: "670000001", deletedAt: null },
  { _id: "no-email", schoolId, studentName: "Bert", status: "approved", isActive: true,
    guardianPhone: "670000002", deletedAt: null },
  { _id: "paid", schoolId, studentName: "Cam", status: "approved", isActive: true, deletedAt: null },
  { _id: "deleted", schoolId, studentName: "Dee", status: "approved", isActive: true,
    deletedAt: new Date().toISOString() },
  { _id: "penalized", schoolId, studentName: "Eli", status: "approved", isActive: true, deletedAt: null },
]);

docs.putMany("feeStructure", [
  { _id: "active", schoolId, academicYear: year, isActive: true, deletedAt: null,
    dueDate: daysAgo(20), penalty: { mode: "percent", amount: 10, graceDays: 0 } },
  { _id: "inactive", schoolId, academicYear: year, isActive: false, deletedAt: null,
    dueDate: daysAgo(20), penalty: { mode: "fixed", amount: 5000, graceDays: 0 } },
  { _id: "old-year", schoolId, academicYear: previousYear, isActive: true, deletedAt: null,
    dueDate: daysAgo(40), penalty: { mode: "fixed", amount: 5000, graceDays: 0 } },
  { _id: "grace", schoolId, academicYear: year, isActive: true, deletedAt: null,
    dueDate: daysAgo(1), penalty: { mode: "fixed", amount: 3000, graceDays: 10 } },
]);

docs.putMany("feeCharge", [
  { _id: "owing-current", schoolId, studentId: "owing", structureId: "active", academicYear: year,
    code: "TUITION", amount: 10000, waivedAmount: 0, dueDate: daysAgo(20), deletedAt: null },
  { _id: "owing-old", schoolId, studentId: "owing", structureId: "old-year", academicYear: previousYear,
    code: "TUITION", amount: 90000, waivedAmount: 0, dueDate: daysAgo(40), deletedAt: null },
  { _id: "no-email-current", schoolId, studentId: "no-email", structureId: "active", academicYear: year,
    code: "TUITION", amount: 10000, waivedAmount: 0, dueDate: daysAgo(20), deletedAt: null },
  { _id: "paid-current", schoolId, studentId: "paid", structureId: "active", academicYear: year,
    code: "TUITION", amount: 10000, waivedAmount: 0, dueDate: daysAgo(20), deletedAt: null },
  { _id: "deleted-current", schoolId, studentId: "deleted", structureId: "active", academicYear: year,
    code: "TUITION", amount: 10000, waivedAmount: 0, dueDate: daysAgo(20), deletedAt: null },
  { _id: "missing-current", schoolId, studentId: "missing", structureId: "active", academicYear: year,
    code: "TUITION", amount: 10000, waivedAmount: 0, dueDate: daysAgo(20), deletedAt: null },
  { _id: "penalized-current", schoolId, studentId: "penalized", structureId: "active", academicYear: year,
    code: "TUITION", amount: 10000, waivedAmount: 0, dueDate: daysAgo(20), deletedAt: null },
  { _id: "penalized-late", schoolId, studentId: "penalized", structureId: "active", academicYear: year,
    code: "LATE", amount: 1000, waivedAmount: 0, deletedAt: null, voidedAt: daysAgo(1) },
  { _id: "grace-current", schoolId, studentId: "owing", structureId: "grace", academicYear: year,
    code: "TUITION", amount: 10000, waivedAmount: 0, dueDate: daysAgo(1), deletedAt: null },
]);
docs.put("feePayment", {
  _id: "paid-current-payment", schoolId, studentId: "paid", academicYear: year,
  amount: 10000, deletedAt: null,
});

const call = (path, query, offline = () => true) =>
  api.handle({ method: "GET", path, query }, { docs, session, offline });

const penalties = call("/api/fees/penalties", { schoolId });
check("late-fee preview defaults to the school year and active structures only",
  penalties.data.data.map((row) => row.structureId).sort(), ["active", "active"]);
check("percentage penalty uses the balance in that structure's year, not older debt",
  penalties.data.data.map((row) => [row.studentId, row.outstanding, row.amount]).sort(), [
    ["no-email", 10000, 1000],
    ["owing", 20000, 2000],
  ]);
check("late-fee days use calendar-day boundaries",
  penalties.data.data[0]?.daysOverdue, 20);
check("paid, deleted, missing-student, and grace-period candidates are omitted",
  penalties.data.data.some((row) => ["paid", "deleted", "missing"].includes(row.studentId) ||
    row.structureId === "grace"), false);
check("an existing late-fee charge suppresses repeat penalty even if void-marked",
  penalties.data.data.some((row) => row.studentId === "penalized"), false);

const reminders = call("/api/fees/reminders", { schoolId, mode: "overdue" });
check("reminder preview uses the school's preferred channel",
  reminders.data.data.map((row) => [row.studentId, row.reachable]), [
    ["owing", true], ["no-email", false], ["penalized", false],
  ]);
docs.put("school", { _id: schoolId, settings: { academicYear: year, notificationChannel: "sms" } });
check("SMS channel uses guardian/student phone contacts",
  call("/api/fees/reminders", { schoolId, mode: "overdue" }).data.data.map((row) =>
    [row.studentId, row.reachable]), [
    ["owing", true], ["no-email", true], ["penalized", false],
  ]);
check("offline reminder cooldown is explicitly unknown, never falsely clear",
  reminders.data.data.every((row) => row.recentlyReminded === null), true);
// A late fee already charged does not stop a reminder: the tuition is still
// overdue (the server's feeReminders.candidates has no such exclusion).
check("reminder candidates are per child in the school's current academic year",
  reminders.data.data.map((row) => row.studentId), ["owing", "no-email", "penalized"]);
check("online reminder previews defer to the server's notification history",
  call("/api/fees/reminders", { schoolId }, () => false), null);

// Two children on one guardian, both overdue: the server would count one
// family through their shared portal code. The desktop has no codes and may
// not group by shared contacts, so it reports the family count as unknown.
const outstanding = call("/api/fees/outstanding", { schoolId, academicYear: year });
check("offline outstanding report gives no family count (siblings cannot be grouped)",
  [outstanding.data.overdueCount > 0, outstanding.data.overdueFamilies], [true, null]);

db.close();
console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
