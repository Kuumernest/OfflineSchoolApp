"use strict";

const { guardReads, STAFF_ROLES } = require("./readPermissions");
const { ADMIN_ROLES } = require("../../../../../backend/src/config/roles");

const ok = (payload) => ({ status: 200, data: { success: true, ...payload } });

const schoolFor = (query, session) => {
  if (session?.role === "super_admin") return query.schoolId ? String(query.schoolId).trim() : null;
  return session?.schoolId ? String(session.schoolId) : null;
};

const byClassPosition = (a, b) => {
  const left = a.classPosition;
  const right = b.classPosition;
  if (left == null && right == null) return 0;
  if (left == null) return -1;
  if (right == null) return 1;
  return Number(left) - Number(right);
};

const pageOf = (query) => {
  const page = Number(query.page ?? 1);
  const limit = Number(query.limit ?? 50);
  const skip = (page - 1) * limit;
  return Number.isFinite(page) && Number.isFinite(limit) && skip >= 0 && limit >= 1
    ? { page, limit, skip }
    : null;
};

const namesFor = (docs, schoolId, rows) => rows.map((row) => {
  const student = docs.get("student", row.studentId);
  const pupil = student && String(student.schoolId) === schoolId ? student : null;
  const classFor = (id) => {
    const item = id ? docs.get("class", id) : null;
    return item && String(item.schoolId) === schoolId ? item.name : null;
  };
  const studentName = pupil?.studentName ||
    [pupil?.firstName, pupil?.lastName].filter(Boolean).join(" ") || null;

  return {
    ...row,
    studentName: row.studentName || studentName,
    admissionNo: row.admissionNo || pupil?.enrollmentNo || pupil?.admissionNo || null,
    className: row.className || classFor(row.classId) || pupil?.className ||
      classFor(pupil?.classId) || null,
  };
});

const latestPerStudent = (docs, collection, schoolId, ids, academicYear = null) => {
  const latest = new Map();
  const filter = {
    schoolId,
    studentId: { in: ids },
    deletedAt: null,
    ...(academicYear ? { academicYear } : {}),
  };
  for (const row of docs.find(collection, filter)) {
    const key = String(row.studentId);
    const value = Date.parse(row.updatedAt);
    if (!Number.isFinite(value)) continue;
    const current = latest.get(key);
    if (!current || value > current.value) latest.set(key, { value, date: new Date(value).toISOString() });
  }
  return latest;
};

const termStaleness = (docs, schoolId, academicYear, term, rows) => {
  const studentIds = [...new Set(rows.map((row) => String(row.studentId)))];
  if (!studentIds.length) return { staleIds: new Set(), latestMark: null };
  const exams = new Set(docs.find("exam", { schoolId, academicYear, term, deletedAt: null })
    .map((row) => String(row._id)));
  const latest = new Map();
  for (const row of docs.find("studentScore", { schoolId, studentId: { in: studentIds }, deletedAt: null })) {
    if (!exams.has(String(row.examId))) continue;
    const key = String(row.studentId);
    const value = Date.parse(row.updatedAt);
    if (!Number.isFinite(value)) continue;
    const current = latest.get(key);
    if (!current || value > current.value) latest.set(key, { value, date: new Date(value).toISOString() });
  }

  let latestMark = null;
  const staleIds = new Set();
  for (const row of rows) {
    const mark = latest.get(String(row.studentId));
    if (!mark) continue;
    if (!latestMark || mark.value > Date.parse(latestMark)) latestMark = mark.date;
    const computed = Date.parse(row.updatedAt);
    if (Number.isFinite(computed) && mark.value > computed) staleIds.add(String(row.studentId));
  }
  return { staleIds, latestMark };
};

const annualStaleness = (docs, schoolId, academicYear, rows) => {
  const studentIds = [...new Set(rows.map((row) => String(row.studentId)))];
  if (!studentIds.length) return { staleIds: new Set(), latestTerm: null };
  const latest = latestPerStudent(docs, "termResult", schoolId, studentIds, academicYear);
  let latestTerm = null;
  const staleIds = new Set();
  for (const row of rows) {
    const term = latest.get(String(row.studentId));
    if (!term) continue;
    if (!latestTerm || term.value > Date.parse(latestTerm)) latestTerm = term.date;
    const computed = Date.parse(row.updatedAt);
    if (Number.isFinite(computed) && term.value > computed) staleIds.add(String(row.studentId));
  }
  return { staleIds, latestTerm };
};

const list = ({ collection, termScoped = false }) => ({
  route: `GET /api/${collection === "termResult" ? "term-results" : "annual-results"}`,
  handler: ({ query }, { docs, session }) => {
    const schoolId = schoolFor(query, session);
    const academicYear = query.academicYear;
    const term = Number(query.term);
    const pagination = pageOf(query);
    if (!schoolId || !academicYear || !pagination) return null;
    if (termScoped && (!query.term || !Number.isInteger(term) || term < 1)) return null;
    if (!ADMIN_ROLES.includes(session?.role)) return null;

    const filter = { schoolId, academicYear, deletedAt: null };
    if (termScoped) filter.term = term;
    if (query.classId) filter.classId = String(query.classId);
    const all = docs.find(collection, filter).sort(byClassPosition);
    const results = all.slice(pagination.skip, pagination.skip + pagination.limit);

    const stale = termScoped
      ? termStaleness(docs, schoolId, academicYear, term, results)
      : annualStaleness(docs, schoolId, academicYear, results);
    const enriched = namesFor(docs, schoolId, results).map((row) => ({
      ...row,
      isStale: stale.staleIds.has(String(row.studentId)),
    }));

    return ok({
      results: enriched,
      staleCount: stale.staleIds.size,
      [termScoped ? "latestMark" : "latestTerm"]: termScoped ? stale.latestMark : stale.latestTerm,
      total: all.length,
      page: pagination.page,
      totalPages: Math.ceil(all.length / pagination.limit),
    });
  },
});

const handlers = [
  list({ collection: "termResult", termScoped: true }),
  list({ collection: "annualResult" }),
];

module.exports = guardReads(handlers, {
  "GET /api/term-results": { permissions: ["results.view", "exams.view"], roles: STAFF_ROLES },
  "GET /api/annual-results": { permissions: ["results.view"], roles: STAFF_ROLES },
});
