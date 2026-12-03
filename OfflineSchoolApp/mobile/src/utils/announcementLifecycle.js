// mobile/src/utils/announcementLifecycle.js
"use strict";

/**
 * Live, scheduled, expired — as web says it
 * (web/src/services/announcement.service.ts:94-102, lifecycleOf).
 *
 * The list endpoint filters on isActive but not on publishAt / expiresAt
 * (backend announcement.routes.js GET /), and this phone's table keeps the
 * same rows, so a lapsed notice looks current unless it is labelled.
 *
 * @returns {"live"|"scheduled"|"expired"|"inactive"}
 */
export const lifecycleOf = (a, now = new Date()) => {
  if (!a) return "inactive";
  if (a.isActive === false) return "inactive";
  if (a.publishAt && new Date(a.publishAt) > now) return "scheduled";
  if (a.expiresAt && new Date(a.expiresAt) < now) return "expired";
  return "live";
};

/**
 * "YYYY-MM-DD" from the date picker → the moment the notice lapses.
 *
 * End of that day, as web reads "expires on the 5th"
 * (web/src/pages/announcements/index.tsx:175-177). Web sends the bare
 * "YYYY-MM-DDT23:59:59", which the server parses in its own zone; the phone is
 * in the school's zone, so it sends that local moment as an ISO instant.
 */
export const expiryFromDay = (ymd) => {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 59).toISOString();
};

/** A stored expiry → the day to show in the picker, in this phone's zone. */
export const dayOfExpiry = (iso) => {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${dt.getFullYear()}-${m}-${d}`;
};
