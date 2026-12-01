// mobile/src/services/myPayroll.service.js
"use strict";

/**
 * "My pay" — a staff member's own payroll lines, and the queries they raise
 * while the bursar has a draft out for review.
 *
 * Reads are cached per account, so the screen opens with no signal and says
 * when its figures were fetched. A cached line is the last copy this phone
 * saw, never a live figure.
 *
 * Raising a query works offline. The request goes through the outbox with a
 * clientId the server deduplicates on (a resend answers 200 with the query it
 * already holds), and a small local list keyed by that clientId keeps the
 * query on screen as "waiting to send" until a fetched line carries a query
 * with the same clientId. Withdrawing is online only: it answers a question
 * ("has the bursar already replied?") that only the server can.
 *
 * Every row carries the account that wrote it. Sign-out clears the caches;
 * pending entries mirror outbox rows (which survive sign-out and are sent
 * when the same person signs in again), so they are filtered by owner rather
 * than deleted.
 */

import NetInfo from "@react-native-community/netinfo";

import { getDatabase }       from "../db/database";
import { ensureTableSchema } from "../db/schemaManager";
import { getCurrentAuth }    from "../utils/authHelpers";
import { generateUUID }      from "../utils/idHelpers";
import { appError }          from "../utils/appError";
import { MutationQueue, classifyError } from "./mutationQueue.service";
import api                   from "./api";

const ITEMS   = "my_payroll_cache";
const META    = "my_payroll_meta";
const PENDING = "my_payroll_pending";
const OUTBOX  = "mutation_outbox";

export const ENTITY_PREFIX = "payroll-query";
export const entityKeyFor = (clientId) => `${ENTITY_PREFIX}:${clientId}`;

const ensureSchema = async (db) => {
  await ensureTableSchema(ITEMS, async (database) => {
    await database.execAsync(`CREATE TABLE IF NOT EXISTS ${ITEMS} (
      line_id      TEXT NOT NULL,
      owner_id     TEXT NOT NULL,
      sort_order   INTEGER NOT NULL DEFAULT 0,
      item_json    TEXT NOT NULL,
      _fetched_at  TEXT,
      PRIMARY KEY (owner_id, line_id)
    )`);
    await database.execAsync(`CREATE TABLE IF NOT EXISTS ${META} (
      owner_id     TEXT NOT NULL,
      key          TEXT NOT NULL,
      value_json   TEXT,
      _fetched_at  TEXT,
      PRIMARY KEY (owner_id, key)
    )`);
    await database.execAsync(`CREATE TABLE IF NOT EXISTS ${PENDING} (
      client_id    TEXT PRIMARY KEY,
      owner_id     TEXT NOT NULL,
      line_id      TEXT NOT NULL,
      body_json    TEXT NOT NULL,
      created_at   TEXT NOT NULL
    )`);
  }, db);
};

const db_ = async () => {
  const db = await getDatabase();
  await ensureSchema(db);
  return db;
};

const ownerId = () => {
  try {
    const u = getCurrentAuth()?.user;
    const id = u?._id ?? u?.id ?? null;
    return id ? String(id) : "";
  } catch {
    return "";
  }
};

const parse = (s, fb = null) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };

const isOnline = async () => {
  try {
    const s = await NetInfo.fetch();
    return s?.isConnected !== false;
  } catch {
    return true;
  }
};

// ═════════════════════════════════════════════════════════════════════════════
// READS
// ═════════════════════════════════════════════════════════════════════════════

/** Last-known lines, newest first, and when they were fetched. No network. */
export const listCached = async () => {
  const db = await db_();
  const rows = await db.getAllAsync(
    `SELECT item_json, _fetched_at FROM ${ITEMS} WHERE owner_id = ? ORDER BY sort_order ASC`,
    [ownerId()]
  );
  const items = (rows ?? []).map((r) => parse(r.item_json)).filter(Boolean);
  const fetchedAt = (rows ?? []).reduce((a, r) => (r._fetched_at && (!a || r._fetched_at > a) ? r._fetched_at : a), null);
  return { items, fetchedAt };
};

/** Replace this account's cache with the server's list. Throws when offline. */
export const pull = async () => {
  const { data } = await api.get("/my-payroll");
  const items = Array.isArray(data?.data) ? data.data : [];
  await storeItems(items);
  return items;
};

