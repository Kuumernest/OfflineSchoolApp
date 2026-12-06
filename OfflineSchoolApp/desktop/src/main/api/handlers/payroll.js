// desktop/src/main/api/handlers/payroll.js
"use strict";

/**
 * Payroll runs, their payslips, who can be put on one, and what each is owed.
 *
 * ── Most of these cannot always be answered offline ───────────────────────
 *
 * The list of runs can. The other three all read the user collection — the
 * detail view joins each payslip to the member of staff it belongs to (name,
 * email and role), the salary structures do the same join, and the staff list
 * IS the user collection — and that is the collection a bursar cannot mirror.
 *
 * A bursar can mirror payroll runs and payslips (payroll.view) but NOT users
 * (users.manage), while the server's endpoint reads staff names gated only by
 * payroll.view. So on a bursar's machine the join has nothing to join to.
 *
 * Rather than return payslips with every name blank — a payroll is unreadable
 * without names, and a blank column looks like missing data rather than a
 * missing permission — the detail handler declines when any payslip's staff is
 * absent from the mirror, and the request goes to the server. On a school
 * admin's machine, where users ARE mirrored, it is answered locally.
 *
 * This is a gap in the FEED's granularity rather than in this file: a bursar
 * needs staff names to read a payroll and does not need the account directory,
 * and the feed has no way to say that yet. Recorded in
 * backend/src/config/syncFeed.js under KNOWN_GAPS.
 *
 * ── And a SECOND gap of the same shape, found writing this file ────────────
 *
 * GET /finance/salary-structures is gated on payroll.view, and the feed gates
 * the salaryStructure collection on payroll.setSalary — deliberately, because
 * what every colleague earns is a narrower thing than a payroll total. So a
 * bursar may READ the structures from the server and may not MIRROR them.
 *
 * An empty local answer is the dangerous one here: "this school has set no
 * salaries" and "this machine is not allowed a copy of them" look identical on
 * screen, and the first is a sentence somebody would act on. So that handler
 * declines outright unless the session holds payroll.setSalary, rather than
 * reporting an empty trail. Same reasoning for /finance/staff and the user
 * collection.
 *
 * Not recorded in KNOWN_GAPS yet — see the report accompanying this batch;
 * syncFeed.js is not this file's to edit.
 */

const ok = (payload) => ({ status: 200, data: { success: true, ...payload } });

/**
 * A run's staff-review state — payroll.service.js reviewState, same rule.
 *
 * Staff queries (PayrollQuery) are not mirrored. An open query can only exist
 * on a run that was sent for review and has not been paid, so for every other
 * run "no queries" is a fact this machine can state. For a run that HAS been
 * sent for review, the handlers below decline and the server answers.
 */
const reviewState = (run, now = new Date()) => {
  if (!run?.reviewSentAt) return "none";
  if (run.reviewClosedAt) return "closed";
  return run.reviewDeadline && now < new Date(run.reviewDeadline) ? "open" : "closed";
};

/** Could this run be carrying staff queries this machine cannot see? */
const mayHaveQueries = (run) => Boolean(run?.reviewSentAt);

/**
 * MongoDB's ascending string order — byte comparison, not localeCompare.
 *
 * Sorting names with localeCompare puts "M. Etoa" after "Mme Fomba" and Mongo
 * puts it before, which is a different page of a staff list.
 */
const byBytes = (field) => (a, b) => {
  const av = String(a[field] ?? "");
  const bv = String(b[field] ?? "");
  if (av === bv) return 0;
  return av < bv ? -1 : 1;
};

/**
 * The member of staff a payslip or a salary structure belongs to.
 *
 * Three outcomes, and telling them apart is the whole point:
 *
 *   an object      the server would join this row to that person
 *   null           the server would join it to nothing — the id names somebody
 *                  in another school, so its User.find({ schoolId, _id }) misses
 *                  and the route's `?? null` fires. This machine HOLDS the
 *                  document and can see whose it is, which is a different fact
 *                  from not having it, so it answers rather than declining.
 *   NOT_MIRRORED   this machine has no such user. Indistinguishable here from
 *                  "no such user anywhere", and the caller must decline: a
 *                  payroll with every name blank reads as missing data rather
 *                  than as a missing permission.
 */
