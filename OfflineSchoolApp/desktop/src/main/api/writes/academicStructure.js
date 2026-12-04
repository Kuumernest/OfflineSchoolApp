"use strict";

const { validateTerms, periodsStillHolding } = require("../../../../../shared/periodStructure");

module.exports = [
  {
    route: "PUT /api/academic-structure/:schoolId/:year",
    handler: ({ params, body }, { docs, meta, server, session }) => {
      const schoolId = String(params.schoolId ?? "").trim();
      const year = String(params.year ?? "");
      const permissions = session?.permissions ?? [];
      if (!schoolId || !year || !permissions.includes("settings.manage") ||
          !permissions.includes("exams.view") ||
          (session?.role !== "super_admin" && String(session?.schoolId ?? "") !== schoolId) ||
          meta?.get?.("initialSyncFor") !== `${server?.serverUrl?.()}|${schoolId}` ||
          !Array.isArray(body.terms) ||
          Object.keys(body).some((key) => key !== "terms")) return null;

      const current = docs.find("academicStructure", {
        schoolId, academicYear: year, deletedAt: null,
      })[0];
      if (!current) return null;

      const valid = validateTerms(body.terms);
      if (!valid.ok) return null;
      const exams = docs.find("exam", { schoolId, academicYear: year, deletedAt: null });
      if (periodsStillHolding(body.terms, exams).length) return null;

      const next = {
        ...current,
        terms: body.terms,
        updatedBy: session?.userId ?? null,
        updatedAt: new Date().toISOString(),
      };
      return {
        collection: "academicStructure",
        doc: next,
        request: { method: "PUT", path: `/api/academic-structure/${encodeURIComponent(schoolId)}/${encodeURIComponent(year)}`, body },
        response: { status: 200, data: { success: true, structure: next } },
      };
    },
  },
];
