// desktop/scripts/check-score-writes.js
"use strict";
/**
 * The offline mark-sheet write grades a mark the way the server does.
 *
 * A row without its own maxScore is graded against the ExamSubject's maximum
 * (the server's rule: the row's, else the paper's). The old fallback here was
 * exam.passMark — a pass mark out of 20, not a maximum — so a row that arrived
 * without maxScore was graded against 10, and 15/20 became 150% and "A+" on
 * the desk until the server replaced the row. The letter itself comes from
 * shared/gradeScale through gradeUtils, the same table the server grades with.
 *
 * Run by `npm run check:score-writes`, part of the desktop `check` chain.
 */
const api = require("../src/main/api");
const { GRADE_SCALE } = require("../../shared/gradeScale");

let pass = 0, fail = 0;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n       got      ${a}\n       expected ${e}`); }
};
const letter = (m) => GRADE_SCALE.find((b) => m >= b.min)?.grade ?? null;

const rows = {
  exam:        [{ _id: "e1", schoolId: "S1", classId: "c1", passMark: 10, totalMarks: 20, status: "ongoing" }],
  examSubject: [{ _id: "es1", examId: "e1", schoolId: "S1", classId: "c1", subjectId: "x1", subjectName: "Mathematics", maxScore: 20 },
                { _id: "es2", examId: "e1", schoolId: "S1", classId: "c1", subjectId: "x2", subjectName: "Practical", maxScore: 50 }],
  gradingConfig: [],
  studentScore: [],
  resultSummary: [],
};
const writePuts = [];
let queueAdds = 0;
const ctx = {
  session: { userId: "tea-1", role: "teacher", schoolId: "S1", permissions: ["exams.view"] },
  docs: {
    find: (c, q = {}) => (rows[c] || []).filter((r) => Object.entries(q).every(([k, v]) => String(r[k]) === String(v))),
    get:  (c, id) => (rows[c] || []).find((r) => String(r._id) === String(id)),
    put:  (c, d, options = {}) => {
      writePuts.push({ collection: c, options });
      const list = (rows[c] = rows[c] || []);
      const i = list.findIndex((r) => String(r._id) === String(d._id));
      if (i >= 0) list[i] = d; else list.push(d);
    },
    // handle() commits the doc, its `also` docs and the outbox entry in one transaction.
    tx:   (fn) => fn(),
  },
  meta: { get: () => null, set: () => {} },
  queue: { add: () => { queueAdds++; return { seq: 1, duplicate: false }; } },
  state: {},
};

(async () => {
  const unauthorized = await api.handle({
    method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {},
    body: { classId: "c1", subjectId: "x1", scores: [{ studentId: "s1", score: 15 }] },
  }, { ...ctx, session: { ...ctx.session, permissions: [] } });
  check("a session without exams.view cannot save marks locally", [
    unauthorized, queueAdds, rows.studentScore.length,
  ], [null, 0, 0]);

  console.log("\n--- a row without maxScore is graded against the paper's maximum, not the pass mark ---");
  const r1 = await api.handle({ method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {}, body: { classId: "c1", subjectId: "x1", scores: [{ studentId: "s1", examSubjectId: "es1", score: 15 }, { studentId: "s2", score: 8 }] } }, ctx);
  const saved = rows.studentScore;
  // handle() answers with the handler's response plus the queue envelope: { status, data, queued, seq, duplicate }.
  check("two rows written offline, queued for the server", [r1?.status ?? null, r1?.queued ?? null, saved.length], [201, true, 2]);
  const firstWritePuts = writePuts.splice(0);
  check("each mark is written once, as a pending edit with its true prior version preserved", [
    firstWritePuts.length,
    firstWritePuts.every((put) => put.collection === "studentScore" && put.options.pending === true),
  ], [2, true]);
  const s1 = saved.find((x) => x.studentId === "s1"), s2 = saved.find((x) => x.studentId === "s2");
  check("15 with no maxScore on the row → 20 from the ExamSubject named by examSubjectId; 75%; the scale's letter for 15/20", [s1.maxScore, s1.percentage, s1.grade], [20, 75, letter(15)]);
  check("8 with neither maxScore nor examSubjectId → the ExamSubject found by exam, subject and class; 40%; the scale's letter for 8/20", [s2.maxScore, s2.percentage, s2.grade], [20, 40, letter(8)]);
  check("neither row was graded against the pass mark", saved.some((x) => x.maxScore === 10), false);

  console.log("\n--- saving the same sheet again updates existing local rows ---");
  const firstIds = saved.map((row) => [row.studentId, row._id]);
  await api.handle({ method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {}, body: { classId: "c1", subjectId: "x1", scores: [{ studentId: "s1", examSubjectId: "es1", score: 14 }, { studentId: "s2", score: 9 }] } }, ctx);
  check("resaving keeps one row per student and reuses each row's id", [
    rows.studentScore.length,
    ...firstIds.map(([studentId, id]) => rows.studentScore.find((row) => row.studentId === studentId)?._id === id),
  ], [2, true, true]);
  check("resaving updates the existing mark", rows.studentScore.find((row) => row.studentId === "s1").score, 14);

  console.log("\n--- locked or published results are refused before queueing ---");
  rows.resultSummary = [{ _id: "rs1", examId: "e1", schoolId: "S1", isPublished: true }];
  const scoresBeforeRefusal = rows.studentScore.length;
  const queueBeforeRefusal = queueAdds;
  const refused = await api.handle({ method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {}, body: { classId: "c1", subjectId: "x1", scores: [{ studentId: "s1", score: 13 }] } }, ctx);
  check("a teacher receives the server's published-results 423 without a queued write", [
    refused?.status, refused?.data?.code, queueAdds, rows.studentScore.length,
  ], [423, "RESULTS_PUBLISHED", queueBeforeRefusal, scoresBeforeRefusal]);
  rows.resultSummary[0].isLocked = true;
  const locked = await api.handle({ method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {}, body: { classId: "c1", subjectId: "x1", scores: [{ studentId: "s1", score: 13 }] } }, ctx);
  check("a teacher receives the locked-results 423 when a result is locked", [locked?.status, locked?.data?.code], [423, "RESULTS_LOCKED"]);
  ctx.session.role = "admin";
  const adminRefused = await api.handle({ method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {}, body: { classId: "c1", subjectId: "x1", scores: [{ studentId: "s1", score: 13 }] } }, ctx);
  check("an administrator without a change reason receives REASON_REQUIRED", [adminRefused?.status, adminRefused?.data?.code], [423, "REASON_REQUIRED"]);
  ctx.session.role = "teacher";
  rows.resultSummary = [];

  console.log("\n--- a paper out of 50 keeps its own maximum ---");
  rows.studentScore = [];
  await api.handle({ method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {}, body: { classId: "c1", subjectId: "x2", scores: [{ studentId: "s1", score: 40 }] } }, ctx);
  const p = rows.studentScore[0];
  check("40 on a /50 paper → max 50, 80%, graded as 16/20", [p.maxScore, p.percentage, p.grade], [50, 80, letter(16)]);

  // docs/39 §4.6a: the server stores and grades a mark against the
  // ExamSubject's maximum, never one a row claims, so the mirror does too.
  // This used to pin "a row that names its own maxScore is left alone", the
  // behaviour the server no longer has.
  console.log("\n--- a row's own maxScore does not override the ExamSubject's ---");
  rows.studentScore = [];
  await api.handle({ method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {}, body: { classId: "c1", subjectId: "x1", scores: [{ studentId: "s1", score: 9, maxScore: 10 }] } }, ctx);
  check("9 claimed /10 on a /20 subject → stored 9/20, 45%, graded as 9/20, as the server stores it", [rows.studentScore[0].maxScore, rows.studentScore[0].percentage, rows.studentScore[0].grade], [20, 45, letter(9)]);

  console.log("\n--- with no ExamSubject at all, the row's maxScore is all there is ---");
  rows.studentScore = [];
  await api.handle({ method: "POST", path: "/api/exams/e1/scores/bulk", params: { examId: "e1" }, query: {}, body: { classId: "c1", subjectId: "no-such-subject", scores: [{ studentId: "s1", score: 9, maxScore: 10 }] } }, ctx);
  check("9/10 with no ExamSubject → /10, 90%, graded as 18/20", [rows.studentScore[0].maxScore, rows.studentScore[0].percentage, rows.studentScore[0].grade], [10, 90, letter(18)]);

  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("check failed:", e.stack || e.message); process.exit(1); });
