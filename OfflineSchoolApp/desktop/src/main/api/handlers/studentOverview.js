"use strict";

const { currentAcademicYearOf } = require("../../../../../shared/academicYear");
const { sequenceFigureOn20 } = require("../../../../../shared/academicRules");
const { DEFAULT_PASS_MARK, summaryPasses } = require("../../../../../shared/passRate");
const { guardReads, STAFF_ROLES } = require("./readPermissions");
const { historyFor } = require("./intelligence");

const ATTENDANCE_DAYS = 30;
const RESULTS_SHOWN = 6;
const dayKey = (date) => date.toISOString().slice(0, 10);

const schoolFor = (query, session) => {
  if (session?.role === "super_admin") return query.schoolId ? String(query.schoolId).trim() : null;
  return session?.schoolId ? String(session.schoolId) : null;
};

const feeSummary = (docs, schoolId, studentId, academicYear) => {
  const charges = docs.find("feeCharge", {
    schoolId, studentId, academicYear, voidedAt: null, deletedAt: null,
  });
  const payments = docs.find("feePayment", {
    schoolId, studentId, academicYear, deletedAt: null,
  });
  const charged = charges.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const waived = charges.reduce((sum, row) => sum + (Number(row.waivedAmount) || 0), 0);
  const paid = payments.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  return { academicYear, charged: charged - waived, paid, balance: charged - waived - paid };
};

const overviewFor = ({ docs, session, query, params }) => {
  const schoolId = schoolFor(query, session);
  if (!schoolId) return null;
  const student = docs.get("student", String(params.id));
  if (!student || String(student.schoolId) !== schoolId) return null;

  const studentId = String(student._id);
  const passMark = docs.find("gradingConfig", { schoolId })[0]?.passMark ?? DEFAULT_PASS_MARK;
  const history = (historyFor(docs, schoolId, [studentId]).get(studentId) ?? [])
    .slice(-RESULTS_SHOWN).reverse();
  const examIds = [...new Set(history.map((row) => String(row.examId)))];
  const summaryIds = new Set(history.map((row) => String(row._id)));
  const exams = new Map(docs.find("exam", { _id: { in: examIds } })
    .map((row) => [String(row._id), row]));
  const extras = new Map(docs.find("resultSummary", { _id: { in: [...summaryIds] } })
    .map((row) => [String(row._id), row]));
  const classSizes = new Map();
  for (const row of docs.find("resultSummary", { schoolId, isPublished: true, deletedAt: null })) {
    if (!examIds.includes(String(row.examId))) continue;
    const key = `${row.examId}|${row.classId}`;
    classSizes.set(key, (classSizes.get(key) ?? 0) + 1);
  }
  const results = history.map((row) => {
    const extra = extras.get(String(row._id)) ?? {};
    return {
      examId: String(row.examId),
      examName: exams.get(String(row.examId))?.name ?? null,
      term: row.term ?? null,
      academicYear: row.academicYear ?? null,
      average: sequenceFigureOn20(row),
      passed: summaryPasses(row, passMark),
      position: extra.classPosition ?? null,
      outOf: classSizes.get(`${row.examId}|${row.classId}`) ?? null,
      remark: extra.overallRemark ?? null,
    };
  });

  const asOf = new Date();
  const since = dayKey(new Date(asOf.getTime() - ATTENDANCE_DAYS * 86_400_000));
  const today = dayKey(asOf);
  const counts = { present: 0, absent: 0, late: 0, excused: 0 };
  for (const row of docs.find("studentAttendance", { schoolId, studentId })) {
    if (String(row.date ?? "") < since || String(row.date ?? "") > today) continue;
    if (row.status in counts) counts[row.status]++;
  }
  const marked = counts.present + counts.absent + counts.late + counts.excused;
  const attendance = {
    days: ATTENDANCE_DAYS,
    ...counts,
    marked,
    rate: marked
      ? Math.round(((counts.present + counts.late) / marked) * 1000) / 10
      : null,
  };

  let fees = null;
  if (session?.permissions?.includes("fees.view")) {
    const school = docs.get("school", schoolId);
    if (!school) return null;
    fees = feeSummary(docs, schoolId, studentId, currentAcademicYearOf(school));
  }

  return {
    results,
    passMark,
    attendance,
    fees,
    guardian: {
      name: student.guardianName ?? null,
      phone: student.guardianPhone ?? null,
      email: student.guardianEmail ?? null,
    },
  };
};

const handlers = [{
  route: "GET /api/admin/students/:id/overview",
  handler: (req, ctx) => {
    const overview = overviewFor({ ...req, ...ctx });
    return overview ? { status: 200, data: { success: true, overview } } : null;
  },
}];

module.exports = guardReads(handlers, {
  "GET /api/admin/students/:id/overview": {
    roles: STAFF_ROLES,
    permissions: ["students.viewFull", "students.view", "results.view", "exams.view", "attendance.view"],
  },
});
