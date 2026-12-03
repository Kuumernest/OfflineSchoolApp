// src/utils/timetableInsights.js
"use strict";

/**
 * What the web console's timetable page shows beside the grid, computed the
 * same way (web/src/services/timetable.service.ts:313-350):
 *
 *   teacherWorkload — lessons per teacher across EVERY class in the school,
 *                     busiest first.
 *   findGaps        — cells with no lesson, break periods skipped ("a free
 *                     break is not a hole in the timetable").
 *
 * Pure functions: no database, no network.
 */

/** Lessons per teacher, busiest first (timetable.service.ts:313-331). */
export function teacherWorkload(slots, nameOf) {
  const counts = new Map();
  for (const s of slots ?? []) {
    const teacherId = s?.teacherId ?? s?.teacher_id;
    if (!teacherId) continue;
    const id = String(teacherId);
    const existing = counts.get(id);
    if (existing) {
      existing.slots += 1;
    } else {
      counts.set(id, { teacherId: id, name: nameOf(id, s), slots: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.slots - a.slots);
}

/**
 * Cells with no lesson (timetable.service.ts:338-350). `hasLesson(day,
 * periodId)` answers for one cell; break periods are skipped.
 */
export function findGaps(hasLesson, days, periods) {
  const gaps = [];
  for (const day of days) {
    for (const period of periods ?? []) {
      if (period.isBreak || period.isbreak) continue;
      if (!hasLesson(day, period.id ?? period._id)) gaps.push({ day, period });
    }
  }
  return gaps;
}

/** The workload panel shows the eight busiest; over 25 is flagged (index.tsx:569-584). */
export const WORKLOAD_SHOWN   = 8;
export const WORKLOAD_HEAVY   = 25;
/** The gaps panel lists 24 cells, then "+N more" (index.tsx:536-552). */
export const GAPS_SHOWN       = 24;

export default { teacherWorkload, findGaps };
