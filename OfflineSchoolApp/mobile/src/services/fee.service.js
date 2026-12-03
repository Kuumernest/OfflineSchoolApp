// mobile/src/services/fee.service.js
"use strict";

/**
 * Fees on the phone — the offline half of the ledger.
 *
 * The case this exists for: a bursar takes cash at a desk with no signal. The
 * payment must be recorded there and then, survive the app being killed, and
 * reach the server exactly once when the phone next sees a network.
 *
 * Three decisions make that work, and all three are load-bearing:
 *
 *   1. The payment id is generated HERE, before anything touches the network,
 *      and sent as `_id`. The server upserts on it, so the outbox can retry the
 *      same POST forever and the money is only taken once. A server-generated
 *      id would create a second payment on every retry.
 *
 *   2. The receipt number is NOT generated here. Two phones offline would both
 *      mint "0007". The row shows a provisional marker until the server
 *      assigns the real number and the reconciler adopts it.
 *
 *   3. Nothing stores a balance. It is summed from charges and payments on
 *      read — including the rows that have not synced yet — so the figure the
 *      bursar sees offline already accounts for the cash just taken.
 */

import { getDatabase }        from "../db/database";
import { ensureTableSchema }  from "../db/schemaManager";
import { generateUUID }       from "../utils/idHelpers";
import { MutationQueue }      from "./mutationQueue.service";
import api                    from "./api";
import { appError }           from "../utils/appError";

const CHARGES  = "fee_charges";
const PAYMENTS = "fee_payments";

// ─────────────────────────────────────────────────────────────────────────────
// SCHEMA
// ─────────────────────────────────────────────────────────────────────────────

const ensureSchema = async (db) => {
  await ensureTableSchema(CHARGES, async (database) => {
    await database.execAsync(`CREATE TABLE IF NOT EXISTS ${CHARGES} (
      id             TEXT PRIMARY KEY,
      school_id      TEXT,
      student_id     TEXT NOT NULL,
      academic_year  TEXT,
      term           TEXT,
      code           TEXT,
      label          TEXT,
      amount         INTEGER NOT NULL DEFAULT 0,
      waived_amount  INTEGER NOT NULL DEFAULT 0,
      voided_at      TEXT,
      created_at     TEXT,
      _synced        INTEGER NOT NULL DEFAULT 1
    )`);
    await database.execAsync(
      `CREATE INDEX IF NOT EXISTS idx_fee_charges_student
       ON ${CHARGES}(student_id, academic_year)`
    ).catch(() => {});
  }, db);

  await ensureTableSchema(PAYMENTS, async (database) => {
    await database.execAsync(`CREATE TABLE IF NOT EXISTS ${PAYMENTS} (
      id             TEXT PRIMARY KEY,
      school_id      TEXT,
      student_id     TEXT NOT NULL,
      academic_year  TEXT,
      term           TEXT,
      amount         INTEGER NOT NULL,
      method         TEXT NOT NULL DEFAULT 'cash',
      reference      TEXT,
      note           TEXT,
      receipt_no     TEXT,
      received_at    TEXT,
      reverses_id    TEXT,
      reversed_by_id TEXT,
      _synced        INTEGER NOT NULL DEFAULT 0,
      _synced_at     TEXT
    )`);
    await database.execAsync(
      `CREATE INDEX IF NOT EXISTS idx_fee_payments_student
       ON ${PAYMENTS}(student_id, academic_year)`
    ).catch(() => {});
    await database.execAsync(
      `CREATE INDEX IF NOT EXISTS idx_fee_payments_unsynced
       ON ${PAYMENTS}(_synced)`
    ).catch(() => {});
  }, db);
};

const nowIso = () => new Date().toISOString();

// ─────────────────────────────────────────────────────────────────────────────
// RECORDING A PAYMENT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Take a payment. Writes locally first, then queues the send.
 *
 * The local write and the enqueue happen before any network call is attempted,
 * which is the whole point: killing the app between the two leaves a row the
 * backfill sweep will pick up, and killing it after leaves a durable outbox
 * entry. Nothing is lost by being offline.
 *
 * @returns {Promise<{ id: string, receiptNo: null, source: "local" }>}
 */
