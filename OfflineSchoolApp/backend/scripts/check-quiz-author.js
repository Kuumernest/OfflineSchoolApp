// backend/scripts/check-quiz-author.js
"use strict";

/**
 * A quiz is changed by its author or an administrator — nobody else.
 *
 * PUT and DELETE /quiz/quizzes/:id checked the school only, so any teacher
 * could rewrite, publish or delete a colleague's quiz by id. The rule is the
 * one the bank already follows (questionScope: non-administrators pinned to
 * their own created_by) and homework's ("You do not own this homework").
 * Asserted against the real quiz router:
 *
 *   - another teacher, even one teaching the same class and subject:
 *     PUT, publish (PUT is_published) and DELETE → 403 NOT_QUIZ_AUTHOR, and
 *     the quiz is untouched;
 *   - the author: edit, publish and delete → 200; moving it to a class or
 *     subject they do not teach → 403 SUBJECT_NOT_ASSIGNED;
 *   - an administrator: any quiz of the school, including one with no
 *     recorded author;
 *   - another school's teacher or administrator → 404; a malformed id → 404;
 *   - the bank's own rule (questions) is unchanged.
 *
 *   node scripts/check-quiz-author.js
 */

const { stopQuietly } = require("./stopQuietly");
const express  = require("express");
const mongoose = require("mongoose");
const jwt      = require("jsonwebtoken");
const path     = require("path");

const ROOT = path.join(__dirname, "..");
const SRC  = path.join(ROOT, "src");

