// src/services/settings.service.js
"use strict";

/**
 * settings.service.js
 *
 * Responsibilities:
 *  - Admin profile fetch / update / password change
 *  - Grading config fetch / save
 *  - School info fetch / save (with local SQLite cache)
 *  - Admin user management (always online)
 *  - Analytics (always online)
 *  - ID card expiry and gate message policy (cached for offline reading)
 */

import api                   from "./api";
import { getDatabase }       from "../db/database";
import { ensureTableSchema } from "../db/schemaManager";
import { getCurrentAuth }    from "../utils/authHelpers";
import NetInfo               from "@react-native-community/netinfo";
import { appError }          from "../utils/appError";

// gradingType's enum, from backend GradingConfig.js. The grading screen never
// edits this field — it is carried along with the config from the server's GET
// (or from the local SQLite copy of it). A stale value written under an earlier
// schema must not be sent back: the server's validator would refuse the whole
// save, and the screen has no way to change the field. Same gate the desktop
// write handler applies.
const GRADING_TYPES = ["percentage", "gpa", "points"];

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 1 — SCHEMA
// ═════════════════════════════════════════════════════════════════════════════

const ensureSchema = (db) =>
  ensureTableSchema(
    "settings",
    async (db) => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS settings_profile (
          id         TEXT PRIMARY KEY DEFAULT 'me',
          name       TEXT,
          email      TEXT,
          role       TEXT,
          schoolId   TEXT,
          updated_at TEXT
        )
      `);

      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS settings_grading (
          id         TEXT PRIMARY KEY,
          schoolId   TEXT,
          config     TEXT,
          updated_at TEXT
        )
      `);

      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS settings_idcard (
          id         TEXT PRIMARY KEY,
          schoolId   TEXT,
          config     TEXT,
          updated_at TEXT
        )
      `);

      console.log("[settings] Schema verified");
    },
    db
  );

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 2 — INTERNAL HELPERS
// ═════════════════════════════════════════════════════════════════════════════

const updateLocalSchoolCache = async (schoolId, school) => {
  if (!school || !schoolId) return;
  try {
    const { upsertSchoolLocal } = require("./school.service");
    await upsertSchoolLocal({
      id:      schoolId,
      name:    school.name    || "",
      logo:    school.logo    || "",
      email:   school.email   || "",
      phone:   school.phone   || "",
      address: school.address || "",
      city:    school.city    || "",
      state:   school.state   || "",
      country: school.country || "",
      website: school.website || "",
      motto:   school.motto   || "",
      code:    school.code    || "",
    });
    console.log("[settings] Local school cache updated");
  } catch (err) {
    console.warn("[settings] updateLocalSchoolCache (non-fatal):", err.message);
  }
};

const now = () => new Date().toISOString();

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 3 — PROFILE
// ═════════════════════════════════════════════════════════════════════════════

export const fetchProfile = async () => {
  const net = await NetInfo.fetch();

  if (net.isConnected) {
    try {
      const res     = await api.get("/admin/settings/profile");
      const profile = res.data?.profile;

      if (profile) {
        const db = await getDatabase();
        await ensureSchema(db);
        await db.runAsync(
          `INSERT INTO settings_profile (id, name, email, role, schoolId, updated_at)
           VALUES ('me', ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name       = excluded.name,
             email      = excluded.email,
             role       = excluded.role,
             schoolId   = excluded.schoolId,
             updated_at = excluded.updated_at`,
          [
            profile.name     || null,
            profile.email    || null,
            profile.role     || null,
            profile.schoolId || null,
            now(),
          ]
        ).catch(() => {});
      }

      return profile;
    } catch (err) {
      console.warn("[settings] fetchProfile API failed, using cache:", err.message);
    }
  }

  // ── Offline fallback ──────────────────────────────────────────────────────
  try {
    const db  = await getDatabase();
    await ensureSchema(db);
    const row = await db.getFirstAsync(
      `SELECT * FROM settings_profile WHERE id = 'me' LIMIT 1`
    );
    return row || null;
  } catch {
    return null;
  }
};

export const updateProfile = async ({ name, email }) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineProfileUpdate", "Profile update requires an internet connection");
  }

  const res     = await api.put("/admin/settings/profile", { name, email });
  const profile = res.data?.profile;

  if (profile) {
    try {
      const db = await getDatabase();
      await ensureSchema(db);
      await db.runAsync(
        `UPDATE settings_profile
         SET name = ?, email = ?, updated_at = ?
         WHERE id = 'me'`,
        [profile.name || name, profile.email || email, now()]
      );
    } catch { /* non-critical */ }
  }

  return profile;
};

export const changePassword = async ({ currentPassword, newPassword }) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlinePasswordChange", "Password change requires an internet connection");
  }

  const res = await api.put("/admin/settings/profile/password", {
    currentPassword,
    newPassword,
  });
  return res.data;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 4 — GRADING CONFIG
// ═════════════════════════════════════════════════════════════════════════════

export const fetchGradingConfig = async (schoolId) => {
  const { schoolId: authSchoolId } = getCurrentAuth();
  const resolvedSchoolId           = schoolId || authSchoolId;

  const net = await NetInfo.fetch();

  if (net.isConnected) {
    try {
      const res     = await api.get("/admin/settings/grading", {
        params: { schoolId: resolvedSchoolId },
      });
      const grading = res.data?.grading;

      if (grading && resolvedSchoolId) {
        const db = await getDatabase();
        await ensureSchema(db);
        await db.runAsync(
          `INSERT INTO settings_grading (id, schoolId, config, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             config     = excluded.config,
             updated_at = excluded.updated_at`,
          [resolvedSchoolId, resolvedSchoolId, JSON.stringify(grading), now()]
        ).catch(() => {});
      }

      return grading;
    } catch (err) {
      console.warn("[settings] fetchGradingConfig API failed, using cache:", err.message);
    }
  }

  // ── Offline fallback ──────────────────────────────────────────────────────
  if (!resolvedSchoolId) return null;

  try {
    const db  = await getDatabase();
    await ensureSchema(db);
    const row = await db.getFirstAsync(
      `SELECT config FROM settings_grading WHERE schoolId = ? LIMIT 1`,
      [resolvedSchoolId]
    );
    return row?.config ? JSON.parse(row.config) : null;
  } catch {
    return null;
  }
};

export const saveGradingConfig = async (config) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineGradingConfig", "Saving grading config requires an internet connection");
  }

  // The screen never edits gradingType, so a stale value carried in the config
  // (from an older server document or an old SQLite copy) is coerced to the
  // schema default before it can make the save fail validation.
  let body = config;
  if (config?.gradingType && !GRADING_TYPES.includes(config.gradingType)) {
    body = { ...config, gradingType: "percentage" };
  }

  const res     = await api.put("/admin/settings/grading", body);
  const grading = res.data?.grading;

  if (grading) {
    const { schoolId: authSchoolId } = getCurrentAuth();
    const schoolId                   = config.schoolId || authSchoolId;

    if (schoolId) {
      try {
        const db = await getDatabase();
        await ensureSchema(db);
        await db.runAsync(
          `INSERT INTO settings_grading (id, schoolId, config, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             config     = excluded.config,
             updated_at = excluded.updated_at`,
          [schoolId, schoolId, JSON.stringify(grading), now()]
        );
      } catch { /* non-critical */ }
    }
  }

  return grading;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 5 — SCHOOL INFO
// ═════════════════════════════════════════════════════════════════════════════

export const fetchSchoolSettings = async (schoolId) => {
  const net = await NetInfo.fetch();

  if (net.isConnected) {
    try {
      const res    = await api.get("/admin/school-info", { params: { schoolId } });
      const school = res.data?.school || res.data;

      if (school) {
        await updateLocalSchoolCache(schoolId, school);
      }

      // Marked so the screen knows every field came from the server. The
      // offline copy keeps only a few, and saving the rest back as blanks
      // would wipe them (region, division, report-card language…).
      return school ? { ...school, _fromServer: true } : school;
    } catch (err) {
      console.warn("[settings] fetchSchoolSettings API failed, using cache:", err.message);
    }
  }

  // ── Offline fallback ──────────────────────────────────────────────────────
  try {
    const { getSchoolInfo } = require("./school.service");
    return await getSchoolInfo(schoolId);
  } catch {
    return null;
  }
};

export const saveSchoolSettings = async (payload) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineSchoolSettings", "Saving school settings requires an internet connection");
  }

  const res    = await api.put("/admin/school-info", payload);
  const school = res.data?.school || res.data;

  if (school) {
    const { schoolId: authSchoolId } = getCurrentAuth();
    const schoolId                   = payload.schoolId || authSchoolId;

    await updateLocalSchoolCache(schoolId, school);

    try {
      const { clearSchoolCache } = require("./school.service");
      clearSchoolCache();
    } catch { /* non-critical */ }
  }

  return school;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 6 — ADMIN MANAGEMENT
// ═════════════════════════════════════════════════════════════════════════════

/**
 * The office accounts (admins and the bursar). `status: "all"` includes the
 * removed ones, as web asks (SettingsPage.tsx:1447): a removed account still
 * holds its email, and hiding it made re-adding that person look broken.
 */
export const fetchAdmins = async (schoolId, { status } = {}) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineAdminList", "Admin list requires an internet connection");
  }

  const res = await api.get("/admin/settings/admins", {
    params: { schoolId, ...(status ? { status } : {}) },
  });
  return res.data?.admins || [];
};

/**
 * POST /admin/settings/admins/:id/reset-password (backend admin.routes.js:3650,
 * users.manage): a new temporary password, returned with whether the email
 * went. Web shows the password on screen (SettingsPage.tsx:1525).
 */
export const resetAdminPassword = async (adminId, schoolId) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineSaveSettings", "Saving these settings requires an internet connection");
  }

  const res = await api.post(`/admin/settings/admins/${adminId}/reset-password`, { schoolId });
  return res.data;
};

export const createAdmin = async ({ name, email, role, schoolId }) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineCreateAdmin", "Creating an admin requires an internet connection");
  }

  const res = await api.post("/admin/settings/admins", { name, email, role, schoolId });
  return res.data;
};

export const removeAdmin = async (adminId) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineRemoveAdmin", "Removing an admin requires an internet connection");
  }

  const res = await api.delete(`/admin/settings/admins/${adminId}`);
  return res.data;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 7 — ANALYTICS
// ═════════════════════════════════════════════════════════════════════════════

export const fetchAnalytics = async (schoolId) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineAnalytics", "Analytics require an internet connection");
  }

  const res = await api.get("/admin/settings/analytics", { params: { schoolId } });
  return res.data?.analytics;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 8 — ID CARDS AND THE GATE
// ═════════════════════════════════════════════════════════════════════════════

/**
 * What the card says, and what happens when somebody scans it.
 *
 * Cached like the grading config, so an admin can at least SEE the current
 * policy with no signal. Saving needs a connection: this is office work at a
 * desk, and a queued change to a notification policy would be applied to scans
 * that had already happened by the time it synced.
 */
export const fetchIdCardSettings = async (schoolId) => {
  const { schoolId: authSchoolId } = getCurrentAuth();
  const resolvedSchoolId           = schoolId || authSchoolId;

  const net = await NetInfo.fetch();

  if (net.isConnected) {
    try {
      const res    = await api.get("/admin/settings/id-card", {
        params: { schoolId: resolvedSchoolId },
      });
      const config = { idCard: res.data?.idCard, gate: res.data?.gate };

      if (config.idCard && resolvedSchoolId) {
        const db = await getDatabase();
        await ensureSchema(db);
        await db.runAsync(
          `INSERT INTO settings_idcard (id, schoolId, config, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             config     = excluded.config,
             updated_at = excluded.updated_at`,
          [resolvedSchoolId, resolvedSchoolId, JSON.stringify(config), now()]
        ).catch(() => {});
      }

      return config;
    } catch (err) {
      console.warn("[settings] fetchIdCardSettings API failed, using cache:", err.message);
    }
  }

  if (!resolvedSchoolId) return null;

  try {
    const db  = await getDatabase();
    await ensureSchema(db);
    const row = await db.getFirstAsync(
      `SELECT config FROM settings_idcard WHERE schoolId = ? LIMIT 1`,
      [resolvedSchoolId]
    );
    return row?.config ? JSON.parse(row.config) : null;
  } catch {
    return null;
  }
};

export const saveIdCardSettings = async ({
  schoolId, validUntil, gateNotify, gateLateAfter, gateEarlyBefore,
}) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineSaveSettings", "Saving these settings requires an internet connection");
  }

  const { schoolId: authSchoolId } = getCurrentAuth();
  const resolvedSchoolId           = schoolId || authSchoolId;

  const res    = await api.put("/admin/settings/id-card", {
    schoolId: resolvedSchoolId,
    validUntil, gateNotify, gateLateAfter, gateEarlyBefore,
  });
  const config = { idCard: res.data?.idCard, gate: res.data?.gate };

  if (config.idCard && resolvedSchoolId) {
    try {
      const db = await getDatabase();
      await ensureSchema(db);
      await db.runAsync(
        `INSERT INTO settings_idcard (id, schoolId, config, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           config     = excluded.config,
           updated_at = excluded.updated_at`,
        [resolvedSchoolId, resolvedSchoolId, JSON.stringify(config), now()]
      );
    } catch {
      // The server has it; a stale cache is corrected on the next read.
    }
  }

  return config;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 9 — ACADEMIC STRUCTURE (online only, as on web)
// ═════════════════════════════════════════════════════════════════════════════

/** Refuses before the request when the phone already knows it is offline. */
const requireNet = async () => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    throw appError("svcErr.onlineSaveSettings", "Saving these settings requires an internet connection");
  }
};

/**
 * The school's current academic year, "YYYY/YYYY", or null when it cannot be
 * read. web hooks/useSchoolYear.ts:31 reads currentAcademicYear from the same
 * endpoint (backend admin.routes.js GET /school-info, currentAcademicYearOf)
 * and swaps "-" for "/".
 */
export const fetchSchoolCurrentYear = async (schoolId) => {
  try {
    const res = await api.get("/admin/school-info", { params: { schoolId } });
    const s   = res.data?.school || res.data;
    return typeof s?.currentAcademicYear === "string"
      ? s.currentAcademicYear.replace("-", "/")
      : null;
  } catch {
    return null;
  }
};

/**
 * GET /api/academic-structure/:schoolId/:year (backend
 * academicStructure.routes.js:76, settings.view or exams.view). Web:
 * AcademicStructureSection.tsx:199.
 */
export const fetchAcademicStructure = async (schoolId, academicYear) => {
  const res = await api.get(`/academic-structure/${schoolId}/${encodeURIComponent(academicYear)}`);
  return res.data?.structure ?? null;
};

/**
 * PUT /api/academic-structure/:schoolId/:year (academicStructure.routes.js:120,
 * settings.manage). The four fields web sends (AcademicStructureSection.tsx:219);
 * the server validates the shape (shared/periodStructure.js validateTerms) and
 * refuses to move a period that has exams (409 PERIODS_IN_USE).
 */
export const saveAcademicStructure = async (schoolId, academicYear, {
  terms, promotionExams, passMark, maxAbsences,
}) => {
  await requireNet();
  const res = await api.put(`/academic-structure/${schoolId}/${encodeURIComponent(academicYear)}`, {
    terms, promotionExams, passMark, maxAbsences,
  });
  return res.data?.structure ?? null;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 10 — CALCULATION RULES (read only)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/academic-structure/:schoolId/:year/rules (backend
 * academicStructure.routes.js:287, settings.view): { rules, bars, platform,
 * impact }. Web: services/academicRules.service.ts:65.
 */
export const fetchCalculationRules = async (schoolId, academicYear) => {
  const res = await api.get(
    `/academic-structure/${encodeURIComponent(schoolId)}/${encodeURIComponent(academicYear)}/rules`
  );
  return res.data ?? null;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 11 — REPORT CARD LAYOUT
//
// backend template.routes.js (all behind reports.manage, :33); web
// services/reportLayout.service.ts. Every call names the school.
// ═════════════════════════════════════════════════════════════════════════════

/** GET /api/templates/sections (template.routes.js:289): the printable sections. */
export const fetchReportSections = async (schoolId) => {
  const res = await api.get("/templates/sections", { params: { schoolId } });
  return res.data?.sections ?? [];
};

/** GET /api/templates/layout (template.routes.js:296). */
export const fetchReportLayout = async (schoolId) => {
  const res = await api.get("/templates/layout", { params: { schoolId } });
  return {
    layout: res.data?.layout ?? null,
    sectionsNotHiddenByTemplate: res.data?.sectionsNotHiddenByTemplate ?? [],
  };
};

/** GET /api/templates/layout/versions (template.routes.js:329). */
export const fetchReportLayoutVersions = async (schoolId) => {
  const res = await api.get("/templates/layout/versions", { params: { schoolId } });
  return res.data?.versions ?? [];
};

/** PUT /api/templates/layout { sections } (template.routes.js:309): a new version if anything changed. */
export const saveReportLayout = async (schoolId, sections) => {
  await requireNet();
  const res = await api.put("/templates/layout", { sections }, { params: { schoolId } });
  return {
    changed: Boolean(res.data?.changed),
    layout:  res.data?.layout ?? null,
    sectionsNotHiddenByTemplate: res.data?.sectionsNotHiddenByTemplate ?? [],
  };
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 12 — PERMISSIONS (who may do what)
//
// backend permissions.routes.js, behind permissions.manage (:42), which is
// itself non-delegable. Web: pages/settings/PermissionsSection.tsx.
// ═════════════════════════════════════════════════════════════════════════════

/** GET /api/admin/permissions (permissions.routes.js:49): { matrix, adjustableRoles, lockedKeys, effective }. */
export const fetchPermissionMatrix = async (schoolId) => {
  const res = await api.get("/admin/permissions", { params: { schoolId } });
  return res.data?.data ?? null;
};

/**
 * PUT /api/admin/permissions/:role { schoolId, permissions } (permissions.routes.js:87):
 * the DESIRED set for the role. The server refuses a locked key or a role
 * outside adjustableRoles.
 */
export const saveRolePermissions = async (schoolId, role, permissions) => {
  await requireNet();
  const res = await api.put(`/admin/permissions/${encodeURIComponent(role)}`, { schoolId, permissions });
  return res.data?.data ?? null;
};

// ═════════════════════════════════════════════════════════════════════════════
// SECTION 13 — APPROVAL THRESHOLDS AND THE PAYROLL REVIEW PERIOD
//
// Web: pages/settings/ApprovalsSection.tsx + PayrollReviewCard.tsx, through
// services/approval.service.ts and finance.service.ts.
// ═════════════════════════════════════════════════════════════════════════════

/** GET /api/approvals/summary (approvals.routes.js:98, approvals.view): { pending, mine, canDecide, thresholds }. */
export const fetchApprovalSummary = async (schoolId) => {
  const res = await api.get("/approvals/summary", { params: { schoolId } });
  return res.data?.data ?? null;
};

/**
 * PUT /api/approvals/thresholds (approvals.routes.js:190, approvals.configure).
 * null = never, 0 = always; each a whole number of XAF.
 */
export const saveApprovalThresholds = async (schoolId, {
  expenseThreshold, refundThreshold, waiverThreshold, payrollRequired,
}) => {
  await requireNet();
  const res = await api.put("/approvals/thresholds", {
    schoolId, expenseThreshold, refundThreshold, waiverThreshold, payrollRequired,
  });
  return res.data?.data ?? null;
};

/** GET /api/finance/payroll/settings (finance.routes.js:706, payroll.view): { reviewDays }. */
export const fetchPayrollReviewSettings = async (schoolId) => {
  const res = await api.get("/finance/payroll/settings", { params: { schoolId } });
  return res.data?.data ?? res.data ?? null;
};

/** PUT /api/finance/payroll/settings { reviewDays: 1–14 } (finance.routes.js:712, payroll.setSalary). */
export const savePayrollReviewSettings = async (schoolId, reviewDays) => {
  await requireNet();
  const res = await api.put("/finance/payroll/settings", { schoolId, reviewDays });
  return res.data?.data ?? res.data ?? null;
};
