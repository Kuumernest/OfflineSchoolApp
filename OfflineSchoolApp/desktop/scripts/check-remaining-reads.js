"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const { DEFAULTS_BY_ROLE } = require("../../backend/src/config/permissions");

const db = open(":memory:");
const docs = documents(db);
const schoolId = "S1";
const now = new Date();
const day = (offset) => {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};

docs.putMany("class", [
  { _id: "c1", schoolId, name: "Form 1", isActive: true, deletedAt: null },
  { _id: "c2", schoolId, name: "Form 2", isActive: true, deletedAt: null },
]);
docs.putMany("subject", [
  { _id: "math", schoolId, name: "Mathematics", class: "c1", deletedAt: null },
  { _id: "science", schoolId, name: "Science", classId: "c2", deletedAt: null },
]);
docs.putMany("user", [
  { _id: "t1", schoolId, name: "Teacher One", role: "teacher" },
]);
docs.putMany("teacherAssignment", [
  { _id: "ta1", schoolId, teacher: "t1", class: "c1", subject: "math", isActive: true },
]);
docs.putMany("student", [
  { _id: "s1", schoolId, classId: "c1", studentName: "Ada N",
    guardianName: "Guardian", guardianPhone: "+237000000000", guardianEmail: "g@example.test",
    status: "approved", deletedAt: null },
]);
docs.putMany("intervention", [
  { _id: "i1", schoolId, studentId: "s1", actionCode: "check_in", updatedAt: "2026-12-03T10:00:00.000Z", deletedAt: null },
  { _id: "i2", schoolId: "S2", studentId: "s1", actionCode: "other", updatedAt: "2026-12-04T10:00:00.000Z", deletedAt: null },
]);
docs.putMany("school", [
  { _id: schoolId, settings: { academicYear: "2026/2027" } },
]);
docs.putMany("gradingConfig", [
  { _id: "gc1", schoolId, passMark: 10 },
]);
docs.putMany("exam", [
  { _id: "e1", schoolId, name: "Term 1", academicYear: "2026/2027", term: 1, deletedAt: null },
]);
docs.putMany("resultSummary", [
  { _id: "rs1", schoolId, examId: "e1", studentId: "s1", classId: "c1", term: 1,
    academicYear: "2026/2027", average: 14, calcVersion: "exam-process/3",
    classPosition: 2, overallRemark: "Good", isPublished: true, deletedAt: null },
]);
docs.putMany("studentAttendance", [
  { _id: "at1", schoolId, studentId: "s1", date: day(0), status: "present" },
  { _id: "at2", schoolId, studentId: "s1", date: day(-1), status: "late" },
  { _id: "at3", schoolId, studentId: "s1", date: day(-2), status: "absent" },
]);
docs.putMany("feeCharge", [
  { _id: "fc1", schoolId, studentId: "s1", academicYear: "2026/2027", amount: 1000,
    waivedAmount: 100, voidedAt: null, deletedAt: null },
]);
docs.putMany("feePayment", [
  { _id: "fp1", schoolId, studentId: "s1", academicYear: "2026/2027", amount: 300, deletedAt: null },
]);

const session = (role, extra = {}) => ({
  userId: `${role}-1`, schoolId, role, permissions: DEFAULTS_BY_ROLE[role] ?? [], ...extra,
});
const get = (path, user, query = {}) => api.handle(
  { method: "GET", path, query },
  { docs, session: user },
);
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}\n got: ${JSON.stringify(actual)}\n want: ${JSON.stringify(expected)}`);
    process.exitCode = 1;
  } else console.log(`ok   ${label}`);
};

const subjects = get("/api/admin/class-subjects/unassigned", session("school_admin"));
check("class-subject coverage returns the unassigned class-subject",
  [subjects?.data?.classSubjects, subjects?.data?.distinctSubjects, subjects?.data?.total,
    subjects?.data?.unassigned?.[0]?.className, subjects?.data?.unassigned?.[0]?.subjectName],
  [2, 2, 1, "Form 2", "Science"]);

const intervention = get("/api/interventions/student/s1", session("school_admin"));
check("interventions are tenant-filtered and newest-first",
  intervention?.data?.data?.map((row) => row._id), ["i1"]);
check("teacher intervention reads decline without a provable local class scope",
  get("/api/interventions/student/s1", session("teacher")), null);

const overview = get("/api/admin/students/s1/overview", session("school_admin"));
check("overview includes the published result and class rank",
  [overview?.data?.overview?.results?.[0]?.average, overview?.data?.overview?.results?.[0]?.position,
    overview?.data?.overview?.results?.[0]?.outOf], [14, 2, 1]);
check("overview uses attended late days and the 30-day count",
  [overview?.data?.overview?.attendance?.marked, overview?.data?.overview?.attendance?.rate],
  [3, 66.7]);
check("overview preserves guardian contact and computes the current-year balance",
  [overview?.data?.overview?.guardian?.name, overview?.data?.overview?.guardian?.phone,
    overview?.data?.overview?.fees?.charged, overview?.data?.overview?.fees?.paid,
    overview?.data?.overview?.fees?.balance],
  ["Guardian", "+237000000000", 900, 300, 600]);

check("overview declines when an input collection is not permitted",
  get("/api/admin/students/s1/overview", session("school_admin", {
    permissions: DEFAULTS_BY_ROLE.school_admin.filter((p) => p !== "attendance.view"),
  })), null);
check("unassigned class-subjects requires all mirrored join inputs",
  get("/api/admin/class-subjects/unassigned", session("school_admin", {
    permissions: DEFAULTS_BY_ROLE.school_admin.filter((p) => p !== "users.manage"),
  })), null);

console.log(`\n${process.exitCode ? "Some checks failed" : "Remaining-read checks passed"}`);
