// desktop/src/main/api/coverage.js
"use strict";

/**
 * What is answered offline, what cannot be, and what is still to do.
 *
 * ── Why this file exists rather than a list in somebody's head ─────────────
 *
 * The goal is every endpoint the console calls. There are 180 of them, so the
 * work is long, and the danger over a long mechanical job is that "not done yet"
 * and "cannot be done" blur into each other. Six months from now nobody
 * remembers which endpoints were considered and rejected and which were simply
 * never reached — and the difference matters, because one is a decision and the
 * other is a gap.
 *
 * So the endpoints that will never be mirrored are listed here WITH the reason,
 * and scripts/coverage.js reports the three numbers: answered, online-only, and
 * remaining. A batch of work moves items from the third to the first, and the
 * total is a figure you can check rather than a feeling.
 *
 * ── What makes something online-only ──────────────────────────────────────
 *
 * Not difficulty. Every entry below is one of three things:
 *
 *   the server is the point   authentication cannot happen on a machine with no
 *                             connection, whatever else it can do
 *   the data is not mirrored   the sync feed excludes it, for reasons recorded in
 *                             backend/src/config/syncFeed.js — and a handler
 *                             cannot answer from data that is not there
 *   it is a file              rendered PDFs, photos and attachments belong in a
 *                             file cache with its own size budget, not in a
 *                             document mirror
 */

/**
 * @typedef  {object} OnlineOnly
 * @property {string} endpoint  "METHOD /path", with :id for parameters.
 * @property {string} because   Why, in terms somebody can act on or overturn.
 */

