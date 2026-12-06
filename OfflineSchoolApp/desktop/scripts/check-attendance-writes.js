"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");

const db = open(":memory:");
const docs = documents(db);
const ctx = {
  docs,
  session: { userId: "admin-1", role: "school_admin", schoolId: "S1", permissions: ["attendance.mark"] },
  queue: { add: () => ({ seq: 1, duplicate: false }) },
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

const saveRegister = (periodId, status) => api.handle({
  method: "POST",
  path: "/api/attendance/students/bulk",
  body: {
    classId: "c1",
    subjectId: "math",
    periodId,
    date: "2026-12-03",
    records: [{ studentId: "s1", status }],
  },
}, ctx);

(async () => {
  docs.put("student", { _id: "s1", schoolId: "S1", classId: "c1" });

  const denied = await api.handle({
    method: "POST",
    path: "/api/attendance/students/bulk",
    body: { classId: "c1", periodId: "period-1", date: "2026-12-03", records: [{ studentId: "s1", status: "present" }] },
  }, { ...ctx, session: { ...ctx.session, permissions: [] } });
  check("a session without attendance.mark cannot update the register", [
    denied, docs.find("studentAttendance", { schoolId: "S1" }).length,
  ], [null, 0]);

  await saveRegister("period-1", "present");
  await saveRegister("period-2", "late");

  let attendance = docs.find("studentAttendance", { schoolId: "S1" });
  check("different periods create separate attendance rows", [
    attendance.length,
    attendance.map((row) => row.periodId).sort(),
  ], [2, ["period-1", "period-2"]]);
  check("period rows have different ids", new Set(attendance.map((row) => row._id)).size, 2);

  const periodOneId = attendance.find((row) => row.periodId === "period-1")._id;
  await saveRegister("period-1", "absent");
  attendance = docs.find("studentAttendance", { schoolId: "S1" });
  const periodOne = attendance.find((row) => row.periodId === "period-1");
  check("marking the same period again updates its row", [
    attendance.length,
    periodOne._id,
    periodOne.status,
  ], [2, periodOneId, "absent"]);

  console.log(`\n  ${pass} passed, ${fail} failed`);
  db.close();
  process.exitCode = fail ? 1 : 0;
})().catch((err) => {
  console.error("check failed:", err.stack || err.message);
  db.close();
  process.exitCode = 1;
});
