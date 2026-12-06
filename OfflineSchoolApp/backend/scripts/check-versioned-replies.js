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

  console.log(`\n  ${pass} passed, ${fail} failed`);
  server.close();
  await stopQuietly(mongo);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
