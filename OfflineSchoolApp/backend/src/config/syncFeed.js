// backend/src/config/syncFeed.js
"use strict";

/**
 * What a device is allowed to mirror.
 *
 * ── Why this file is a security boundary and not a convenience ────────────
 *
 * An offline client keeps a COPY of whatever it is sent, on a machine in a
 * school office, in a file anybody with the machine can read. So the question
 * "what may this caller pull" is exactly the question "what may this caller
 * read", and any gap between the two is a gap that persists to disk.
 *
 * The REST routes answer that question per request, with a capability each.
 * This table answers it per collection, with the same capabilities — and the
 * assertions in scripts/check-sync-feed.js exist to keep the two answers the
 * same. A collection reachable here but not there would let a bursar mirror
 * exam marks; the reverse would leave a screen permanently empty on the desktop
 * with nothing saying why.
 *
 * ── Why every model must be classified ───────────────────────────────────
 *
 * Because the dangerous case is the one nobody decided about. A new model added
 * to src/db/models is, by omission, either invisible to every desktop (a screen
 * that never works and nobody knows why) or — if the feed ever grew a default —
 * mirrored to everyone. Neither should be reachable by forgetting.
 *
 * So the boot-time check below refuses to start if a model is in neither list.
 * Adding a model means saying, once, whether a device may hold it. That is a
 * sentence of thought at the moment the author has the context, instead of a
 * question somebody else has to reconstruct later.
 */

const fs   = require("fs");
const path = require("path");

const { ROLES, STAFF_ROLES, ADMIN_ROLES } = require("./roles");
const { isPermission }       = require("./permissions");

// ─────────────────────────────────────────────────────────────────────────────
// SCOPES
//
// A capability says whether a caller may read a KIND of thing. A scope says
// WHICH of them. The two are not interchangeable: a teacher holds
// students.viewTaught, and what makes that safe is not the capability but the
// filter that goes with it.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Everything in the caller's school. The floor, not a scope in itself —
 * the route applies tenancy regardless, and this documents that nothing
 * further is narrowed.
 */
const wholeSchool = () => ({});

/**
 * Only the pupils this teacher actually teaches.
 *
 * A teacher's timetable determines their classes, and their classes determine
 * their pupils. Without this a teacher's desktop would mirror the whole roster —
 * every guardian's name and phone number for the school — which is precisely
 * what the capability students.viewTaught exists to prevent.
 */
/**
 * Which tombstones (models/SyncTombstone.js) this caller hears of: exactly
 * those of the rows it may mirror. Derived from the FEED entry each tombstone
 * names (its `entity` is the collection), so a deletion reaches a caller on
 * the same capability and the same scope as the row did:
 *
 *   - no scope (enrollment, promotion runs, users, subjects…): every tombstone
 *     of the collection, to whoever holds its capability;
 *   - taughtStudentsOnly (pupils): for a teacher, those of the classes they
 *     teach — the tombstone keeps the deleted row's class;
 *   - publishedUnlessAdmin (results): admins hear of deletions; everyone else
 *     also hears of unpublishing (reason "unpublished"), since their mirror
 *     holds the published copy and the feed no longer sends the row.
 *
 * The boot check below refuses any other scope on a tombstoned collection: a
 * scope this function cannot reproduce would send a deletion to a machine
 * that never held the row, or withhold it from one that does.
 */
const tombstonesVisible = async (req, models) => {
  // Root mirrors as an admin does, unpublished rows included: no
  // "unpublished" tombstone is meant for it.
  if (req.user?.role === ROLES.SUPER_ADMIN) return { reason: null };
  if (!req._heldForTombstones) {
    req._heldForTombstones = new Set(
      await require("../services/permissions.service").effectiveFor(req.user?.role, req.user?.schoolId)
    );
  }
  const held = req._heldForTombstones;
  const visible = [];
  for (const entity of tombstoneEntities()) {
    const entry = byCollection.get(entity);
    if (!entry || !satisfies(entry, held)) continue;
    if (!entry.scope) visible.push({ entity });
    else if (entry.scope === taughtStudentsOnly) visible.push({ entity, ...(await taughtStudentsOnly(req, models)) });
    else if (entry.scope === publishedUnlessAdmin) {
      visible.push(ADMIN_ROLES.includes(req.user?.role) ? { entity, reason: null } : { entity });
    }
  }
  return visible.length ? { $or: visible } : { entity: { $in: [] } };
};

/**
 * What is actually sent of a page of tombstones. A deletion whose row still
 * exists (a delete that failed after writing it) is not; an "unpublished"
 * whose row is published again is not either (the row reaches the mirror
 * through its own collection). The cursor still passes both.
 */
const dropTombstonesOfLiveRows = async (rows, models) => {
  const keep = new Set();
  for (const entity of new Set(rows.map((r) => r.entity))) {
    const Model = models[byCollection.get(entity)?.model];
    if (!Model) continue;   // nothing this build mirrors: nothing to remove
    const mine = rows.filter((r) => r.entity === entity);
    const live = new Map((await Model.find({ _id: { $in: mine.map((r) => r.docId) } })
      .select("_id isPublished").lean()).map((d) => [String(d._id), d]));
    for (const r of mine) {
      const row = live.get(String(r.docId));
      if (!row || (r.reason === "unpublished" && row.isPublished !== true)) keep.add(r);
    }
  }
  return rows.filter((r) => keep.has(r));
};

/** The collections a tombstone can name (models/SyncTombstone.js ENTITIES). */
const tombstoneEntities = () => require("../db/models/SyncTombstone").ENTITIES;

