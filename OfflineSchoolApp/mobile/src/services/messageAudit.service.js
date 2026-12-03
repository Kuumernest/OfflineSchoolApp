// mobile/src/services/messageAudit.service.js
"use strict";

/**
 * Message audit, for administrators — the same two calls as the web's
 * web/src/pages/messages/audit.tsx.
 *
 *   1. GET /messages/audit/conversations?q=  — metadata only, no bodies
 *      (backend/src/routes/messages.routes.js:565-666). Refused unless the
 *      caller holds messages.audit (ADMIN_ROLES, non-delegable —
 *      backend/src/config/permissions.js:289) AND the school left auditing on.
 *   2. GET /messages/conversations/:id/messages — opening one thread, which
 *      the server records as an audit read (messages.routes.js:425-430).
 *
 * ── Why this is NOT message.service.js ────────────────────────────────────
 *
 * The phone's message store holds only threads the signed-in person is a
 * participant in (scripts/check-message-privacy.js). An audited thread is
 * somebody else's conversation, so nothing here writes to SQLite, queues,
 * marks read or caches: the answers live in the screen's state and are gone
 * when it closes. Online only.
 */

import api from "./api";

/** Server cap is 100 (messages.routes.js:653); the web asks for the default 50. */
export const auditConversations = async ({ q } = {}) => {
  const params = {};
  const query = String(q ?? "").trim();
  if (query) params.q = query;
  const { data } = await api.get("/messages/audit/conversations", { params });
  return Array.isArray(data?.conversations) ? data.conversations : [];
};

/** The web reads 200 (audit.tsx:82). */
export const fetchAuditThread = async (conversationId, { limit = 200 } = {}) => {
  const { data } = await api.get(
    `/messages/conversations/${encodeURIComponent(conversationId)}/messages`,
    { params: { limit } },
  );
  return Array.isArray(data?.messages) ? data.messages : [];
};

/** Oldest first by the server's seq; unsent last (web pages/messages/order.ts). */
export const threadOrder = (a, b) => {
  if (a.seq != null && b.seq != null) return a.seq - b.seq;
  if (a.seq != null) return -1;
  if (b.seq != null) return 1;
  return String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""));
};

/** The server's refusal sentence ({ error }) when there is one (audit.tsx:43-46). */
export const auditErrorText = (err) => err?.response?.data?.error ?? null;

export default { auditConversations, fetchAuditThread, threadOrder, auditErrorText };
