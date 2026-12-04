"use strict";

const { assignedTeachers, classSubjectCoverage } =
  require("../../../../../shared/classSubjectTeachers");
const { guardReads, STAFF_ROLES } = require("./readPermissions");
const { ADMIN_ROLES } = require("../../../../../backend/src/config/roles");

const schoolFor = (query, session) => {
  if (session?.role === "super_admin") return query.schoolId ? String(query.schoolId).trim() : null;
  return session?.schoolId ? String(session.schoolId) : null;
};

const handlers = [{
  route: "GET /api/admin/class-subjects/unassigned",
  handler: ({ query }, { docs, session }) => {
    const schoolId = schoolFor(query, session);
    if (!schoolId) return null;

    const subjects = docs.find("subject", { schoolId })
      .filter((row) => row.deletedAt === undefined || row.deletedAt === null);
    const classes = docs.find("class", { schoolId })
      .filter((row) => row.isActive !== false &&
        (row.deletedAt === undefined || row.deletedAt === null || row.deletedAt === "" ||
          row.deletedAt === 0 || row.deletedAt === false));
    const assignments = docs.find("teacherAssignment", { schoolId })
      .filter((row) => row.isActive !== false);
    const users = new Map(docs.find("user", { schoolId }).map((row) => [String(row._id), row]));
    for (const assignment of assignments) {
      const teacherId = String(assignment.teacher?._id ?? assignment.teacher ?? "");
      if (!teacherId || users.has(teacherId)) continue;
      const teacher = docs.get("user", teacherId);
      if (teacher) users.set(teacherId, teacher);
    }

    const byPair = assignedTeachers(assignments, (id) => users.get(id) ?? null);
    const className = new Map(classes.map((row) => [String(row._id), row.name]));
    const coverage = classSubjectCoverage(
      subjects,
      byPair,
      new Set(classes.map((row) => String(row._id))),
    );
    const unassigned = coverage.unassigned
      .map((row) => ({ ...row, className: className.get(row.classId) ?? null }))
      .sort((a, b) =>
        String(a.className).localeCompare(String(b.className), undefined, { numeric: true }) ||
        String(a.subjectName).localeCompare(String(b.subjectName)));

    return {
      status: 200,
      data: {
        success: true,
        classSubjects: coverage.classSubjects,
        distinctSubjects: coverage.distinctSubjects,
        unassigned,
        total: unassigned.length,
      },
    };
  },
}];

module.exports = guardReads(handlers, {
  "GET /api/admin/class-subjects/unassigned": {
    roles: STAFF_ROLES.filter((role) => ADMIN_ROLES.includes(role)),
    permissions: ["subjects.view", "classes.view", "users.manage"],
  },
});
