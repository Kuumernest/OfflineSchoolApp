// backend/scripts/check-versioned-replies.js
"use strict";

/**
 * A versioned write answers with the new version of every row it changed.
 *
 * The desktop queues updates to some records with If-Match: the updatedAt it
 * last saw (docs/11-conflict-resolution.md). When one queued write succeeds,
 * sync/engine.js finds { _id, updatedAt } of the row in the server's answer
 * and moves the next queued write to that row onto it. A reply without it
 * leaves the next write on the old version, and this machine's own second
 * edit comes back 412 and blocks the outbox.
 *
 *   PUT /admin/settings/id-card        twice in a row (found by check:desktop)
 *   PATCH /templates/:id/default       the template, and the old default it
 *                                      cleared; no other template is touched
 *
 * And the general case (db/plugins/syncVersions.js): a write that changes
 * OTHER version-checked rows as a side effect lists them in `syncVersions`.
 *
 *   PUT /admin/subjects/:id            a coefficient change re-weights the
 *                                      subject's exam subjects (updateMany)
 *   PUT /approvals/thresholds          stored on the school (updateOne)
 *   rows matched but not changed, reads, and refusals list nothing
 *
 *   node scripts/check-versioned-replies.js
 */

const { stopQuietly } = require("./stopQuietly");
const express  = require("express");
const mongoose = require("mongoose");
const jwt      = require("jsonwebtoken");
const path     = require("path");

const ROOT = path.join(__dirname, "..");
const SRC  = path.join(ROOT, "src");

let pass = 0;
let fail = 0;
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    pass++;
    console.log(`  ok   ${label}`);
  } else {
    fail++;
    console.log(`  FAIL ${label}\n       got      ${JSON.stringify(actual)}\n       expected ${JSON.stringify(expected)}`);
  }
};

