// mobile/src/services/studentDocuments.service.js
"use strict";

/**
 * The office-side, server-only parts of a pupil's record, as the web console's
 * student page has them (web/src/pages/students/StudentDetailPage.tsx):
 *
 *   - the ID-card photo         PUT / DELETE /documents/student-photo/:id
 *   - verification codes        GET /documents/verifications,
 *                               POST /documents/verifications/:id/revoke|restore
 *   - the profile overview      GET /admin/students/:id/overview
 *
 * Online only, on purpose. A photo is stored as a file on the server
 * (backend/src/utils/photoStorage.js), a revoke changes what the public
 * /verify page answers, and the overview is computed by the server from
 * results, registers and the fee ledger the phone does not all hold. None of
 * these goes through the outbox; the screens ask for a connection first
 * (requireOnline) and say so when one is missing.
 *
 * Kept out of student.service.js because that file's writes are the queued
 * ones (check-offline-admin-edits.js asserts it calls no write API directly).
 */

import api from "./api";
import { getDatabase } from "../db/database";
import { ensurePupilSyncColumns } from "../db/pupilSync";

/** documents.manage / students.viewFull default to these (backend config/roles.js:121). */
export const ADMIN_ROLES = ["super_admin", "school_admin"];

/**
 * Largest photo the server takes before shrinking it: 5 MB
 * (backend/src/storage/imageResize.js:24 MAX_IMAGE_BYTES, used by
 * utils/photoStorage.js:37). Checked here only to say so before the upload.
 */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** The formats the web picker accepts (StudentDetailPage.tsx:616). */
export const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** Bytes a base64 payload decodes to, without decoding it. */
export const base64Bytes = (b64) => {
  const s = String(b64 || "").replace(/\s/g, "");
  if (!s) return 0;
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  return Math.floor((s.length * 3) / 4) - pad;
};

/** The phone's copy of the pupil follows the server's answer at once. */
const setLocalPhoto = async (studentId, photoUrl) => {
  try {
    const db = await getDatabase();
    await ensurePupilSyncColumns(db);
    // Not a change of ours to send: the server already holds it, so the row's
    // sync flag is left as it is.
    await db.runAsync("UPDATE students SET photo_url = ? WHERE id = ?", [photoUrl ?? null, String(studentId)]);
  } catch (err) {
    console.warn("[studentDocuments] local photo not updated:", err?.message);
  }
};

/**
 * Set a pupil's ID-card photo (backend/src/routes/documents.routes.js:519).
 * The server sniffs the real format from the bytes and shrinks it; it answers
 * 400 with its own sentence for a file that is too large or not an image.
 * @returns {Promise<string|null>} the stored photoUrl
 */
export const uploadStudentPhoto = async (studentId, schoolId, photoBase64) => {
  const { data } = await api.put(`/documents/student-photo/${studentId}`, { schoolId, photoBase64 });
  const url = data?.photoUrl ?? data?.data?.photoUrl ?? null;
  if (url) await setLocalPhoto(studentId, url);
  return url;
};

/** Remove it (documents.routes.js:551). */
export const deleteStudentPhoto = async (studentId, schoolId) => {
  await api.delete(`/documents/student-photo/${studentId}`, { params: { schoolId } });
  await setLocalPhoto(studentId, null);
};

/**
 * Every verification code issued for one pupil's printed documents
 * (documents.routes.js:580). Rows: { _id, kind, code, examName, term,
 * academicYear, issuedAt, refreshedAt, printCount, revokedAt, revokeReason }.
 */
export const fetchVerifications = async (studentId, schoolId) => {
  const { data } = await api.get("/documents/verifications", { params: { studentId, schoolId } });
  return Array.isArray(data?.data) ? data.data : [];
};

/** Withdraw a code (documents.routes.js:622). */
export const revokeVerification = async (id, schoolId, reason) => {
  await api.post(`/documents/verifications/${id}/revoke`, { schoolId, reason });
};

/** Reinstate a code revoked by mistake (documents.routes.js:639). */
export const restoreVerification = async (id, schoolId) => {
  await api.post(`/documents/verifications/${id}/restore`, { schoolId });
};

/**
 * Latest results, the last month's attendance, this year's fee balance and
 * the guardian contact (backend/src/routes/admin.routes.js:2973, computed by
 * services/studentOverview.service.js). `fees` is null for a reader without
 * fees.view.
 */
export const fetchStudentOverview = async (studentId) => {
  const { data } = await api.get(`/admin/students/${studentId}/overview`);
  return data?.overview ?? data?.data?.overview ?? null;
};

export default {
  uploadStudentPhoto, deleteStudentPhoto,
  fetchVerifications, revokeVerification, restoreVerification,
  fetchStudentOverview,
};