const taughtStudentsOnly = async (req, models) => {
  if (req.user?.role !== ROLES.TEACHER) return {};
  // Six collections carry this scope, and a page of the feed asks each of
  // them; the teacher's assignments do not change between those six asks.
  // Memoised on the request, never across requests.
  if (req._taughtScope) return req._taughtScope;
  req._taughtScope = taughtScopeOf(req, models);
  return req._taughtScope;
};
const taughtScopeOf = async (req, models) =>
  // No classes means no pupils — said explicitly, because an empty $in would
  // otherwise be read as "no filter" by anything that builds on this.
  ({ classId: { $in: await assignedClassIds(req, models) } });

/** The classes this teacher holds an ACTIVE assignment in (the desktop's whole rule; half the phone's). */
const assignedClassIds = async (req, models) => {
  const teacherId = String(req.user._id ?? req.user.id);
  // Active rows only, as utils/teacherScope.js asks on every write: an
  // assignment the office switched off is a class whose roster the device
  // must stop mirroring at its next sync. Both spellings of the fields are
  // read, for rows written by older code paths.
  const assignments = await models.TeacherAssignment.find({
    schoolId: req.user.schoolId,
    $or: [{ teacher: teacherId }, { teacherId }],
    isActive: { $ne: false },
    deletedAt: null,
  }).select("class classId").lean();

  return [...new Set(
    assignments.map((a) => String(a.classId ?? a.class ?? "")).filter(Boolean)
  )];
};

/**
 * Only results that have been published, unless the caller is an admin.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * GET /api/results/:examId is gated on results.view, which a bursar and a
 * teacher both hold — and then, INSIDE the handler, it forces
 * isPublished: true for anybody who is not an admin. So the server has never
 * shown an unpublished result to a teacher.
 *
 * The feed had no such rule, so it mirrored the whole collection: unpublished
 * marks, on a teacher's or a bursar's machine, in a file they can read. That is
 * exactly the gap this file's own header warns about — a difference between what
 * a caller may PULL and what they may READ is a difference that persists to
 * disk, and a local handler filtering it afterwards is a screen being polite
 * about data that should not have been sent.
 *
 * Unpublished marks are a real confidence: a provisional grade seen early is a
 * grade argued about before the school has decided it.
 *
 * ── Why the admin list rather than results.publish ────────────────────────
 *
 * Because the controller uses the roles, not a capability — isAdmin(role) over
 * ["super_admin", "school_admin", "admin"]. Reproducing the rule as written
 * keeps the two the same; pairing it with results.publish instead would be a
 * different rule that happens to agree today. ("admin" in that list is the dead
 * legacy string, aliased to school_admin at the door, so ADMIN_ROLES covers it.)
 */
const publishedUnlessAdmin = (req) =>
  ADMIN_ROLES.includes(req.user?.role) ? {} : { isPublished: true };

/**
 * Raw marks (StudentScore) mirror exactly as the caller may read them online.
 *
 * A StudentScore has no isPublished of its own; publication is the
 * ResultSummary's. Online, a holder of exams.view reads the whole school's
 * sheet for any exam, draft or not (GET /api/exams/:examId/scores — the
 * recorded teacher read policy, docs/20 §7b). A holder of results.view
 * WITHOUT exams.view — the bursar — reaches a raw mark only inside a
 * published result (GET /api/results/:examId/student/:id). The feed used to
 * send the bursar every mark in the school, published or not: more offline
 * than they could ever see online, which is the gap this file's header warns
 * against. So: administrators and exams.view holders mirror the collection
 * whole; everyone else mirrors the marks of exams with a published result.
 */
const marksAsReadOnline = async (req, models) => {
  if (ADMIN_ROLES.includes(req.user?.role)) return {};
  const permissions = require("../services/permissions.service");
  const held = await permissions.effectiveFor(req.user?.role, req.user?.schoolId);
  if (held.includes("exams.view")) return {};
  const published = await models.ResultSummary.distinct("examId", {
    schoolId: req.user?.schoolId, isPublished: true, deletedAt: null,
  });
  return { examId: { $in: published.map(String) } };
};

// ─────────────────────────────────────────────────────────────────────────────
// THE FEED
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef  {object} FeedEntry
 * @property {string}   collection  Name the client stores it under.
 * @property {string}   model       Mongoose model name.
 * @property {string|string[]} permission  Capability the caller must hold. An
 *           array means ANY of them is enough — used where two capabilities
 *           genuinely both grant reading the collection and differ in WHICH
 *           documents, with the scope drawing that line. Not a place to pair a
 *           collection with something loosely related.
 * @property {Function} [scope]     Extra filter, given (req, models).
 * @property {string[]} [omit]      Fields never sent, whatever the caller holds.
 * @property {Function} [postFilter]  (page, models) → the rows actually sent; the cursor
 *           still follows the page, so a dropped row is passed, not refetched.
 * @property {string}   [why]       Only where the pairing is not obvious.
 */