let pass = 0, fail = 0;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n       got      ${a}\n       expected ${e}`); }
};

(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-secret-that-is-long-enough";
  process.env.NODE_ENV   = "test";

  const { MongoMemoryServer } = require("mongodb-memory-server");
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 180000 } });
  await mongoose.connect(mongo.getUri());

  require(path.join(SRC, "db/models"));
  const M = (n) => mongoose.model(n);
  const { Quiz, Question } = require(path.join(SRC, "db/models/QuizModule"));

  const S = "68c0000000000000000000a1", S2 = "68c0000000000000000000b2";
  const A = "teacher-a", B = "teacher-b", X = "teacher-x";
  const C1 = "cls-1", C2 = "cls-2", MATH = "sub-math", BIO = "sub-bio";
  await M("School").create([{ _id: S, name: "Alpha Academy", code: "ALPHA" }, { _id: S2, name: "Beta College", code: "BETA" }]);
  const mkUser = (id, role, schoolId) => M("User").create({
    _id: id, name: id, email: `${id}@example.test`, password: "Check-only-passw0rd", role, schoolId, isActive: true,
  });
  await Promise.all([mkUser(A, "teacher", S), mkUser(B, "teacher", S), mkUser("admin", "school_admin", S),
    mkUser(X, "teacher", S2), mkUser("admin-b", "school_admin", S2), mkUser("root", "super_admin", null)]);
  await M("Class").create([{ _id: C1, schoolId: S, name: "Form 5A" }, { _id: C2, schoolId: S, name: "Form 4B" }]);
  await M("Subject").create([
    { _id: MATH, schoolId: S, name: "Mathematics", code: "MAT", classId: C1 },
    { _id: BIO,  schoolId: S, name: "Biology",     code: "BIO", classId: C2 },
  ]);
  // A and B both teach Mathematics in Form 5A: sharing a class is not sharing a quiz.
  await M("TeacherAssignment").create([
    { schoolId: S, teacher: A, class: C1, subject: MATH },
    { schoolId: S, teacher: B, class: C1, subject: MATH },
  ]);

  const auth = require(path.join(ROOT, "middleware", "auth"));
  const app  = express();
  app.use(express.json());
  app.use("/api/quiz", auth.authenticate, require(path.join(SRC, "routes/quiz.routes")));
  app.use((err, _req, res, _next) => res.status(500).json({ success: false, message: err.message }));
  const server = app.listen(0);
  const API    = `http://127.0.0.1:${server.address().port}/api`;

  const call = async (method, url, { token, body } = {}) => {
    const res = await fetch(`${API}${url}`, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let out = {}; try { out = await res.json(); } catch {}
    return { status: res.status, body: out };
  };
  const as = (id, role, schoolId = S) => {
    const token = jwt.sign({ id, role, schoolId }, process.env.JWT_SECRET, { expiresIn: "1h" });
    return {
      post: (u, b) => call("POST",   u, { token, body: b }),
      put:  (u, b) => call("PUT",    u, { token, body: b }),
      del:  (u)    => call("DELETE", u, { token }),
    };
  };
  const tA = as(A, "teacher"), tB = as(B, "teacher"), adm = as("admin", "school_admin");
  const tX = as(X, "teacher", S2), admB = as("admin-b", "school_admin", S2);

  let r = await tA.post("/quiz/quizzes", { title: "A's quiz", class_id: C1, subject_id: MATH });
  check("A creates a quiz → 201, authored by A", [r.status, r.body?.quiz?.created_by], [201, A]);
  const qa = String(r.body?.quiz?._id);
  const fresh = () => Quiz.findById(qa).lean();

  console.log("\n--- another teacher of the same class and subject ---");
  r = await tB.put(`/quiz/quizzes/${qa}`, { title: "hijacked", class_id: C1, subject_id: MATH });
  check("B editing A's quiz → 403 NOT_QUIZ_AUTHOR", [r.status, r.body?.code], [403, "NOT_QUIZ_AUTHOR"]);
  check("  title untouched", (await fresh()).title, "A's quiz");
  r = await tB.put(`/quiz/quizzes/${qa}`, { is_published: true });
  check("B publishing A's quiz → 403", [r.status, r.body?.code], [403, "NOT_QUIZ_AUTHOR"]);
  check("  still a draft", (await fresh()).is_published, false);
  r = await tB.put(`/quiz/quizzes/${qa}`, { available_from: "garbage" });
  check("B's bad date is refused as not theirs before it is looked at", [r.status, r.body?.code], [403, "NOT_QUIZ_AUTHOR"]);
  r = await tB.del(`/quiz/quizzes/${qa}`);
  check("B deleting A's quiz → 403", [r.status, r.body?.code], [403, "NOT_QUIZ_AUTHOR"]);
  check("  not deleted", (await fresh()).deleted_at, null);

  console.log("\n--- the author ---");
  r = await tA.put(`/quiz/quizzes/${qa}`, { title: "A's quiz v2", class_id: C1, subject_id: MATH, created_by: B });
  check("A editing their own → 200, the author unchanged whatever the body says", [r.status, r.body?.quiz?.title, r.body?.quiz?.created_by], [200, "A's quiz v2", A]);
  r = await tA.put(`/quiz/quizzes/${qa}`, { is_published: true });
  check("A publishing their own → 200", [r.status, r.body?.quiz?.is_published], [200, true]);
  r = await tA.put(`/quiz/quizzes/${qa}`, { class_id: C2, subject_id: BIO });
  check("A moving it to a class and subject they do not teach → 403 SUBJECT_NOT_ASSIGNED", [r.status, r.body?.code], [403, "SUBJECT_NOT_ASSIGNED"]);
  r = await tA.put(`/quiz/quizzes/${qa}`, { subject_id: BIO });
  check("  or just the subject → 403", [r.status, r.body?.code], [403, "SUBJECT_NOT_ASSIGNED"]);
  r = await tA.put(`/quiz/quizzes/${qa}`, { class_id: "" });
  check("  emptying the class → 400", [r.status, r.body?.code], [400, "CLASS_SUBJECT_REQUIRED"]);
  check("  still in Form 5A, Mathematics", [(await fresh()).class_id, (await fresh()).subject_id], [C1, MATH]);

  console.log("\n--- the administrator ---");
  r = await adm.put(`/quiz/quizzes/${qa}`, { title: "Edited by the office", class_id: C2, subject_id: BIO });
  check("an administrator edits A's quiz, anywhere in the school → 200", [r.status, r.body?.quiz?.title, r.body?.quiz?.class_id], [200, "Edited by the office", C2]);
  const orphan = await Quiz.create({ schoolId: S, title: "No author", class_id: C1, subject_id: MATH, created_by: null });
  r = await tA.put(`/quiz/quizzes/${orphan._id}`, { title: "mine now" });
  check("a quiz with no recorded author: a teacher → 403", [r.status, r.body?.code], [403, "NOT_QUIZ_AUTHOR"]);
  r = await adm.put(`/quiz/quizzes/${orphan._id}`, { title: "Office's" });
  check("  an administrator → 200", [r.status, r.body?.quiz?.title], [200, "Office's"]);
  r = await adm.del(`/quiz/quizzes/${orphan._id}`);
  check("  and may delete it → 200", r.status, 200);

  console.log("\n--- other schools, bad ids ---");
  r = await tX.put(`/quiz/quizzes/${qa}`, { title: "x" });
  check("another school's teacher → 404", r.status, 404);
  r = await admB.del(`/quiz/quizzes/${qa}`);
  check("another school's administrator → 404, not deleted", [r.status, (await fresh()).deleted_at], [404, null]);
  check("a malformed id → 404 on PUT", (await tA.put("/quiz/quizzes/nope", { title: "x" })).status, 404);
  check("a malformed id → 404 on DELETE", (await tA.del("/quiz/quizzes/nope")).status, 404);

  console.log("\n--- the author deletes ---");
  r = await tA.del(`/quiz/quizzes/${qa}`);
  check("A deleting their own → 200, soft-deleted", [r.status, (await fresh()).deleted_at !== null], [200, true]);

  console.log("\n--- the bank's rule is unchanged ---");
  const q = await Question.create({ schoolId: S, created_by: A, subject_id: MATH, question_text: "A's",
    question_type: "true_false", options: [{ option_text: "T", is_correct: true }, { option_text: "F" }] });
  check("B editing A's question → 404", (await tB.put(`/quiz/questions/${q._id}`, { question_text: "x" })).status, 404);
  check("A editing it → 200", (await tA.put(`/quiz/questions/${q._id}`, { question_text: "A's v2" })).status, 200);

  console.log("");
  console.log(`  ${pass} passed, ${fail} failed`);
  server.close(); server.closeAllConnections?.();
  await mongoose.disconnect(); await stopQuietly(mongo);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error("check failed:", err); process.exit(1); });
