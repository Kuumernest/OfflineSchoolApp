"use strict";

const { guardReads } = require("./readPermissions");
const { EXPLORATION_ENGINE_VERSION } = require("../../../../../shared/exploration");

const ok = (payload) => ({ status: 200, data: { success: true, ...payload } });

const schoolFor = (query, session) => {
  if (session?.role === "super_admin") {
    return query.schoolId ? String(query.schoolId).trim() : null;
  }
  return session?.schoolId ? String(session.schoolId) : null;
};

const summaryFor = (docs, schoolId, classId) => {
  const filter = { schoolId, deletedAt: null, ...(classId ? { classId } : {}) };
  const rows = docs.find("studentExploration", filter);
  const byArea = {};
  const byActivity = {};

  for (const row of rows) {
    const area = byArea[row.area] ?? {
      students: new Set(), started: 0, completed: 0, skipped: 0, notInterested: 0, abandoned: 0,
    };
    area.students.add(row.studentId);
    if (["STARTED", "SUBMITTED", "REVIEW_REQUIRED", "COMPLETED"].includes(row.status)) area.started += 1;
    if (row.status === "COMPLETED") area.completed += 1;
    if (row.status === "SKIPPED") area.skipped += 1;
    if (row.status === "NOT_INTERESTED") area.notInterested += 1;
    if (row.status === "ABANDONED") area.abandoned += 1;
    byArea[row.area] = area;

    const activity = byActivity[row.activityId] ?? { started: 0, completed: 0, skipped: 0, notInterested: 0 };
    if (["STARTED", "SUBMITTED", "REVIEW_REQUIRED", "COMPLETED"].includes(row.status)) activity.started += 1;
    if (row.status === "COMPLETED") activity.completed += 1;
    if (row.status === "SKIPPED") activity.skipped += 1;
    if (row.status === "NOT_INTERESTED") activity.notInterested += 1;
    byActivity[row.activityId] = activity;
  }

  // The backend count covers only evidence emitted by an exploration. The
  // local document store has no $ne operator, so apply this one predicate here.
  const evidenceRows = docs.find("explorationEvidence", filter)
    .filter((row) => row.explorationId !== null && row.explorationId !== undefined);
  const top = (key) => Object.entries(byActivity)
    .filter(([, counts]) => counts[key] > 0)
    .sort((a, b) => b[1][key] - a[1][key] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([activityId, counts]) => ({ activityId, count: counts[key] }));

  return {
    explorationEngineVersion: EXPLORATION_ENGINE_VERSION,
    students: new Set(rows.map((row) => row.studentId)).size,
    explorations: rows.length,
    byArea: Object.fromEntries(Object.entries(byArea).sort()
      .map(([area, counts]) => [area, { ...counts, students: counts.students.size }])),
    frequentlySkipped: top("skipped"),
    frequentlyDeclined: top("notInterested"),
    frequentlyCompleted: top("completed"),
    evidenceRows: evidenceRows.length,
  };
};

const handlers = [
  {
    // The server only exposes this aggregate to staff; this local path declines
    // for teachers because their exact assigned classIds are not mirrored.
    route: "GET /api/insights/explorations/summary",
    handler: ({ query }, { docs, session }) => {
      if (session?.role === "teacher") return null;

      const schoolId = schoolFor(query, session);
      if (!schoolId) return null;

      // The online route resolves classId before aggregating. A local answer
      // must not turn a missing, deleted, or cross-school class into an empty
      // successful report.
      const classId = query.classId ? String(query.classId) : null;
      if (classId) {
        const klass = docs.get("class", classId);
        if (!klass || String(klass.schoolId) !== schoolId || klass.deletedAt) return null;
      }

      // A root administrator's selected school is validated by the server's
      // middleware; locally require its mirrored row before answering.
      if (session?.role === "super_admin") {
        const school = docs.get("school", schoolId);
        if (!school || String(school._id) !== schoolId) return null;
      }

      const scope = { schoolId, classIds: classId ? [classId] : null };
      return ok({
        data: {
          generatedAt: new Date(),
          scope,
          ...summaryFor(docs, schoolId, classId),
        },
      });
    },
  },
];

module.exports = guardReads(handlers, {
  "GET /api/insights/explorations/summary": {
    permissions: ["insights.viewTaught"],
  },
});