/** @type {FeedEntry[]} */
const FEED = [
  // ── The shape of the school ──────────────────────────────────────────────
  { collection: "school",  model: "School",  permission: "school.view" },
  { collection: "class",   model: "Class",   permission: "classes.view" },
  { collection: "subject", model: "Subject", permission: "subjects.view" },
  { collection: "period",  model: "Period",  permission: "periods.view" },
  {
    collection: "teacherAssignment", model: "TeacherAssignment",
    permission: "subjects.view",
    why: "Which teacher takes which subject in which class. Paired with " +
         "subjects.view because that is the screen it is drawn on, and it " +
         "carries no more than the names those three things already have.",
  },
  { collection: "timetableSlot", model: "TimetableSlot", permission: "timetable.view" },
  {
    collection: "syncTombstone", model: "SyncTombstone",
    // Any capability that reads a tombstoned collection. Filled in below from
    // those entries themselves, once FEED exists, so it cannot drift.
    permission: [],
    scope: tombstonesVisible,
    postFilter: dropTombstonesOfLiveRows,
    why: "How a HARD delete (a pupil, a subject, a result a recompute dropped, " +
         "a discarded promotion run…) reaches the mirror: the row is gone, so " +
         "its tombstone is sent instead and the desktop removes its copy. Only " +
         "for records the caller may mirror (the scope); a tombstone whose row " +
         "still exists is never sent.",
  },
  { collection: "gradingConfig", model: "GradingConfig", permission: "results.view" },
  {
    collection: "announcement", model: "Announcement",
    permission: "announcements.view",
    why: "announcements.view was added for this. Nothing previously covered " +
         "READING an announcement — those routes gate on role names directly " +
         "and predate the capability layer — so there was no honest capability " +
         "to pair this with. Inventing a weak pairing (dashboard.view, say) " +
         "would have made the boundary a fiction.",
  },

  // ── People ───────────────────────────────────────────────────────────────
  {
    collection: "student", model: "Student",
    // Either is enough, because they are the same permission to read pupils
    // asked at two scopes — and a teacher holds ONLY viewTaught. Requiring
    // students.view alone would have given a teacher's desktop no pupils at
    // all, which is how this was first written and what the assertions caught.
    permission: ["students.view", "students.viewTaught"],
    scope: taughtStudentsOnly,
    why: "Not students.viewFull: the mirror carries the roster a school works " +
         "from every day, not the fuller record behind one pupil. Which pupils " +
         "is decided by the scope — a caller holding only viewTaught gets the " +
         "classes they teach, and one holding students.view gets the school.",
  },
  {
    collection: "user", model: "User",
    permission: "users.manage",
    // Not a precaution — the schema marks password select:false, so a plain
    // .find() would omit it anyway. Named here so that a future projection
    // change cannot quietly start including it, and because tempPassword is
    // NOT select:false.
    omit: ["password", "tempPassword"],
    why: "The staff directory. users.manage rather than teachers.view because " +
         "this collection includes admin and bursar accounts, not only " +
         "teachers — and who holds an account with authority over the " +
         "school's money is not roster information.",
  },

  // ── Money ────────────────────────────────────────────────────────────────
  { collection: "feeStructure", model: "FeeStructure", permission: "fees.view" },
  { collection: "feeCharge",    model: "FeeCharge",    permission: "fees.view" },
  { collection: "feePayment",   model: "FeePayment",   permission: "fees.view" },
  { collection: "paymentPlan",  model: "PaymentPlan",  permission: "fees.view" },
  { collection: "expense",         model: "Expense",         permission: "expenses.view" },
  { collection: "expenseCategory", model: "ExpenseCategory", permission: "expenses.view" },
  { collection: "payrollRun",      model: "PayrollRun",      permission: "payroll.view" },
  { collection: "salaryPayment",   model: "SalaryPayment",   permission: "payroll.view" },
  {
    collection: "salaryStructure", model: "SalaryStructure",
    permission: "payroll.setSalary",
    why: "What each member of staff is paid, which is a narrower thing than " +
         "payroll.view. Somebody who processes a payroll run needs the totals; " +
         "they do not need every colleague's salary mirrored onto their machine.",
  },
  { collection: "approvalRequest", model: "ApprovalRequest", permission: "approvals.view" },

  // ── Academic ─────────────────────────────────────────────────────────────
  /**
   * TWO models, not one, and this entry used to name a third that does not exist.
   *
   * src/db/models/Attendance.js registers StudentAttendance and
   * TeacherAttendance and nothing called "Attendance". A feed entry naming an
   * unregistered model does not throw — the endpoint answers
   * { error: "MODEL_NOT_REGISTERED" } for that collection and the client stores
   * nothing — so attendance was silently never mirrored at all. The boot check
   * below could not catch it either, because it verifies that every model FILE
   * is classified and a file may register whatever names it likes.
   * scripts/check-sync-feed.js now asserts registration as well.
   *
   * Both are gated on attendance.view, which is what the read routes use:
   * staffRead in attendance.routes.js is requirePermission("attendance.view")
   * for the staff register as much as for the pupils'. markStaff gates WRITING
   * it, which is a different question.
   */
  { collection: "studentAttendance", model: "StudentAttendance", permission: "attendance.view" },
  { collection: "teacherAttendance", model: "TeacherAttendance", permission: "attendance.view" },
  { collection: "exam",         model: "Exam",         permission: "exams.view" },
  { collection: "examSubject",  model: "ExamSubject",  permission: "exams.view" },
  {
    collection: "studentScore", model: "StudentScore",
    permission: "results.view",
    scope: marksAsReadOnline,
    why: "Raw marks, mirrored as the caller reads them online: whole for the " +
         "teaching roles (the recorded school-wide read policy), the marks of " +
         "published exams only for a results.view holder without exams.view.",
  },
  {
    collection: "resultSummary", model: "ResultSummary",
    permission: "results.view",
    scope: publishedUnlessAdmin,
    why: "The exam result as processed. Non-admins mirror the published ones " +
         "only — the rule GET /api/results/:examId applies, and the one the " +
         "entry lost when ExamResult was replaced by this model (docs/35).",
  },
  {
    collection: "termResult", model: "TermResult",
    permission: "results.view",
    scope: publishedUnlessAdmin,
    why: "Scoped like resultSummary: non-admins only see published term results. " +
         "Mirrored so the desktop can render term report cards offline.",
  },
  {
    collection: "annualResult", model: "AnnualResult",
    permission: "results.view",
    scope: publishedUnlessAdmin,
    why: "Scoped like resultSummary: non-admins only see published annual results. " +
         "Mirrored so the desktop can render annual report cards offline.",
  },
  {
    collection: "academicStructure", model: "AcademicStructure",
    permission: "exams.view",
    why: "The academic year layout (terms, sequences, promotion rules). Needed " +
         "by the desktop to create exams and compute term/annual averages offline.",
  },
  { collection: "grade",        model: "Grade",        permission: "results.view" },
  { collection: "homework",     model: "Homework",     permission: "homework.view" },
  { collection: "intervention", model: "Intervention", permission: ["interventions.view", "interventions.viewTaught"], scope: taughtStudentsOnly,
    why: "Teachers mirror only actions for taught pupils; finance roles have no intervention capability." },
  {
    collection: "intelligenceReview", model: "IntelligenceReview",
    permission: ["insights.view", "insights.viewTaught"], scope: taughtStudentsOnly,
    why: "A teacher's recorded judgement of an engine conclusion about a pupil — a school " +
         "record, named, and read on the same guard as the intelligence it reviews. Scoped " +
         "like intervention: a teacher's machine holds reviews for the pupils they teach.",
  },
  {
    collection: "explorationEvidence", model: "ExplorationEvidence",
    permission: ["insights.view", "insights.viewTaught"], scope: taughtStudentsOnly,
    why: "What a pupil tried, enjoyed or was seen doing outside the marks — interest, exposure, " +
         "performance, a teacher's observation, a reflection. A school record about a pupil, " +
         "scoped like intervention: a teacher's machine holds rows for the pupils they teach.",
  },
  {
    collection: "studentExploration", model: "StudentExploration",
    permission: ["insights.view", "insights.viewTaught"], scope: taughtStudentsOnly,
    why: "A pupil's engagement with a catalog activity — chosen, started, submitted, completed, " +
         "skipped or declined — with the teacher's rating where the activity has one. A school " +
         "record about a pupil, scoped like intervention.",
  },
  {
    collection: "explorationObservation", model: "ExplorationObservation",
    permission: ["insights.view", "insights.viewTaught"], scope: taughtStudentsOnly,
    why: "A teacher's dated, coded observation of a pupil during an exploration activity. " +
         "Written by staff, read by staff who may read the pupil.",
  },
  { collection: "reportTemplate", model: "ReportTemplate", permission: "reports.manage" },
  { collection: "enrollment",   model: "Enrollment",   permission: ["students.view", "students.viewTaught"] },
  { collection: "promotionRun",      model: "PromotionRun",      permission: "promotion.run" },
  { collection: "promotionDecision", model: "PromotionDecision", permission: "promotion.run" },
  { collection: "studentApplication", model: "StudentApplication", permission: "students.admit" },
];