/** @type {OnlineOnly[]} */
const ONLINE_ONLY = [
  // ── Writing staff, and changing what somebody may do ────────────────────
  //
  // Recorded in check-desktop-parity.js and now here, where the census counts
  // it. Handlers for all five of these were written and none of them ever ran
  // — they returned a response body where the write layer expects a document
  // descriptor, so the store threw and the request went to the network, which
  // from outside is indistinguishable from a decline.
  {
    endpoint: "POST /admin/teachers",
    because:
      "The server mints a temporary password, stores its hash and emails it. " +
      "A locally-created teacher would have no password at all, so the account " +
      "could not be signed into while the screen said it had been created.",
  },
  {
    endpoint: "PUT /admin/teachers/:id",
    because:
      "An email change re-sends credentials. Same reason as the create: the " +
      "screen would report an email that was never sent.",
  },
  {
    endpoint: "DELETE /admin/teachers/:id",
    because:
      "Deactivating a member of staff revokes their access to the school's " +
      "records. \"Removed\" on the screen while the account still signs in is " +
      "the one thing that button must never mean.",
  },
  {
    endpoint: "POST /admin/teachers/:id/reset-password",
    because:
      "The server generates the password, hashes it and emails it. A locally " +
      "invented one would not match the stored hash.",
  },
  {
    endpoint: "PUT /admin/permissions/:role",
    because:
      "It changes what somebody may do. Applied locally, the console would " +
      "start offering actions the server has not authorised — and if the " +
      "queued request is then refused, it offered them on the strength of " +
      "nothing.",
  },

  // ── The server is the point ─────────────────────────────────────────────
  {
    endpoint: "POST /auth/login",
    because:
      "Signing in IS reaching the server. A local database cannot verify a " +
      "password it does not hold, and holding one would mean a credential at " +
      "rest on a shared office machine. Somebody must sign in once while online; " +
      "after that the session is what the sync loop uses.",
  },
  {
    endpoint: "POST /auth/refresh",
    because: "As login: a new token can only come from the server that issues them.",
  },
  {
    endpoint: "POST /auth/change-password",
    because:
      "The password lives on the server and the change has to be verified there. " +
      "Queueing it would leave a person believing their password had changed " +
      "while the old one still worked.",
  },
  {
    endpoint: "POST /auth/logout",
    because:
      "Clearing the local session does not need the server and already happens " +
      "locally; the request itself is the server-side half and is not worth " +
      "queueing — a logout replayed hours later tells the server nothing useful.",
  },

  // ── The data is not mirrored ────────────────────────────────────────────
  //
  // Each of these sits on a collection syncFeed.js excludes, and the exclusion
  // is where the reasoning lives. Repeated here only as far as needed to explain
  // the consequence.
  // GET /messages/conversations, /conversations/:id, /conversations/:id/messages
  // and POST /conversations/:id/messages are answered by handlers/messages.js
  // (a read-through cache of what the server showed this account, and sends
  // queued) — see PARTIAL for what still goes to the network.
  {
    endpoint: "GET /messages/audit/conversations",
    because:
      "Reading a thread one is not part of, which messages.audit gates and the " +
      "server records. An audit that a local mirror could satisfy silently would " +
      "not be an audit.",
  },
  {
    endpoint: "GET /messages/recipients",
    because:
      "Who may be written to, computed from the messaging policy rather than " +
      "stored — so there is nothing to mirror.",
  },
  {
    endpoint: "POST /messages/conversations/direct",
    because:
      "Starting a conversation. Who may be written to is the server's policy, " +
      "and the conversation does not exist until the server makes it — a local " +
      "one would be a thread nobody else can see. The page says it needs a " +
      "connection (NeedsInternet) rather than letting it be tried.",
  },
  {
    endpoint: "POST /messages/conversations/:id/read",
    because:
      "A read receipt. Queued, it would sit in the one strict-order outbox, and " +
      "a 404 for a thread somebody has since left would block every fee and " +
      "mark behind it. Offline it fails silently (the page ignores it) and the " +
      "next one sent online carries the newest seq — the server takes the max.",
  },
  {
    endpoint: "POST /messages/:id/reactions",
    because:
      "A toggle on a message: replayed after somebody else's toggle it would " +
      "undo theirs. Not worth queueing.",
  },
  {
    endpoint: "DELETE /messages/:id",
    because:
      "Deleting a sent message is the server's to confirm: the screen saying " +
      "\"deleted\" while the parent can still read it is the wrong way round.",
  },
  {
    endpoint: "POST /messages/conversations/:id/attachments",
    because: "An upload. Files are not in the document mirror.",
  },
  {
    endpoint: "GET /documents/verifications",
    because:
      "DocumentVerification is excluded from the feed: these records are reached " +
      "by their own unauthenticated route and are the public check on a printed " +
      "document, so a stale local copy is worse than none.",
  },
  {
    endpoint: "POST /documents/verifications/:id/revoke",
    because:
      "Revoking a document's validity. The whole value of a revocation is that it " +
      "takes effect where the document is checked, which is the server — a " +
      "revocation waiting in a queue is a document still passing verification.",
  },
  {
    endpoint: "POST /documents/verifications/:id/restore",
    because: "As revoke: the effect is at the point of verification, not here.",
  },
  {
    endpoint: "GET /documents/guardian-access",
    because:
      "The list of who may see which pupil. GuardianAccess is excluded from the " +
      "feed in terms that settle this endpoint too: a stale mirrored copy of an " +
      "access grant is the one kind of staleness that must not happen. A handler " +
      "cannot answer from a collection this machine does not hold, and answering " +
      "with an empty list would read as 'nobody has access', which is a sentence " +
      "somebody would act on.",
  },
  {
    endpoint: "POST /documents/guardian-access",
    because:
      "Issuing access to a child's records. Queued, it would tell the office a " +
      "guardian can see their child while the server has never heard of the " +
      "grant — and the guardian, being told, would try. The same reasoning " +
      "already declines revoking a document's validity and withdrawing access: " +
      "the effect is at the point where it is checked, which is the server.",
  },
  {
    endpoint: "PUT /documents/guardian-access/:id",
    because:
      "GuardianAccess is excluded from the feed for exactly this reason: a stale " +
      "mirrored copy of who may see a child's records is the one kind of " +
      "staleness that must not happen.",
  },
  {
    endpoint: "DELETE /documents/guardian-access/:id",
    because: "As above — withdrawing access must not wait in a queue.",
  },
  {
    endpoint: "GET /admin/action-items",
    because:
      "The overdue-fees item includes the number of families, derived from " +
      "GuardianAccess. That collection is deliberately not mirrored, and " +
      "shared guardian names, emails or phone numbers are not a safe substitute; " +
      "a partial bell would hide school actions or miscount families.",
  },
  {
    endpoint: "GET /sync/overwrites/mine",
    because:
      "SyncOverwrite is an instruction for one specific device, not state to " +
      "mirror. Its result must come from the server rather than a stale local copy.",
  },
  {
    endpoint: "GET /explorations/activities",
    because:
      "The response combines the shipped catalog with active school-added " +
      "activities. ExplorationActivity is deliberately excluded from the sync " +
      "feed, so a local answer could silently omit activities the school added.",
  },
  {
    endpoint: "GET /students/:id/history",
    because:
      "StudentChangeLog contains previous values of sensitive pupil fields and " +
      "is deliberately not mirrored. The change history must be fetched from " +
      "the server rather than reconstructed from the current student row.",
  },
  {
    endpoint: "GET /teacher/my-classes",
    because:
      "The server derives this list from a teacher's assignments and subjects. " +
      "The sync feed deliberately does not mirror those collections to teacher " +
      "accounts, so the exact assigned-class list is unavailable offline.",
  },
  {
    endpoint: "GET /gate/authorizations",
    because:
      "GateAuthorization is deliberately excluded from the sync feed; access " +
      "grants must be read from the server rather than a potentially stale copy.",
  },
  {
    endpoint: "GET /gate/history",
    because:
      "GateEvent is deliberately excluded from the sync feed because scans are " +
      "live safeguarding records; the history must come from the server.",
  },
  {
    endpoint: "GET /gate/search",
    because:
      "Gate search is authorized by gate.scan, not the student-roster permission. " +
      "The device cannot assume it has the student fields needed to reproduce the search.",
  },
  {
    endpoint: "GET /gate/snapshot",
    because:
      "The snapshot includes GateAuthorization rows, which are deliberately not " +
      "mirrored; an offline snapshot could miss a revoked or newly-issued pass.",
  },
  {
    endpoint: "GET /gate/verify/:id",
    because:
      "Verification combines the student's gate card with live fee-compliance " +
      "facts. The gate.verify capability does not guarantee those source rows " +
      "are present in this machine's mirror.",
  },
  {
    endpoint: "POST /gate/authorizations",
    because:
      "Issuing a pass changes a safeguarding grant that is deliberately not " +
      "mirrored; it must not appear successful before the server records it.",
  },
  {
    endpoint: "POST /gate/authorizations/:id/revoke",
    because:
      "Revocation must take effect on the server immediately. GateAuthorization " +
      "is deliberately not mirrored, so a local queued revoke could leave a " +
      "pass active while the screen says it was withdrawn.",
  },
  {
    endpoint: "POST /gate/scan",
    because:
      "The server deduplicates scans, records live GateEvent history, and may " +
      "notify a guardian. A queued local success cannot reproduce those effects " +
      "or the server's compliance response.",
  },
  {
    endpoint: "GET /templates/layout",
    because:
      "The layout is stored in ReportTemplateVersion, a collection the sync " +
      "feed deliberately excludes; it cannot be reconstructed from templates.",
  },
  {
    endpoint: "GET /templates/layout/versions",
    because:
      "ReportTemplateVersion is deliberately excluded from the sync feed, so " +
      "version history must be fetched from the server.",
  },
  {
    endpoint: "PUT /templates/layout",
    because:
      "Updating the layout creates immutable ReportTemplateVersion history, " +
      "which this machine does not mirror and cannot safely version locally.",
  },
  {
    endpoint: "POST /templates/presets/:id/use",
    because:
      "Applying a preset writes the server's built-in report HTML and CSS into " +
      "a template. Those layout assets are not shared with the desktop, so it " +
      "cannot create the same template locally.",
  },
  {
    endpoint: "GET /insights/pilot",
    because:
      "IntelligencePilot is deliberately excluded from the sync feed so each " +
      "validation exercise has one authoritative record on the server.",
  },
  {
    endpoint: "GET /insights/pilot/:id/report",
    because:
      "The report reads the server-only IntelligencePilot record and its " +
      "validation findings; neither is mirrored to classroom devices.",
  },
  {
    endpoint: "GET /insights/pilot/evidence",
    because:
      "Pilot evidence is scoped to the server-only IntelligencePilot record; " +
      "the pilot's authoritative evidence set is not mirrored.",
  },
  {
    endpoint: "GET /insights/pilot/history",
    because:
      "Pilot history is server-owned validation state. IntelligencePilot is " +
      "deliberately excluded from the sync feed.",
  },
  {
    endpoint: "GET /insights/pilot/preflight",
    because:
      "Preflight evaluates the server's current validation-pilot state; " +
      "IntelligencePilot is deliberately not mirrored.",
  },
  {
    endpoint: "PATCH /insights/pilot/:id",
    because:
      "Changing a validation pilot mutates its single server-owned record; " +
      "IntelligencePilot is deliberately excluded from the sync feed.",
  },
  {
    endpoint: "PATCH /insights/pilot/:id/findings/:id",
    because:
      "A finding changes the server-owned validation record, which is not " +
      "mirrored. Offline edits could conflict with the official pilot decision.",
  },
  {
    endpoint: "POST /insights/pilot",
    because:
      "A validation pilot is the one authoritative server-side exercise, not " +
      "a classroom record; IntelligencePilot is deliberately not mirrored.",
  },
  {
    endpoint: "POST /insights/pilot/:id/findings",
    because:
      "Pilot findings belong to the server-owned validation record; that record " +
      "is deliberately excluded from the sync feed.",
  },
  {
    endpoint: "GET /insights/student/:id/development-plans",
    because:
      "DevelopmentPlan is deliberately excluded from the sync feed because it " +
      "contains pupil reflections, adaptations and constraints; plans are read online.",
  },
  {
    endpoint: "POST /insights/student/:id/development-plans",
    because:
      "Creating a plan writes to DevelopmentPlan, which is deliberately not " +
      "mirrored; an offline plan cannot be read back with the server's viewer policy.",
  },
  {
    endpoint: "PATCH /insights/student/:id/development-plans/:id",
    because:
      "Plan actions update DevelopmentPlan, which is deliberately excluded from " +
      "the sync feed and cannot be safely edited from a stale local copy.",
  },
  {
    endpoint: "POST /insights/student/:id/development-plans/:id/milestones/:id",
    because:
      "Milestone transitions mutate DevelopmentPlan, a deliberately unmirrored " +
      "record with pupil reflections and constraints.",
  },
  {
    endpoint: "POST /insights/student/:id/development-plans/:id/review",
    because:
      "A plan review changes the server-owned DevelopmentPlan record and relies " +
      "on its current system assessment; that record is deliberately not mirrored.",
  },
  {
    endpoint: "GET /insights/student/:id/profile",
    because:
      "The response includes the pupil's prior StrengthProfileSnapshot history, " +
      "which the sync feed deliberately excludes.",
  },
  {
    endpoint: "GET /insights/student/:id/profile/changes",
    because:
      "Comparing with the prior profile requires StrengthProfileSnapshot rows, " +
      "which are deliberately not mirrored.",
  },
  {
    endpoint: "GET /insights/student/:id/development",
    because:
      "Development history is built from dated StrengthProfileSnapshot rows; " +
      "that longitudinal record is deliberately kept on the server.",
  },
  {
    endpoint: "GET /insights/student/:id/development/guidance",
    because:
      "Guidance depends on the dated development history in StrengthProfileSnapshot, " +
      "which the sync feed deliberately excludes.",
  },
  {
    endpoint: "GET /insights/student/:id/learning-changes",
    because:
      "The comparison and timeline use LearningEvidenceSnapshot history, which " +
      "is deliberately not mirrored.",
  },
  {
    endpoint: "POST /insights/student/:id/learning-evidence/rebuild",
    because:
      "Rebuilding persists an immutable LearningEvidenceSnapshot; that record " +
      "is deliberately excluded from the sync feed.",
  },
  {
    endpoint: "POST /insights/student/:id/profile/rebuild",
    because:
      "Rebuilding persists an immutable StrengthProfileSnapshot, which the " +
      "sync feed deliberately excludes.",
  },
  {
    endpoint: "POST /insights/student/:id/profile/snapshot",
    because:
      "Taking a profile snapshot writes server-owned longitudinal history; " +
      "StrengthProfileSnapshot is deliberately not mirrored.",
  },
  {
    endpoint: "GET /insights/student/:id/explorations",
    because:
      "The response applies the pupil's sharing choices to ExplorationReflection. " +
      "Those private reflections are deliberately excluded from the sync feed.",
  },
  {
    endpoint: "GET /super-admin/audit",
    because:
      "AuditLog is deliberately excluded from every device mirror; platform " +
      "audit history must be read from its authoritative server-side store.",
  },
  {
    endpoint: "GET /super-admin/intelligence/calibration",
    because:
      "Calibration includes the server-only IntelligencePilot records, which " +
      "are deliberately excluded from the sync feed.",
  },
  {
    endpoint: "GET /insights/review-cases",
    because:
      "The review queue consumes server-owned IntelligenceAnalysisRun reports, " +
      "which are deliberately not mirrored; this surface reads the current run online.",
  },
  {
    endpoint: "GET /super-admin/admins",
    because:
      "Platform administrator accounts are global records. A super_admin has " +
      "no school-local sync scope, so this directory is not present on the device.",
  },
  {
    endpoint: "GET /super-admin/dashboard",
    because:
      "This dashboard aggregates every school's platform data. Super-admin " +
      "sessions have no school-local sync scope, so the complete cohort is absent offline.",
  },
  {
    endpoint: "GET /super-admin/filters",
    because:
      "The platform filter options span all schools and years; a super_admin " +
      "has no school-local sync scope from which to build them.",
  },
  {
    endpoint: "GET /super-admin/performance",
    because:
      "The comparison aggregates schools across the platform, while the desktop " +
      "sync scope is school-local and unavailable to a super_admin session.",
  },
  {
    endpoint: "GET /super-admin/schools",
    because:
      "The school directory and its cross-school counts are platform data. A " +
      "super_admin has no school-local sync scope, so the directory is not mirrored.",
  },
  {
    endpoint: "GET /super-admin/schools/:id",
    because:
      "The school detail joins platform-wide staff and audit data; those sources " +
      "are not available in a super_admin's schoolless local sync scope.",
  },
  {
    endpoint: "PATCH /super-admin/admins/:id",
    because:
      "Platform administrator account changes require the live control plane and " +
      "its audit trail; neither is part of school-local sync.",
  },
  {
    endpoint: "PATCH /super-admin/schools/:id",
    because:
      "Changing a school's platform identity must update the authoritative " +
      "school record and platform audit trail, not a local school mirror.",
  },
  {
    endpoint: "POST /super-admin/admins",
    because:
      "Creating a platform administrator is a global account operation with " +
      "credential delivery and audit requirements; it cannot be queued offline.",
  },
  {
    endpoint: "POST /super-admin/admins/:id/reset-password",
    because:
      "The server generates, hashes and emails the new credential. A local " +
      "password cannot match the platform account.",
  },
  {
    endpoint: "POST /super-admin/schools",
    because:
      "Creating a school also initializes server-side school services and audit " +
      "records; those platform operations are not available in the local mirror.",
  },
  {
    endpoint: "POST /super-admin/schools/:id/activate",
    because:
      "Activation changes whether the platform serves the school. It must take " +
      "effect on the authoritative server rather than wait in an offline queue.",
  },
  {
    endpoint: "POST /super-admin/schools/:id/deactivate",
    because:
      "Deactivation is the platform's immediate sign-in and service off-switch; " +
      "a queued local action would leave the school active while reporting otherwise.",
  },
  {
    endpoint: "POST /super-admin/schools/:id/enter",
    because:
      "Entering a school is a live platform context operation and records an " +
      "audit event; it has no local state to replay.",
  },

  // ── It is a file ────────────────────────────────────────────────────────
  {
    endpoint: "PUT /documents/student-photo/:id",
    because:
      "An image upload. Files belong in a cache with its own size budget rather " +
      "than in the document mirror, and nothing has built that yet.",
  },
  {
    endpoint: "DELETE /documents/student-photo/:id",
    because: "As above — the photo store is not mirrored.",
  },
  {
    endpoint: "GET /exports/:id",
    because:
      "A generated spreadsheet, produced server-side from a query. Reproducing " +
      "the file format offline is a second implementation of an export, and the " +
      "screens that offer it can say it needs a connection.",
  },
  // ── Deciding an approval ────────────────────────────────────────────────
  //
  // The one place in this application where "queued" would be an outright lie
  // about what has happened.
  {
    endpoint: "POST /approvals/:id/approve",
    because:
      "Approving does not record a decision, it APPLIES one: a per-kind applier " +
      "in services/approvals.service creates the refund payment, lets the pending " +
      "expense count, puts the waiver on the charge. Queueing it would show " +
      "'approved' to a head teacher while the money had not moved and the person " +
      "waiting had not been answered. It also has a state no local copy can " +
      "reproduce — the decision is saved BEFORE the effect is attempted, so a " +
      "failed apply leaves a request genuinely approved and genuinely not applied, " +
      "and collapsing those two facts into one hides whichever is dropped.",
  },
  {
    endpoint: "POST /approvals/:id/reject",
    because:
      "As approve. A refusal is an answer somebody is waiting for, and one that " +
      "leaves this machine in four hours has not been given. The four-eyes rule " +
      "the endpoint enforces — you may not decide what you raised — is the point " +
      "of the whole feature, and its authority is the server's.",
  },

  {
    endpoint: "POST /fees/structures/:id/apply",
    because:
      "Raising the term's charges: one row per pupil per item on the price list, " +
      "so a school of five hundred on a five-item structure is two and a half " +
      "thousand documents from one request, every one of them provisional until " +
      "the request lands. " +
      "That size alone would not settle it. FeeCharge has a unique index on " +
      "(studentId, structureId, code, term), which is a genuine natural key — " +
      "so the derived-id treatment in shared/attendance.js would apply here and " +
      "would make a replay safe by construction. What does settle it is the " +
      "ANSWER: the endpoint reports how many charges it raised and how many it " +
      "skipped, and skipped means 'already on the server'. A machine that has " +
      "not synced cannot know that number, and a bursar reading '0 skipped' " +
      "where the server would have said '500 skipped' has been told the term was " +
      "billed when it was billed twice over. " +
      "Worth revisiting if the endpoint is ever given a client-supplied id " +
      "scheme AND an answer that does not depend on the server's prior state.",
  },

  // ── Reminders and late fees ─────────────────────────────────────────────
  //
  // GET /fees/penalties and GET /fees/reminders are now handled locally:
  // grace-period arithmetic and candidate lists are computed from the mirror.
  // POST /fees/reminders and POST /fees/penalties remain online-only because
  // they act on the result (sending messages, raising charges).
  {
    endpoint: "POST /fees/reminders",
    because:
      "Sending them. Queueing this would be the worst kind of wrong: a bursar " +
      "presses send, sees the list go out, and the messages actually leave four " +
      "hours later — by which time some of those families have paid at the " +
      "counter. A reminder that visibly did not send beats one that sends late.",
  },
  {
    endpoint: "POST /fees/penalties",
    because:
      "Raising them: money added to families' bills, one charge per student, " +
      "from the computation above. An unbounded number of documents from one " +
      "request, and every one of them is a real amount somebody has to pay.",
  },

  {
    endpoint: "GET /insights/student/:id/intelligence-summary",
    because:
      "Stage 17's deterministic synthesis over every intelligence layer at " +
      "once — plans, interventions, reviews and explorations included, none of " +
      "which the mirror holds. The engine beneath it is pure and shared, but " +
      "the picture it reads is assembled on the server from records that " +
      "are read online by design.",
  },
  {
    endpoint: "POST /insights/student/:id/explain",
    because:
      "An explanation, optionally narrated by a model provider the server " +
      "alone is configured with. The deterministic answer needs the same " +
      "server-side picture as the summary; the narration needs the network. " +
      "Neither is a write.",
  },
  {
    endpoint: "POST /insights/student/:id/ask",
    because: "The same pipeline as explain, for an open question.",
  },

  {
    endpoint: "GET /insights/early-warning",
    because:
      "The early-warning list, computed by services/earlyWarning.service across " +
      "attendance, marks and fees. Real logic rather than a shape — and a wrong " +
      "answer here names a child as at risk who is not, or misses one who is.",
  },

  /*
   * ── The student intelligence stack is NOT here any more ─────────────────
   *
   * GET /insights/class/:id, GET /insights/student/:id/guidance and
   * GET /interventions/:id/evidence were listed here as online-only, with the
   * reason that the rows were mirrored but the ENGINE was not — and a second
   * copy of the sequence ordering, the CA exclusion, the absence and exemption
   * rules and the school's grade-band threshold would eventually disagree with
   * the report card about the same child.
   *
   * The engine moved to shared/intelligence/, which is what that note asked
   * for. handlers/intelligence.js now answers all three from the mirror by
   * calling the identical functions the server calls, so there is no second
   * implementation to drift. scripts/check-shared-intelligence.js asserts the
   * identity rather than the resemblance.
   *
   * One case still declines and falls through deliberately: an empty class.
   * A teacher's mirror holds only the pupils they teach, so "no pupils here"
   * and "not your class" are indistinguishable locally while the server answers
   * 200 and 403. Rather than guess, the handler asks. That is the existing rule
   * of this file — a mirror that answers differently from the server is worse
   * than one that says it cannot.
   */

  // ── Pupil records: the writes that carry a credential or a minted number ──
  //
  // The record writes themselves — suspend, restore, move, reject,
  // withdraw — ARE answered offline, in writes/students.js. What remains here
  // is the part of the lifecycle that only the server can do honestly.
  {
    endpoint: "POST /students",
    because:
      "Enrolling a pupil mints two things the desk cannot mint: the enrollment " +
      "number, derived atomically across BOTH student collections so two " +
      "approvals never collide — writes/students.js already declines to queue " +
      "the renumber route for exactly this reason — and the temporary password " +
      "the response carries, which the office hands to the parent as the child's " +
      "login. A local answer would show a credential the server will replace.",
  },
  {
    endpoint: "PUT /admin/students/:id/approve",
    because:
      "Approval creates the student's login, enrollment number and fees, then " +
      "emails the temporary password. These effects and the credentials exist " +
      "only after the server completes the approval, so the desktop must require " +
      "a connection rather than show a success for a pending queue entry.",
  },
  {
    endpoint: "POST /students/:id/reset-password",
    because:
      "As change-password: the credential lives on the server and only the " +
      "server can issue its replacement. The screen shows the new password so " +
      "somebody can pass it on — an offline answer would show one that does " +
      "not work.",
  },
  {
    endpoint: "POST /admin/students",
    because:
      "DEAD CALL, recorded so it does not read as backlog: no POST /students " +
      "route exists under /api/admin — the admin router has approve, reject, " +
      "suspend, restore, move, delete and renumber only. The console's create " +
      "answers 404 today. The real enrollment endpoint is POST /students, " +
      "listed above. If the endpoint is ever written, its home decision is the " +
      "same one — the credential travels in the response.",
  },
  {
    endpoint: "PUT /admin/students/:id",
    because:
      "DEAD CALL, recorded so it does not read as backlog: the admin router has " +
      "no update route for a pupil — the console's edit answers 404 today, and " +
      "the pupil-self routes in students.routes.js are photo and profile only. " +
      "Mirroring a 404 would be a second implementation of nothing. If the " +
      "update endpoint is written with a tenancy check like its siblings, it is " +
      "a natural offline write: every field it would edit lives in the mirror.",
  },
  // REMOVED: POST /admin/timetable — now handled offline in writes/timetable.js
{
    endpoint: "GET /results/:id/student/:id/reportcard",
    because:
      "The report-card payload is the input to the single shared rendering " +
      "engine — the same coefficients, weighted averages and positions that " +
      "the HTML and PDF paths run. An offline copy of it is a second " +
      "implementation of the computation a child's grade depends on, and no " +
      "console screen consumes it directly: the cards page asks for the " +
      "rendered HTML, which is the next entry.",
  },
  {
    endpoint: "GET /results/:id/student/:id/reportcard/html",
    because:
      "The printable card is the shared template engine (school template or " +
      "built-in layout), the QR verification strip, and an archive to " +
      "GeneratedReport — the single document a parent holds. A subtly " +
      "different render from a local engine is exactly the drift this mirror " +
      "exists to avoid, and printing a wrong grade is worse than the page " +
      "asking for a connection.",
  },
  {
    endpoint: "POST /results/:id/student/:id/reportcard/reissue",
    because:
      "Reissuing re-renders through the same engine and deliberately " +
      "supersedes an archived document a parent may already hold — an " +
      "admin-only act that records who did it. Both the render and the " +
      "supersede need the server; a local answer would forge the record.",
  },

  // ── Office accounts and the profile: credentials and authority ──────────
  //
  // The settings screens' writes for the office accounts are the two kinds of
  // never-offline: credentials the server invents, and authority the screen can
  // claim but only the server can revoke. Both reading handlers — the accounts
  // list and the analytics summary — ARE answered offline; it is the writes
  // that stay online.
  {
    endpoint: "POST /admin/settings/admins",
    because:
      "Creates an office account, emails a temporary password only the " +
      "server can invent, and answers with that password so the office can " +
      "hand it on. A locally invented one is a credential that will not " +
      "work, written on a piece of paper; and 'email sent' on the screen is " +
      "a claim only the server can make true.",
  },
  {
    endpoint: "POST /admin/settings/admins/:id/reset-password",
    because:
      "Same two facts as the create: only the server can invent the " +
      "replacement password, and the reply that says it went out by email " +
      "has to be real. The account also signs in with this password from " +
      "other machines, which a local answer would not know about.",
  },
  {
    endpoint: "DELETE /admin/settings/admins/:id",
    because:
      "Removing an admin revokes access to the school's records from every " +
      "machine at once. 'Removed' on the screen while the account still " +
      "signs in for the rest of the afternoon is exactly what that button " +
      "must never mean. Deactivation is a plain, idempotent write — which " +
      "is why it is tempting — and authority changes are only real when the " +
      "server has applied them.",
  },
  {
    endpoint: "PUT /admin/settings/profile",
    because:
      "The email uniqueness check is a query over every User in the " +
      "deployment, and the mirror holds only this school's people. A " +
      "locally-passed check can still collide with another school's account " +
      "on replay, leaving the queue parked on a 409 the screen never saw " +
      "coming.",
  },

  // ── Permissions: the definitions are code ─────────────────────────────────
  //
  // GET /admin/permissions serves the full permission matrix: a static defs
  // list (backend/src/config/permissions.js, 300+ lines) plus the effective
  // grants per role computed from the School document's overrides. The defs
  // are code, not data — replicating them here would be a second source of
  // truth that drifts when a developer adds a permission. The screen that
  // consumes this endpoint is admin-only and rare enough to be online-only.
  {
    endpoint: "GET /admin/permissions",
    because:
      "The permission definitions are code in backend/src/config/permissions.js " +
      "(300+ lines of structured data). Replicating them here would be a second " +
      "source of truth that drifts whenever a developer adds a permission. " +
      "The permissions screen is admin-only and infrequent.",
  },
  {
    endpoint: "PUT /admin/permissions/:id",
    because:
      "Same as the read: the write applies overrides against the defs list. " +
      "The server's permissions.service is the authority on what each role may " +
      "hold, and granting a permission the local copy does not know about " +
      "would silently succeed and then be undone by the next pull.",
  },

  // ── Periods: backend generates ids ────────────────────────────────────────
  //
  // POST /admin/classes, /admin/subjects and /admin/assignments used to be here
  // for this reason too. The note asked for a backend change rather than a
  // local workaround, and it was made: all three now take the client's id as
  // _id and answer a replay with the existing row, on the same terms POST
  // /exams already offered. POST /admin/periods is the one that still does not.
  {
    endpoint: "POST /admin/periods",
    because:
      "The backend always generates _id via uuidv4() and does not accept " +
      "req.body._id. A locally-invented id would not survive the server's " +
      "own insert, and the outbox would settle the document under a wrong id. " +
      "The fix is the same backend change made for classes, subjects and " +
      "assignments, not a local workaround.",
  },

  // ── Announcements create: teacher-class authorization ─────────────────────
  {
    endpoint: "POST /announcements",
    because:
      "Creating an announcement requires authorizing the teacher against " +
      "TeacherAssignment to confirm they teach the selected class. That " +
      "lookup may not be on every machine (it requires users.manage to " +
      "mirror), and a wrong authorization is worse than a decline.",
  },
  // POST /announcements/read-all is NOT handled offline. It marks every unread
  // announcement in the school read in one request against an unbounded number
  // of documents. The write contract cannot express this honestly: `also` would
  // carry every announcement in the school, freezing the pull cursor for the
  // whole collection behind one queue entry. The `marked` count is also computed
  // from the server's state at REPLAY time, so the number shown is not what the
  // school records. See writes/announcements.js for the full reasoning.
  {
    endpoint: "POST /announcements/read-all",
    because:
      "One request against an unbounded number of documents. The write " +
      "contract cannot express this honestly: `also` would carry every " +
      "announcement, freezing the pull cursor. The `marked` count is " +
      "computed from the server's state at REPLAY time.",
  },

  // ── Intelligence: inputs and history the feed deliberately omits ─────────
  {
    endpoint: "GET /insights/student/:id/consistency",
    because:
      "This is a live-versus-offline calibration report, not a pupil reading. " +
      "It also compares development histories kept in StrengthProfileSnapshot, " +
      "which the feed deliberately excludes.",
  },
  {
    endpoint: "GET /insights/student/:id/evidence",
    because:
      "The strength profile includes learning evidence from Quiz and QuizAttempt; " +
      "both are part of the deliberately excluded QuizModule feed entry, so the " +
      "local evidence list would be incomplete.",
  },
  {
    endpoint: "GET /insights/student/:id/learning-evidence",
    because:
      "The reading joins Homework, marks, attendance and QuizModule attempts. " +
      "QuizModule (including answers and attempts) is deliberately not mirrored.",
  },
  {
    endpoint: "GET /insights/student/:id/strengths",
    because:
      "The profile fuses learning evidence from QuizModule with academic and " +
      "exploration records; QuizModule is deliberately excluded from sync.",
  },
  {
    endpoint: "GET /insights/student/:id/interventions",
    because:
      "Its triggers and proposals depend on development history in " +
      "StrengthProfileSnapshot, an intentionally unmirrored longitudinal record.",
  },
  {
    endpoint: "POST /insights/reviews",
    because:
      "The route verifies the judgement against the live engine case and stamps " +
      "the open pilot. IntelligencePilot is excluded from sync, so a local " +
      "review could be attached to the wrong validation run.",
  },
  {
    endpoint: "POST /insights/student/:id/interventions",
    because:
      "A proposal must match a trigger supported by the pupil's development " +
      "history, which reads excluded StrengthProfileSnapshot rows.",
  },
  {
    endpoint: "POST /insights/student/:id/interventions/:id/review",
    because:
      "The saved outcome compares before/after development observations from " +
      "StrengthProfileSnapshot, which the feed deliberately excludes.",
  },
  {
    endpoint: "POST /explorations/:id/observation",
    because:
      "School-created ExplorationActivity definitions are excluded from sync. " +
      "The server uses their evidence rules when turning an observation into " +
      "ExplorationEvidence, which the local mirror cannot reproduce.",
  },
  {
    endpoint: "POST /explorations/:id/performance",
    because:
      "Performance criteria come from ExplorationActivity definitions, and " +
      "school-created activities are deliberately excluded from sync.",
  },
  {
    endpoint: "POST /term-results/compute",
    because:
      "The calculation resolves and persists an immutable AcademicPolicySnapshot " +
      "whose collection is excluded from sync; results also carry its hash, so " +
      "the desktop cannot authoritatively reproduce the policy-linked result.",
  },
  {
    endpoint: "POST /annual-results/compute",
    because:
      "The calculation resolves and persists an immutable AcademicPolicySnapshot " +
      "whose collection is excluded from sync; annual results carry its hash.",
  },

  // ── Templates: unknown token vocabulary ───────────────────────────────────
  //
  // ── Result unpublishing: excluded audit trail ────────────────────────────
  {
    endpoint: "POST /results/:id/unpublish",
    because:
      "Unpublishing writes both a ResultChangeLog and AuditLog entry. Those " +
      "history collections are excluded from sync, so a queued local change " +
      "could not produce the server's required audit record.",
  },
  {
    endpoint: "POST /term-results/unpublish",
    because:
      "Unpublishing writes an AuditLog entry, which is excluded from sync; " +
      "the server also validates the class and records the reason.",
  },
  {
    endpoint: "POST /annual-results/unpublish",
    because:
      "Unpublishing writes an AuditLog entry, which is excluded from sync, " +
      "and is refused while a draft or committed promotion run exists.",
  },
  {
    endpoint: "PATCH /fees/plans/:id",
    because:
      "A changed fee agreement is a new proposal that enters the server's " +
      "four-eyes approval queue and appends before/after history. Queueing a " +
      "local plan edit would bypass that approval.",
  },
  {
    endpoint: "POST /sync/overwrites/seen-all",
    because:
      "SyncOverwrite is device-specific conflict history and is deliberately " +
      "excluded from the mirror; the server marks only this user's unseen rows.",
  },
  {
    endpoint: "DELETE /admin/assignments/:id",
    because:
      "This endpoint hard-deletes a TeacherAssignment. The local write contract " +
      "can queue document upserts, not a deletion that must disappear from the mirror.",
  },
  {
    endpoint: "DELETE /admin/classes/:id",
    because:
      "Deleting a class also hard-deletes its subjects and teacher assignments. " +
      "The queued-write contract cannot represent that multi-collection deletion.",
  },
  {
    endpoint: "DELETE /admin/subjects/:id",
    because:
      "This endpoint hard-deletes a subject after checking for assignments; " +
      "the local write contract cannot send a hard deletion to the server.",
  },

  // ── Payroll: money moves ──────────────────────────────────────────────────
  //
  // Confirming or reversing a payroll payment is a real financial transaction.
  // The confirmation creates a payment record and may trigger disbursement;
  // the reversal creates a reversal payment. Both affect the school's actual
  // finances and must not be faked locally.
  {
    endpoint: "POST /finance/payroll/:id/confirm",
    because:
      "Confirming a payroll payment is a real financial transaction that " +
      "creates a payment record. The school's money moves when this lands.",
  },
  {
    endpoint: "POST /finance/payroll/:id/reverse",
    because:
      "Reversing a confirmed payroll payment is the same transaction in " +
      "reverse — it creates a reversal payment and adjusts balances. " +
      "Both must happen on the server.",
  },
  {
    endpoint: "POST /finance/payroll/generate",
    because:
      "Generating payroll computes amounts from salary scales and attendance, " +
      "which is server-side logic. The computed amounts must be authoritative.",
  },
  {
    endpoint: "PATCH /finance/payroll/:id/lines/:id",
    because:
      "Editing a draft payslip line changes the totals the run will be paid " +
      "from, and is refused server-side while an approval is pending — a state " +
      "only the server knows.",
  },
  {
    endpoint: "POST /finance/payroll/:id/lines/:id/exclude",
    because: "Same as editing a line: it moves the run's totals before payment.",
  },
  {
    endpoint: "POST /finance/payroll/:id/lines",
    because: "Same as editing a line: it moves the run's totals before payment.",
  },
  {
    endpoint: "POST /finance/payroll/:id/regenerate",
    because:
      "Recomputes the draft from salary scales and attendance, like generate. " +
      "A bursar cannot even mirror the scales.",
  },
  {
    endpoint: "POST /finance/payroll/:id/discard",
    because:
      "Frees the month for a new run under the server's one-live-run index; a " +
      "local discard could not promise the month is actually free.",
  },
  {
    endpoint: "POST /finance/payroll/:id/review/send",
    because:
      "Opens the staff review window with a deadline taken from the school's " +
      "setting, and staff then reach the run through the server alone.",
  },
  {
    endpoint: "POST /finance/payroll/:id/review/close",
    because:
      "Refused while any staff query is open, and staff queries are not " +
      "mirrored (syncFeed EXCLUDED PayrollQuery) — only the server can know.",
  },
  {
    endpoint: "POST /finance/payroll/:id/queries/:id/respond",
    because:
      "Answers a staff query, which is not mirrored, and accepting one moves " +
      "the run's totals before payment.",
  },
  {
    endpoint: "GET /finance/payroll/settings",
    because: "Read beside the setting's save, which is online-only.",
  },
  {
    endpoint: "PUT /finance/payroll/settings",
    because:
      "Changes how long every future staff review stays open; admin-only " +
      "(payroll.setSalary) and only meaningful with a connection to send runs.",
  },
  {
    endpoint: "GET /my-payroll",
    because:
      "A staff member's own lines and queries. Queries are not mirrored, and " +
      "the feed cannot limit payslips to their owner (syncFeed EXCLUDED " +
      "PayrollQuery), so this is answered by the server.",
  },
  {
    endpoint: "GET /my-payroll/form-options",
    because: "Only used to raise a query, which is online-only.",
  },
  {
    endpoint: "POST /my-payroll/lines/:id/queries",
    because:
      "Only allowed while the server's review window is open, and the bursar " +
      "sees it only once it lands; a locally-held query would let a run be " +
      "paid around it.",
  },
  {
    endpoint: "POST /my-payroll/queries/:id/withdraw",
    because: "Same as raising one: the query lives on the server.",
  },
  {
    endpoint: "POST /finance/payroll/:id/adjustments",
    because:
      "Opens a numbered adjustment run against a confirmed month. The number " +
      "and the one-open-adjustment rule are the server's.",
  },

  // ── Enrollment number: server-minted sequence ─────────────────────────────
  {
    endpoint: "POST /students/:id/enrollment-number",
    because:
      "The enrollment number is a sequential counter minted by the server " +
      "across both student collections to prevent collisions. A locally " +
      "invented number would conflict with the server's sequence.",
  },

  // ── Promotion runs: server-computed decisions ─────────────────────────────
  //
  // The generate, commit and reverse endpoints call promotion.service methods
  // that make complex decisions about every student in the school. The draft
  // DELETE is a simple operation on synced collections, but the other three
  // require the server's full view of the data.
  {
    endpoint: "POST /promotion/runs",
    because:
      "Generating a promotion run drafts decisions for every student based " +
      "on attendance, marks and class structure. This is server-side logic " +
      "that cannot be replicated locally.",
  },
  {
    endpoint: "POST /promotion/runs/:id/commit",
    because:
      "Committing a promotion run modifies Enrollment, Class and StudentStatus " +
      "for every student in the school. The server's transactional logic " +
      "ensures consistency across all these collections.",
  },
  {
    endpoint: "POST /promotion/runs/:id/reverse",
    because:
      "Reversing a committed run undoes the same complex modifications. " +
      "Must happen on the server to maintain data integrity.",
  },
  {
    endpoint: "DELETE /promotion/runs/:id",
    because:
      "HARD deletes on PromotionRun and PromotionDecision. A write here " +
      "can only put a row; there is no way to ask for one to be forgotten. " +
      "The feed only sends documents that exist, so a hard-deleted run " +
      "would sit in the local mirror for ever.",
  },

  // ── Documents and exports: files ──────────────────────────────────────────
  {
    endpoint: "GET /documents:id",
    because:
      "DocumentVerification is excluded from the feed: these records are " +
      "reached by their own unauthenticated route and are the public check " +
      "on a printed document. A stale local copy is worse than none.",
  },
  {
    endpoint: "GET /exports",
    because:
      "Listing generated exports. The files are not in the document mirror, " +
      "and the list is server-maintained.",
  },
];


