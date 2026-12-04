// mobile/src/services/approvals.service.js
"use strict";

/**
 * The second signature, from a phone — the client half of
 * backend/src/routes/approvals.routes.js, the same calls as the web's
 * web/src/services/approval.service.ts.
 *
 * Online only. Nothing is cached or queued: a decision about money taken on a
 * week-old copy of the queue, then replayed by the outbox after somebody else
 * had already decided it, is worse than a screen that says "needs a
 * connection". The server refuses a second decision anyway
 * (services/approvals.service decide()).
 *
 * Scoping is the server's, not a parameter (approvals.routes.js:65-80): an
 * account holding approvals.decide gets the school's queue, anybody else gets
 * the requests they raised. `canDecide` comes back with the list so the screen
 * knows whether to draw Approve / Reject.
 */

import api from "./api";

const BASE = "/approvals";

/** approvals.routes.js:77 — "pending" when absent; "all" is the history. */
export const APPROVAL_FILTERS = ["pending", "approved", "rejected", "all"];

/**
 * GET /approvals?schoolId&status — approvals.routes.js:69.
 * @returns {Promise<{ rows: object[], canDecide: boolean }>}
 */
export const fetchApprovals = async ({ schoolId, status = "pending", kind } = {}) => {
  const params = { schoolId, status };
  if (kind) params.kind = kind;
  const { data } = await api.get(BASE, { params });
  return {
    rows:      Array.isArray(data?.data) ? data.data : [],
    canDecide: Boolean(data?.canDecide),
  };
};

/** POST /approvals/:id/approve — note optional (approvals.routes.js:134). */
export const approveRequest = async ({ id, schoolId, note }) => {
  const body = { schoolId };
  if (note) body.note = note;
  const { data } = await api.post(`${BASE}/${encodeURIComponent(id)}/approve`, body);
  return data?.data ?? null;
};

/**
 * POST /approvals/:id/reject — a note is REQUIRED; the server answers
 * 400 NOTE_REQUIRED without one (approvals.routes.js:135-137).
 */
export const rejectRequest = async ({ id, schoolId, note }) => {
  const { data } = await api.post(`${BASE}/${encodeURIComponent(id)}/reject`, { schoolId, note });
  return data?.data ?? null;
};

/**
 * POST /approvals/:id/cancel — withdraw your own request before it is
 * decided. Not gated by approvals.decide (approvals.routes.js:156-177).
 */
export const cancelRequest = async ({ id, schoolId }) => {
  const { data } = await api.post(`${BASE}/${encodeURIComponent(id)}/cancel`, { schoolId });
  return data?.data ?? null;
};

/**
 * A decision can be recorded and still fail to take effect (an approved
 * waiver whose charge shrank meanwhile). The server says so with
 * `decisionRecorded: true` on the error (approvals.routes.js:40-48).
 */
export const decisionWasRecorded = (err) => Boolean(err?.response?.data?.decisionRecorded);

export default {
  APPROVAL_FILTERS,
  fetchApprovals,
  approveRequest,
  rejectRequest,
  cancelRequest,
  decisionWasRecorded,
};
