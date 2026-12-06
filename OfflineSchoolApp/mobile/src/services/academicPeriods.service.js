// mobile/src/services/academicPeriods.service.js
//
// The year's terms as the school defined them (docs/39 Phase 6) — what the
// exam screens offer in their term picker, in place of a fixed 1st/2nd/3rd.
//
// GET /api/academic-structure/:schoolId/:year. An administrator reads it with
// settings.view, a teacher with exams.view (docs/39 D4); either way the answer
// carries the terms. The last answer per school and year is kept, so the
// picker still shows the school's own terms with no connection.
//
// null when neither the server nor the cache can say — the caller then offers
// the fixed three terms, exactly as before. Never throws.

import AsyncStorage from "@react-native-async-storage/async-storage";
import api          from "./api";

const cacheKey = (schoolId, academicYear) => `academicTerms:${schoolId}:${academicYear}`;

/**
 * The structure's terms as [{ number, name, sequences: [{ number, name }] }],
 * in number order; null if the structure has none. Exam.term is a number 1–3
 * and Exam.sequenceNumber 1–6, so anything else is dropped.
 */
const named = (x) => (typeof x?.name === "string" ? x.name.trim() : "");

export const termsOfStructure = (structure) => {
  const terms = Array.isArray(structure?.terms) ? structure.terms : [];
  const out = terms
    .map((term) => ({
      number: Number(term?.number),
      name:   named(term),
      sequences: (Array.isArray(term?.sequences) ? term.sequences : [])
        .map((sq) => ({ number: Number(sq?.number), name: named(sq) }))
        .filter((sq) => Number.isInteger(sq.number) && sq.number >= 1 && sq.number <= 6)
        .sort((a, b) => a.number - b.number),
    }))
    .filter((term) => Number.isInteger(term.number) && term.number >= 1 && term.number <= 3)
    .sort((a, b) => a.number - b.number);
  return out.length ? out : null;
};

/**
 * The fixed sequences of a term when the school's structure names none:
 * two per term (1–2, 3–4, 5–6), the same set web falls back to
 * (web SEQUENCE_MAP).
 */
export const fallbackSequencesOf = (term) => {
  const n = Number(term);
  return Number.isInteger(n) && n >= 1 && n <= 3
    ? [2 * n - 1, 2 * n].map((number) => ({ number, name: "" }))
    : [];
};

export const fetchAcademicTerms = async (schoolId, academicYear) => {
  if (!schoolId || !academicYear) return null;
  const key = cacheKey(schoolId, academicYear);

  try {
    const res   = await api.get(`/academic-structure/${schoolId}/${encodeURIComponent(academicYear)}`);
    const terms = termsOfStructure(res.data?.structure);
    if (terms) await AsyncStorage.setItem(key, JSON.stringify(terms)).catch(() => {});
    return terms;
  } catch {
    // Offline, or refused: the last answer for this year, if there was one.
  }

  try {
    const cached = await AsyncStorage.getItem(key);
    return cached ? termsOfStructure({ terms: JSON.parse(cached) }) : null;
  } catch {
    return null;
  }
};
