"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const { DEFAULTS_BY_ROLE } = require("../../backend/src/config/permissions");

const db = open(":memory:");
const docs = documents(db);
const serverUrl = "https://school.example";
const permissions = DEFAULTS_BY_ROLE.school_admin;
const session = (extra = {}) => ({
  userId: "admin-1", schoolId: "S1", role: "school_admin", permissions, ...extra,
});
const ctx = {
  docs,
  meta: { get: (key) => key === "initialSyncFor" ? `${serverUrl}|S1` : null },
  server: { serverUrl: () => serverUrl },
  queue: { add: () => ({ seq: 1, duplicate: false }) },
};
const get = (user = session(), query = { periodMonth: "2026-03" }, context = ctx) =>
  api.handle({ method: "GET", path: "/api/finance/payroll/hours-preview", query },
    { ...context, session: user });
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}\n got: ${JSON.stringify(actual)}\n want: ${JSON.stringify(expected)}`);
    process.exitCode = 1;
  } else console.log(`ok   ${label}`);
};

docs.putMany("salaryStructure", [
  { _id: "salary-1", schoolId: "S1", userId: "teacher-1", payType: "hourly",
    baseAmount: 6000, effectiveFrom: "2026-01-01", effectiveTo: null, deletedAt: null },
  { _id: "salary-edit", schoolId: "S1", userId: "teacher-2", payType: "monthly",
    baseAmount: 50000, allowances: [], deductions: [], effectiveFrom: "2026-01-01", effectiveTo: null, deletedAt: null },
  { _id: "salary-used", schoolId: "S1", userId: "teacher-3", payType: "monthly",
    baseAmount: 50000, allowances: [], deductions: [], effectiveFrom: "2026-01-01", effectiveTo: null, deletedAt: null },
  { _id: "salary-other", schoolId: "S2", userId: "teacher-2", payType: "hourly",
    baseAmount: 9000, effectiveFrom: "2026-01-01", effectiveTo: null, deletedAt: null },
]);
docs.put("salaryPayment", {
  _id: "paid-line", schoolId: "S1", structureId: "salary-used", deletedAt: null,
});
docs.putMany("class", [
  { _id: "class-1", schoolId: "S1", isActive: true, deletedAt: null },
  { _id: "class-deleted", schoolId: "S1", isActive: false, deletedAt: null },
]);
docs.putMany("period", [
  { _id: "p1", schoolId: "S1", startTime: "08:00", deletedAt: null },
  { _id: "p2", schoolId: "S1", startTime: "10:00", deletedAt: null },
]);
docs.putMany("timetableSlot", [
  { _id: "slot1", schoolId: "S1", teacherId: "teacher-1", classId: "class-1", periodId: "p1", dayOfWeek: "MON", deletedAt: null },
  { _id: "slot2", schoolId: "S1", teacherId: "teacher-1", classId: "class-1", periodId: "p2", dayOfWeek: "MON", deletedAt: null },
  { _id: "slot3", schoolId: "S1", teacherId: "teacher-1", classId: "class-deleted", periodId: "p2", dayOfWeek: "MON", deletedAt: null },
]);
docs.putMany("teacherAttendance", [
  { _id: "att1", schoolId: "S1", teacherId: "teacher-1", date: "2026-03-02", status: "late", checkInTime: "09:00" },
]);

const preview = get();
check("hourly preview uses only the live timetable and late-arrival periods",
  [preview?.data?.count, preview?.data?.data?.[0]],
  [1, { userId: "teacher-1", hourlyRate: 6000, periods: 1, hours: 1, daysWorked: 1, estimatedPay: 6000 }]);
check("payroll viewer without salary-structure mirror permission falls through",
  get(session({ permissions: permissions.filter((p) => p !== "payroll.setSalary") })), null);
check("an incomplete initial sync falls through",
  get(session(), { periodMonth: "2026-03" }, { ...ctx, meta: { get: () => null } }), null);
check("an invalid month shape falls through",
  get(session(), { periodMonth: "March 2026" }), null);

const edited = api.handle({
  method: "PATCH", path: "/api/finance/salary-structures/salary-edit",
  body: { baseAmount: 75000 },
}, { ...ctx, session: session() });
check("an unused current salary structure can be corrected offline",
  [edited?.data?.success, edited?.queued, docs.get("salaryStructure", "salary-edit")?.baseAmount],
  [true, true, 75000]);
check("a structure already used by a payslip falls through",
  api.handle({
    method: "PATCH", path: "/api/finance/salary-structures/salary-used",
    body: { baseAmount: 80000 },
  }, { ...ctx, session: session() }), null);

console.log(`\n${process.exitCode ? "Some checks failed" : "Payroll-hours-preview checks passed"}`);