const NOT_MIRRORED = Symbol("staff not mirrored");
const { dayCodeFor } = require("../../../../../shared/timetable");

const staffFor = (docs, schoolId, userId) => {
  const staff = docs.get("user", String(userId));
  if (!staff) return NOT_MIRRORED;
  if (String(staff.schoolId ?? "") !== String(schoolId)) return null;

  // .select("name email role") — projected, so nothing the server does not send
  // is attached. A field the document does not carry stays absent rather than
  // becoming null, because that is what .lean() on a projection produces.
  return { _id: staff._id, name: staff.name, email: staff.email, role: staff.role };
};

module.exports = [
  {
    route: "GET /api/finance/payroll/hours-preview",
    handler: ({ query }, { docs, meta, server, session }) => {
      const schoolId = session?.role === "super_admin"
        ? (query.schoolId ? String(query.schoolId).trim() : null)
        : (session?.schoolId ? String(session.schoolId) : null);
      const periodMonth = String(query.periodMonth ?? "").trim();
      const permissions = session?.permissions ?? [];
      if (!schoolId || !/^\d{4}-\d{2}$/.test(periodMonth) ||
          !["payroll.view", "payroll.setSalary", "attendance.view", "timetable.view", "periods.view", "classes.view"]
            .every((permission) => permissions.includes(permission)) ||
          meta?.get?.("initialSyncFor") !== `${server?.serverUrl?.()}|${schoolId}`) return null;

      const [year, month] = periodMonth.split("-").map(Number);
      const end = Date.UTC(year, month, 0, 23, 59, 59, 999);
      const structures = docs.find("salaryStructure", {
        schoolId, deletedAt: null, payType: "hourly",
      }).filter((row) => {
        const from = Date.parse(row.effectiveFrom);
        const until = row.effectiveTo == null ? null : Date.parse(row.effectiveTo);
        return Number.isFinite(from) && from <= end &&
          (until === null || (Number.isFinite(until) && until >= end));
      });
      const ids = [...new Set(structures.map((row) => String(row.userId)))];
      const slots = docs.find("timetableSlot", {
        schoolId, teacherId: { in: ids }, deletedAt: null,
      });
      const periods = docs.find("period", { schoolId, deletedAt: null })
        .filter((row) => row.isActive !== false && row.isBreak !== true);
      const periodById = new Map(periods.map((row) => [String(row._id), row]));
      const classIds = [...new Set(slots.map((row) => String(row.classId)))];
      const liveClasses = new Set(docs.find("class", { schoolId, _id: { in: classIds }, deletedAt: null })
        .filter((row) => row.isActive !== false).map((row) => String(row._id)));
      const week = new Map();

      for (const slot of slots) {
        const period = periodById.get(String(slot.periodId));
        if (!period || !liveClasses.has(String(slot.classId))) continue;
        const teacherId = String(slot.teacherId);
        if (!week.has(teacherId)) week.set(teacherId, new Map());
        const days = week.get(teacherId);
        if (!days.has(slot.dayOfWeek)) days.set(slot.dayOfWeek, new Map());
        days.get(slot.dayOfWeek).set(String(slot.periodId), {
          startTime: period.startTime,
        });
      }

      const monthPrefix = `${periodMonth}-`;
      const records = docs.find("teacherAttendance", {
        schoolId, teacherId: { in: ids }, status: { in: ["present", "late"] },
      }).filter((row) => String(row.date ?? "").startsWith(monthPrefix));
      const taught = new Map();
      for (const record of records) {
        const dayPeriods = [...(week.get(String(record.teacherId))?.get(dayCodeFor(record.date))?.values() ?? [])];
        let periodsTaught = dayPeriods.length;
        if (record.status === "late" && typeof record.checkInTime === "string") {
          const match = record.checkInTime.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
          const hour = match ? Number(match[1]) : NaN;
          const minute = match ? Number(match[2]) : NaN;
          if (match && hour <= 23 && minute <= 59) {
            const arrived = hour * 60 + minute;
            periodsTaught = dayPeriods.filter(({ startTime }) => {
              if (typeof startTime !== "string") return false;
              const start = startTime.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
              const h = start ? Number(start[1]) : NaN;
              const m = start ? Number(start[2]) : NaN;
              return Boolean(start && h <= 23 && m <= 59 && h * 60 + m >= arrived);
            }).length;
          }
        }
        if (!periodsTaught) continue;
        const current = taught.get(String(record.teacherId)) ?? { periods: 0, days: 0 };
        current.periods += periodsTaught;
        current.days += 1;
        taught.set(String(record.teacherId), current);
      }

      const data = structures.map((structure) => {
        const result = taught.get(String(structure.userId));
        const periods = result?.periods ?? 0;
        return {
          userId: String(structure.userId),
          hourlyRate: structure.baseAmount,
          periods,
          hours: periods,
          daysWorked: result?.days ?? 0,
          estimatedPay: Math.round(structure.baseAmount * periods),
        };
      });
      return ok({ count: data.length, data });
    },
  },

  {
    route: "GET /api/finance/payroll",
    handler: ({ query }, { docs }) => {
      const schoolId = query.schoolId ? String(query.schoolId).trim() : null;
      if (!schoolId) return null;

      // periodMonth descending — a Mongo sort, so byte comparison. The values
      // are "2026-09" style, where that orders chronologically anyway.
      const rows = docs
        .find("payrollRun", { schoolId, deletedAt: null })
        .sort((a, b) => {
          const am = String(a.periodMonth ?? "");
          const bm = String(b.periodMonth ?? "");
          if (am === bm) return 0;
          return am < bm ? 1 : -1;
        });

      // Open queries can only sit on an unpaid run sent for review; with
      // none of those, every count is a known zero.
      if (rows.some((r) => mayHaveQueries(r) && (r.status === "draft" || r.status === "approved"))) {
        return null;
      }
      const now = new Date();
      const data = rows.map((r) => ({ ...r, reviewState: reviewState(r, now), openQueries: 0 }));
      return ok({ count: data.length, data });
    },
  },

  {
    route: "GET /api/finance/payroll/:runId",
    handler: ({ params, query }, { docs }) => {
      const schoolId = query.schoolId ? String(query.schoolId).trim() : null;
      if (!schoolId) return null;

      const run = docs.get("payrollRun", params.runId);
      // Not found is a 404 the server owns. Declining rather than answering it
      // locally: "this machine has not seen that run" and "no such run" are
      // different facts, and only the server knows the second.
      if (!run || run.schoolId !== schoolId || run.deletedAt) return null;
      // Sent for review: its queries live only on the server.
      if (mayHaveQueries(run)) return null;

      const payslips = docs.find("salaryPayment", {
        schoolId, runId: run._id, deletedAt: null,
      });

      // The join, and the reason this handler sometimes declines — see the note
      // at the top of the file.
      const joined = [];
      for (const p of payslips) {
        const staff = staffFor(docs, schoolId, p.userId);
        if (staff === NOT_MIRRORED) return null;
        joined.push({ ...p, staff });
      }

      return ok({ data: { run: { ...run, reviewState: reviewState(run) }, payslips: joined, queries: [] } });
    },
  },

  {
    route: "GET /api/finance/staff",

    /**
     * Who can be put on payroll.
     *
     * ── The filter is stricter than it looks, twice over ────────────────────
     *
     * `isActive: true`, not `isActive: { $ne: false }`. A user document that
     * never had the field fails this one — so an account created before the
     * field existed is NOT on the payroll list, and reading it the permissive
     * way would put people on a payroll the server leaves off.
     *
     * `role: { $in: ["school_admin", "teacher"] }` — and that list does NOT
     * include the bursar, despite the endpoint's own comment saying it exists so
     * that the head and the bursar are not left off. Reproduced exactly, because
     * a mirror that helpfully added the bursar would offer a salary structure
     * for somebody the server then refuses to find. It looks wrong and it is
     * reported as wrong; it is not this layer's to correct on one side only.
     *
     * ── And it declines where a bursar cannot see ───────────────────────────
     *
     * This endpoint IS the user collection, which a bursar may read here
     * (payroll.view) and may not mirror (users.manage). Answering with an empty
     * list would say "this school has no staff" — a sentence somebody would act
     * on — so it declines instead. See the note at the top of the file.
     */
    handler: ({ query }, { docs, session }) => {
      const schoolId = query.schoolId ? String(query.schoolId).trim() : session?.schoolId;
      if (!schoolId) return null;
      if (!session?.permissions?.includes("users.manage")) return null;

      const rows = docs
        .find("user", {
          schoolId,
          role:     { in: ["school_admin", "teacher"] },
          // Booleans cannot be bound by node:sqlite; the store's bindable()
          // turns this into the 1 that json_extract yields.
          isActive: true,
        })
        // No deletedAt filter, and none is missing: the User model has no such
        // field. Deactivation is what isActive above is for.
        .map((u) => ({ _id: u._id, name: u.name, email: u.email, role: u.role }))
        .sort(byBytes("name"));

      return ok({ count: rows.length, data: rows });
    },
  },

  {
    route: "GET /api/finance/salary-structures",

    /**
     * What each member of staff is owed, as it stands or as it has stood.
     *
     * ── The default is not "everything" ────────────────────────────────────
     *
     * Without ?history=1 the filter adds `effectiveTo: null`, which is only the
     * row currently in force. A raise closes the old row rather than editing it,
     * so the full trail is several rows per person and the screen showing all of
     * them by default would read as several concurrent salaries.
     *
     * The test is `history !== "1"` — the string, not truthiness. `history=0`
     * and `history=false` both mean the full trail to this endpoint, which is
     * surprising and is what it does.
     *
     * ── gross is computed, not stored ──────────────────────────────────────
     *
     * The model declares gross and net as VIRTUALS and the route uses .lean(),
     * which drops virtuals — so the route recomputes gross itself and there is
     * no `net` key in the response at all. Reproducing the virtual instead would
     * add a field the server never sends.
     */
    handler: ({ query }, { docs, session }) => {
      const schoolId = query.schoolId ? String(query.schoolId).trim() : session?.schoolId;
      if (!schoolId) return null;

      // payroll.setSalary, though the ENDPOINT only asks for payroll.view: that
      // is the permission the feed gates the collection on, so without it this
      // machine holds no structures and an empty answer would be a lie about the
      // school rather than about the mirror. See the note at the top.
      if (!session?.permissions?.includes("payroll.setSalary")) return null;

      const filter = { schoolId, deletedAt: null };
      if (query.userId) filter.userId = String(query.userId);
      if (query.history !== "1") filter.effectiveTo = null;

      // effectiveFrom descending. The mirror holds the ISO strings the server
      // sent, and ISO strings in one format compare as their dates do.
      //
      // Ties are NOT ordered by the endpoint — two structures effective the same
      // instant come back in whatever order the storage engine used. Sorted here
      // for stability and flagged to the parity check, which must compare these
      // by key rather than by position.
      const rows = docs
        .find("salaryStructure", filter)
        .sort((a, b) => -byBytes("effectiveFrom")(a, b));

      const data = [];
      for (const r of rows) {
        const staff = staffFor(docs, schoolId, r.userId);
        if (staff === NOT_MIRRORED) return null;

        data.push({
          ...r,
          // The route's own arithmetic, key for key: base plus allowances, with
          // deductions NOT taken off. "gross" on this screen is what the school
          // pays before deductions, and subtracting them here would show a
          // smaller salary than the payslip it produces.
          gross: (r.baseAmount ?? 0) + (r.allowances ?? []).reduce((s, a) => s + a.amount, 0),
          staff,
        });
      }

      return ok({ count: rows.length, data });
    },
  },
];

const { guardReads } = require("./readPermissions");

guardReads(module.exports, {
  "GET /api/finance/payroll": { permissions: ["payroll.view"] },
  "GET /api/finance/payroll/:runId": { permissions: ["payroll.view"] },
  "GET /api/finance/staff": { permissions: ["payroll.view"] },
});
guardReads(module.exports, {
  "GET /api/finance/salary-structures": { permissions: ["payroll.view"] },
}, { ownWrites: ["/api/finance/salary-structures"] });