(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-secret-that-is-long-enough";
  process.env.NODE_ENV   = "test";

  const { MongoMemoryServer } = require("mongodb-memory-server");
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 180000 } });
  await mongoose.connect(mongo.getUri());
  require(path.join(SRC, "db/models"));
  const M = (n) => mongoose.model(n);
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));

  const S = "68e0000000000000000000e1";
  await M("School").create({ _id: S, name: "Versioned", code: "VRS", email: "vrs@example.test",
    settings: { academicYear: "2026/2027" } });
  await M("User").create({ _id: "admin-v", name: "Admin", email: "admin-v@example.test",
    password: "Check-only-passw0rd", role: "school_admin", schoolId: S, isActive: true });

  const old = new Date("2026-09-01T08:00:00Z");
  await M("ReportTemplate").collection.insertMany([
    { _id: "tpl-a", schoolId: S, name: "A", html: "<p>A</p>", isDefault: true,  version: 1, deletedAt: null, createdAt: old, updatedAt: old },
    { _id: "tpl-b", schoolId: S, name: "B", html: "<p>B</p>", isDefault: false, version: 1, deletedAt: null, createdAt: old, updatedAt: old },
    { _id: "tpl-c", schoolId: S, name: "C", html: "<p>C</p>", isDefault: false, version: 1, deletedAt: null, createdAt: old, updatedAt: old },
  ]);

  const auth = require(path.join(ROOT, "middleware", "auth"));
  const app  = express();
  app.use(express.json());
  app.use("/api", require(path.join(SRC, "db/plugins/syncVersions")).middleware);
  app.use("/api/approvals", auth.authenticate, require(path.join(SRC, "routes/approvals.routes")));
  app.use("/api/exams",     auth.authenticate, require(path.join(SRC, "routes/exam.routes")));
  app.use("/api/admin",     auth.authenticate, require(path.join(SRC, "routes/admin.routes")));
  app.use("/api/templates", auth.authenticate, require(path.join(SRC, "routes/template.routes")));
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message }));
  const server = app.listen(0);
  const API    = `http://127.0.0.1:${server.address().port}/api`;
  const token  = jwt.sign({ id: "admin-v", role: "school_admin", schoolId: S }, process.env.JWT_SECRET, { expiresIn: "1h" });
  const send = async (method, url, body, ifMatch) => {
    const r = await fetch(`${API}${url}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`, "content-type": "application/json",
        ...(ifMatch ? { "if-match": ifMatch } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  // The engine's own lookup, so this checks exactly what the desktop reads.
  const findVersioned = (value, id) => {
    if (!id || !value || typeof value !== "object") return null;
    if (Array.isArray(value)) {
      for (const item of value) { const f = findVersioned(item, id); if (f) return f; }
      return null;
    }
    if (String(value._id ?? value.id ?? "") === String(id) && typeof value.updatedAt === "string") return value;
    for (const item of Object.values(value)) { const f = findVersioned(item, id); if (f) return f; }
    return null;
  };

  console.log("\n--- ID card settings, two queued edits ---");
  const schoolV0 = (await M("School").findById(S).lean()).updatedAt.toISOString();
  const first = await send("PUT", "/admin/settings/id-card", { schoolId: S, gateEarlyBefore: "13:30" }, schoolV0);
  check("the first edit is applied", first.status, 200);
  const v1 = findVersioned(first.body, S)?.updatedAt;
  check("its reply carries the school's new version", Boolean(v1) && v1 !== schoolV0, true);
  const second = await send("PUT", "/admin/settings/id-card", { schoolId: S, validUntil: "" }, v1);
  check("the second edit, on that version, is applied (not 412)", second.status, 200);

  console.log("\n--- setting the default template ---");
  const set = await send("PATCH", "/templates/tpl-b/default", { schoolId: S }, old.toISOString());
  check("B becomes the default", set.status, 200);
  const bV = findVersioned(set.body, "tpl-b");
  check("the reply carries B's new version", Boolean(bV?.updatedAt) && bV.updatedAt !== old.toISOString(), true);
  const aV = findVersioned(set.body, "tpl-a");
  check("and A's, the old default it cleared", [Boolean(aV?.updatedAt), aV?.isDefault], [true, false]);
  check("C, never the default, is not listed", findVersioned(set.body, "tpl-c"), null);
  check("and C's version did not move",
    (await M("ReportTemplate").findById("tpl-c").lean()).updatedAt.toISOString(), old.toISOString());
  check("exactly one default", await M("ReportTemplate").countDocuments({ schoolId: S, isDefault: true }), 1);

  const editB = await send("PUT", "/templates/tpl-b", { schoolId: S, name: "B2" }, bV.updatedAt);
  check("a queued edit to B on its new version is applied", editB.status, 200);
  const editA = await send("PUT", "/templates/tpl-a", { schoolId: S, name: "A2" }, aV.updatedAt);
  check("a queued edit to A on its new version is applied", editA.status, 200);
  const editC = await send("PUT", "/templates/tpl-c", { schoolId: S, name: "C2" }, old.toISOString());
  check("a queued edit to C made before the switch is applied (C never changed)", editC.status, 200);

  const again = await send("PATCH", "/templates/tpl-b/default", { schoolId: S },
    (await M("ReportTemplate").findById("tpl-b").lean()).updatedAt.toISOString());
  check("re-confirming the current default keeps it", [again.status,
    (await M("ReportTemplate").findById("tpl-b").lean()).isDefault], [200, true]);
  check("and clears nothing", again.body.cleared, []);

  const online = await send("PATCH", "/templates/tpl-c/default", { schoolId: S });
  check("without If-Match (the web) it still works", [online.status,
    await M("ReportTemplate").countDocuments({ schoolId: S, isDefault: true }),
    (await M("ReportTemplate").findById("tpl-c").lean()).isDefault], [200, 1, true]);

  console.log("\n--- side effects: syncVersions ---");
  const listed = (body, collection, id) =>
    (body.syncVersions ?? []).find((v) => v.collection === collection && v._id === id) ?? null;

  check("the default switch lists B and A in syncVersions, not C",
    [Boolean(listed(set.body, "reportTemplate", "tpl-b")), Boolean(listed(set.body, "reportTemplate", "tpl-a")),
     listed(set.body, "reportTemplate", "tpl-c")], [true, true, null]);

  // A subject with coefficient 2, on two exams' subject lists at weight 200,
  // and a third exam subject someone overrode (weight 150): the coefficient
  // change re-weights the first two only.
  await M("Class").collection.insertOne({ _id: "cls-v", schoolId: S, name: "Form 1", isActive: true, deletedAt: null,
    createdAt: old, updatedAt: old });
  await M("Subject").collection.insertOne({ _id: "sub-v", schoolId: S, name: "Maths", classId: "cls-v",
    coefficient: 2, isActive: true, deletedAt: null, createdAt: old, updatedAt: old });
  await M("Exam").collection.insertMany(["ex-1", "ex-2", "ex-3"].map((_id) => ({
    _id, schoolId: S, name: _id, type: "test", academicYear: "2026-2027", term: 1, classId: "cls-v",
    classIds: ["cls-v"], status: "draft", deletedAt: null, createdAt: old, updatedAt: old })));
  await M("ExamSubject").collection.insertMany([
    { _id: "es-1", schoolId: S, examId: "ex-1", subjectId: "sub-v", classId: "cls-v", weight: 200, maxScore: 20, deletedAt: null, createdAt: old, updatedAt: old },
    { _id: "es-2", schoolId: S, examId: "ex-2", subjectId: "sub-v", classId: "cls-v", weight: 200, maxScore: 20, deletedAt: null, createdAt: old, updatedAt: old },
    { _id: "es-3", schoolId: S, examId: "ex-3", subjectId: "sub-v", classId: "cls-v", weight: 150, maxScore: 20, deletedAt: null, createdAt: old, updatedAt: old },
  ]);

  const coef = await send("PUT", "/admin/subjects/sub-v", { schoolId: S, coefficient: 3 }, old.toISOString());
  check("the coefficient change is applied", coef.status, 200);
  const es1 = listed(coef.body, "examSubject", "es-1");
  check("it lists both re-weighted exam subjects",
    [Boolean(es1), Boolean(listed(coef.body, "examSubject", "es-2"))], [true, true]);
  check("with the version the server now holds",
    es1?.updatedAt, (await M("ExamSubject").findById("es-1").lean()).updatedAt.toISOString());
  check("the overridden one, untouched, is not listed", listed(coef.body, "examSubject", "es-3"), null);
  check("the subject itself is listed", Boolean(listed(coef.body, "subject", "sub-v")), true);

  const esOld = await send("PUT", "/exams/ex-1/subjects/es-1", { schoolId: S, maxScore: 40 }, old.toISOString());
  check("an exam-subject edit queued before it, on the old version, is still a conflict", esOld.status, 412);
  const esNew = await send("PUT", "/exams/ex-1/subjects/es-1", { schoolId: S, maxScore: 40 }, es1.updatedAt);
  check("rebased onto the listed version it is applied", esNew.status, 200);
  const esC = await send("PUT", "/exams/ex-3/subjects/es-3", { schoolId: S, maxScore: 40 }, old.toISOString());
  check("and the untouched one's old version is still current", esC.status, 200);

  const schoolBefore = (await M("School").findById(S).lean()).updatedAt.toISOString();
  const thr = await send("PUT", "/approvals/thresholds",
    { schoolId: S, expenseThreshold: 50000, refundThreshold: 20000, waiverThreshold: 10000 });
  check("approval thresholds are saved", thr.status, 200);
  const sV = listed(thr.body, "school", S);
  check("and the school's new version is listed",
    [Boolean(sV), sV?.updatedAt !== schoolBefore], [true, true]);
  const idAfter = await send("PUT", "/admin/settings/id-card", { schoolId: S, gateLateAfter: "08:00" }, sV?.updatedAt);
  check("so an ID-card edit queued behind it goes through", idAfter.status, 200);

  const read = await fetch(`${API}/admin/settings/id-card?schoolId=${S}`, { headers: { Authorization: `Bearer ${token}` } });
  check("a read lists nothing", (await read.json().catch(() => ({}))).syncVersions, undefined);
  const refused = await send("PUT", "/admin/settings/id-card", { schoolId: S, gateLateAfter: "25:99" });
  check("a refusal lists nothing", [refused.status, refused.body.syncVersions], [400, undefined]);

  console.log(`\n  ${pass} passed, ${fail} failed`);
  server.close();
  await stopQuietly(mongo);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