// syncTombstone is readable by whoever may read any collection a tombstone can
// name; which tombstones each caller gets is its scope (tombstonesVisible).
FEED.find((e) => e.collection === "syncTombstone").permission = [...new Set(
  FEED.filter((e) => tombstoneEntities().includes(e.collection))
    .flatMap((e) => (Array.isArray(e.permission) ? e.permission : [e.permission]))
)];

// ─────────────────────────────────────────────────────────────────────────────
// DELIBERATELY NOT MIRRORED
//
// Each with the reason, because "it is not in the feed" is not an answer
// somebody can act on a year from now. Anything here is online-only, and a
// screen that needs it has to say so rather than showing an empty list.
// ─────────────────────────────────────────────────────────────────────────────

const EXCLUDED = {
  // ── The pupil's own words ───────────────────────────────────────────────
  ExplorationReflection:
    "A pupil's own account of an exploration: controlled answers and free text " +
    "the pupil chooses whether to share. Student-authored and student-private by " +
    "default; a staff machine must not hold the text a pupil did not share, so it " +
    "is read online through the route that applies the pupil's choice, never mirrored.",
  // ── Definitions, not records ────────────────────────────────────────────
  ExplorationActivity:
    "A school's own addition to the exploration catalog. The shipped catalog " +
    "is in shared/exploration and is offline by construction; a school's " +
    "additions are read online with it and carry nothing about any pupil.",
  // ── Bookkeeping the classroom never needs ──────────────────────────────
  DevelopmentPlan:
    "A development plan a pupil and a teacher work on: objective, milestones, " +
    "reviews, adaptations, the pupil's own reflections and documented " +
    "constraints. Read online through the routes that apply each viewer's " +
    "policy (a pupil's reflection is never a staff machine's); every reading " +
    "beside it is derived from documents that ARE mirrored.",
  LearningEvidenceSnapshot:
    "A learning-evidence reading as it stood on one day — patterns, quality, " +
    "contradictions, a hash of the events it was made from. Derived from " +
    "collections that ARE mirrored (homework, scores, exams, attendance) and " +
    "recomputable from them; the memory stays online in one place.",
  StrengthProfileSnapshot:
    "A strengths profile as it read on one day, taken deliberately for the " +
    "longitudinal view. Derived from documents that ARE mirrored and " +
    "recomputable from them; the memory of what it used to say is read online " +
    "by the office and stays in one place.",
  IntelligencePilot:
    "The frame around a validation exercise: which school, which classes, " +
    "which engine version, what state it is in, the evidence counts and the " +
    "decision. Read online by the head and the operator; no classroom machine " +
    "has a use for it offline, and keeping it off every mirror keeps the one " +
    "record of a pilot in one place.",
  IntelligenceStudentFeedback:
    "A pupil's six bounded answers about their own intelligence summary, " +
    "given inside a pilot. Read by nothing but the pilot report, which counts " +
    "answers and never names a pupil; no classroom machine holds another " +
    "pupil's answers, so it is never mirrored.",
  ReportTemplateVersion:
    "Which sections a school's report cards print, one immutable row per " +
    "change (docs/39 §10). Report cards are rendered by the server on every " +
    "client — the desktop marks both card endpoints online-only — so no " +
    "client screen reads it; the card payload carries the layout it printed " +
    "with for any client that draws a card itself.",

  AcademicPolicySnapshot:
    "The frozen academic rules a result was computed under (docs/39 §6.3). " +
    "Nothing on a client reads it yet, and no result carries its hash until " +
    "Phase 2c; whether the desktop mirrors it — it is immutable and small, so " +
    "the cursor is trivial — is decided when a client screen needs it, not " +
    "before.",

  IntelligenceAnalysisRun:
    "A server-side run of the school-wide calibration analysis and its " +
    "compressed report (docs/38). Recomputable from documents that ARE " +
    "mirrored, megabytes per school, and meaningful only to the server that " +
    "fingerprints the evidence it was computed from; the review queue and the " +
    "pilot read it online.",

  // The FILE, whose two registered models are in the FEED above as
  // studentAttendance and teacherAttendance. Listed here so the filename-based
  // classification check is satisfied without implying the data is unmirrored.
  Attendance:
    "Not a model name at all — the file registers StudentAttendance and " +
    "TeacherAttendance, both of which ARE mirrored. See the note on them.",

  // ── Holds secrets ───────────────────────────────────────────────────────
  Notification:
    "The rendered message body, which for adminWelcome and every password " +
    "reset CONTAINS THE TEMPORARY PASSWORD. Mirroring this would write staff " +
    "credentials into a SQLite file on an office machine, in clear text, and " +
    "keep them there. A screen that needs delivery history reads it online.",

  IdempotencyKey:
    "Server-side replay protection. A client holding a copy could only use it " +
    "to guess which requests have been made.",

  // ── Server-authoritative, and meaningless on a client ──────────────────
  Counter:
    "The atomic sequences behind receipt and enrolment numbers. Two offline " +
    "machines holding a copy would both believe they knew the next value, " +
    "which is exactly the collision the device code exists to avoid.",

  AuditLog:
    "What a platform operator did, and to which school. It is not scoped to " +
    "one school at all — the row survives the school it names being switched " +
    "off — and it is read online by the operator alone, from the platform " +
    "console. An audit trail has no place on office machines.",

  SyncLog:
    "A record of other devices' syncs. Operational, not school data.",


  SyncOverwrite:
    "An instruction to one specific device, consumed by the existing mobile " +
    "sync engine. Not state to mirror.",

  // ── Messaging: a separate audience question ─────────────────────────────
  Conversation:
    "Private correspondence between staff and families. There is a policy " +
    "layer over who may read a thread (services/communication/policy.service) " +
    "and it is per-thread, not per-collection — so it cannot be expressed as " +
    "one capability here. Online-only until the feed can carry a per-document " +
    "scope.",

  Message:
    "As Conversation. messages.audit is an audit capability, not a licence to " +
    "mirror every message in the school.",

  GuardianAccess:
    "Which guardian may see which pupil. Read on demand by the portal; a stale " +
    "mirrored copy of an access grant is the one kind of staleness that must " +
    "not happen.",

  // ── Belongs to another surface entirely ────────────────────────────────
  GateAuthorization:
    "An administrator's gate pass for one pupil. A gate device receives the " +
    "passes in force inside GET /api/gate/snapshot, with the minimal fee facts " +
    "beside them, under gate.verify — not as a mirrored collection.",

  PayrollQuery:
    "A staff member's query on their own payroll line during a review. Read " +
    "and answered live: the bursar sees them in GET /finance/payroll/:id and a " +
    "teacher sees only their own through GET /my-payroll — a per-owner filter " +
    "the feed has no way to express, and a stale copy would let a run be paid " +
    "while a query the server holds is still open.",

  GateEvent:
    "Arrival and departure scans, written by the gate device and read live. A " +
    "desktop mirror of it would be out of date the moment it was fetched.",

  DocumentVerification:
    "Public verification records, reached by their own unauthenticated route.",

  GeneratedReport:
    "Rendered report-card PDFs. Files, not documents — they belong in a file " +
    "cache with its own size budget, not in the document mirror.",

  Content:
    "Uploaded teaching material. Same reason: files.",

  QuizModule:
    "Quiz definitions including the answers. The mobile app has its own " +
    "carefully-scoped cache for these (examCache.service) precisely because " +
    "mirroring answers to a device is a decision needing more care than a " +
    "capability check.",

  AttendanceChangeLog:
    "The same, for the register. Written only when a mark actually moves, " +
    "and read when somebody asks why a pupil's status changed — which is a " +
    "question asked from an office, on a screen with a connection, not from " +
    "a phone in a corridor. Mirroring it would put every historical " +
    "disagreement on every handset to answer that.",

  StudentChangeLog:
    "And the same again for a pupil's own record. It holds the previous values " +
    "of names and dates of birth, so it is strictly more sensitive than the " +
    "roster it describes — students.viewFull gates reading it, while the " +
    "student collection itself only needs students.view. Mirroring an audit " +
    "trail to answer a question asked once a term, and widening what a lost " +
    "handset carries to do it, is the wrong trade.",

  ResultChangeLog:
    "An audit trail of mark changes. Append-only server-side and read on " +
    "demand; mirroring it would double the academic data on the machine to " +
    "answer a question that is asked rarely.",

  ExamMark:
    "A teacher's exam marks before they are approved — submitted or rejected, " +
    "awaiting the administrator's decision. It belongs to one teacher and " +
    "exists only in flight; once approved the marks are what studentScore " +
    "mirrors, and an office copy of an undecided queue serves no screen.",

  ExamSubject: null,   // placeholder overwritten below — see the check
};

