"use strict";

const { guardReads, STAFF_ROLES } = require("./readPermissions");

const schoolFor = (query, session) => {
  if (session?.role === "super_admin") return query.schoolId ? String(query.schoolId).trim() : null;
  return session?.schoolId ? String(session.schoolId) : null;
};

const handlers = [{
  route: "GET /api/interventions/student/:studentId",
  handler: ({ params, query }, { docs, session }) => {
    const schoolId = schoolFor(query, session);
    if (!schoolId || session?.role === "teacher") return null;

    const student = docs.get("student", String(params.studentId));
    if (!student || String(student.schoolId) !== schoolId ||
        (student.deletedAt !== undefined && student.deletedAt !== null)) return null;

    const data = docs.find("intervention", {
      schoolId,
      studentId: String(student._id),
      deletedAt: null,
    }).sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));

    return { status: 200, data: { success: true, data } };
  },
}];

module.exports = guardReads(handlers, {
  "GET /api/interventions/student/:studentId": {
    roles: STAFF_ROLES,
    anyPermissions: ["interventions.view", "interventions.viewTaught"],
  },
});
