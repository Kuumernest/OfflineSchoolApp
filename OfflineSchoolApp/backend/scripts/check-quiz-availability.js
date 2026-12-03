// backend/scripts/check-quiz-availability.js
"use strict";

/**
 * A quiz's availability window survives the server, and the server holds it.
 *
 * The phone stored and sent available_from / available_until, and its student
 * screens honour them, but the Quiz schema had no such paths, so the server
 * dropped them. Asserted against the real quiz router:
 *
 *   - create and update store them and answer with them; the student's
 *     /quiz/sync carries them (the phone shows "Opens …" from it);
 *   - a date that does not parse → 400 INVALID_DATE; a window that closes
 *     before (or as) it opens → 400 INVALID_WINDOW, on an update naming only
 *     one end too; null clears an end;
 *   - POST /quiz/attempts: before the quiz opens → 403 QUIZ_NOT_OPEN (by the
 *     server's clock, whatever the device says); sat after it closed →
 *     403 QUIZ_CLOSED; sat inside the window but posted after it closed (the
 *     offline case) → accepted, judged by the device's SQLite-format times;
 *     a replay of a stored attempt is never refused;
 *   - a quiz without dates — including one stored before the fields existed —
 *     is always available.
 *
 *   node scripts/check-quiz-availability.js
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

/** SQLite's datetime('now') shape, which the phone stamps attempts with. */
const sqlite = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);

