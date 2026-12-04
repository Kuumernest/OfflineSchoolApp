// mobile/src/services/periodResults.service.js
"use strict";

/**
 * Term and annual results, for the admin screens
 * app/admin/exams/term-results.js and annual-results.js — the phone's
 * counterpart of the web's /exams/term-results and /exams/annual-results.
 *
 * Online-only, by the owner's rule for computing, publishing and report cards
 * (src/hooks/useNeedsInternet.js): every call here goes to the server and
 * nothing is queued. The routes are backend/src/routes/termResults.routes.js
 * and annualResults.routes.js; who may do what is the server's call
 * (results.view / results.edit / results.publish).
 *
 * `layer` is "term" or "annual". A term call carries `term`; an annual one
 * never does.
 */

import * as Print   from "expo-print";
import * as Sharing from "expo-sharing";
import api from "./api";

const BASE = { term: "/term-results", annual: "/annual-results" };

/** A compute or publish runs over a whole school when no class is named. */
const LONG_TIMEOUT_MS = 120_000;
/** One rendered card per request. */
const RENDER_TIMEOUT_MS = 60_000;

const periodFields = (layer, { academicYear, term, classId }) => ({
  academicYear,
  ...(layer === "term" ? { term: Number(term) } : {}),
  ...(classId ? { classId } : {}),
});

/**
 * GET /api/term-results | /api/annual-results
 * → { results, staleCount, total, page, totalPages }
 */
export const listPeriodResults = async (layer, { schoolId, academicYear, term, classId, page = 1, limit = 100 }) => {
  const res = await api.get(BASE[layer], {
    params: { schoolId, ...periodFields(layer, { academicYear, term, classId }), page, limit },
  });
  const body = res?.data ?? {};
  return {
    results:    Array.isArray(body.results) ? body.results : [],
    staleCount: Number(body.staleCount) || 0,
    total:      Number(body.total) || 0,
    page:       Number(body.page) || page,
    totalPages: Number(body.totalPages) || 1,
  };
};

/** POST …/compute → { computed, skipped, reason?, refusedClasses? } */
export const computePeriodResults = async (layer, { schoolId, academicYear, term, classId }) => {
  const res = await api.post(
    `${BASE[layer]}/compute`,
    { schoolId, ...periodFields(layer, { academicYear, term, classId }) },
    { timeout: LONG_TIMEOUT_MS }
  );
  return res?.data ?? {};
};

/** POST …/publish → { published } (administrators: results.publish) */
export const publishPeriodResults = async (layer, { schoolId, academicYear, term, classId }) => {
  const res = await api.post(
    `${BASE[layer]}/publish`,
    { schoolId, ...periodFields(layer, { academicYear, term, classId }) },
    { timeout: LONG_TIMEOUT_MS }
  );
  return res?.data ?? {};
};

/**
 * POST …/unpublish — one class, with a reason (backend
 * services/unpublish.service.js). → { unpublished, issuedCardsUnchanged }
 */
export const unpublishPeriodResults = async (layer, { schoolId, academicYear, term, classId, reason }) => {
  const res = await api.post(`${BASE[layer]}/unpublish`, {
    schoolId, ...periodFields(layer, { academicYear, term, classId }), reason,
  });
  return res?.data ?? {};
};

/**
 * GET …/:studentId/report-card — the card as printable HTML. Requested with
 * issue=1, as the web's print does: it is fetched only to print or share,
 * and that is what mints (or reuses) the card's verification code.
 * null when the server has nothing for this pupil.
 */
export const fetchPeriodCardHtml = async (layer, { schoolId, academicYear, term, classId, studentId }) => {
  const res = await api.get(`${BASE[layer]}/${encodeURIComponent(studentId)}/report-card`, {
    params: { schoolId, ...periodFields(layer, { academicYear, term, classId }), issue: 1 },
    timeout: RENDER_TIMEOUT_MS,
  });
  const body = res?.data;
  const html = typeof body === "string" ? body : body?.data?.html || body?.html || "";
  return html || null;
};

// ─────────────────────────────────────────────────────────
// PRINTING
// ─────────────────────────────────────────────────────────

const headOf = (html) => (String(html).match(/<head[^>]*>([\s\S]*?)<\/head>/i) || [])[1] || "";
const bodyOf = (html) => {
  const m = String(html).match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  return m ? m[1] : String(html);
};
const langOf = (html) => (String(html).match(/<html[^>]*\blang="([^"]*)"/i) || [])[1] || "en";

/**
 * Several cards as one printable document, one card to a sheet.
 *
 * Every card of a class is rendered by the same template with the same CSS,
 * so the first card's <head> serves them all, and each card's body goes on
 * a page of its own. One PDF for the class, rather than one per pupil that
 * the phone can only share one at a time.
 */
export const combineCardsHtml = (htmls) => {
  const cards = (htmls ?? []).filter(Boolean);
  if (cards.length === 0) return "";
  if (cards.length === 1) return cards[0];
  const sheets = cards
    .map((h) => `<div class="period-card-sheet">${bodyOf(h)}</div>`)
    .join("\n");
  return `<!DOCTYPE html>
<html lang="${langOf(cards[0])}">
<head>
${headOf(cards[0])}
<style>
  .period-card-sheet { break-after: page; page-break-after: always; }
  .period-card-sheet:last-child { break-after: auto; page-break-after: auto; }
</style>
</head>
<body>
${sheets}
</body>
</html>`;
};

/** The system print dialog, as the exam report cards print. */
export const printHtml = async (html) => {
  await Print.printAsync({ html });
};

/**
 * Render to a PDF file and hand it to the share sheet. Returns the file's
 * uri, and whether a share sheet was available to show it.
 */
export const shareHtmlAsPdf = async (html, dialogTitle) => {
  const { uri } = await Print.printToFileAsync({ html });
  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(uri, { mimeType: "application/pdf", dialogTitle, UTI: "com.adobe.pdf" });
  }
  return { uri, shared: canShare };
};

export const PeriodResultsService = {
  listPeriodResults,
  computePeriodResults,
  publishPeriodResults,
  unpublishPeriodResults,
  fetchPeriodCardHtml,
  combineCardsHtml,
  printHtml,
  shareHtmlAsPdf,
};

export default PeriodResultsService;
