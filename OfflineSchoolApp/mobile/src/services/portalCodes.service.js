// mobile/src/services/portalCodes.service.js
"use strict";

/**
 * The STAFF side of the guardian portal: issuing and revoking codes. The
 * client half of backend/src/routes/documents.routes.js:654-768, the same
 * calls as the web's web/src/services/portalAdmin.service.ts.
 *
 * Uses the ordinary staff client (./api), never src/services/portal.service.js,
 * which carries a guardian's own token.
 *
 * Keyed on a GUARDIAN, not a student: one code (GuardianAccess.studentIds)
 * covers a whole family, so a parent with three children signs in once and
 * switches between them. Siblings sharing a guardian's name, phone or email
 * is normal data — nothing here treats it as a duplicate.
 *
 * Online only. A code is shown exactly once — the server keeps only a hash —
 * so nothing about it is cached, queued or logged here.
 */

import api from "./api";

const BASE = "/documents/guardian-access";

/**
 * Every guardian access in the school, with the children each one opens.
 * GET /documents/guardian-access — documents.routes.js:665.
 *
 * `linkedToNoStudent` is the server's: true only when the code has ZERO live
 * children (documents.routes.js:678-682, 701). It is never inferred here from
 * shared contacts or from the number of children.
 */
export const fetchGuardianAccess = async ({ schoolId }) => {
  const { data } = await api.get(BASE, { params: { schoolId } });
  const rows = Array.isArray(data?.data) ? data.data : [];
  return rows.map((r) => {
    const children = Array.isArray(r.children) ? r.children : [];
    return {
      ...r,
      children,
      guardianNames: Array.isArray(r.guardianNames) ? r.guardianNames : [],
      // A server predating the flag: the same rule, zero live children.
      linkedToNoStudent: typeof r.linkedToNoStudent === "boolean"
        ? r.linkedToNoStudent
        : children.length === 0,
    };
  });
};

/**
 * Issue a code. POST /documents/guardian-access — documents.routes.js:716.
 * `studentIds` (one or several children — siblings on one code) for a new
 * guardian, or `accessId` to re-issue for the same children. The plain code
 * comes back ONCE and is never retrievable again.
 *
 * @returns {Promise<{ code: string, accessId: string, hint: string }>}
 */
export const issueGuardianCode = async ({ schoolId, studentIds, accessId, label }) => {
  const body = { schoolId };
  if (accessId) body.accessId = accessId;
  if (studentIds) body.studentIds = studentIds;
  if (label !== undefined) body.label = label;
  const { data } = await api.post(BASE, body);
  return { code: data?.code ?? "", accessId: data?.accessId ?? null, hint: data?.hint ?? null };
};

/** DELETE /documents/guardian-access/:id — documents.routes.js:753. */
export const revokeGuardianAccess = async ({ schoolId, accessId }) => {
  const { data } = await api.delete(`${BASE}/${encodeURIComponent(accessId)}`, { params: { schoolId } });
  return data ?? null;
};

/**
 * The children to choose from: the school's approved pupils, from the server
 * as the web's picker reads them (fetchStudents status=approved →
 * GET /admin/students, admin.routes.js:2167). Server ids, so a pupil only on
 * this phone cannot be put on a code the server would refuse.
 */
export const fetchApprovedStudents = async ({ schoolId }) => {
  const { data } = await api.get("/admin/students", { params: { schoolId, status: "approved" } });
  const raw = data?.students ?? data?.data ?? (Array.isArray(data) ? data : []);
  return (Array.isArray(raw) ? raw : [])
    .map((s) => ({
      _id:          String(s._id ?? s.id ?? ""),
      name:         s.name ?? s.studentName ?? null,
      enrollmentNo: s.enrollmentNo ?? null,
      className:    s.className ?? null,
      guardianName: s.guardianName ?? null,
    }))
    .filter((s) => s._id);
};

export default {
  fetchGuardianAccess,
  issueGuardianCode,
  revokeGuardianAccess,
  fetchApprovedStudents,
};