/**
 * ── Endpoints that are answered offline EXCEPT in a named case ─────────────
 *
 * The count in scripts/coverage.js is per endpoint, so a handler that answers
 * most requests to a path and declines one shape counts as done — which is very
 * nearly true and, left unwritten, becomes a small lie that grows. Somebody
 * reading "answered offline" has no way to know a case falls through.
 *
 * Recorded here and reported, so the number stays a number you can check. A
 * decline is never a failure: the request goes over the network exactly as it
 * did before, and the screen behaves as it does today.
 */

/**
 * @typedef  {object} Partial
 * @property {string} endpoint  "METHOD /path", as in ONLINE_ONLY.
 * @property {string} except    The case that goes to the network.
 * @property {string} because   Why, in terms somebody can act on or overturn.
 */

/** @type {Partial[]} */
const PARTIAL = [
  {
    endpoint: "POST /exams",
    except:   "a create carrying a subjects array",
    because:
      "The endpoint then creates an ExamSubject per entry with ids it generates " +
      "itself — one request and several documents. This layer's write contract " +
      "is one row and one request, and rows written under ids the server will " +
      "not agree with are orphans. POST /exams/:examId/subjects adds them one " +
      "at a time and is queueable, so nothing is out of reach.",
  },
  {
    endpoint: "POST /exams/:id/subjects",
    except:   "one naming a subject or teacher whose row this machine does not hold",
    because:
      "The row stores the subject's name and the teacher's, read from two other " +
      "collections, and they are what a screen prints. The staff directory needs " +
      "users.manage to mirror, so a teacher's own machine does not hold it — and " +
      "an absent row is indistinguishable from no such person. Declining sends " +
      "the request out and lets the server resolve the name, rather than writing " +
      "a blank one that a later pull corrects.",
  },
  {
    endpoint: "GET /messages/conversations",
    except:   "offline, before this account has loaded the list once on this machine; a later page (before=)",
    because:
      "Not mirrored by the feed (syncFeed.js excludes Conversation), so the only " +
      "copy is what the server last showed THIS person here (handlers/messages.js). " +
      "With none there is nothing honest to show. Online it is the server's answer.",
  },
  {
    endpoint: "GET /messages/conversations/:id",
    except:   "offline, a conversation not in this account's cached list",
    because:  "As the list: answered from the copy of it.",
  },
  {
    endpoint: "GET /messages/conversations/:id/messages",
    except:   "offline, a thread never opened here by this account; an audit read is never kept",
    because:
      "As the list. An administrator auditing sees unredacted rows, which are not " +
      "kept on a shared machine.",
  },
  {
    endpoint: "POST /messages/conversations/:id/messages",
    except:   "offline, a conversation missing from this account's cached list, read-only or archived; any refusal online",
    because:
      "Queued only into a thread the server already gave this person. Online it " +
      "is sent directly, so a refusal (\"this school has not enabled …\") is " +
      "shown at once instead of blocking the queue. Uploading an attachment " +
      "stays online-only; sending one already uploaded queues like text.",
  },
  // The three structure creates. Answered here only under the id the client
  // chose (web/src/lib/clientId.ts) — without one the server mints it and a
  // local row would be an orphan. A repeat of the same id answers the row
  // already made, as the server does. Everything the server would refuse —
  // a name taken, a row this machine cannot see — goes to it to refuse.
  {
    endpoint: "POST /admin/classes",
    except:   "a body with no id; a name already taken; a form master this machine does not hold",
    because:
      "The server's 409 and 403 are its own to give, with its own message. A " +
      "teacher missing from this mirror is indistinguishable from no such teacher.",
  },
  {
    endpoint: "POST /admin/subjects",
    except:   "a body with no id; a class this machine does not hold; a name taken in that class; a coefficient out of range",
    because:  "As for classes: the server's refusals stay the server's.",
  },
  {
    endpoint: "POST /admin/assignments",
    except:   "a body with no id; a teacher, class or subject this machine does not hold; one that already exists",
    because:
      "As for classes. The bulk create (POST /admin/teacher-assignments/bulk) stays " +
      "online-only: the server mints an id for every row it makes.",
  },
  {
    endpoint: "PUT /academic-structure/:id/:id",
    except:   "a missing initial sync, a new year, fields other than terms, or a term change that would orphan an exam",
    because:
      "The local handler only edits an existing year's validated term layout. " +
      "Creating a year also seeds rules from prior years and school defaults; " +
      "other settings and unsupported shapes are left to the server.",
  },
  {
    endpoint: "PATCH /insights/student/:id/interventions/:id",
    except:   "a teacher or pupil session",
    because:
      "The local transition handler is admin-only. Teacher assignment scope is " +
      "not mirrored, and a pupil may act only on their own record.",
  },
  {
    endpoint: "POST /insights/student/:id/evidence",
    except:   "a teacher or pupil session",
    because:
      "The local writer records office evidence only. A teacher's class scope " +
      "and a pupil's own-profile mapping cannot be proven from the shared mirror.",
  },
  // REMOVED: PATCH /exams/:id/status — now fully handled offline including "published"
  {
    endpoint: "GET /fees/receipt/:id",
    except:   "a payment the server has confirmed — its official receipt is the server's",
    because:
      "Answered here only while the payment's create is still in the outbox, as a " +
      "receipt marked PROVISIONAL (handlers/receipts.js; the owner's decision that " +
      "provisional receipts may be printed before sync). Once the server has accepted " +
      "the payment, the official receipt is rendered by the server from its own record, " +
      "unmarked — a confirmed receipt printed from the mirror would be indistinguishable " +
      "from the official one while possibly disagreeing with it.",
  },
];

