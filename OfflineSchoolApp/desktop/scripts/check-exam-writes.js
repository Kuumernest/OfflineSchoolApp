"use strict";

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");

const db = open(":memory:");
const docs = documents(db);
const queued = [];
const ctx = {
  docs,
  session: { userId: "admin-1", role: "school_admin", schoolId: "S1", permissions: ["exams.manage"] },
  queue: { add: (entry) => {
    queued.push(entry);
    return { seq: queued.length, duplicate: false };
  } },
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

(async () => {
  docs.put("class", { _id: "c1", schoolId: "S1", name: "Form 1" });
  docs.put("subject", { _id: "sub1", schoolId: "S1", name: "Mathematics", coefficient: 2 });
  docs.put("gradingConfig", { _id: "gc1", schoolId: "S1", caEnabled: true, caWeight: 40, testWeight: 60 });

  const denied = await api.handle({
    method: "POST",
    path: "/api/exams",
    body: { schoolId: "S1", _id: "denied-paper", name: "Sequence 1", academicYear: "2026/2027", term: 1 },
  }, { ...ctx, session: { ...ctx.session, permissions: [] } });
  check("a session without exams.manage cannot create an exam locally", [
    denied, docs.get("exam", "denied-paper"), queued.length,
  ], [null, undefined, 0]);

  const created = await api.handle({
    method: "POST",
    path: "/api/exams",
    body: {
      _id: "client-paper",
      caExamId: "client-ca",
      schoolId: "S1",
      name: "Sequence 1",
      type: "test",
      academicYear: "2026/2027",
      term: 1,
      sequenceNumber: 1,
      totalMarks: 20,
      passMark: 10,
      classIds: ["c1"],
    },
  }, ctx);

  const paper = docs.get("exam", "client-paper");
  const caExam = docs.get("exam", "client-ca");
  check("the paper retains the web-chosen id and creates its CA companion", [
    created?.data?.serverId,
    paper?._id,
    caExam?._id,
    caExam?.parentExamId,
    caExam?.type,
  ], ["client-paper", "client-paper", "client-ca", "client-paper", "ca"]);
  check("the queued create carries both stable ids", [
    queued[0]?.body?._id,
    queued[0]?.body?.caExamId,
  ], ["client-paper", "client-ca"]);

  docs.put("exam", {
    _id: "server-exam",
    schoolId: "S1",
    name: "Midterm",
    type: "test",
    academicYear: "2026/2027",
    term: 1,
    deletedAt: null,
    updatedAt: "2026-08-01T10:00:00.000Z",
  });
  await api.handle({
    method: "PUT",
    path: "/api/exams/server-exam",
    body: { schoolId: "S1", name: "Midterm revised" },
  }, ctx);
  check("an offline edit retains the server version it was based on",
    queued[1]?.ifMatch, "2026-08-01T10:00:00.000Z");
  check("audited last-write-wins student edits are not given a timestamp precondition",
    api.requiresIfMatch("PATCH", "/api/students/student-1"), false);

  await api.handle({
    method: "POST",
    path: "/api/exams/client-paper/subjects",
    body: {
      schoolId: "S1",
      classId: "c1",
      subjectId: "sub1",
      maxScore: 20,
      passMark: 10,
    },
  }, ctx);

  const paperSubject = docs.find("examSubject", { examId: "client-paper" })[0];
  const caSubject = docs.find("examSubject", { examId: "client-ca" })[0];
  check("adding a paper subject also creates its CA subject locally", [
    Boolean(paperSubject),
    Boolean(caSubject),
    caSubject?.subjectId,
    caSubject?.maxScore,
  ], [true, true, "sub1", 20]);
  check("the queued subject write carries the CA subject id for server parity", [
    Boolean(queued[2]?.body?.caSubjectId),
    queued[2]?.body?.caSubjectId,
  ], [true, caSubject?._id]);

  // Published results, to be taken back with the exam (owner, 2026-12-06).
  docs.put("exam", { ...docs.get("exam", "client-paper"), resultsPublished: true, resultsPublishedAt: "2026-11-01T00:00:00.000Z" });
  docs.put("resultSummary", { _id: "rs-paper", schoolId: "S1", examId: "client-paper", isPublished: true, publishedAt: "2026-11-01T00:00:00.000Z" });
  docs.put("resultSummary", { _id: "rs-ca", schoolId: "S1", examId: "client-ca", isPublished: true, publishedAt: "2026-11-01T00:00:00.000Z" });
  docs.put("resultSummary", { _id: "rs-other", schoolId: "S1", examId: "other-exam", isPublished: true, publishedAt: "2026-11-01T00:00:00.000Z" });

  const deleted = await api.handle({
    method: "DELETE",
    path: "/api/exams/client-paper",
    query: {},
  }, ctx);
  check("the offline delete says how many results it took back", [
    deleted?.status, deleted?.data?.resultsRetracted,
  ], [200, 2]);
  check("the exam's and its CA's results are unpublished on this machine", [
    docs.get("resultSummary", "rs-paper")?.isPublished,
    docs.get("resultSummary", "rs-paper")?.publishedAt,
    docs.get("resultSummary", "rs-ca")?.isPublished,
    docs.get("exam", "client-paper")?.resultsPublished,
  ], [false, null, false, false]);
  check("another exam's results are untouched", docs.get("resultSummary", "rs-other")?.isPublished, true);
  check("archiving the paper archives its CA companion too", [
    docs.get("exam", "client-paper")?.status,
    Boolean(docs.get("exam", "client-paper")?.deletedAt),
    docs.get("exam", "client-ca")?.status,
    Boolean(docs.get("exam", "client-ca")?.deletedAt),
  ], ["archived", true, "archived", true]);

  console.log(`\n  ${pass} passed, ${fail} failed`);
  db.close();
  process.exitCode = fail ? 1 : 0;
})().catch((err) => {
  console.error("check failed:", err.stack || err.message);
  db.close();
  process.exitCode = 1;
});
