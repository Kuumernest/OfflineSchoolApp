// mobile/src/utils/examListFilter.js
"use strict";

/**
 * The exam list's search, filters and sort — web's rules, run on the list the
 * phone already holds, so they work the same offline.
 *
 * Web (web/src/pages/exams/index.tsx) sends status, term and class to
 * GET /api/exams and does the rest in the browser. The phone loads every exam
 * once (ExamService.getAllExams — the device cache when offline), so all of
 * them are applied here, each to the server's own rule:
 *   status  → `query.status = status`                (exam.routes.js GET /)
 *   term    → `query.term = Number(term)`            (exam.routes.js GET /)
 *   class   → `{ classId } or { classIds: classId }` (exam.routes.js GET /)
 * and the browser-side ones exactly as web runs them (ExamsPage `filtered`).
 */

// Web's SORT_OPTIONS values (index.tsx). The value is `${field}_${dir}`.
export const SORT_KEYS = [
  "createdAt_desc",
  "createdAt_asc",
  "name_asc",
  "name_desc",
  "startDate_asc",
  "startDate_desc",
];
export const DEFAULT_SORT = "createdAt_desc";

// Exam.term is 1–3 (backend/src/db/models/Exam.js); web's TERM_FILTER_OPTIONS.
export const TERM_VALUES = ["1", "2", "3"];

export const EMPTY_FILTERS = Object.freeze({
  search:    "",
  classId:   "",
  subjectId: "",
  term:      "",
  type:      "",
  dateFrom:  "",
  dateTo:    "",
});

/** The field a sort key reads. The device cache keeps createdAt as created_at. */
const fieldOf = (exam, field) => {
  if (field === "createdAt") return exam.createdAt ?? exam.created_at ?? "";
  return exam[field] ?? "";
};

/** Web's sortExams: a string compare of the field, reversed for desc. */
export const sortExams = (exams, sortBy = DEFAULT_SORT) => {
  const [field, dir] = String(sortBy || DEFAULT_SORT).split("_");
  return [...exams].sort((a, b) => {
    const cmp = String(fieldOf(a, field)).localeCompare(String(fieldOf(b, field)));
    return dir === "desc" ? -cmp : cmp;
  });
};

/** How many of the panel's filters are set (the search box and tabs aside). */
export const countPanelFilters = (f) =>
  ["classId", "subjectId", "term", "type", "dateFrom", "dateTo"]
    .filter((k) => !!f?.[k]).length;

/**
 * @param {object[]} exams     every exam on the phone
 * @param {object}   opts
 * @param {string}   opts.status   "all" or a status (the tabs)
 * @param {object}   opts.filters  EMPTY_FILTERS' shape
 * @param {string}   opts.sortBy   one of SORT_KEYS
 * @param {object[]} opts.subjects the school's subjects ({ id|_id, name })
 */
export const filterExams = (exams, { status = "all", filters = EMPTY_FILTERS, sortBy = DEFAULT_SORT, subjects = [] } = {}) => {
  const f = { ...EMPTY_FILTERS, ...(filters || {}) };
  let list = Array.isArray(exams) ? exams : [];

  if (status && status !== "all") {
    list = list.filter((e) => (e.status || "draft") === status);
  }

  if (f.term) {
    list = list.filter((e) => Number(e.term) === Number(f.term));
  }

  if (f.classId) {
    const c = String(f.classId);
    list = list.filter((e) =>
      String(e.classId ?? "") === c ||
      (Array.isArray(e.classIds) && e.classIds.map(String).includes(c))
    );
  }

  // Search — the same fields as web.
  if (f.search.trim()) {
    const q = f.search.toLowerCase();
    // Strings only: a cached row can carry a field in another shape.
    const low = (v) => (typeof v === "string" ? v.toLowerCase() : "");
    list = list.filter((e) =>
      low(e.name).includes(q)                       ||
      (e.term != null && String(e.term).includes(q)) ||
      low(e.academicYear).includes(q)               ||
      low(e.className).includes(q)                  ||
      low(e.classNames).includes(q)
    );
  }

  // Subject — web matches the subject's name inside the exam's name
  // ("client-side — ExamSubject lookup would need backend"); the same here.
  if (f.subjectId) {
    const sub = subjects.find((s) => String(s._id ?? s.id) === String(f.subjectId));
    if (sub?.name) {
      const n = String(sub.name).toLowerCase();
      list = list.filter((e) => String(e.name ?? "").toLowerCase().includes(n));
    }
  }

  if (f.type) {
    list = list.filter((e) => e.type === f.type);
  }

  // Date range on startDate, a "YYYY-MM-DD" string (Exam.startDate: String).
  if (f.dateFrom) {
    list = list.filter((e) => e.startDate && e.startDate >= f.dateFrom);
  }
  if (f.dateTo) {
    list = list.filter((e) => e.startDate && e.startDate <= f.dateTo);
  }

  return sortExams(list, sortBy);
};

export default { SORT_KEYS, DEFAULT_SORT, TERM_VALUES, EMPTY_FILTERS, sortExams, filterExams, countPanelFilters };
