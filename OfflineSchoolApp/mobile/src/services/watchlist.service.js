// mobile/src/services/watchlist.service.js
"use strict";

/**
 * Students to watch — the client half of GET /api/insights/early-warning
 * (backend/src/routes/insights.routes.js:138-168), the same call as the web's
 * web/src/services/insights.service.ts fetchWatchlist.
 *
 * The server does all the joining and scoring over attendance, published
 * results, homework and the fee ledger; this file only fetches and words it.
 * Read-only and online only: the list names children by what their family
 * owes, so it is not mirrored onto the phone.
 */

import api from "./api";
import { overdueShare } from "../utils/overdueShare";

/** The windows the web offers (web/src/pages/insights/watchlist.tsx:166). */
export const WATCH_WINDOWS = [30, 60, 90];

/** The signal codes the server sends (web insights.service.ts WatchSignalCode). */
export const WATCH_SIGNAL_CODES = [
  "absence", "late", "failed_exam", "grade_drop",
  "subjects_failed", "missing_homework", "fees_outstanding",
];

/**
 * @returns {Promise<{ generatedAt: string, windowDays: number,
 *   counts: { high: number, medium: number, low: number, students: number },
 *   students: object[] }>}
 */
export const fetchWatchlist = async ({ schoolId, days = 30 }) => {
  const { data } = await api.get("/insights/early-warning", { params: { schoolId, days } });
  const list = data?.data ?? {};
  return {
    generatedAt: list.generatedAt ?? null,
    windowDays:  Number(list.windowDays) || days,
    counts: {
      high:     Number(list.counts?.high)     || 0,
      medium:   Number(list.counts?.medium)   || 0,
      low:      Number(list.counts?.low)      || 0,
      students: Number(list.counts?.students) || 0,
    },
    students: Array.isArray(list.students) ? list.students : [],
  };
};

/**
 * Which fee sentence, from the signal's numbers — web/src/utils/feeFlag.ts.
 * Part overdue, all overdue, or (no overdue figure) just "owes": a balance is
 * never called overdue on a guess.
 */
export const feeFlag = (data = {}) => {
  const balance = Number(data.balance ?? 0);
  const share   = overdueShare(balance, data.overdue);
  if (share === "unknown") return { key: "fees_owed", balance, overdue: null };
  return {
    key: share === "all" ? "fees_outstanding_all" : "fees_outstanding",
    balance,
    overdue: Number(data.overdue),
  };
};

/**
 * Which exam a mark-based flag rests on — web/src/utils/watchSource.ts.
 * Null when the signal rests on no mark or the exam has no name.
 */
export const watchSource = (signal) => {
  const exam = signal?.exam;
  if (!exam?.name) return null;
  const from = signal.fromExam?.name ?? null;
  const date = exam.date ?? null;
  if (from) {
    return date ? { key: "dropDated", exam: exam.name, from, date } : { key: "drop", exam: exam.name, from };
  }
  return date ? { key: "dated", exam: exam.name, date } : { key: "named", exam: exam.name };
};

export default { WATCH_WINDOWS, WATCH_SIGNAL_CODES, fetchWatchlist, feeFlag, watchSource };
