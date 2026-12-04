"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const { DEFAULTS_BY_ROLE } = require("../../backend/src/config/permissions");

const db = open(":memory:");
const docs = documents(db);
const serverUrl = "https://school.example";
const session = (role = "school_admin", extra = {}) => ({
  userId: "admin-1", schoolId: "S1", role,
  permissions: DEFAULTS_BY_ROLE[role] ?? [],
  ...extra,
});
const ctx = {
  docs,
  meta: { get: (key) => key === "initialSyncFor" ? `${serverUrl}|S1` : null },
  server: { serverUrl: () => serverUrl },
  queue: { add: () => ({ seq: 1, duplicate: false }) },
};
const call = (method, path, body, user = session(), context = ctx) =>
  api.handle({ method, path, body }, { ...context, session: user });
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}\n got: ${JSON.stringify(actual)}\n want: ${JSON.stringify(expected)}`);
    process.exitCode = 1;
  } else console.log(`ok   ${label}`);
};

docs.put("student", { _id: "student-1", schoolId: "S1", classId: "class-1", deletedAt: null });
docs.put("intelligenceReview", {
  _id: "review-1", schoolId: "S1", studentId: "student-1", reviewedBy: "admin-1",
  review: { reason: "old" }, revisions: [], version: 1, deletedAt: null,
});
docs.put("intervention", {
  _id: "intervention-1", schoolId: "S1", studentId: "student-1", classId: "class-1",
  sourceType: "development_guidance", status: "planned", statusHistory: [],
  development: {
    lifecycle: "PROPOSED", lifecycleHistory: [], reviews: [],
    startDate: "2026-12-04", engineVersions: {},
  },
  version: 1, deletedAt: null,
});

const revised = call("PATCH", "/api/insights/reviews/review-1", {
  version: 1, review: { reason: "corrected" },
});
check("an author can revise their mirrored intelligence review",
  [revised?.data?.success, revised?.queued,
    docs.get("intelligenceReview", "review-1")?.review?.reason,
    docs.get("intelligenceReview", "review-1")?.revisions?.length],
  [true, true, "corrected", 1]);
check("another author cannot revise the review locally",
  call("PATCH", "/api/insights/reviews/review-1", { review: {} },
    session("school_admin", { userId: "admin-2" })), null);

const accepted = call("PATCH", "/api/insights/student/student-1/interventions/intervention-1", {
  action: "accept",
});
check("an administrator can accept a mirrored development intervention",
  [accepted?.data?.success, accepted?.data?.changed,
    docs.get("intervention", "intervention-1")?.development?.lifecycle,
    docs.get("intervention", "intervention-1")?.development?.lifecycleHistory?.[0]?.action],
  [true, true, "ACCEPTED", "accept"]);

const evidence = call("POST", "/api/insights/student/student-1/evidence", {
  _id: "evidence-1", kind: "exposure", area: "quantitative_scientific", activity: "Science club",
  date: "2026-12-04",
});
check("office evidence is stored and queued for an in-school student",
  [evidence?.status, evidence?.data?.success, evidence?.queued,
    docs.get("explorationEvidence", "evidence-1")?.source,
    docs.get("explorationEvidence", "evidence-1")?.studentId],
  [201, true, true, "office", "student-1"]);
check("evidence for a student outside the mirror's school falls through",
  call("POST", "/api/insights/student/student-1/evidence", {
    kind: "exposure", area: "quantitative_scientific", activity: "Science club", date: "2026-12-04",
  }, session("school_admin", { schoolId: "S2" })), null);
check("teacher evidence writes fall through because local class scope is not proven",
  call("POST", "/api/insights/student/student-1/evidence", {
    kind: "exposure", area: "quantitative_scientific", activity: "Science club", date: "2026-12-04",
  }, session("teacher")), null);

console.log(`\n${process.exitCode ? "Some checks failed" : "Intelligence-write checks passed"}`);
