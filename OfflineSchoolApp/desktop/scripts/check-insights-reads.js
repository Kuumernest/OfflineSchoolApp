"use strict";

const handlers = require("../src/main/api/handlers/intelligenceReads");
const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const route = "GET /api/insights/explorations/summary";
const handler = handlers.find((entry) => entry.route === route)?.handler;
if (!handler) throw new Error(`Missing ${route}`);

const rows = {
  class: [
    { _id: "c1", schoolId: "S1", deletedAt: null },
    { _id: "c2", schoolId: "S2", deletedAt: null },
    { _id: "c3", schoolId: "S1", deletedAt: "deleted" },
  ],
  school: [{ _id: "S2" }],
  studentExploration: [
    { _id: "x1", schoolId: "S1", classId: "c1", studentId: "s1", area: "arts", activityId: "a1", status: "COMPLETED", deletedAt: null },
    { _id: "x2", schoolId: "S1", classId: "c1", studentId: "s2", area: "arts", activityId: "a1", status: "SKIPPED", deletedAt: null },
    { _id: "x3", schoolId: "S1", classId: "c1", studentId: "s1", area: "science", activityId: "a2", status: "NOT_INTERESTED", deletedAt: null },
    { _id: "x4", schoolId: "S1", classId: "c1", studentId: "s3", area: "science", activityId: "a2", status: "ABANDONED", deletedAt: null },
    { _id: "x5", schoolId: "S1", classId: "c1", studentId: "s4", area: "arts", activityId: "a3", status: "STARTED", deletedAt: "deleted" },
    { _id: "x6", schoolId: "S2", classId: "c2", studentId: "s5", area: "arts", activityId: "a1", status: "COMPLETED", deletedAt: null },
  ],
  explorationEvidence: [
    { _id: "e1", schoolId: "S1", classId: "c1", explorationId: "x1", deletedAt: null },
    { _id: "e2", schoolId: "S1", classId: "c1", explorationId: null, deletedAt: null },
    { _id: "e3", schoolId: "S1", classId: "c1", explorationId: "x2", deletedAt: "deleted" },
    { _id: "e4", schoolId: "S2", classId: "c2", explorationId: "x6", deletedAt: null },
  ],
};

const matches = (row, filter) => Object.entries(filter).every(([key, value]) => {
  if (value && typeof value === "object" && "$ne" in value) {
    return row[key] !== value.$ne;
  }
  return row[key] === value;
});
const docs = {
  find: (collection, filter) => (rows[collection] ?? []).filter((row) => matches(row, filter)),
  get: (collection, id) => (rows[collection] ?? []).find((row) => row._id === id) ?? null,
};
const session = (role, permissions, schoolId = "S1") => ({ role, permissions, schoolId });
const get = (user, query = {}) => handler({ params: {}, query }, { docs, session: user });
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}\n got: ${JSON.stringify(actual)}\n want: ${JSON.stringify(expected)}`);
    process.exitCode = 1;
  } else console.log(`ok   ${label}`);
};

const admin = session("school_admin", ["insights.viewTaught"]);
const full = get(admin, { schoolId: "S2" });
check("ordinary staff cannot override their session school", full?.data?.data?.scope,
  { schoolId: "S1", classIds: null });
check("summary counts only live rows in that tenant",
  [full?.data?.data?.students, full?.data?.data?.explorations, full?.data?.data?.evidenceRows],
  [3, 4, 1]);
check("summary matches server status and activity rollups", full?.data?.data?.byArea, {
  arts: { students: 2, started: 1, completed: 1, skipped: 1, notInterested: 0, abandoned: 0 },
  science: { students: 2, started: 0, completed: 0, skipped: 0, notInterested: 1, abandoned: 1 },
});
check("top activity summaries use count then id ordering",
  [full?.data?.data?.frequentlySkipped, full?.data?.data?.frequentlyDeclined, full?.data?.data?.frequentlyCompleted],
  [[{ activityId: "a1", count: 1 }], [{ activityId: "a2", count: 1 }], [{ activityId: "a1", count: 1 }]]);

const classReport = get(admin, { classId: "c1" });
check("requested class narrows both exploration and evidence counts",
  [classReport?.data?.data?.scope, classReport?.data?.data?.explorations, classReport?.data?.data?.evidenceRows],
  [{ schoolId: "S1", classIds: ["c1"] }, 4, 1]);
check("missing, deleted, and cross-school classes decline",
  [get(admin, { classId: "missing" }), get(admin, { classId: "c3" }), get(admin, { classId: "c2" })],
  [null, null, null]);
check("teacher reads decline because assigned classIds are not mirrored",
  get(session("teacher", ["insights.viewTaught"])), null);
check("the exact route permission is enforced",
  get(session("school_admin", ["insights.view"])), null);
check("super-admin must select a mirrored school",
  get(session("super_admin", ["insights.viewTaught"], null)), null);
check("super-admin school selection is validated locally",
  get(session("super_admin", ["insights.viewTaught"], null), { schoolId: "S2" })?.data?.data?.scope,
  { schoolId: "S2", classIds: null });
check("unknown super-admin school declines",
  get(session("super_admin", ["insights.viewTaught"], null), { schoolId: "S1" }), null);

const db = open(":memory:");
const mirror = documents(db);
mirror.putMany("studentExploration", [
  { _id: "local", schoolId: "S1", classId: "c1", studentId: "s1", area: "arts",
    activityId: "a1", status: "COMPLETED", deletedAt: null },
]);
mirror.putMany("explorationEvidence", [
  { _id: "local-evidence", schoolId: "S1", classId: "c1", explorationId: "local", deletedAt: null },
  { _id: "reflection-only", schoolId: "S1", classId: "c1", explorationId: null, deletedAt: null },
]);
const mirrored = api.handle(
  { method: "GET", path: "/api/insights/explorations/summary", query: {} },
  { docs: mirror, session: admin },
);
check("summary runs against the real local document filter language",
  [mirrored?.data?.data?.explorations, mirrored?.data?.data?.evidenceRows], [1, 1]);

console.log(`\n${process.exitCode ? "Some checks failed" : "Insights read checks passed"}`);
