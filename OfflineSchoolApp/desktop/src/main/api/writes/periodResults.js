"use strict";

const publish = ({ collection, termScoped = false }) => ({
  route: `POST /api/${collection === "termResult" ? "term-results" : "annual-results"}/publish`,
  handler: ({ body }, { docs, meta, server, session }) => {
    const schoolId = session?.role === "super_admin"
      ? (body.schoolId ? String(body.schoolId).trim() : null)
      : (session?.schoolId ? String(session.schoolId) : null);
    const academicYear = body.academicYear ? String(body.academicYear) : null;
    const term = Number(body.term);
    if (!schoolId || !academicYear || !session?.permissions?.includes("results.publish")) return null;
    if (termScoped && (!Number.isInteger(term) || term < 1)) return null;
    if (meta?.get?.("initialSyncFor") !== `${server?.serverUrl?.()}|${schoolId}`) return null;

    const filter = { schoolId, academicYear, deletedAt: null };
    if (termScoped) filter.term = term;
    if (body.classId) filter.classId = String(body.classId);
    const rows = docs.find(collection, filter);
    if (!rows.length) return null;

    const publishedAt = new Date().toISOString();
    const changes = rows.map((row) => ({
      collection,
      doc: { ...row, isPublished: true, publishedAt },
    }));
    const [first, ...also] = changes;
    return {
      collection,
      doc: first.doc,
      also,
      request: {
        method: "POST",
        path: `/api/${collection === "termResult" ? "term-results" : "annual-results"}/publish`,
        body,
      },
      response: { status: 200, data: { success: true, published: changes.length } },
    };
  },
});

module.exports = [
  publish({ collection: "termResult", termScoped: true }),
  publish({ collection: "annualResult" }),
];
