// backend/scripts/check-exam-results-csv.js
"use strict";

/**
 * The exam results export as a real CSV file, every row.
 *
 * GET /api/exams/reports/results answered a 50-row page of JSON, and the web's
 * "Export CSV" saved that JSON under a .csv name. ?format=csv now answers the
 * whole list as a file. Asserted against the real router:
 *
 *   - the same guard as the JSON (exams.view: a bursar → 403), the same school
 *     (an operator naming none → 400; another school's rows never appear) and
 *     the same published-unless-admin rule (a teacher sees published rows
 *     only; an administrator every row);
 *   - every row, not a page: 60 results come back as 60 lines;
 *   - the examId / classId filters apply as on the JSON;
 *   - text/csv, an attachment filename, a UTF-8 BOM, CRLF lines, RFC 4180
 *     quoting, a formula-looking name defused, French accents intact;
 *   - the JSON form is unchanged (50 rows a page) and an unknown format → 400;
 *   - the desktop's offline answer to the same route builds the same file.
 *
 *   node scripts/check-exam-results-csv.js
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

/** A minimal RFC 4180 reader, to check the writer by reading it back. */
const parseCsv = (text) => {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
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

  const A = "69a0000000000000000000a1";
  const B = "69a0000000000000000000b2";
  const YEAR = "2026-2027";
  await M("School").create([
    { _id: A, name: "Alpha Academy", code: "ALPHA", email: "alpha@example.test" },
    { _id: B, name: "Beta College",  code: "BETA",  email: "beta@example.test" },
  ]);
  const mk = (id, role, schoolId) => M("User").create({
    _id: id, name: id, email: `${id}@example.test`, password: "Check-only-passw0rd", role, schoolId, isActive: true,
  });
  await Promise.all([
    mk("teacher-a", "teacher", A), mk("bursar-a", "bursar", A), mk("admin-a", "school_admin", A),
    mk("admin-b", "school_admin", B), mk("root", "super_admin", null), mk("u-st-a1", "student", A),
  ]);
  await M("Class").create([
    { _id: "form3a", schoolId: A, name: "Form 3A" }, { _id: "form4b", schoolId: A, name: "Form 4B" },
    { _id: "form1b", schoolId: B, name: "Form 1B" },
  ]);
  const exam = (id, schoolId, classId, status, name) => ({
    _id: id, schoolId, name, type: "test", academicYear: YEAR, term: 1,
    sequenceNumber: 1, status, classId, totalMarks: 20, passMark: 10,
  });
  await M("Exam").create([
    exam("ex-a", A, "form3a", "published", "Sequence 1, \"mid-term\""),
    exam("ex-a4", A, "form4b", "completed", "Séquence 2"),
    exam("ex-b", B, "form1b", "published", "Beta paper"),
  ]);

  const summary = (id, examId, classId, className, schoolId, isPublished, n, extra = {}) => ({
    _id: id, examId, studentId: `st-${id}`, classId, className, schoolId, academicYear: YEAR, term: "1",
    studentName: `Student ${String(n).padStart(2, "0")}`, admissionNo: `ADM-${n}`,
    totalScore: 30 + n, maxTotalScore: 60, percentage: (30 + n) / 0.6, average: (30 + n) / 3,
    overallGrade: "B", overallRemark: "Good", subjectsPassed: 2, subjectsFailed: 1, subjectsTotal: 3,
    isPassing: true, classPosition: n, isPublished, subjectBreakdown: [], ...extra,
  });
  // 58 published rows in 3A, three with awkward names; 2 unpublished in 4B; Beta's own.
  const rows = [];
  for (let n = 1; n <= 58; n++) rows.push(summary(`a3-${n}`, "ex-a", "form3a", "Form 3A", A, true, n));
  rows[0].studentName = "Ngono, Élodie";
  rows[1].studentName = 'Jean "JJ" Mbarga';
  rows[2].studentName = "=HYPERLINK(\"x\")";
  rows[3].overallRemark = "Line one\nline two";
  rows.push(summary("a4-1", "ex-a4", "form4b", "Form 4B", A, false, 1));
  rows.push(summary("a4-2", "ex-a4", "form4b", "Form 4B", A, false, 2, { classPosition: null }));
  rows.push(summary("b-1", "ex-b", "form1b", "Form 1B", B, true, 1));
  await M("ResultSummary").create(rows);

  const auth = require(path.join(ROOT, "middleware", "auth"));
  const app  = express();
  app.use(express.json());
  app.use("/api/exams", auth.authenticate, require(path.join(SRC, "routes/exam.routes")));
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message }));
  const server = app.listen(0);
  const API    = `http://127.0.0.1:${server.address().port}/api`;

  const as = (id, role, schoolId) => {
    const token = jwt.sign({ id, role, schoolId }, process.env.JWT_SECRET, { expiresIn: "1h" });
    return async (url) => {
      const res  = await fetch(`${API}${url}`, { headers: { Authorization: `Bearer ${token}` } });
      const buf  = Buffer.from(await res.arrayBuffer());
      const text = buf.toString("utf8");
      let json = null; try { json = JSON.parse(text); } catch {}
      return { status: res.status, type: res.headers.get("content-type"), disp: res.headers.get("content-disposition"), buf, text, json };
    };
  };
  const teacher = as("teacher-a", "teacher",      A);
  const bursar  = as("bursar-a",  "bursar",       A);
  const adminA  = as("admin-a",   "school_admin", A);
  const adminB  = as("admin-b",   "school_admin", B);
  const root    = as("root",      "super_admin",  null);
  const student = as("u-st-a1",   "student",      A);

  const body = (r) => parseCsv(r.text.replace(/^﻿/, ""));
  const idsOf = (r) => body(r).slice(1).map((x) => x[6]);

  console.log("\n--- the file itself ---");
  let r = await adminA("/exams/reports/results?format=csv");
  check("administrator → 200", r.status, 200);
  check("Content-Type text/csv, UTF-8", r.type, "text/csv; charset=utf-8");
  check("an attachment with a .csv filename", /^attachment; filename="exam-results-\d{4}-\d{2}-\d{2}\.csv"$/.test(r.disp || ""), true);
  check("starts with the UTF-8 byte-order mark", [...r.buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  check("lines end CRLF, and the file ends with one", [r.text.endsWith("\r\n"), /[^\r]\n/.test(r.text.replace(/"[^"]*"/g, ""))], [true, false]);
  const table = body(r);
  check("the header row says Student, never Pupil", table[0], [
    "Exam", "Academic year", "Term", "Class", "Position", "Student", "Admission no.",
    "Total score", "Max total score", "Percentage", "Average /20", "Grade", "Remark",
    "Subjects passed", "Subjects failed", "Subjects total", "Passing", "Published",
  ]);
  check("every row of the school, not a page of 50: 58 + 2", table.length - 1, 60);
  check("no other school's row", idsOf(r).includes("ADM-1") && !table.some((x) => x[0] === "Beta paper"), true);
  const first = table[1];
  check("rank order within the exam; the exam named, quotes and all", [first[0], first[3], first[4], first[5]], ['Sequence 1, "mid-term"', "Form 3A", "1", "Ngono, Élodie"]);
  check("a comma in a name is quoted on the wire", r.text.includes('"Ngono, Élodie"'), true);
  check("a quote is doubled on the wire", r.text.includes('"Jean ""JJ"" Mbarga"'), true);
  check("a formula-looking name is defused", table[3][5], "'=HYPERLINK(\"x\")");
  check("a line break inside a remark stays in its cell", table[4][12], "Line one\nline two");
  check("the stored figures, rounded to two places", [first[7], first[8], first[9], first[10], first[16], first[17]], ["31", "60", "51.67", "10.33", "Yes", "Yes"]);
  const last = table[table.length - 1];
  check("an unranked row sorts last, with its position blank; unpublished marked", [last[0], last[4], last[17]], ["Séquence 2", "", "No"]);

  console.log("\n--- the same rules as the JSON list ---");
  r = await teacher("/exams/reports/results?format=csv");
  check("a teacher → 200, the published rows only", [r.status, body(r).length - 1, body(r).slice(1).every((x) => x[17] === "Yes")], [200, 58, true]);
  check("a bursar (no exams.view) → 403", (await bursar("/exams/reports/results?format=csv")).status, 403);
  check("a student → 403", (await student("/exams/reports/results?format=csv")).status, 403);
  check("an operator naming no school → 400", (await root("/exams/reports/results?format=csv")).status, 400);
  r = await root(`/exams/reports/results?format=csv&schoolId=${A}`);
  check("an operator naming Alpha → Alpha's 60", [r.status, body(r).length - 1], [200, 60]);
  check("Beta's administrator naming Alpha → 403", (await adminB(`/exams/reports/results?format=csv&schoolId=${A}`)).status, 403);
  r = await adminB("/exams/reports/results?format=csv");
  check("Beta's administrator → Beta's one row", body(r).slice(1).map((x) => x[0]), ["Beta paper"]);
  r = await adminA("/exams/reports/results?format=csv&classId=form4b");
  check("classId narrows it", body(r).slice(1).map((x) => x[3]), ["Form 4B", "Form 4B"]);
  r = await adminA("/exams/reports/results?format=csv&examId=ex-a");
  check("examId narrows it", body(r).length - 1, 58);
  r = await adminA("/exams/reports/results?format=csv&examId=nothing");
  check("nothing selected → the header alone", body(r).length, 1);

  console.log("\n--- the JSON form is unchanged ---");
  r = await adminA("/exams/reports/results");
  check("JSON by default: a page of 50 of 60", [r.status, r.json?.results?.length, r.json?.total, r.json?.pages], [200, 50, 60, 2]);
  r = await adminA("/exams/reports/results?format=json&page=2");
  check("format=json is the same JSON", [r.status, r.json?.results?.length], [200, 10]);
  check("an unknown format → 400", (await adminA("/exams/reports/results?format=xml")).status, 400);

  console.log("\n--- the desktop's offline answer builds the same file ---");
  const handlers = require(path.join(ROOT, "..", "desktop", "src", "main", "api", "handlers", "exams.js"));
  const h = handlers.find((x) => x.route === "GET /api/exams/reports/results");
  const mirror = {
    resultSummary: await M("ResultSummary").find({}).lean(),
    exam:          await M("Exam").find({}).lean(),
  };
  const docs = {
    find: (coll, filter, opts = {}) => {
      let out = (mirror[coll] || []).filter((d) => Object.entries(filter).every(([k, v]) => String(d[k]) === String(v)));
      if (opts.order) out = out.sort((a, b) => (a[opts.order] ?? -Infinity) - (b[opts.order] ?? -Infinity));
      return out;
    },
    get: (coll, id) => (mirror[coll] || []).find((d) => String(d._id) === String(id)) ?? null,
  };
  const desk = (role, query) => h.handler({ params: {}, query }, { docs, session: { role, schoolId: A,
    permissions: require("../src/services/permissions.service").defaultsFor(role) } });
  const strip = (s) => String(s).replace(/^﻿/, "");
  r = await adminA("/exams/reports/results?format=csv");
  let d = desk("school_admin", { format: "csv" });
  check("administrator: byte for byte the server's file", [d?.status, d?.data === r.text], [200, true]);
  r = await teacher("/exams/reports/results?format=csv&classId=form3a");
  d = desk("teacher", { format: "csv", classId: "form3a" });
  check("teacher, one class: the server's file", strip(d?.data) === strip(r.text), true);
  check("desktop JSON is unchanged: a page of 50", desk("school_admin", {})?.data?.results?.length, 50);
  check("desktop leaves an unknown format to the server", desk("school_admin", { format: "xml" }), null);
  check("desktop sends a bursar to the server", desk("bursar", { format: "csv" }), null);

  console.log("");
  console.log(`  ${pass} passed, ${fail} failed`);
  server.close(); server.closeAllConnections?.();
  await mongoose.disconnect(); await stopQuietly(mongo);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error("check failed:", err); process.exit(1); });
