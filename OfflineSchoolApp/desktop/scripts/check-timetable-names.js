"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");

const db = open(":memory:");
const docs = documents(db);
const ctx = {
  docs,
  session: {
    userId: "teacher-1",
    role: "school_admin",
    schoolId: "S1",
    permissions: ["timetable.view"],
  },
};

let pass = 0;
let fail = 0;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
    console.log(`  ok   ${label}`);
  } else {
    fail++;
    console.log(`  FAIL ${label}\n       got      ${a}\n       expected ${e}`);
  }
};

docs.put("subject", { _id: "sub1", schoolId: "S1", name: "Mathematics", code: "MATH" });
docs.put("class", { _id: "c1", schoolId: "S1", name: "Form 1", section: "A" });
docs.put("user", { _id: "teacher-1", schoolId: "S1", name: "Ada Teacher", email: "ada@example.test" });
docs.put("timetableSlot", {
  _id: "slot1", schoolId: "S1", classId: "c1", subjectId: "sub1", teacherId: "teacher-1",
  periodId: "p1", dayOfWeek: "MON", deletedAt: null, _pending: true,
});

const adminSlots = api.handle({
  method: "GET",
  path: "/api/admin/timetable",
  query: { schoolId: "S1" },
}, ctx)?.data?.slots;
check("admin timetable returns the server's subject and teacher names", [
  adminSlots?.[0]?.subject,
  adminSlots?.[0]?.teacher,
  adminSlots?.[0]?._pending,
], [
  { _id: "sub1", name: "Mathematics", code: "MATH" },
  { _id: "teacher-1", name: "Ada Teacher", email: "ada@example.test" },
  undefined,
]);

const mySchedule = api.handle({
  method: "GET",
  path: "/api/admin/timetable/my-schedule",
  query: { schoolId: "S1" },
}, ctx)?.data?.slots;
check("my schedule returns class/subject names and objects", [
  mySchedule?.[0]?.subjectName,
  mySchedule?.[0]?.subjectCode,
  mySchedule?.[0]?.className,
  mySchedule?.[0]?.subject,
  mySchedule?.[0]?.class,
], [
  "Mathematics",
  "MATH",
  "Form 1 A",
  { _id: "sub1", name: "Mathematics", code: "MATH" },
  { _id: "c1", name: "Form 1", section: "A" },
]);

docs.forget("subject", "sub1");
check("a missing mirrored subject declines instead of returning a nameless slot",
  api.handle({ method: "GET", path: "/api/admin/timetable", query: { schoolId: "S1" } }, ctx),
  null);

console.log(`\n  ${pass} passed, ${fail} failed`);
db.close();
process.exit(fail ? 1 : 0);
