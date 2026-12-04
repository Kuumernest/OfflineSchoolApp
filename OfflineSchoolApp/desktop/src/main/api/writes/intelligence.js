"use strict";

const { randomUUID } = require("crypto");
const { DIMENSIONS, EXPLORATION_AREAS } = require("../../../../../shared/strengths");
const { validateReview } = require("../../../../../backend/scripts/calibration/reviewFeedback");
const interventions = require("../../../../../shared/interventions");

const adminRole = (role) => role === "school_admin" || role === "super_admin";

const schoolFor = (query, body, session) => {
  if (session?.role === "super_admin") {
    const id = body.schoolId ?? query.schoolId;
    return id ? String(id).trim() : null;
  }
  return session?.schoolId ? String(session.schoolId) : null;
};

const synced = (meta, server, schoolId) =>
  meta?.get?.("initialSyncFor") === `${server?.serverUrl?.()}|${schoolId}`;

const interventionView = (doc) => ({
  interventionId: String(doc._id),
  studentId: doc.studentId,
  classId: doc.classId,
  subjectId: doc.subjectId ?? null,
  dimension: doc.development?.dimension ?? null,
  trigger: doc.development?.trigger ?? null,
  triggerEvidence: doc.development?.triggerEvidence ?? null,
  guidanceId: doc.development?.guidanceId ?? null,
  objective: doc.development?.objective ?? null,
  action: doc.development?.action ?? doc.actionCode,
  ownerRole: doc.development?.ownerRole ?? null,
  startDate: doc.development?.startDate ?? null,
  durationDays: doc.development?.durationDays ?? null,
  reviewDate: doc.development?.reviewDate ?? null,
  evidenceToCollect: doc.development?.evidenceToCollect ?? [],
  lifecycle: doc.development?.lifecycle ?? null,
  legacyStatus: doc.status,
  lifecycleHistory: (doc.development?.lifecycleHistory ?? []).map((entry) => ({
    from: entry.from, to: entry.to, action: entry.action, role: entry.role,
    at: entry.at, by: entry.by, note: entry.note,
  })),
  reviews: (doc.development?.reviews ?? []).map((entry) => ({
    at: entry.at, outcome: entry.outcome, by: entry.by, note: entry.note,
  })),
  proposedByRole: doc.development?.proposedByRole ?? null,
  acceptedAt: doc.development?.acceptedAt ?? null,
  notes: doc.notes ?? null,
  createdBy: doc.createdBy,
  assignedTo: doc.assignedTo ?? null,
  engineVersions: doc.development?.engineVersions ?? null,
  outcome: null,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

module.exports = [
  {
    route: "PATCH /api/insights/reviews/:id",
    handler: ({ params, query, body }, { docs, meta, server, session }) => {
      const schoolId = schoolFor(query, body, session);
      if (!schoolId || !session?.userId ||
          !session?.permissions?.includes("insights.review") ||
          !(session?.permissions?.includes("insights.view") ||
            session?.permissions?.includes("insights.viewTaught")) ||
          !synced(meta, server, schoolId)) return null;

      const current = docs.get("intelligenceReview", params.id);
      if (!current || String(current.schoolId) !== schoolId || current.deletedAt ||
          String(current.reviewedBy) !== String(session.userId)) return null;
      if (body.version !== undefined && Number(body.version) !== current.version) return null;
      if (!body.review || typeof body.review !== "object" ||
          validateReview(body.review, "review").length) return null;

      const now = new Date().toISOString();
      const next = {
        ...current,
        revisions: [...(current.revisions ?? []), { review: current.review, replacedAt: now }],
        review: body.review,
        revisedAt: now,
        version: (current.version ?? 1) + 1,
        updatedAt: now,
      };
      return {
        collection: "intelligenceReview",
        doc: next,
        request: {
          method: "PATCH",
          path: `/api/insights/reviews/${current._id}`,
          body: { ...body, schoolId },
        },
        response: { status: 200, data: { success: true, data: next } },
      };
    },
  },
  {
    route: "POST /api/insights/student/:studentId/evidence",
    handler: ({ params, query, body }, { docs, meta, server, session }) => {
      const schoolId = schoolFor(query, body, session);
      if (!schoolId || !session?.userId || !adminRole(session?.role) ||
          !session?.permissions?.includes("insights.viewTaught") ||
          !synced(meta, server, schoolId)) return null;

      const student = docs.get("student", params.studentId);
      if (!student || String(student.schoolId) !== schoolId || student.deletedAt) return null;
      const source = "office";
      const kind = String(body.kind ?? "");
      if (!["exposure", "performance", "teacher_observation"].includes(kind)) return null;

      const dimension = body.dimension ? String(body.dimension) : null;
      const area = body.area ? String(body.area) : null;
      if ((dimension && !DIMENSIONS.includes(dimension)) ||
          (area && !EXPLORATION_AREAS.some((item) => item.code === area)) ||
          (!dimension && !area)) return null;
      const activity = String(body.activity ?? "").trim();
      if (!activity || activity.length > 200) return null;
      const date = body.date ? new Date(body.date) : null;
      if (!date || Number.isNaN(date.getTime())) return null;
      const participation = body.participation ? String(body.participation) : null;
      if (participation && !["attended", "took_part", "led", "completed", "did_not_complete"].includes(participation)) return null;
      const reflection = body.reflection ? String(body.reflection) : null;
      if (reflection && !["enjoyed", "want_more", "found_difficult", "want_help"].includes(reflection)) return null;
      const id = body._id ? String(body._id) : randomUUID();
      const existing = docs.get("explorationEvidence", id);
      if (existing) {
        if (String(existing.schoolId) !== schoolId) return null;
        return { localResponse: { status: 201, data: { success: true, data: existing } } };
      }

      const now = new Date().toISOString();
      const doc = {
        _id: id,
        schoolId,
        studentId: String(student._id),
        classId: student.classId ? String(student.classId) : "",
        kind,
        source,
        dimension,
        area,
        activity,
        date: date.toISOString(),
        explorationId: null,
        activityId: null,
        activityVersion: null,
        participation,
        outcome: body.outcome ? String(body.outcome).slice(0, 500) : null,
        reflection,
        notes: body.notes ? String(body.notes).slice(0, 2000) : null,
        recordedBy: String(session.userId),
        version: 1,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      return {
        collection: "explorationEvidence",
        doc,
        request: {
          method: "POST",
          path: `/api/insights/student/${encodeURIComponent(String(student._id))}/evidence`,
          body: { ...body, _id: id, schoolId },
        },
        response: { status: 201, data: { success: true, data: doc } },
      };
    },
  },
  {
    route: "PATCH /api/insights/student/:studentId/interventions/:interventionId",
    handler: ({ params, query, body }, { docs, meta, server, session }) => {
      const schoolId = schoolFor(query, body, session);
      if (!schoolId || !session?.userId || !adminRole(session?.role) ||
          !session?.permissions?.includes("insights.viewTaught") ||
          !session?.permissions?.includes("interventions.manage") ||
          !synced(meta, server, schoolId)) return null;

      const student = docs.get("student", params.studentId);
      const current = docs.get("intervention", params.interventionId);
      if (!student || String(student.schoolId) !== schoolId || student.deletedAt ||
          !current || String(current.schoolId) !== schoolId ||
          String(current.studentId) !== String(student._id) ||
          current.sourceType !== "development_guidance" || current.deletedAt) return null;

      let move;
      try {
        move = interventions.transition({
          lifecycle: current.development?.lifecycle,
          action: String(body.action ?? ""),
          actorRole: "SCHOOL_ADMIN",
        });
      } catch (error) {
        if (error?.code === "INVALID_TRANSITION" || error?.code === "ROLE_NOT_ALLOWED") return null;
        throw error;
      }
      if (!move.changed) {
        return {
          localResponse: {
            status: 200,
            data: { success: true, changed: false, data: interventionView(current) },
          },
        };
      }

      const now = new Date().toISOString();
      const action = String(body.action);
      const role = "SCHOOL_ADMIN";
      const legacyStatus = interventions.LEGACY_STATUS[move.lifecycle];
      const next = {
        ...current,
        development: {
          ...current.development,
          lifecycle: move.lifecycle,
          lifecycleHistory: [...(current.development.lifecycleHistory ?? []), {
            from: current.development.lifecycle,
            to: move.lifecycle,
            action,
            by: String(session.userId),
            role,
            at: now,
            note: body.note ?? null,
          }],
          ...(action === "accept" ? { acceptedBy: String(session.userId), acceptedAt: now } : {}),
        },
        ...(action === "activate" ? { startedAt: current.startedAt ?? now } : {}),
        ...(action === "complete" ? { completedAt: now } : {}),
        ...(["cancel", "decline"].includes(action) ? { cancelledAt: now } : {}),
        ...(current.status !== legacyStatus ? {
          status: legacyStatus,
          statusHistory: [...(current.statusHistory ?? []), {
            from: current.status, to: legacyStatus, by: String(session.userId), at: now,
          }],
        } : {}),
        updatedBy: String(session.userId),
        updatedAt: now,
        version: (current.version ?? 1) + 1,
      };
      return {
        collection: "intervention",
        doc: next,
        request: {
          method: "PATCH",
          path: `/api/insights/student/${encodeURIComponent(String(student._id))}/interventions/${encodeURIComponent(String(current._id))}`,
          body: { ...body, schoolId },
        },
        response: { status: 200, data: { success: true, changed: true, data: interventionView(next) } },
      };
    },
  },
];