(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-secret-that-is-long-enough";
  process.env.NODE_ENV   = "test";

  const { MongoMemoryServer } = require("mongodb-memory-server");
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 180000 } });
  await mongoose.connect(mongo.getUri());

  require(path.join(SRC, "db/models"));
  const M = (n) => mongoose.model(n);
  const { Quiz, QuizAttempt } = require(path.join(SRC, "db/models/QuizModule"));

  const S = "68c0000000000000000000a1";
  const T = "teacher-a", C = "cls-1", MATH = "sub-math";
  await M("School").create({ _id: S, name: "Alpha Academy", code: "ALPHA" });
  const mkUser = (id, role) => M("User").create({
    _id: id, name: id, email: `${id}@example.test`, password: "Check-only-passw0rd", role, schoolId: S, isActive: true,
  });
  await Promise.all([mkUser(T, "teacher"), mkUser("admin", "school_admin"), mkUser("u-st", "student")]);
  await M("Class").create({ _id: C, schoolId: S, name: "Form 5A" });
  await M("Subject").create({ _id: MATH, schoolId: S, name: "Mathematics", code: "MAT", classId: C });
  await M("TeacherAssignment").create({ schoolId: S, teacher: T, class: C, subject: MATH });
  await M("Student").create({
    _id: "st-1", userId: "u-st", schoolId: S, classId: C, studentName: "Student One",
    enrollmentNo: "A-1", isActive: true, status: "approved",
  });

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
  const as = (id, role) => {
    const token = jwt.sign({ id, role, schoolId: S }, process.env.JWT_SECRET, { expiresIn: "1h" });
    return {
      get:  (u)    => call("GET",  u, { token }),
      post: (u, b) => call("POST", u, { token, body: b }),
      put:  (u, b) => call("PUT",  u, { token, body: b }),
    };
  };
  const teacher = as(T, "teacher"), admin = as("admin", "school_admin"), student = as("u-st", "student");

  const now  = Date.now();
  const DAY  = 24 * 3600 * 1000;
  const iso  = (ms) => new Date(ms).toISOString();
  const base = { title: "Q", class_id: C, subject_id: MATH };

  console.log("\n--- create and update keep the window ---");
  let r = await teacher.post("/quiz/quizzes", { ...base, title: "Open now", available_from: iso(now - DAY), available_until: iso(now + DAY) });
  check("create → 201 with both dates", [r.status, r.body?.quiz?.available_from, r.body?.quiz?.available_until], [201, iso(now - DAY), iso(now + DAY)]);
  const openId = String(r.body?.quiz?._id);
  check("stored as dates", (await Quiz.findById(openId).lean()).available_from instanceof Date, true);
  r = await teacher.post("/quiz/quizzes", { ...base, title: "No dates" });
  check("create without dates → both null (always open)", [r.status, r.body?.quiz?.available_from, r.body?.quiz?.available_until], [201, null, null]);
  const undatedId = String(r.body?.quiz?._id);
  r = await teacher.post("/quiz/quizzes", { ...base, title: "Empty strings", available_from: "", available_until: null });
  check("\"\" and null are open ends", [r.status, r.body?.quiz?.available_from, r.body?.quiz?.available_until], [201, null, null]);
  r = await teacher.post("/quiz/quizzes", { ...base, title: "Bad", available_from: "next tuesday" });
  check("a date that does not parse → 400 INVALID_DATE", [r.status, r.body?.code], [400, "INVALID_DATE"]);
  r = await teacher.post("/quiz/quizzes", { ...base, title: "Bad", available_from: { $gt: "" } });
  check("an object is not a date → 400 INVALID_DATE", [r.status, r.body?.code], [400, "INVALID_DATE"]);
  r = await teacher.post("/quiz/quizzes", { ...base, title: "Backwards", available_from: iso(now + DAY), available_until: iso(now - DAY) });
  check("closes before it opens → 400 INVALID_WINDOW", [r.status, r.body?.code], [400, "INVALID_WINDOW"]);
  r = await teacher.post("/quiz/quizzes", { ...base, title: "Zero", available_from: iso(now), available_until: iso(now) });
  check("closes as it opens → 400 INVALID_WINDOW", [r.status, r.body?.code], [400, "INVALID_WINDOW"]);
  check("nothing was created by the refusals", await Quiz.countDocuments({ title: { $in: ["Bad", "Backwards", "Zero"] } }), 0);

  r = await teacher.put(`/quiz/quizzes/${openId}`, { available_until: iso(now - 2 * DAY) });
  check("an update closing it before the stored opening → 400 INVALID_WINDOW", [r.status, r.body?.code], [400, "INVALID_WINDOW"]);
  check("  and the stored window is untouched", (await Quiz.findById(openId).lean()).available_until.toISOString(), iso(now + DAY));
  r = await teacher.put(`/quiz/quizzes/${openId}`, { available_until: iso(now + 2 * DAY) });
  check("an update moving the close → 200, returned", [r.status, r.body?.quiz?.available_until], [200, iso(now + 2 * DAY)]);
  r = await teacher.put(`/quiz/quizzes/${undatedId}`, { available_from: "garbage" });
  check("an update with a bad date → 400 INVALID_DATE", [r.status, r.body?.code], [400, "INVALID_DATE"]);
  r = await teacher.put(`/quiz/quizzes/${undatedId}`, { available_from: iso(now + DAY) });
  check("an update opening it tomorrow → 200", [r.status, r.body?.quiz?.available_from], [200, iso(now + DAY)]);
  r = await teacher.put(`/quiz/quizzes/${undatedId}`, { available_from: null });
  check("null clears it again", [r.status, r.body?.quiz?.available_from], [200, null]);
  r = await teacher.put("/quiz/quizzes/not-an-id", { title: "x" });
  check("a malformed id → 404, not 500", r.status, 404);

  // The quizzes students will sit, published.
  const mk = async (title, from, until) => {
    const q = await Quiz.create({ schoolId: S, title, class_id: C, subject_id: MATH, created_by: T, is_published: true,
      available_from: from, available_until: until });
    return String(q._id);
  };
  const futureId = await mk("Opens tomorrow", new Date(now + DAY), null);
  const closedId = await mk("Closed yesterday", new Date(now - 3 * DAY), new Date(now - DAY));
  await Quiz.updateOne({ _id: openId }, { is_published: true });
  // A quiz stored before the fields existed: no paths at all.
  const legacy = await Quiz.collection.insertOne({ schoolId: S, title: "Legacy", class_id: C, subject_id: MATH,
    created_by: T, is_published: true, deleted_at: null, questions: [] });
  const legacyId = String(legacy.insertedId);

  console.log("\n--- the student's list carries the window ---");
  r = await student.get("/quiz/sync");
  const byTitle = new Map((r.body?.data?.quizzes ?? []).map((q) => [q.title, q]));
  check("the not-yet-open quiz is listed with its opening (the phone shows \"Opens …\")", byTitle.get("Opens tomorrow")?.available_from, iso(now + DAY));
  check("the closed quiz is listed with its close", byTitle.get("Closed yesterday")?.available_until, iso(now - DAY));
  check("the legacy quiz is listed, no dates", [byTitle.has("Legacy"), byTitle.get("Legacy")?.available_from ?? null], [true, null]);
  r = await teacher.get("/quiz/sync");
  check("the teacher's sync returns them too", (r.body?.data?.quizzes ?? []).find((q) => String(q._id) === openId)?.available_until, iso(now + 2 * DAY));
  r = await admin.get("/quiz/quizzes");
  check("and GET /quiz/quizzes", (r.body?.quizzes ?? []).find((q) => String(q._id) === openId)?.available_from, iso(now - DAY));

  console.log("\n--- sitting it: POST /quiz/attempts ---");
  const sit = (quizId, n, startedMs, submittedMs) => student.post("/quiz/attempts", {
    quiz_id: quizId, attempt_number: n, status: "submitted", raw_score: 1, max_score: 1, percentage: 100, is_passed: true,
    ...(startedMs   != null ? { started_at:   sqlite(startedMs)   } : {}),
    ...(submittedMs != null ? { submitted_at: sqlite(submittedMs) } : {}),
  });
  r = await sit(openId, 1, now - 60000, now - 1000);
  check("inside the window → 201", r.status, 201);
  r = await sit(undatedId, 1, now - 60000, now - 1000);
  check("a quiz with no dates → 201", r.status, 201);
  r = await sit(legacyId, 1, null, null);
  check("a legacy quiz with no date paths → 201", r.status, 201);
  r = await sit(futureId, 1, now, now);
  check("before it opens → 403 QUIZ_NOT_OPEN", [r.status, r.body?.code], [403, "QUIZ_NOT_OPEN"]);
  r = await sit(futureId, 1, now + 2 * DAY, now + 2 * DAY);
  check("a device claiming a future time is still refused by the server's clock", [r.status, r.body?.code], [403, "QUIZ_NOT_OPEN"]);
  r = await sit(closedId, 1, now - 1000, now);
  check("sat after it closed → 403 QUIZ_CLOSED", [r.status, r.body?.code], [403, "QUIZ_CLOSED"]);
  r = await sit(closedId, 1, null, null);
  check("no times given, judged now → 403 QUIZ_CLOSED", [r.status, r.body?.code], [403, "QUIZ_CLOSED"]);
  r = await sit(closedId, 1, now - 2 * DAY - 600000, now - 2 * DAY);
  check("sat inside the window offline, posted after it closed → 201", r.status, 201);
  check("nothing stored for the refusals", await QuizAttempt.countDocuments({ quiz_id: futureId }), 0);
  r = await sit(closedId, 1, now - 1000, now);
  check("a replay of the stored attempt is answered, not refused", [r.status, r.body?.replay], [200, true]);
  r = await sit(closedId, 2, now - 2 * DAY - 600000, now - DAY + 60000);
  check("started inside, submitted a minute after close → 403 QUIZ_CLOSED", [r.status, r.body?.code], [403, "QUIZ_CLOSED"]);

  console.log("");
  console.log(`  ${pass} passed, ${fail} failed`);
  server.close(); server.closeAllConnections?.();
  await mongoose.disconnect(); await stopQuietly(mongo);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error("check failed:", err); process.exit(1); });