/**
 * ── Call sites whose ":id" is not an id ───────────────────────────────────
 *
 * The register screens call `${BASE}/${kind}` and `${BASE}/${kind}/roster`,
 * where kind is the literal "students" or "teachers" — one screen, two
 * collections. The path parser in scripts/coverage.js cannot know that: it turns
 * every template hole into ":id", so those calls arrive as "/attendance/:id"
 * and "/attendance/:id/roster".
 *
 * Which made the count wrong in BOTH directions at once. The two real endpoints
 * were listed as one line of backlog, and the handler answering
 * /attendance/students matched nothing, so implementing it credited nothing —
 * GET /api/attendance/students had been answered offline for weeks and the
 * report had never counted it.
 *
 * Declared here so the expansion is a stated assumption rather than a guess
 * inside the parser. A family lists the segment position and the literals it can
 * take; the report expands the call sites against it, so the backlog names
 * "/attendance/teachers" rather than something no route could ever match.
 */

/**
 * @typedef  {object} Family
 * @property {string}   prefix   The path up to the composed segment.
 * @property {string[]} values   Every literal that segment can be.
 * @property {string}   because  Why the parser cannot see this.
 */

/** @type {Family[]} */
const PARAMETERISED = [
  {
    prefix: "/attendance/",
    values: ["students", "teachers"],
    because:
      "One set of register screens serves pupils and staff, calling " +
      "`${BASE}/${kind}` with kind as a literal. Only the segment straight " +
      "after /attendance/ is expanded, so /attendance/report/class/:id is left " +
      "alone — the :id there is a real class id.",
  },
];

/** Quick membership tests for the coverage report. */
const isOnlineOnly = (endpoint) => ONLINE_ONLY.some((e) => e.endpoint === endpoint);
const isPartial    = (endpoint) => PARTIAL.some((e) => e.endpoint === endpoint);

module.exports = { ONLINE_ONLY, PARTIAL, PARAMETERISED, isOnlineOnly, isPartial };