export const recordPayment = async ({
  schoolId,
  studentId,
  academicYear,
  term = null,
  amount,
  method = "cash",
  reference = null,
  note = null,
}) => {
  if (!studentId)    throw new Error("studentId is required");
  if (!academicYear) throw new Error("academicYear is required");

  // Whole XAF only. The franc has no minor unit, and a decimal here would be
  // rejected by the server after the bursar had already handed back change.
  const value = Number(amount);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    throw appError("svcErr.amountWholeXaf", "Amount must be a whole number of XAF greater than zero");
  }

  const db = await getDatabase();
  await ensureSchema(db);

  const id         = generateUUID();
  const receivedAt = nowIso();

  await db.runAsync(
    `INSERT INTO ${PAYMENTS}
       (id, school_id, student_id, academic_year, term, amount, method,
        reference, note, receipt_no, received_at, _synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0)`,
    [id, schoolId, studentId, academicYear, term, value, method,
     reference, note, receivedAt]
  );

  await MutationQueue.enqueue({
    // One key per payment. Deliberately NOT keyed by student: enqueue()
    // coalesces unsent mutations that share a key, and coalescing two payments
    // would silently discard one of them.
    //
    // The `feePayment:` prefix matches the backfill spec's `${key}:${id}`, so
    // the sweep recognises a payment already queued instead of enqueuing it
    // a second time.
    entityKey: `feePayment:${id}`,
    method:    "POST",
    endpoint:  "/fees/payments",
    payload: {
      _id: id,                       // the idempotency key
      schoolId, studentId, academicYear, term,
      amount: value, method, reference, note,
      receivedAt,                    // when the money changed hands
      source: "mobile",
      __reconcile: { kind: "feePayment", localId: id },
    },
  });

  return { id, receiptNo: null, source: "local" };
};

// ─────────────────────────────────────────────────────────────────────────────
// READING
// ─────────────────────────────────────────────────────────────────────────────

const mapPayment = (row) => ({
  _id:          row.id,
  studentId:    row.student_id,
  academicYear: row.academic_year,
  term:         row.term,
  amount:       row.amount,
  method:       row.method,
  reference:    row.reference,
  note:         row.note,
  receiptNo:    row.receipt_no,
  receivedAt:   row.received_at,
  reversesId:   row.reverses_id,
  reversedById: row.reversed_by_id,
  /** False until the server has it — the UI shows this as "pending". */
  isSynced:     row._synced === 1,
});

const mapCharge = (row) => ({
  _id:          row.id,
  studentId:    row.student_id,
  academicYear: row.academic_year,
  term:         row.term,
  code:         row.code,
  label:        row.label,
  amount:       row.amount,
  waivedAmount: row.waived_amount,
  voidedAt:     row.voided_at,
});

/**
 * A student's account, computed from whatever this device knows.
 *
 * Unsynced payments are included in the sum. A bursar who has just taken cash
 * must see the reduced balance immediately — showing the pre-payment figure
 * until the next sync is how the same fee gets collected twice.
 */
export const getStudentAccount = async (studentId, academicYear = null) => {
  const db = await getDatabase();
  await ensureSchema(db);

  const yearClause = academicYear ? " AND academic_year = ?" : "";
  const yearArgs   = academicYear ? [academicYear] : [];

  const [charges, payments] = await Promise.all([
    db.getAllAsync(
      `SELECT * FROM ${CHARGES} WHERE student_id = ?${yearClause} ORDER BY created_at ASC`,
      [studentId, ...yearArgs]
    ),
    db.getAllAsync(
      `SELECT * FROM ${PAYMENTS} WHERE student_id = ?${yearClause} ORDER BY received_at ASC`,
      [studentId, ...yearArgs]
    ),
  ]);

  const live    = (charges ?? []).filter((c) => !c.voided_at);
  const charged = live.reduce((s, c) => s + (c.amount ?? 0), 0);
  const waived  = live.reduce((s, c) => s + (c.waived_amount ?? 0), 0);
  // Reversals are stored negative, so a plain sum already nets them off.
  const paid    = (payments ?? []).reduce((s, p) => s + (p.amount ?? 0), 0);

  return {
    charges:  (charges  ?? []).map(mapCharge),
    payments: (payments ?? []).map(mapPayment),
    totals:   { charged, waived, paid, balance: charged - waived - paid },
    /** How many rows are still waiting to reach the server. */
    pending:  (payments ?? []).filter((p) => p._synced !== 1).length,
  };
};

/** One payment as this device holds it, or null. For printing its receipt. */
export const getPayment = async (paymentId) => {
  if (!paymentId) return null;
  const db = await getDatabase();
  await ensureSchema(db);
  const row = await db.getFirstAsync(
    `SELECT * FROM ${PAYMENTS} WHERE id = ?`, [String(paymentId)]
  );
  return row ? { ...mapPayment(row), schoolId: row.school_id } : null;
};