// ExamSubject is in the FEED. Left out of EXCLUDED properly rather than
// carrying a null, which the classification check would treat as unexplained.
delete EXCLUDED.ExamSubject;

// ─────────────────────────────────────────────────────────────────────────────
// CLASSIFICATION CHECK — runs at require time
// ─────────────────────────────────────────────────────────────────────────────

const MODELS_DIR = path.join(__dirname, "..", "db", "models");

/** Every model file on disk, by its model name. */
const modelNames = () =>
  fs.readdirSync(MODELS_DIR)
    .filter((f) => f.endsWith(".js"))
    // index.js registers the others; it declares no schema of its own, so it
    // is not a model to classify. It exists because the feed resolves models
    // by name through mongoose.models, and a model no live module happened to
    // require was silently unservable — see the note in db/models/index.js.
    .filter((f) => f !== "index.js")
    .map((f) => f.replace(/\.js$/, ""));

/**
 * Fail at boot rather than at request time.
 *
 * The same reasoning as requirePermission throwing on an unknown capability:
 * a misconfiguration that only shows up when a particular caller hits a
 * particular path is a misconfiguration that reaches production.
 */
const assertEveryModelIsClassified = () => {
  const inFeed     = new Set(FEED.map((e) => e.model));
  const excluded   = new Set(Object.keys(EXCLUDED));
  const unclassified = modelNames().filter((m) => !inFeed.has(m) && !excluded.has(m));

  if (unclassified.length) {
    throw new Error(
      `src/config/syncFeed.js does not say whether a device may mirror: ` +
      `${unclassified.join(", ")}.\n` +
      `Add each to FEED with the capability that gates it, or to EXCLUDED ` +
      `with the reason it is online-only.`
    );
  }

  const both = [...inFeed].filter((m) => excluded.has(m));
  if (both.length) {
    throw new Error(`syncFeed lists these as both mirrored and excluded: ${both.join(", ")}`);
  }

  const unexplained = Object.entries(EXCLUDED).filter(([, why]) => !why || !String(why).trim());
  if (unexplained.length) {
    throw new Error(
      `These exclusions have no reason recorded: ${unexplained.map(([m]) => m).join(", ")}`
    );
  }

  const badPermission = FEED.filter(
    (e) => !required(e).every((k) => isPermission(k))
  );
  if (badPermission.length) {
    throw new Error(
      `syncFeed names capabilities that do not exist: ` +
      badPermission.map((e) => `${e.collection} -> ${required(e).join("|")}`).join(", ")
    );
  }
};