const storeItems = async (items) => {
  const db = await db_();
  const owner = ownerId();
  const now = new Date().toISOString();

  // The server's list is the whole truth for this account: a line from a
  // discarded draft is simply absent from it.
  await db.runAsync(`DELETE FROM ${ITEMS} WHERE owner_id = ?`, [owner]);
  let order = 0;
  for (const item of items) {
    const lineId = item?.line?._id;
    if (!lineId) continue;
    await db.runAsync(
      `INSERT OR REPLACE INTO ${ITEMS} (line_id, owner_id, sort_order, item_json, _fetched_at)
       VALUES (?, ?, ?, ?, ?)`,
      [String(lineId), owner, order++, JSON.stringify(item), now]
    );
  }

  // A queued query the server now holds (same clientId) is no longer waiting.
  const sent = new Set();
  for (const item of items) {
    for (const q of item?.queries ?? []) if (q?.clientId) sent.add(String(q.clientId));
  }
  if (sent.size) {
    const ids = [...sent];
    await db.runAsync(
      `DELETE FROM ${PENDING} WHERE owner_id = ? AND client_id IN (${ids.map(() => "?").join(", ")})`,
      [owner, ...ids]
    );
  }
};

/** Put one query the server just answered with into the cached line. */
const mergeQueryIntoCache = async (lineId, query) => {
  if (!query?._id) return;
  const db = await db_();
  const owner = ownerId();
  const row = await db.getFirstAsync(
    `SELECT item_json FROM ${ITEMS} WHERE owner_id = ? AND line_id = ?`, [owner, String(lineId)]
  );
  const item = parse(row?.item_json);
  if (!item) return;
  const queries = (item.queries ?? []).filter((q) => q._id !== query._id);
  item.queries = [...queries, query];
  await db.runAsync(
    `UPDATE ${ITEMS} SET item_json = ? WHERE owner_id = ? AND line_id = ?`,
    [JSON.stringify(item), owner, String(lineId)]
  );
  if (query.clientId) {
    await db.runAsync(`DELETE FROM ${PENDING} WHERE client_id = ?`, [String(query.clientId)]);
  }
};

const EMPTY_OPTIONS = Object.freeze({ periods: [], colleagues: [] });

/** Periods and colleagues for the query form, from the cache. */
export const cachedFormOptions = async () => {
  const db = await db_();
  const row = await db.getFirstAsync(
    `SELECT value_json FROM ${META} WHERE owner_id = ? AND key = 'form_options'`, [ownerId()]
  );
  return parse(row?.value_json, null) ?? EMPTY_OPTIONS;
};

/** Refresh the form options. Throws when offline. */
export const pullFormOptions = async () => {
  const { data } = await api.get("/my-payroll/form-options");
  const opts = {
    periods:    Array.isArray(data?.data?.periods) ? data.data.periods : [],
    colleagues: Array.isArray(data?.data?.colleagues) ? data.data.colleagues : [],
  };
  const db = await db_();
  await db.runAsync(
    `INSERT OR REPLACE INTO ${META} (owner_id, key, value_json, _fetched_at) VALUES (?, 'form_options', ?, ?)`,
    [ownerId(), JSON.stringify(opts), new Date().toISOString()]
  );
  return opts;
};

// ═════════════════════════════════════════════════════════════════════════════
// QUERIES WAITING TO SEND
// ═════════════════════════════════════════════════════════════════════════════

/** Where the outbox row for a queued query stands, or null if it cannot tell. */
const outboxState = async (db, clientId) => {
  try {
    const rows = await db.getAllAsync(
      `SELECT status, error FROM ${OUTBOX} WHERE entity_key = ? ORDER BY created_at DESC`,
      [entityKeyFor(clientId)]
    );
    if (!rows?.length) return { state: "gone" };
    if (rows.some((r) => r.status === "synced")) return { state: "sent" };
    const stuck = rows.find((r) => r.status === "failed" || r.status === "conflict");
    if (stuck) return { state: "failed", error: stuck.error ?? null };
    return { state: "waiting" };
  } catch {
    return null;
  }
};

/**
 * Queries raised on this phone the server has not yet been seen to hold.
 * Each: { clientId, lineId, body, createdAt, state: "waiting"|"sent"|"failed", error }.
 * An entry whose outbox row has gone (discarded from the pending-changes
 * screen) goes too: nothing will ever send it.
 */
export const listPending = async () => {
  const db = await db_();
  const rows = await db.getAllAsync(
    `SELECT * FROM ${PENDING} WHERE owner_id = ? ORDER BY created_at ASC`, [ownerId()]
  );
  const out = [];
  for (const r of rows ?? []) {
    const st = await outboxState(db, r.client_id);
    if (st?.state === "gone") {
      await db.runAsync(`DELETE FROM ${PENDING} WHERE client_id = ?`, [r.client_id]).catch(() => {});
      continue;
    }
    out.push({
      clientId:  r.client_id,
      lineId:    r.line_id,
      body:      parse(r.body_json, {}),
      createdAt: r.created_at,
      state:     st?.state ?? "waiting",
      error:     st?.error ?? null,
    });
  }
  return out;
};