/** Payments this device has taken that the server has not acknowledged. */
export const listPendingPayments = async () => {
  const db = await getDatabase();
  await ensureSchema(db);
  const rows = await db.getAllAsync(
    `SELECT * FROM ${PAYMENTS} WHERE _synced = 0 ORDER BY received_at ASC`
  );
  return (rows ?? []).map(mapPayment);
};

// ─────────────────────────────────────────────────────────────────────────────
// PULL
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Refresh one student's ledger from the server.
 *
 * Server rows overwrite local ones, EXCEPT payments this device has not sent
 * yet — those are the authority until they sync, and clobbering them would
 * erase cash that has already been handed over.
 */
/**
 * Every outstanding balance in the school, in one request.
 *
 * The list screen shows one number per pupil — the balance — and read it out
 * of the local mirror, which nothing was filling. Every row said zero.
 *
 * Pulling each account individually would fix it and cost one request per
 * pupil on a roster of sixty. This endpoint answers the whole question at
 * once, and the shape suits it: /fees/outstanding returns only the pupils who
 * actually owe, so a pupil absent from the reply has a balance of zero, which
 * is exactly what the list should show for them.
 *
 * Deliberately NOT written into the mirror. It carries totals, not the charge
 * and payment rows the mirror is made of, and half-filling those tables would
 * make the detail screen — which renders them — lie in a new way. The list is
 * a summary and reads the summary; the detail screen is the record and reads
 * the record. Offline, the caller falls back to the mirror.
 *
 * @returns {Promise<Record<string, {charged, waived, paid, balance}>>}
 */
export const pullOutstanding = async ({ schoolId, academicYear }) => {
  const { data } = await api.get("/fees/outstanding", {
    params: { schoolId, academicYear },
  });
  const rows = data?.data ?? data ?? [];
  const byStudent = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    byStudent[String(r.studentId)] = {
      charged: r.charged ?? 0,
      waived:  r.waived  ?? 0,
      paid:    r.paid    ?? 0,
      balance: r.balance ?? 0,
    };
  }
  return byStudent;
};

/**
 * The whole arrears report, as web's fetchOutstanding reads it
 * (web/src/services/fee.service.ts:291): GET /fees/outstanding
 * (backend/src/routes/fees.routes.js:1070) for one year and optionally one
 * class. Rows are per CHILD, biggest balance first; the totals count overdue
 * pupils and, separately, the families behind them (siblings sharing a
 * guardian are one family) — nothing is summed here.
 *
 * @returns {Promise<{ count, totalOutstanding, overdueTotal, overdueCount,
 *                     overdueFamilies, rows: object[] }>}
 */
export const pullOutstandingReport = async ({ schoolId, academicYear, classId }) => {
  const params = { schoolId };
  if (academicYear) params.academicYear = academicYear;
  if (classId)      params.classId      = classId;
  const { data } = await api.get("/fees/outstanding", { params });
  return {
    count:            Number(data?.count) || 0,
    totalOutstanding: Number(data?.totalOutstanding) || 0,
    overdueTotal:     Number(data?.overdueTotal) || 0,
    overdueCount:     Number(data?.overdueCount) || 0,
    overdueFamilies:  Number(data?.overdueFamilies) || 0,
    rows:             Array.isArray(data?.data) ? data.data : [],
  };
};