/**
 * A HARD delete of a mirrored collection must leave a tombstone, or every
 * desktop that holds the row keeps it for good (the feed reads rows by
 * updatedAt; a deleted row has none). Checked at boot, like classification:
 *
 *   1. every collection a tombstone can name (SyncTombstone ENTITIES) is a
 *      FEED collection, its model carries the syncTombstones plugin under
 *      that same name (the desktop removes the row from the collection the
 *      tombstone names), and its scope is one tombstonesVisible reproduces;
 *   2. every mirrored model the code hard-deletes — Name.deleteOne/deleteMany/
 *      findOneAndDelete/findByIdAndDelete, or model("Name")/M("Name") the same,
 *      anywhere under src/ or middleware/ — is one of them.
 *
 * (2) reads the source, so a delete through an alias (`const C = Content`)
 * or the raw driver is not seen; scripts/check-feed-tombstones.js pins the
 * delete paths themselves.
 */
const DELETE_CALL = /(?:\b([A-Z]\w*)|\b(?:model|M)\(\s*["'](\w+)["']\s*\))\s*\.\s*(?:deleteMany|deleteOne|findOneAndDelete|findByIdAndDelete|findOneAndRemove|findByIdAndRemove)\s*\(/g;

const sourceFiles = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) { if (ent.name !== "node_modules") sourceFiles(p, out); }
    else if (ent.name.endsWith(".js")) out.push(p);
  }
  return out;
};

/** Mirrored model names the source hard-deletes, with where. */
const hardDeletedModels = () => {
  const mirrored = new Set(FEED.map((e) => e.model));
  const found = new Map();
  const roots = [path.join(__dirname, ".."), path.join(__dirname, "..", "..", "middleware")];
  for (const file of roots.flatMap((r) => sourceFiles(r))) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(DELETE_CALL)) {
      const name = m[1] || m[2];
      if (!mirrored.has(name) || found.has(name)) continue;
      found.set(name, path.relative(path.join(__dirname, "..", ".."), file));
    }
  }
  return found;
};

const assertHardDeletesAreTombstoned = () => {
  const mongoose = require("mongoose");
  const entities = tombstoneEntities();
  const problems = [];

  for (const entity of entities) {
    const entry = FEED.find((e) => e.collection === entity);
    if (!entry) { problems.push(`tombstone entity "${entity}" is not a FEED collection`); continue; }
    if (entry.scope && entry.scope !== taughtStudentsOnly && entry.scope !== publishedUnlessAdmin) {
      problems.push(`${entity}: its scope is not one tombstonesVisible can apply to a tombstone`);
    }
    require(path.join(MODELS_DIR, entry.model));
    const tagged = mongoose.models[entry.model]?.schema?.syncTombstoneEntity;
    if (tagged !== entity) {
      problems.push(`${entry.model} does not carry the syncTombstones plugin as "${entity}"` +
        (tagged ? ` (it says "${tagged}")` : ""));
    }
  }

  for (const [model, where] of hardDeletedModels()) {
    const entry = FEED.find((e) => e.model === model);
    if (!entities.includes(entry.collection)) {
      problems.push(`${model} is mirrored (${entry.collection}) and hard-deleted in ${where}, with no tombstone`);
    }
  }

  if (problems.length) {
    throw new Error(
      `src/config/syncFeed.js: a hard delete would never reach the desktop mirror:\n  ` +
      problems.join("\n  ") +
      `\nGive the model the syncTombstones plugin (db/plugins/syncTombstones.js) with its ` +
      `FEED collection as the entity, and add that to ENTITIES in models/SyncTombstone.js.`
    );
  }
};

/** The capabilities that would each be sufficient for one entry. */
const required = (entry) =>
  Array.isArray(entry.permission) ? entry.permission : [entry.permission];

/** Does this set of held capabilities satisfy the entry? */
const satisfies = (entry, held) => required(entry).some((k) => held.has(k));

