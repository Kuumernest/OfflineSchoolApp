"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const { DEFAULTS_BY_ROLE } = require("../../backend/src/config/permissions");

const db = open(":memory:");
const docs = documents(db);
const schoolId = "S1";
const year = "2026/2027";
const serverUrl = "https://school.example";
const ctx = {
  docs,
  meta: { get: (key) => key === "initialSyncFor" ? `${serverUrl}|${schoolId}` : null },
  server: { serverUrl: () => serverUrl },
  queue: { add: () => ({ seq: 1, duplicate: false }) },
  session: {
    userId: "admin-1", schoolId, role: "school_admin",
    permissions: DEFAULTS_BY_ROLE.school_admin,
  },
};
const path = `/api/academic-structure/${schoolId}/${encodeURIComponent(year)}`;
const terms = [{
  number: 1, name: "Term 1", weight: 100,
  sequences: [{ number: 1, name: "Sequence 1", weight: 100 }],
}];
const put = (body, context = ctx, route = path) =>
  api.handle({ method: "PUT", path: route, body }, context);
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error(`FAIL ${label}\n got: ${JSON.stringify(actual)}\n want: ${JSON.stringify(expected)}`);
    process.exitCode = 1;
  } else console.log(`ok   ${label}`);
};

docs.put("academicStructure", {
  _id: "structure-1", schoolId, academicYear: year, terms: [],
  deletedAt: null, updatedAt: "2026-01-01T00:00:00.000Z",
});

const updated = put({ terms });
check("a valid term structure update is stored and queued",
  [updated?.data?.success, updated?.queued, docs.get("academicStructure", "structure-1")?.terms],
  [true, true, terms]);

docs.put("exam", {
  _id: "exam-2", schoolId, academicYear: year, term: 2, sequenceNumber: 2, deletedAt: null,
});
check("a term change that would orphan an existing exam falls through",
  put({ terms }), null);
check("a body that also changes unsupported academic fields falls through",
  put({ terms, passMark: 12 }), null);
check("a mismatched school path is refused locally",
  put({ terms }, ctx, `/api/academic-structure/S2/${encodeURIComponent(year)}`), null);
check("missing initial sync falls through",
  put({ terms }, { ...ctx, meta: { get: () => null } }), null);

console.log(`\n${process.exitCode ? "Some checks failed" : "Academic-structure checks passed"}`);
