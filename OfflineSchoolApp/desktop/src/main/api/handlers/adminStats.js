"use strict";

const { guardReads } = require("./readPermissions");
const { ADMIN_ROLES } = require("../../../../../backend/src/config/roles");
const { assignedTeachers, classSubjectCoverage } =
  require("../../../../../shared/classSubjectTeachers");
const TT = require("../../../../../shared/timetableConflicts");

const NOT_DELETED = (row) =>
  row.deletedAt === undefined || row.deletedAt === null || row.deletedAt === "";
const COVERAGE_CLASS_LIVE = (row) =>
  row.isActive !== false &&
  (row.deletedAt === undefined || row.deletedAt === null || row.deletedAt === "" ||
    row.deletedAt === 0 || row.deletedAt === false);
const idOf = (value) => String(value?._id ?? value ?? "");

const schoolFor = (query, session) => {
  const schoolId = session?.schoolId ? String(session.schoolId) : null;
  if (!schoolId) return null;
  if (session.role === "super_admin") {
    return query.schoolId && String(query.schoolId).trim() === schoolId ? schoolId : null;
  }
  return schoolId;
};

const syncedForScope = (meta, server, schoolId) => {
  if (!meta || typeof meta.get !== "function" || typeof server?.serverUrl !== "function") return false;
  return meta.get("initialSyncFor") === `${server.serverUrl()}|${schoolId}`;
};

const timetableContext = (docs, schoolId) => {
  const allUsers = docs.find("user", { schoolId });
  const slots = docs.find("timetableSlot", { schoolId }).filter(NOT_DELETED);
  const assignments = docs.find("teacherAssignment", { schoolId });
  const externalIds = new Set([
    ...slots.map((slot) => idOf(slot.teacherId)),
    ...assignments.map((assignment) => idOf(assignment.teacher)),
  ]);
  const externalUsers = [...externalIds]
    .map((id) => docs.get("user", id))
    .filter((user) => user && String(user.schoolId) !== schoolId);

  return TT.buildContext({
    slots,
    periods: docs.find("period", { schoolId })
      .filter((period) => NOT_DELETED(period) && period.isActive !== false),
    assignments,
    classes: docs.find("class", { schoolId }),
    subjects: docs.find("subject", { schoolId }),
    teachers: [...new Map([...allUsers, ...externalUsers].map((user) => [idOf(user), user])).values()],
  });
};

const calculate = (docs, schoolId) => {
  const teachers = docs.find("user", { schoolId, role: "teacher", isActive: true });
  const classes = docs.find("class", { schoolId });
  const subjects = docs.find("subject", { schoolId });
  const assignments = docs.find("teacherAssignment", { schoolId });
  const students = docs.find("student", { schoolId });
  const applications = docs.find("studentApplication", { schoolId });
  const announcements = docs.find("announcement", { schoolId });
  const periods = docs.find("period", { schoolId });
  const slots = docs.find("timetableSlot", { schoolId });
  const users = docs.find("user", { schoolId });

  const totalClasses = classes.filter((row) => row.isActive === true && NOT_DELETED(row)).length;
  const classIdsWithSubjects = new Set(
    subjects.flatMap((row) => [row.class, row.classId])
      .filter((id) => id !== undefined && id !== null)
      .map(idOf),
  );
  const classesWithoutSubjects = Math.max(0, totalClasses - classIdsWithSubjects.size);
  const assignedSubjectClasses = new Set([...classIdsWithSubjects]);
  const assignedSubjects = subjects.filter((row) =>
    assignedSubjectClasses.has(idOf(row.class)) || assignedSubjectClasses.has(idOf(row.classId)),
  ).length;

  const coverageClasses = new Set(classes.filter(COVERAGE_CLASS_LIVE).map((row) => idOf(row)));
  const coverageAssignments = assignments.filter((row) => row.isActive !== false);
  const coverageUsers = new Map(users.map((row) => [idOf(row), row]));
  const assignmentMap = assignedTeachers(coverageAssignments, (id) => coverageUsers.get(id) ?? null);
  const coverage = classSubjectCoverage(
    subjects.filter((row) => row.deletedAt === undefined || row.deletedAt === null),
    assignmentMap,
    coverageClasses,
  );

  const pendingIds = new Set(
    [...students, ...applications]
      .filter((row) => row.status === "pending" && NOT_DELETED(row))
      .map((row) => idOf(row)),
  );
  const threeDaysAgo = new Date();
  threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
  const stalePendingIds = new Set(
    [...students, ...applications]
      .filter((row) => row.status === "pending" && NOT_DELETED(row) &&
        new Date(row.createdAt) < threeDaysAgo)
      .map((row) => idOf(row)),
  );

  const now = Date.now();
  const activeAnnouncements = announcements.filter((row) => {
    if (!NOT_DELETED(row) || row.isActive !== true) return false;
    if (row.expiresAt === undefined || row.expiresAt === null) return true;
    return new Date(row.expiresAt).getTime() > now;
  }).length;

  const totalPeriods = periods.filter((row) =>
    row.isActive === true && row.isBreak !== true && NOT_DELETED(row),
  ).length;
  const classesWithTimetable = new Set(
    slots.filter(NOT_DELETED).map((row) => idOf(row.classId)),
  );

  const stats = {
    pendingApplications: pendingIds.size,
    approvedStudents: students.filter((row) =>
      ["approved", "active"].includes(row.status) && NOT_DELETED(row),
    ).length,
    totalTeachers: teachers.length,
    unassignedTeachers: Math.max(0, teachers.length -
      new Set(assignments.map((row) => idOf(row.teacher))).size),
    totalClasses,
    totalSubjects: coverage.classSubjects,
    distinctSubjects: coverage.distinctSubjects,
    unassignedClassSubjects: coverage.unassigned.length,
    assignedSubjects,
    totalAssignments: assignments.length,
    incompleteTimetableSlots: Math.max(0, totalClasses - classesWithTimetable.size),
    activeAnnouncements,
    classesWithoutSubjects,
    timetableConflicts: TT.detectConflicts(timetableContext(docs, schoolId)).length,
    stalePendingApps: stalePendingIds.size,
    totalPeriods,
  };
  return { stats, data: stats };
};

const handlers = [{
  route: "GET /api/admin/stats",
  handler: ({ query }, { docs, session, meta, server }) => {
    const schoolId = schoolFor(query, session);
    if (!schoolId || !syncedForScope(meta, server, schoolId)) return null;
    return { status: 200, data: { success: true, ...calculate(docs, schoolId) } };
  },
}];

module.exports = guardReads(handlers, {
  "GET /api/admin/stats": {
    permissions: [
      "dashboard.view", "users.manage", "classes.view", "subjects.view",
      "students.view", "students.admit", "announcements.view", "periods.view", "timetable.view",
    ],
    roles: ADMIN_ROLES,
  },
});