/**
 * KNOWN GAPS — written down because a silent gap is the same as a bug.
 *
 * These follow from the capability model as it stands rather than from any
 * decision taken here, and the honest thing is to record them rather than pair
 * a collection with a loosely-related capability to make a screen light up.
 *
 * A TEACHER CANNOT MIRROR class, subject OR teacherAssignment. No capability
 * grants a teacher any of them: classes.view and subjects.view both default to
 * admin and bursar only. Today a teacher's screens get that data from the
 * /api/teacher routes and from /sync/pull, which are scoped by role in their
 * own way rather than by capability — so the data is reachable, just not
 * through this feed. The consequence for the desktop is that a teacher's
 * timetable would render class and subject IDS rather than names.
 *
 * Fixing it properly means deciding whether a teacher holds a
 * "may see the class list" capability, which is a change to the role matrix and
 * belongs in its own commit with its own thought — not as a side effect of
 * building a sync feed.
 *
 * A BURSAR USED TO MIRROR EVERY EXAM MARK, because results.view defaults to
 * include the bursar and the studentScore entry had no scope. Online that
 * capability reaches a raw mark only inside a published result; offline it
 * was a permanent copy of every mark, drafts included, on the finance office
 * machine. The entry now mirrors the marks of published exams only for a
 * results.view holder without exams.view (marksAsReadOnline), which is what
 * they can read. Whether the bursar should hold results.view at all remains
 * the role matrix's question, not the feed's.
 */
const KNOWN_GAPS = [
  {
    who: "teacher",
    collections: ["class", "subject", "teacherAssignment"],
    because: "no capability grants a teacher any of them; their screens read " +
             "through /api/teacher and /sync/pull instead",
  },
  {
    who: "bursar",
    collections: ["user"],
    because: "a bursar holds payroll.view but not users.manage, so payslips " +
             "mirror without the staff names the payroll screen joins on — the " +
             "server reads those names gated only by payroll.view. The desktop " +
             "declines that one view rather than showing a payroll with every " +
             "name blank. Closing it properly means the feed being able to say " +
             "\"names, not the account directory\", which it cannot yet",
  },
];

const byCollection = new Map(FEED.map((e) => [e.collection, e]));

// ─────────────────────────────────────────────────────────────────────────────
// THE PHONE PROFILE — GET /sync/changes?profile=phone
//
// The phone used GET /sync/pull: six collections, one timestamp cursor, one
// unbounded answer. It now reads the same six through this endpoint's keyset
// cursor, pages and tombstones. They are a separate table rather than entries
// in FEED because they are a different AUDIENCE, not a different capability:
//
//   - the desktop's class/subject/teacherAssignment are gated on classes.view /
//     subjects.view, which no teacher holds (KNOWN_GAPS) — yet a teacher's
//     phone has always received them from /sync/pull, and its timetable,
//     subjects and register screens are built on them;
//   - a STUDENT's phone gets its own pupil row and teacher NAMES, nothing more
//     (the narrowing /sync/pull applies), which no capability expresses;
//   - the rows are shaped as /sync/pull shaped them (a normalised pupil, an
//     assignment with its teacher/class/subject names joined), so the phone's
//     apply functions take them unchanged.
//
// So each entry says WHO (allow) and WHICH (scope, project) the way
// /sync/pull did — tenancy from the token, never the query string — and
// nothing here widens what a role received from /sync/pull. The desktop never
// sends profile=phone, and FEED, its default list, is untouched.
// ─────────────────────────────────────────────────────────────────────────────

/** Every account that signs in to the phone app. Guardians use the portal and are not Users. */
const PHONE_ROLES = new Set([ROLES.SUPER_ADMIN, ROLES.SCHOOL_ADMIN, ROLES.BURSAR, ROLES.TEACHER, ROLES.STUDENT]);
const isStudentCaller = (req) => req.user?.role === ROLES.STUDENT;
const callerIdOf = (req) => String(req.user?._id ?? req.user?.id ?? "");
const anyPhoneRole = (req) => PHONE_ROLES.has(req.user?.role);

/** A pupil's own record: matched on either key, as /sync/pull does (userId on most rows, the shared _id on older ones). */
const ownPupil = (req) => ({ $or: [{ userId: callerIdOf(req) }, { _id: callerIdOf(req) }] });

/**
 * The classes whose pupils a TEACHER's phone holds (owner decision, 2026-11),
 * or null for every other role (the whole roster, or a pupil's own row).
 *
 *   a class where the teacher holds an ACTIVE TeacherAssignment — exactly the
 *   desktop's taughtStudentsOnly (assignedClassIds): isActive !== false, either
 *   field spelling; validFrom/validUntil are not consulted, as no server check
 *   consults them (utils/teacherScope.js) — OR
 *   a class whose classTeacherId is the teacher (the form master, who often
 *   has no subject assignment in it), the class not soft-deleted.
 *
 * Decided by ROLE, as taughtStudentsOnly decides: a teacher granted
 * students.view is still narrowed here. The mobile app purges local pupils by
 * this same rule, so the two must not drift. Shared by /sync/changes
 * ?profile=phone and /sync/pull; memoised on the request.
 */
const teacherRosterClassIds = async (req, models) => {
  if (req.user?.role !== ROLES.TEACHER) return null;
  if (!req._teacherRoster) {
    req._teacherRoster = (async () => {
      const formMaster = await models.Class.find({
        schoolId: req.user.schoolId, classTeacherId: callerIdOf(req), ...models.Class.notDeletedClause(),
      }).distinct("_id");
      return [...new Set([...(await assignedClassIds(req, models)), ...formMaster.map(String)])].sort();
    })();
  }
  return req._teacherRoster;
};

/**
 * A short fingerprint of a teacher's roster classes, carried in the phone's
 * `students` cursor (controllers/syncFeed.controller.js). A cursor is a
 * position in the rows the teacher COULD see; when the classes change it is a
 * position in a different set, and the pupils of a gained class — rows that
 * did not change — sit behind it for good. So a cursor whose fingerprint is
 * not today's is set aside and the collection is read again from the start:
 * the teacher's own roster, a few hundred rows, once per change of classes.
 */