/** Give up on a queued query the server refused (or one not sent yet). */
export const dismissPending = async (clientId) => {
  await MutationQueue.cancelUnsent(entityKeyFor(clientId)).catch(() => 0);
  const db = await db_();
  await db.runAsync(`DELETE FROM ${PENDING} WHERE client_id = ? AND owner_id = ?`, [clientId, ownerId()]);
};

// ═════════════════════════════════════════════════════════════════════════════
// WRITES
// ═════════════════════════════════════════════════════════════════════════════

/** Drop empty fields, so the server applies its own defaults. */
const cleanBody = (body = {}) => {
  const out = {};
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined || v === null || v === "") continue;
    out[k] = typeof v === "string" ? v.trim() : v;
  }
  return out;
};

/**
 * Raise a query on one of my lines.
 *
 * Answers { status: "sent", query } when the server took it, or
 * { status: "queued", clientId } when there was no signal (or no answer) and
 * it waits in the outbox. A refusal (400 validation, 404, 409 review closed)
 * is thrown, unchanged, for the screen to show.
 */
export const raiseQuery = async (lineId, body) => {
  if (!lineId) throw appError("myPay.errNoLine", "That payroll line was not found.");
  const clientId = generateUUID();
  const payload = { ...cleanBody(body), clientId };
  const endpoint = `/my-payroll/lines/${lineId}/queries`;

  if (await isOnline()) {
    try {
      const { data } = await api.post(endpoint, payload);
      const query = data?.data ?? null;
      await mergeQueryIntoCache(lineId, query).catch(() => {});
      return { status: "sent", query };
    } catch (err) {
      const kind = classifyError(err, "POST");
      if (kind !== "transient" && kind !== "unauthenticated") throw err;
      // No answer, or one that says "later": the outbox keeps it, with the
      // same clientId, so a request that did land is not stored twice.
    }
  }

  // Outbox first: a pending entry with no outbox row reads as discarded.
  await MutationQueue.enqueue({
    entityKey: entityKeyFor(clientId),
    method:    "POST",
    endpoint,
    payload,
  });
  const db = await db_();
  await db.runAsync(
    `INSERT OR REPLACE INTO ${PENDING} (client_id, owner_id, line_id, body_json, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [clientId, ownerId(), String(lineId), JSON.stringify(payload), new Date().toISOString()]
  );
  return { status: "queued", clientId };
};

/** Withdraw an open query. Online only. */
export const withdrawQuery = async (queryId) => {
  if (!(await isOnline())) {
    throw appError("myPay.errWithdrawOffline", "Withdrawing a query needs an internet connection.");
  }
  const { data } = await api.post(`/my-payroll/queries/${queryId}/withdraw`);
  const query = data?.data ?? null;
  if (query?._id) {
    const { items } = await listCached();
    const item = items.find((i) => (i.queries ?? []).some((q) => q._id === query._id));
    if (item) await mergeQueryIntoCache(item.line._id, query).catch(() => {});
  }
  return query;
};

// ═════════════════════════════════════════════════════════════════════════════
// HELPERS FOR SCREENS
// ═════════════════════════════════════════════════════════════════════════════

/** Queries may be raised only on a draft whose review window is open. */
export const canRaise = (run) => run?.status === "draft" && run?.reviewState === "open";

/** The earliest deadline among runs open for review, or null when none is. */
export const openReviewDeadline = (items) => {
  let best = null;
  let any = false;
  for (const it of items ?? []) {
    if (!canRaise(it?.run)) continue;
    any = true;
    const d = it.run.reviewDeadline;
    if (d && (!best || d < best)) best = d;
  }
  return any ? { deadline: best } : null;
};

/** Forget this phone's cached pay (sign-out). Pending entries stay with their outbox rows. */
export const clearMyPayroll = async () => {
  try {
    const db = await db_();
    await db.runAsync(`DELETE FROM ${ITEMS}`);
    await db.runAsync(`DELETE FROM ${META}`);
  } catch { /* nothing to forget */ }
};

export default {
  listCached,
  pull,
  cachedFormOptions,
  pullFormOptions,
  listPending,
  dismissPending,
  raiseQuery,
  withdrawQuery,
  canRaise,
  openReviewDeadline,
  clearMyPayroll,
};
