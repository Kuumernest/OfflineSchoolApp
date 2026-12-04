"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const { DEFAULTS_BY_ROLE } = require("../../backend/src/config/permissions");

const db = open(":memory:");
const docs = documents(db);
const stamp = (day) => `2026-03-${String(day).padStart(2, "0")}T00:00:00.000Z`;

docs.putMany("class", [
  { _id: "c1", schoolId: "S1", name: "Form 1" },
  { _id: "c2", schoolId: "S2", name: "Other school" },
]);
docs.putMany("student", [
  { _id: "s1", schoolId: "S1", firstName: "Ada", lastName: "N", enrollmentNo: "A1", classId: "c1" },
  { _id: "s2", schoolId: "S1", studentName: "Bea", admissionNo: "B2", classId: "c1" },
]);
docs.putMany("exam", [
  { _id: "e1", schoolId: "S1", academicYear: "2025-2026", term: 2, deletedAt: null },
]);
docs.putMany("studentScore", [
  { _id: "m1", schoolId: "S1", examId: "e1", studentId: "s1", updatedAt: stamp(20), deletedAt: null },
]);
docs.putMany("termResult", [
  { _id: "t1", schoolId: "S1", academicYear: "2025-2026", term: 2, studentId: "s1",
    classId: "c1", classPosition: 1, updatedAt: stamp(12), deletedAt: null },
  { _id: "t2", schoolId: "S1", academicYear: "2025-2026", term: 2, studentId: "s2",
    classId: "c1", classPosition: 2, updatedAt: stamp(21), deletedAt: null },
  { _id: "t3", schoolId: "S2", academicYear: "2025-2026", term: 2, studentId: "s2",
    classId: "c2", classPosition: 1, updatedAt: stamp(10), deletedAt: null },
]);
docs.putMany("annualResult", [
  { _id: "a1", schoolId: "S1", academicYear: "2025-2026", studentId: "s1",
    classId: "c1", classPosition: 1, updatedAt: stamp(10), deletedAt: null },
]);

const session = (role, extra = {}) => ({
  userId: `${role}-1`, schoolId: "S1", role,
  permissions: DEFAULTS_BY_ROLE[role] ?? [],
  ...extra,
});
const get = (path, user, query = {}) => api.handle(
  { method: "GET", path, query },
  { docs, session: user, state: {} },
);
const serverUrl = "https://school.example";
const publishCtx = {
  docs,
  meta: { get: (key) => key === "initialSyncFor" ? `${serverUrl}|S1` : null },
  server: { serverUrl: () => serverUrl },
  queue: { add: () => ({ seq: 1, duplicate: false }) },
};
const post = (path, user, body, ctx = publishCtx) => api.handle(
  { method: "POST", path, body },
  { ...ctx, session: user },
);
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}\n got: ${JSON.stringify(actual)}\n want: ${JSON.stringify(expected)}`);
    process.exitCode = 1;
  } else console.log(`ok   ${label}`);
};

const term = get("/api/term-results", session("school_admin"), {
  academicYear: "2025-2026", term: "2", page: "1", limit: "1", schoolId: "S2",
});
check("term results stay in the signed-in school", term?.data?.total, 2);
check("term page returns the matching student and resolved names",
  [term?.data?.results?.[0]?.studentName, term?.data?.results?.[0]?.admissionNo,
    term?.data?.results?.[0]?.className], ["Ada N", "A1", "Form 1"]);
check("term page marks only the result overtaken by a newer mark",
  [term?.data?.results?.[0]?.isStale, term?.data?.staleCount, term?.data?.latestMark],
  [true, 1, stamp(20)]);
check("term pagination matches server response fields",
  [term?.data?.total, term?.data?.page, term?.data?.totalPages], [2, 1, 2]);

const annual = get("/api/annual-results", session("school_admin"), {
  academicYear: "2025-2026",
});
check("annual results flag a newer term result",
  [annual?.data?.results?.[0]?.isStale, annual?.data?.staleCount, annual?.data?.latestTerm],
  [true, 1, stamp(12)]);

const termPublished = post("/api/term-results/publish", session("school_admin"), {
  schoolId: "S2", academicYear: "2025-2026", term: 2, classId: "c1",
});
check("term publish updates only the signed-in school's matching class",
  [termPublished?.data?.published, docs.get("termResult", "t1")?.isPublished,
    docs.get("termResult", "t2")?.isPublished, docs.get("termResult", "t3")?.isPublished],
  [2, true, true, undefined]);
check("term publish writes the same timestamp onto every matching result",
  [typeof docs.get("termResult", "t1")?.publishedAt,
    docs.get("termResult", "t1")?.publishedAt === docs.get("termResult", "t2")?.publishedAt],
  ["string", true]);

const annualPublished = post("/api/annual-results/publish", session("school_admin"), {
  academicYear: "2025-2026",
});
check("annual publish queues mirrored results", [annualPublished?.data?.published,
  docs.get("annualResult", "a1")?.isPublished], [1, true]);
check("publishing without a completed school sync falls through",
  post("/api/term-results/publish", session("school_admin"), {
    academicYear: "2025-2026", term: 2,
  }, { ...publishCtx, meta: { get: () => null } }), null);

check("teachers fall through because local class scope is not proven",
  get("/api/term-results", session("teacher"), { academicYear: "2025-2026", term: "2" }), null);
check("bursars fall through because their local marks cannot prove staleness",
  get("/api/term-results", session("bursar"), { academicYear: "2025-2026", term: "2" }), null);
check("missing results permission falls through",
  get("/api/annual-results", session("school_admin", {
    permissions: DEFAULTS_BY_ROLE.school_admin.filter((p) => p !== "results.view"),
  }), { academicYear: "2025-2026" }), null);
check("invalid term falls through to server validation",
  get("/api/term-results", session("school_admin"), { academicYear: "2025-2026", term: "0" }), null);
check("a root admin must choose a school",
  get("/api/annual-results", session("super_admin", { schoolId: null }), { academicYear: "2025-2026" }), null);

console.log(`\n${process.exitCode ? "Some checks failed" : "Period-result checks passed"}`);
