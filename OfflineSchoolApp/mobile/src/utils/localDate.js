// src/utils/localDate.js
"use strict";

/**
 * The register's calendar day, as "YYYY-MM-DD" in the phone's own time zone.
 *
 * Every attendance endpoint keys on that string and the server keeps whatever
 * day it is sent (shared/attendance.js dateStr), so the phone decides which day
 * a register belongs to. `toISOString().slice(0, 10)` answered in UTC: east of
 * Greenwich a register taken just after midnight was filed under yesterday,
 * west of it one taken in the evening under tomorrow. The web console formats
 * from the local calendar fields (web attendance.service toDateKey); this is
 * the same rule, so a register marked on either lands on the same day.
 */

const pad = (n) => String(n).padStart(2, "0");

export const isDateKey = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ""));

export const toDateKey = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const todayKey = () => toDateKey();

/**
 * A key as a local Date at midnight. `new Date("2026-12-02")` is UTC midnight,
 * which reads as the 1st anywhere west of Greenwich — the weekday printed over
 * a register would be the day before the one it holds.
 */
export const parseDateKey = (key) => {
  const [y, m, d] = String(key).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

/** A key moved by whole days, on the local calendar (DST-safe). */
export const shiftDateKey = (key, days) => {
  const date = parseDateKey(key);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
};

export const isFutureDate = (key) => key > todayKey();

/** A requested day, or today when it is not a day or has not happened yet. */
export const clampToToday = (key) =>
  isDateKey(key) && !isFutureDate(key) ? String(key) : todayKey();
