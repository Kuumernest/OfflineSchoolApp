// OfflineSchoolApp/shared/examResultsCsv.js
"use strict";

/**
 * The exam results export, as a CSV file.
 *
 * GET /api/exams/reports/results?format=csv answers with this. The JSON form of
 * the same route is a page of 50 ResultSummary rows, and the web console's
 * "Export CSV" used to save that page of JSON under a .csv name. This turns
 * EVERY row the route's filters select into one file a spreadsheet opens.
 *
 * Here rather than in the backend because the desktop answers this route from
 * its mirror when the school is offline (desktop/src/main/api/handlers/exams.js)
 * and the two must produce the same file byte for byte.
 *
 * The fields are the ResultSummary's own — what the JSON report returns — and
 * nothing is recomputed: the average, grade, position and pass flag are the
 * ones exam processing stored.
 *
 *   - RFC 4180: CRLF line endings; a field holding a comma, a double quote, CR
 *     or LF is quoted, with its quotes doubled.
 *   - UTF-8 with a byte-order mark, so Excel reads "Élève" and "Bafoussam"
 *     correctly instead of guessing a Windows code page.
 *   - A text cell starting with = + - @ (or a tab/CR) is prefixed with ' so a
 *     spreadsheet shows it rather than running it as a formula. Numbers are
 *     written as numbers.
 *
 * Pure.
 */

const BOM = "﻿";

const HEADERS = [
  "Exam", "Academic year", "Term", "Class", "Position", "Student", "Admission no.",
  "Total score", "Max total score", "Percentage", "Average /20", "Grade", "Remark",
  "Subjects passed", "Subjects failed", "Subjects total", "Passing", "Published",
];

/** Two decimals at most, written as a number; nothing for a missing figure. */
const num = (v) => {
  if (v === null || v === undefined || v === "") return "";
  const n = Number(v);
  if (!Number.isFinite(n)) return "";
  return String(Math.round(n * 100) / 100);
};

const yesNo = (v) => (v ? "Yes" : "No");

/** One RFC 4180 field. `text` cells are guarded against formula injection. */
const field = (value, { text = true } = {}) => {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * Exam, then class, then position (unranked last), then name — so a teacher
 * reading the file sees each class's list in rank order. The JSON route sorts
 * by position alone because it pages through one class at a time.
 */
const compareRows = (examName) => (a, b) => {
  const ea = examName(a.examId), eb = examName(b.examId);
  if (ea !== eb) return ea.localeCompare(eb);
  if (String(a.examId) !== String(b.examId)) return String(a.examId) < String(b.examId) ? -1 : 1;
  const ca = String(a.className ?? ""), cb = String(b.className ?? "");
  if (ca !== cb) return ca.localeCompare(cb);
  const pa = a.classPosition ?? Infinity, pb = b.classPosition ?? Infinity;
  if (pa !== pb) return pa - pb;
  return String(a.studentName ?? "").localeCompare(String(b.studentName ?? ""));
};

/**
 * @param {object[]} rows         ResultSummary documents, already filtered
 * @param {Map|object} examNames  examId -> exam name
 * @returns {string} the whole file, BOM included
 */
const examResultsCsv = (rows, examNames = new Map()) => {
  const lookup = examNames instanceof Map ? examNames : new Map(Object.entries(examNames));
  const examName = (id) => String(lookup.get(String(id)) ?? "");

  const lines = [HEADERS.map((h) => field(h)).join(",")];
  for (const r of [...rows].sort(compareRows(examName))) {
    lines.push([
      field(examName(r.examId)),
      field(r.academicYear),
      field(r.term),
      field(r.className),
      num(r.classPosition),
      field(r.studentName),
      field(r.admissionNo),
      num(r.totalScore),
      num(r.maxTotalScore),
      num(r.percentage),
      num(r.average),
      field(r.overallGrade),
      field(r.overallRemark),
      num(r.subjectsPassed),
      num(r.subjectsFailed),
      num(r.subjectsTotal),
      yesNo(r.isPassing),
      yesNo(r.isPublished),
    ].join(","));
  }
  return BOM + lines.join("\r\n") + "\r\n";
};

/** The download's name: exam-results-YYYY-MM-DD.csv. */
const examResultsCsvFileName = (now = new Date()) =>
  `exam-results-${now.toISOString().slice(0, 10)}.csv`;

module.exports = { examResultsCsv, examResultsCsvFileName, HEADERS, BOM };
