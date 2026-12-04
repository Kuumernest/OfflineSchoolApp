// mobile/scripts/check-teacher-restore.js
"use strict";

/**
 * The teachers screen's server-only actions, against the REAL admin routes
 * (in-memory Mongo) and the REAL phone services (peruser-harness):
 *
 *   1. Active / Inactive / All read GET /admin/teachers?status= as the web
 *      filter does (TeachersPage.tsx:62-66, admin.routes.js:378).
 *   2. Restore posts name + email with no id; the server reactivates the
 *      SAME account (admin.routes.js:1153), returns a temporary password,
 *      and the phone's active roster shows the teacher again.
 *   3. Reset password: POST /admin/teachers/:id/reset-password; the password
 *      comes back only when the email could not carry it.
 *
 *   node scripts/check-teacher-restore.js
 */

const path   = require("path");
const Module = require("module");
const { bootDevice, tmpDir, quietly } = require("./peruser-harness");

const BACKEND = path.join(__dirname, "..", "..", "backend");
const breq = Module.createRequire(path.join(BACKEND, "package.json"));

let pass = 0, fail = 0;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n       expected ${e}\n       got      ${a}`); }
};

(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "check-only-secret";
  process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || "check-only-refresh-secret";
  process.env.NODE_ENV = process.env.NODE_ENV || "test";
  process.env.DISABLE_LOGIN_RATE_LIMIT = "1";

  const express  = breq("express");
  const mongoose = breq("mongoose");
  const { MongoMemoryServer } = breq("mongodb-memory-server");
  const mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 180_000 } });
  await mongoose.connect(mongo.getUri(), { dbName: "teacher-restore" });

  const S = "5c0e2e000000000000000003";
  const PW = "Check-only-passw0rd";
  const { app, User } = await quietly(async () => {
    breq(path.join(BACKEND, "src/db/models"));
    const User = mongoose.model("User");
    await mongoose.model("School").create({ _id: S, name: "Restore School", code: "RSS", email: "rss@example.test" });
    await breq(path.join(BACKEND, "src/db/ensureStudentIndexes")).ensureIdempotencyIndex();
    const auth = breq(path.join(BACKEND, "middleware/auth"));
    const app = express();
    app.use(express.json());
    app.use("/api/auth", breq(path.join(BACKEND, "src/routes/auth.routes")));
    app.use("/api", auth.authenticate, breq(path.join(BACKEND, "middleware/idempotency")));
    app.use("/api/sync",  auth.authenticate, breq(path.join(BACKEND, "src/routes/sync.routes")));
    app.use("/api/admin", auth.authenticate, breq(path.join(BACKEND, "src/routes/admin.routes")));
    app.use((req, res) => res.status(404).json({ success: false, message: "not mounted in this check" }));
    app.use(breq(path.join(BACKEND, "middleware/errorHandler")));
    return { app, User };
  })();

  const T = {
    ama:  "8a1f0c52-1b7e-4c3a-9d11-000000000011",
    kofi: "8a1f0c52-1b7e-4c3a-9d11-000000000012",
  };
  await User.create({ _id: "adm", name: "Head", email: "head@restore.test", password: PW, role: "school_admin", schoolId: S, isActive: true });
  await User.create({ _id: T.ama,  name: "Ama Owusu",   email: "ama@restore.test",  password: PW, role: "teacher", schoolId: S, isActive: true });
  await User.create({ _id: T.kofi, name: "Kofi Mensah", email: "kofi@restore.test", password: PW, role: "teacher", schoolId: S, isActive: false });

  const server = app.listen(0);
  server.keepAliveTimeout = 120_000;
  server.headersTimeout   = 121_000;
  const API = `http://127.0.0.1:${server.address().port}/api`;

  const axios = require("axios");
  const http = axios.create({ baseURL: API, timeout: 15_000 });
  let phone = null;
  http.interceptors.request.use((cfg) => {
    if (!phone.net.connected) { const e = new Error("Network Error"); e.code = "ERR_NETWORK"; e.isOffline = true; throw e; }
    cfg.headers.Authorization = `Bearer ${phone.useAuthStore.getState().token}`;
    return cfg;
  });
  phone = await bootDevice({ dir: tmpDir("teacher-restore"), api: http, apiUrl: API });
  const ok = await quietly(() => phone.useAuthStore.getState().login({ email: "head@restore.test", password: PW }))();
  for (let i = 0; i < 6000 && phone.useAuthStore.getState().localDataPhase !== "idle"; i++) await new Promise((r) => setTimeout(r, 10));
  check("the administrator signs in", ok, true);
  const svc = phone.load("src/services/teacher.service").TeacherService;
  const names = (rows) => rows.map((r) => `${r.name}:${r.isActive ? "on" : "off"}`);

  console.log("--- 1. the status filter ---");
  check("active",   names(await quietly(() => svc.listFromServer("active"))()),   ["Ama Owusu:on"]);
  check("inactive", names(await quietly(() => svc.listFromServer("inactive"))()), ["Kofi Mensah:off"]);
  check("all",      names(await quietly(() => svc.listFromServer("all"))()),      ["Ama Owusu:on", "Kofi Mensah:off"]);

  console.log("--- 2. restore ---");
  const before = (await User.findById(T.kofi).lean()).staffNo ?? null;
  const res = await quietly(() => svc.restore({ id: T.kofi, name: "Kofi Mensah", email: "kofi@restore.test" }))();
  check("restored, with a temporary password", [res.restored, typeof res.tempPassword === "string" && res.tempPassword.length > 0], [true, true]);
  const kofi = await User.findById(T.kofi).lean();
  check("the SAME account is active again (no new row)",
    [kofi.isActive, await User.countDocuments({ email: "kofi@restore.test" })], [true, 1]);
  check("  keeps or gains a staff number", Boolean(kofi.staffNo || before), true);
  const local = (await quietly(() => svc.getAll())()).map((r) => r.id);
  check("the phone's active roster shows the teacher at once", local.includes(T.kofi), true);
  check("inactive is empty now", names(await quietly(() => svc.listFromServer("inactive"))()), []);

  console.log("--- 3. reset password ---");
  const reset = await quietly(() => svc.resetPassword(T.ama))();
  const ama = await User.findById(T.ama).lean();
  check("the teacher must choose a new password", ama.mustResetPassword, true);
  check("  the temporary password is returned only if the email failed",
    reset.emailSent ? reset.tempPassword === null : typeof reset.tempPassword === "string", true);

  console.log("--- 4. offline ---");
  phone.net.connected = false;
  const err = await quietly(() => svc.listFromServer("inactive"))().then(() => null, (e) => e);
  check("the server list refuses offline with an offline error", Boolean(err?.isOffline), true);
  phone.net.connected = true;

  console.log(`\n${pass} passed, ${fail} failed`);
  await quietly(() => phone.useAuthStore.getState().logout())();
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
