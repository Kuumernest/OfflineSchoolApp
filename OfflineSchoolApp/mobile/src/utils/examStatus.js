// src/utils/examStatus.js
"use strict";

/**
 * The status changes an exam may make, as web allows them
 * (web/src/pages/exams/index.tsx STATUS_TRANSITIONS).
 *
 * The server's PATCH /exams/:id/status accepts any valid status from any
 * other, and "published" also publishes every result of the exam, so the
 * clients are what keep a draft from jumping straight to published. Mobile
 * offered every other status, which also meant up to six buttons in an
 * Alert — Android shows at most three, so some were silently missing.
 * Never more than two here, plus Cancel.
 */
export const STATUS_TRANSITIONS = {
  draft:     ["scheduled", "ongoing"],
  scheduled: ["ongoing",   "draft"],
  ongoing:   ["completed", "draft"],
  completed: ["published", "archived"],
  published: ["archived"],
  archived:  ["draft"],
};

/** The statuses an exam in `status` may move to; [] for an unknown one. */
export const nextStatuses = (status) => STATUS_TRANSITIONS[status] ?? [];
