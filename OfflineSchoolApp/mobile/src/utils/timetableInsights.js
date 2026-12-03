// src/utils/timetableInsights.js
"use strict";

/**
 * What the web console's timetable page shows beside the grid, computed the
 * same way (web/src/services/timetable.service.ts:313-331):
 *
 *   teacherWorkload — lessons per teacher across EVERY class in the school,
 *                     busiest first.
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

/** The workload panel shows the eight busiest; over 25 is flagged (index.tsx:569-584). */
export const WORKLOAD_SHOWN   = 8;
export const WORKLOAD_HEAVY   = 25;
export default { teacherWorkload };
