"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const { DEFAULTS_BY_ROLE } = require("../../backend/src/config/permissions");

const db = open(":memory:");
const docs = documents(db);
const schoolId = "S1";
const serverUrl = "https://school.example";
const day = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
const meta = { get: (key) => key === "initialSyncFor" ? `${serverUrl}|${schoolId}` : null };
const server = { serverUrl: () => serverUrl };

docs.putMany("user", [
  { _id: "teacher1", schoolId, role: "teacher", isActive: true, name: "Ada Teacher" },
]);
docs.putMany("class", [
  { _id: "class1", schoolId, name: "Form 1", isActive: true, deletedAt: null },
]);
docs.putMany("subject", [
  { _id: "subject1", schoolId, name: "Math", class: "class1", deletedAt: null },
]);
docs.putMany("teacherAssignment", [
  { _id: "assignment1", schoolId, teacher: "teacher1", class: "class1", subject: "subject1",
    isActive: true },
]);
docs.putMany("student", [
  { _id: "pending1", schoolId, status: "pending", createdAt: day(10), deletedAt: null },
  { _id: "approved1", schoolId, status: "approved", createdAt: day(5), deletedAt: null },
]);
docs.putMany("studentApplication", [
  { _id: "pending1", schoolId, status: "pending", createdAt: day(10), deletedAt: null },
]);
docs.putMany("announcement", [
  { _id: "notice1", schoolId, isActive: true, expiresAt: day(-1), deletedAt: null },
  { _id: "notice2", schoolId, isActive: true, expiresAt: day(1), deletedAt: null },
]);
docs.putMany("period", [
  { _id: "period1", schoolId, isActive: true, isBreak: false, deletedAt: null },
  { _id: "break1", schoolId, isActive: true, isBreak: true, deletedAt: null },
]);

const session = (role, extra = {}) => ({
  userId: `${role}-1`, schoolId, role, permissions: DEFAULTS_BY_ROLE[role] ?? [], ...extra,
});
const get = (user, query = {}) => api.handle(
  { method: "GET", path: "/api/admin/stats", query },
  { docs, session: user, meta, server },
);
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}\n got: ${JSON.stringify(actual)}\n want: ${JSON.stringify(expected)}`);
    process.exitCode = 1;
  } else console.log(`ok   ${label}`);
};

const response = get(session("school_admin"));
check("admin dashboard stats use the complete mirrored school",
  response?.data?.stats, {
    pendingApplications: 1,
    approvedStudents: 1,
    totalTeachers: 1,
    unassignedTeachers: 0,
    totalClasses: 1,
    totalSubjects: 1,
    distinctSubjects: 1,
    unassignedClassSubjects: 0,
    assignedSubjects: 1,
    totalAssignments: 1,
    incompleteTimetableSlots: 1,
    activeAnnouncements: 1,
    classesWithoutSubjects: 0,
    timetableConflicts: 0,
    stalePendingApps: 1,
    totalPeriods: 1,
  });
check("response keeps the server's stats and data aliases",
  response?.data?.stats === response?.data?.data, true);

check("a mirror without a completed initial pull declines",
  api.handle(
    { method: "GET", path: "/api/admin/stats", query: {} },
    { docs, session: session("school_admin"), meta: { get: () => null }, server },
  ), null);
check("a root admin cannot request another school's unmirrored stats",
  get(session("super_admin"), { schoolId: "S2" }), null);
check("a non-admin dashboard reader falls through",
  get(session("teacher")), null);
check("missing data permissions fall through",
  get(session("school_admin", {
    permissions: DEFAULTS_BY_ROLE.school_admin.filter((p) => p !== "subjects.view"),
  })), null);

console.log(`\n${process.exitCode ? "Some checks failed" : "Admin-stats checks passed"}`);
