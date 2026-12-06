// mobile/src/utils/studentValidation.js
"use strict";

/**
 * What a pupil's record must satisfy when it is typed in (B3), on the phone.
 *
 * The rules are the server's own: shared/studentValidation.js, which the
 * server routes call (backend/src/routes/students.routes.js:27) and the web
 * form copies (web/src/utils/studentValidation.ts). Metro bundles shared/
 * (metro.config.js watchFolders), so the phone runs the same file rather
 * than a third copy that could drift.
 *
 *   - a date of birth is a real YYYY-MM-DD date, not in the future (refused);
 *   - an age outside the class level's usual range is WARNED about, never
 *     refused;
 *   - a Cameroon phone number is stored as +237 and nine digits; a foreign
 *     number with its own +code is kept.
 *
 * No uniqueness on any of these: siblings share a guardian's phone and email
 * (CLAUDE.md, one guardian many children).
 */

import api from "../services/api";
import {
  checkDateOfBirth,
  normalisePhone as sharedNormalisePhone,
  ageWarning as sharedAgeWarning,
} from "../../../shared/studentValidation";

/** "" for a valid (or blank) date of birth, else the server's reason. */
export const dobError = (value, now = new Date()) => {
  const v = String(value ?? "").trim();
  if (!v) return "";
  return checkDateOfBirth(v, now).error || "";
};

/** { value: "+237…" | null, error? } — as web/src/utils/studentValidation.ts:63. */
export const normalisePhone = (raw) => {
  const r = sharedNormalisePhone(raw);
  return r.error ? { value: null, error: r.error } : { value: r.value ?? null };
};

/** The phone fields the server normalises (shared/studentValidation.js PHONE_FIELDS). */
export const PHONE_FIELDS = ["phone", "alternatePhone", "guardianPhone"];

/** The server's email shape (students.routes.js coerceEditable, add form's emailValid). */
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** { age, min, max } when the age is unusual for the class, else null. */
export const ageWarning = (dob, className, ageRanges = null, now = new Date()) => {
  const v = String(dob ?? "").trim();
  if (!v || !className) return null;
  const w = sharedAgeWarning(v, className, ageRanges, now);
  return w ? { age: w.age, min: w.min, max: w.max } : null;
};

/**
 * The school's own age ranges per class level (settings.studentAgeRanges),
 * read as the web reads them (web/src/hooks/useSchoolYear.ts:26-51). Null —
 * the decided defaults — when offline or not set. Never throws.
 */
export const fetchStudentAgeRanges = async (schoolId) => {
  try {
    const { data } = await api.get("/admin/school-info", { params: { schoolId } });
    const s = data?.school || data;
    return s?.settings?.studentAgeRanges ?? null;
  } catch {
    return null;
  }
};