const teacherRosterKey = async (req, models) => {
  const classes = await teacherRosterClassIds(req, models);
  if (!classes) return null;
  return require("crypto").createHash("sha1").update(classes.join(",")).digest("base64url").slice(0, 16);
};

/** /sync/pull's teacher fields: names only for a pupil. */
const teacherFieldsFor = (req) => isStudentCaller(req)
  ? "name role schoolId deletedAt createdAt updatedAt"
  : "name email role schoolId isActive mustResetPassword enrollmentNo staffNo deletedAt createdAt updatedAt";

/** Pupils: the roster as /sync/pull serves it; off the roster → a removal. */
const pupilRows = (rows) => {
  const { normaliseStudentForSync } = require("../controllers/sync.controller");
  const onRoster = (s) => s.status === "approved" && s.isActive === true && !s.deletedAt;
  return rows.map((s) => onRoster(s)
    ? normaliseStudentForSync(s)
    : { _id: String(s._id), id: String(s._id), schoolId: s.schoolId ?? null, deletedAt: s.deletedAt || s.updatedAt, updatedAt: s.updatedAt });
};

/**
 * Hard deletes the phone applies: subjects and assignments for everyone; pupils
 * for staff, a teacher only those of their roster classes (the tombstone keeps
 * the deleted pupil's class) — a pupil hears only of their own.
 */
const phoneTombstones = async (req, models) => {
  const roster = await teacherRosterClassIds(req, models);
  if (roster) {
    return { $or: [{ entity: { $in: ["subject", "teacherAssignment"] } }, { entity: "student", classId: { $in: roster } }] };
  }
  if (!isStudentCaller(req)) return { entity: { $in: ["subject", "teacherAssignment", "student"] } };
  const own = await models.Student.findOne(ownPupil(req)).select("_id").lean();
  const ids = [callerIdOf(req), own ? String(own._id) : null].filter(Boolean);
  return { $or: [{ entity: { $in: ["subject", "teacherAssignment"] } }, { entity: "student", docId: { $in: ids } }] };
};

/** A tombstone as the phone applies it: the removal row of the collection it belongs to. */
const TOMBSTONE_TARGET = { subject: "subjects", teacherAssignment: "assignments", student: "students" };
const tombstoneRows = (rows) => rows.map((t) => ({
  _id: t.docId, id: t.docId, collection: TOMBSTONE_TARGET[t.entity], schoolId: t.schoolId ?? null,
  deletedAt: t.deletedAt, updatedAt: t.updatedAt,
}));

/**
 * @type {Array<FeedEntry & { allow: Function, project?: Function, populate?: Function, transform?: Function, scopeKey?: Function }>}
 * allow(req, held) — who may have it (held: the caller's capabilities).
 * scopeKey(req, models) — a fingerprint of WHICH rows the scope admits; a
 *   cursor carrying another one is set aside (the collection is re-read).
 */
const PHONE_FEED = [
  { collection: "classes",  model: "Class",  allow: anyPhoneRole },
  { collection: "subjects", model: "Subject", allow: anyPhoneRole },
  { collection: "periods",  model: "Period", allow: anyPhoneRole },
  {
    collection: "teachers", model: "User", allow: anyPhoneRole,
    scope: () => ({ role: ROLES.TEACHER }),
    project: teacherFieldsFor,
    why: "Teacher names for the timetable; a pupil gets nothing else about an account.",
  },
  {
    collection: "assignments", model: "TeacherAssignment", allow: anyPhoneRole,
    populate: (q, req) => q
      .populate("teacher", isStudentCaller(req) ? "name" : "name email")
      .populate("class", "name")
      .populate("subject", "name"),
  },
  {
    collection: "students", model: "Student",
    // A pupil: their own row. A teacher: their roster classes. Other staff:
    // the school, as /sync/pull served them — each only with a capability to
    // read pupils at all.
    allow: (req, held) => isStudentCaller(req) || held.has("students.view") || held.has("students.viewTaught"),
    scope: async (req, models) => {
      if (isStudentCaller(req)) return ownPupil(req);
      const roster = await teacherRosterClassIds(req, models);
      return roster ? { classId: { $in: roster } } : {};
    },
    scopeKey: teacherRosterKey,
    transform: pupilRows,
    why: "A teacher's phone holds the pupils of the classes they teach or are form " +
         "master of (teacherRosterClassIds — owner decision 2026-11); the office " +
         "roles the whole roster. A change of classes restarts the teacher's cursor " +
         "(scopeKey), so a gained class's unchanged pupils arrive.",
  },
  {
    collection: "tombstones", model: "SyncTombstone", allow: anyPhoneRole,
    scope: phoneTombstones,
    postFilter: dropTombstonesOfLiveRows,
    transform: tombstoneRows,
  },
];

const phoneByCollection = new Map(PHONE_FEED.map((e) => [e.collection, e]));

// Invoked here, at the very bottom, rather than beside its definition: it reads
// required() and every const above, and calling it earlier put it in front of
// their initialisation — a temporal dead zone error at require time, which
// takes the whole server down on boot. Which is the intended failure mode for a
// misclassified model, but not for this.
assertEveryModelIsClassified();
assertHardDeletesAreTombstoned();

module.exports = {
  FEED,
  EXCLUDED,
  KNOWN_GAPS,
  STAFF_ROLES,
  required,
  satisfies,
  byCollection,
  PHONE_FEED,
  PHONE_ROLES,
  phoneByCollection,
  modelNames,
  assertEveryModelIsClassified,
  assertHardDeletesAreTombstoned,
  hardDeletedModels,
  scopes: { wholeSchool, taughtStudentsOnly, publishedUnlessAdmin, marksAsReadOnline },
  teacherRosterClassIds,
};