export const pullStudentAccount = async ({ schoolId, studentId, academicYear }) => {
  const { data } = await api.get(`/fees/students/${studentId}`, {
    params: { schoolId, academicYear },
  });
  const account = data?.data ?? data;
  if (!account) return { charges: 0, payments: 0 };

  const db = await getDatabase();
  await ensureSchema(db);

  for (const c of account.charges ?? []) {
    await db.runAsync(
      `INSERT OR REPLACE INTO ${CHARGES}
         (id, school_id, student_id, academic_year, term, code, label,
          amount, waived_amount, voided_at, created_at, _synced)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [c._id, schoolId, c.studentId, c.academicYear, c.term ?? null,
       c.code ?? null, c.label ?? null, c.amount ?? 0, c.waivedAmount ?? 0,
       c.voidedAt ?? null, c.createdAt ?? nowIso()]
    ).catch(() => {});
  }

  for (const p of account.payments ?? []) {
    // Never overwrite a row still queued on this device.
    const local = await db.getFirstAsync(
      `SELECT _synced FROM ${PAYMENTS} WHERE id = ?`, [p._id]
    );
    if (local && local._synced === 0) continue;

    await db.runAsync(
      `INSERT OR REPLACE INTO ${PAYMENTS}
         (id, school_id, student_id, academic_year, term, amount, method,
          reference, note, receipt_no, received_at, reverses_id,
          reversed_by_id, _synced, _synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [p._id, schoolId, p.studentId, p.academicYear, p.term ?? null,
       p.amount, p.method ?? "cash", p.reference ?? null, p.note ?? null,
       p.receiptNo ?? null, p.receivedAt ?? nowIso(), p.reversesId ?? null,
       p.reversedById ?? null, nowIso()]
    ).catch(() => {});
  }

  return {
    charges:  (account.charges  ?? []).length,
    payments: (account.payments ?? []).length,
    /*
     * What only the server can say, handed back rather than mirrored: the
     * active individual fee agreement and where the family stands against it
     * (fees.routes.js:329-359). The standing is cumulative arithmetic in
     * shared/arrears.js; doing it again here could disagree with the gate and
     * the arrears list. `serverTotals` are the server's own figures, which the
     * plan form must add up to (agreements.service.js basisFor) — unlike the
     * mirror's totals, they do not include payments still queued here.
     */
    plan:         account.plan ?? null,
    planStatus:   account.planStatus ?? null,
    planApplies:  account.planApplies ?? true,
    serverTotals: account.totals ?? null,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// INDIVIDUAL FEE AGREEMENTS (instalment plans) — online only
// ─────────────────────────────────────────────────────────────────────────────
//
// The same three calls as web (web/src/services/fee.service.ts:162-199), all
// gated by fees.plan on the server (fees.routes.js:92). Online only: the
// server decides whether the instalments add up (agreements.service.js
// basisFor) against its own ledger, and a refused write queued here would stop
// the outbox behind it.

/**
 * Propose an agreement. POST /fees/plans (fees.routes.js:641). Created pending
 * approval. `_id` is chosen by the caller so a retry after a lost reply is a
 * replay (fees.routes.js:657), not a second agreement.
 */
export const createPlan = async ({
  planId, schoolId, studentId, academicYear, term = null, reason, instalments,
  effectiveFrom = null, expiresAt = null, notes = null,
}) => {
  const { data } = await api.post("/fees/plans", {
    _id: planId, schoolId, studentId, academicYear, term,
    reason, instalments, effectiveFrom, expiresAt, notes,
  });
  return data?.data ?? null;
};

/** Propose a change. PATCH /fees/plans/:id (fees.routes.js:672). */
export const updatePlan = async (planId, {
  schoolId, reason, instalments, effectiveFrom = null, expiresAt = null, notes = null,
}) => {
  const { data } = await api.patch(`/fees/plans/${planId}`, {
    schoolId, reason, instalments, effectiveFrom, expiresAt, notes,
  });
  return data?.data ?? null;
};

/** Cancel, with the reason the server requires (fees.routes.js:696-703). */
export const cancelPlan = async (planId, { schoolId, reason }) => {
  const { data } = await api.post(`/fees/plans/${planId}/cancel`, { schoolId, reason });
  return data?.data ?? null;
};

// ─────────────────────────────────────────────────────────────────────────────
// REVERSING A PAYMENT — online only
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Reverse one payment: the server appends a row with the opposite sign and
 * marks the original. Nothing is edited or deleted.
 *
 * Online only, deliberately. The server refuses a second reversal of the same
 * payment (409 ALREADY_REVERSED), and a reversal queued on a phone could meet
 * one made at the office desk in the meantime — the bursar should find that
 * out now, not when the outbox stalls. The caller checks the connection first.
 *
 * `_id` is chosen here so a retry after a lost reply is answered as a replay
 * (200) rather than a second reversal or a 409.
 *
 * On success both rows are written into the local mirror straight away, so
 * the screen shows the reversal even if the refresh that follows fails.
 *
 * @returns {Promise<{ reversal: object, totals: object|null }>}
 */
export const reversePayment = async ({ schoolId, paymentId, reason, reversalId = generateUUID() }) => {
  const why = String(reason ?? "").trim();
  if (!paymentId) throw new Error("paymentId is required");
  if (!why) throw appError("serverRefusal.REASON_REQUIRED", "A reason is required to reverse a payment");

  const { data } = await api.post(`/fees/payments/${paymentId}/reverse`, {
    _id: reversalId,
    schoolId,
    reason: why,
  });
  const reversal = data?.data ?? null;

  if (reversal?._id) {
    const db = await getDatabase();
    await ensureSchema(db);
    await db.runAsync(
      `INSERT OR REPLACE INTO ${PAYMENTS}
         (id, school_id, student_id, academic_year, term, amount, method,
          reference, note, receipt_no, received_at, reverses_id,
          reversed_by_id, _synced, _synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [reversal._id, schoolId, reversal.studentId, reversal.academicYear,
       reversal.term ?? null, reversal.amount, reversal.method ?? "cash",
       reversal.reference ?? null, reversal.note ?? null,
       reversal.receiptNo ?? null, reversal.receivedAt ?? nowIso(),
       reversal.reversesId ?? String(paymentId), null, nowIso()]
    ).catch(() => {});
    await db.runAsync(
      `UPDATE ${PAYMENTS} SET reversed_by_id = ? WHERE id = ?`,
      [String(reversal._id), String(paymentId)]
    ).catch(() => {});
  }

  return { reversal, totals: data?.totals ?? null };
};

// ─────────────────────────────────────────────────────────────────────────────
// REMINDERS — online only, never cached
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Who a reminder would go to, per child. GET /fees/reminders.
 *
 * Each row is one pupil: siblings sharing a guardian appear once each, because
 * what is owed and how late it is belong to the child.
 *
 * @param {{ schoolId: string, academicYear?: string, classId?: string,
 *           mode?: "overdue"|"dueSoon"|"all" }} opts
 * @returns {Promise<{ rows: object[], cooldownDays: number }>}
 */
export const fetchReminderCandidates = async ({ schoolId, academicYear, classId, mode = "overdue" }) => {
  const params = { schoolId, mode };
  if (academicYear) params.academicYear = academicYear;
  if (classId)      params.classId      = classId;
  const { data } = await api.get("/fees/reminders", { params });
  return {
    rows:         Array.isArray(data?.data) ? data.data : [],
    cooldownDays: Number(data?.cooldownDays) || 0,
  };
};

/**
 * Queue the reminders. POST /fees/reminders. The server recomputes the list
 * itself; `force` also sends to families reminded inside the cooldown.
 *
 * @returns {Promise<{ queued: number, skippedRecent: number, skippedUnreachable: number, failed: number, unreachable: object[] }>}
 */
export const sendReminders = async ({ schoolId, academicYear, classId, mode = "overdue", force = false }) => {
  const body = { schoolId, mode, force: force === true };
  if (academicYear) body.academicYear = academicYear;
  if (classId)      body.classId      = classId;
  const { data } = await api.post("/fees/reminders", body);
  return {
    queued:             Number(data?.queued) || 0,
    skippedRecent:      Number(data?.skippedRecent) || 0,
    skippedUnreachable: Number(data?.skippedUnreachable) || 0,
    failed:             Number(data?.failed) || 0,
    /** Who could not be reached, by name — "nothing was sent" needs a WHO. */
    unreachable:        Array.isArray(data?.unreachable) ? data.unreachable : [],
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// LATE FEES — online only, never cached
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Who has earned a late fee, and how much. GET /fees/penalties
 * (backend/src/routes/fees.routes.js:818, gated by fees.penalize).
 *
 * The amounts are the server's (feeReminders.service.js penaltyPreview), worked
 * out per child from what that child owes; nothing is calculated here. Same
 * call as web's fetchPenaltyCandidates (web/src/services/fee.service.ts:271):
 * by academic year only — late fees are not narrowed by class.
 *
 * @returns {Promise<{ rows: object[], total: number }>}
 */
export const fetchPenaltyCandidates = async ({ schoolId, academicYear }) => {
  const params = { schoolId };
  if (academicYear) params.academicYear = academicYear;
  const { data } = await api.get("/fees/penalties", { params });
  return {
    rows:  Array.isArray(data?.data) ? data.data : [],
    total: Number(data?.total) || 0,
  };
};

/**
 * Raise the late fees. POST /fees/penalties (fees.routes.js:837). The server
 * recomputes the preview itself rather than trusting a list from the client,
 * and a second run collides with the unique index, so a double tap raises
 * nothing twice (feeReminders.service.js applyPenalties).
 *
 * @returns {Promise<{ raised: number, total: number, skipped: number }>}
 */
export const applyPenalties = async ({ schoolId, academicYear }) => {
  const body = { schoolId };
  if (academicYear) body.academicYear = academicYear;
  const { data } = await api.post("/fees/penalties", body);
  return {
    raised:  Number(data?.raised)  || 0,
    total:   Number(data?.total)   || 0,
    skipped: Number(data?.skipped) || 0,
  };
};

export default {
  recordPayment,
  getStudentAccount,
  getPayment,
  listPendingPayments,
  pullStudentAccount,
  pullOutstanding,
  pullOutstandingReport,
  reversePayment,
  fetchReminderCandidates,
  sendReminders,
  fetchPenaltyCandidates,
  applyPenalties,
  createPlan,
  updatePlan,
  cancelPlan,
};
