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
 * and the printed sheet (buildTimetablePrintHtml): what the web prints with
 * window.print() on that page (web/src/pages/timetable/index.tsx:392) — the
 * class's week with its break rows, then the unfilled periods and the teacher
 * load. The web offers the class view only, so that is what is printed here.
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

const esc = (v) => String(v ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * The printed class timetable.
 *
 * @param {object} p
 * @param {string} p.title      e.g. "Timetable — Form 2"
 * @param {{key:string,label:string,short:string}[]} p.days
 * @param {object[]} p.periods  every period, breaks included, in order
 * @param {(day:string, periodId:string)=>({subjectName:string,teacherName:string,room?:string}|null)} p.lessonAt
 * @param {{day:string,period:object}[]} p.gaps
 * @param {{name:string,slots:number}[]} p.workload
 * @param {object} p.labels     translated strings
 */
export function buildTimetablePrintHtml({ title, days, periods, lessonAt, gaps, workload, labels }) {
  const dayLabel = Object.fromEntries(days.map((d) => [d.key, d.short]));
  const head = days.map((d) => `<th>${esc(d.label)}</th>`).join("");

  const rows = (periods ?? []).map((p) => {
    const id    = p.id ?? p._id;
    const start = p.startTime ?? p.starttime ?? "";
    const end   = p.endTime ?? p.endtime ?? "";
    const label = `<td class="period"><b>${esc(p.name)}</b><br/><span>${esc(start)}${start && end ? "–" : ""}${esc(end)}</span></td>`;
    if (p.isBreak || p.isbreak) {
      return `<tr>${label}${days.map(() => `<td class="break">${esc(labels.break)}</td>`).join("")}</tr>`;
    }
    const cells = days.map((d) => {
      const l = lessonAt(d.key, id);
      if (!l) return "<td></td>";
      return `<td class="lesson"><b>${esc(l.subjectName)}</b><br/>${esc(l.teacherName)}${l.room ? `<br/><i>${esc(l.room)}</i>` : ""}</td>`;
    }).join("");
    return `<tr>${label}${cells}</tr>`;
  }).join("");

  const gapList = gaps.length === 0
    ? `<p>${esc(labels.noGaps)}</p>`
    : `<p>${esc(labels.gapsCount)}</p><p class="chips">${gaps.slice(0, GAPS_SHOWN)
        .map((g) => `<span>${esc(dayLabel[g.day])} · ${esc(g.period.name)}</span>`).join(" ")}${
        gaps.length > GAPS_SHOWN ? ` <span>${esc(labels.gapsMore)}</span>` : ""}</p>`;

  const load = workload.length === 0
    ? `<p>${esc(labels.nothingYet)}</p>`
    : `<table class="load">${workload.slice(0, WORKLOAD_SHOWN)
        .map((w) => `<tr><td>${esc(w.name)}</td><td class="n${w.slots > WORKLOAD_HEAVY ? " heavy" : ""}">${w.slots}</td></tr>`)
        .join("")}</table>`;

  return `<!doctype html><html><head><meta charset="utf-8"/>
<style>
  @page { size: A4 landscape; margin: 12mm; }
  body { font-family: -apple-system, Roboto, Helvetica, Arial, sans-serif; color: #0F172A; font-size: 11px; }
  h1 { font-size: 18px; margin: 0 0 10px; }
  h2 { font-size: 13px; margin: 14px 0 4px; }
  table.grid { width: 100%; border-collapse: collapse; table-layout: fixed; }
  table.grid th, table.grid td { border: 1px solid #CBD5E1; padding: 5px; vertical-align: top; }
  table.grid th { background: #F1F5F9; text-align: left; text-transform: uppercase; font-size: 10px; }
  td.period { width: 16%; background: #F8FAFC; }
  td.period span { color: #64748B; font-size: 10px; }
  td.break { background: #FFFBEB; color: #B45309; text-align: center; }
  td.lesson { background: #EFF6FF; }
  .sub { color: #64748B; margin: 0 0 4px; }
  .chips span { display: inline-block; border: 1px solid #99F6E4; background: #F0FDFA; border-radius: 4px; padding: 1px 5px; margin: 1px; }
  .cols { display: flex; gap: 24px; }
  .cols > div { flex: 1; }
  table.load td { padding: 2px 8px 2px 0; }
  table.load td.n { text-align: right; font-weight: bold; }
  table.load td.heavy { color: #B45309; }
</style></head><body>
<h1>${esc(title)}</h1>
<table class="grid"><thead><tr><th>${esc(labels.period)}</th>${head}</tr></thead><tbody>${rows}</tbody></table>
<div class="cols">
  <div><h2>${esc(labels.unfilled)}</h2>${gapList}</div>
  <div><h2>${esc(labels.teacherLoad)}</h2><p class="sub">${esc(labels.blurb)}</p>${load}</div>
</div>
</body></html>`;
}

export default { teacherWorkload, findGaps, buildTimetablePrintHtml };
