# 42 — Desktop vs web: features and offline behaviour

*Audit of branch `fix/mobile-parity-launch` at `c67dd31`, 2026-12-03. Report
only: no code was changed. Every finding was read in the code on both sides
(web page → request → desktop handler or write → server route). Findings
marked **[re-read]** were checked a second time, line by line, by the lead
before this document was written; the rest are CONFIRMED by the area audit
and carry its file references. UNSURE items say so.*

## 1. How the desktop actually works

The desktop app (Electron) shows the **web console's own pages**. What differs
is where their requests go:

- **Local first, always — online too.** The web's request adapter
  (`web/src/lib/offline/adapter.ts`) sends every request to the desktop's
  local API (`desktop/src/main/api/index.js`, `main.js:289`). A read handler
  answers from the local database; a write handler stores the change locally
  **and queues it** (`db/outbox.js`). Only when no handler matches, or the
  handler declines, does the request go to the server. So every desktop write
  bug below happens **while online as well**, and a queued write is shown to
  the user as a success before the server has seen it.
- **One queue per user, strictly in order.** The outbox is sent first-in,
  first-out per account, with an `Idempotency-Key` the server keeps 45 days.
  Any refusal (4xx other than 408/429/idempotent 409) marks the entry
  **blocked and stops every later write by that account** — fees, marks,
  attendance — until someone retries or discards it (`outbox.js:76,186`,
  `sync/engine.js:240`). Rows queued by an account are sent only while that
  account is signed in on that PC.
- **Pull.** About 50 collections come down from the server's sync feed
  (`backend/src/config/syncFeed.js`). Not downloaded: messages (except threads
  opened here), notifications, portal access codes, gate data, quizzes and
  content, generated reports, raw exam marks, change logs, development plans,
  payroll queries. A pulled row never overwrites a row with an unsent local
  change, and the pull cursor stops at that row (`db/store.js:341`,
  `engine.js:343-373`).
- **Census.** `desktop/scripts/coverage.js` counts 311 endpoints the console
  calls: 145 answered offline (47%), 73 deliberately online-only (23%), 93 not
  yet handled (30%) — insights 36, super-admin 16, gate 8, templates 6,
  term/annual results 8, and smaller groups. It undercounts URLs built at run
  time (e.g. it lists teacher password reset as "not called any more"; the
  teachers page still calls it through `apiEndpoints.ts`).
- **How the user is told.** `SyncIndicator` (waiting / syncing / offline /
  blocked list with Retry, Save a copy, Discard / held for other accounts /
  sign in again), `InitialSyncBanner` (first sync; 21- and 30-day notices),
  `SignInAgainBanner`, the sign-out prompt counting unsent changes, and
  `errors.needsInternet`. `<NeedsInternet>` (the up-front "this needs a
  connection" panel) is used on only 10 of 93 page files.

## 2. A — Bugs in what the desktop does (most serious first)

### Serious: data wrong, lost, duplicated or falsely reported

| # | Bug | Where | Effect |
|---|---|---|---|
| A1 | **Marks: every save adds duplicate score rows** [re-read] | `desktop/.../writes/exams.js:451` gives each row `row._id ‖ randomUUID()`; the web never sends `_id` (`web/.../exams/[id]/index.tsx` records) and the existing local row is not looked up. Server upserts on (exam, student, subject) keeping its own id (`backend/.../exam.routes.js:1458`). | The local copy holds 2+ marks per student and subject, for ever, online or offline. The mark sheet keeps whichever row comes last (unordered query) — an **old mark can be shown and saved back to the server over the correct one**. "Entered" counts double; dashboard and result views see duplicates. `check-score-writes.js` doesn't re-save, so it never caught this. |
| A2 | **Attendance by period: duplicate rows, totals inflated** [re-read] | `writes/attendance.js:69` builds the row id without `periodId`; the server includes it (`attendance.routes.js:590-596`). | Marking Period 1 then 2 overwrites one local row; after sync the local row (wrong id) stays and the server's rows arrive, so each student counts 2–3× per day in overview, weekly, class, dashboard and per-person reports. Never cleaned up. |
| A3 | **Admission approval "succeeds" offline, loses the login** [re-read] | `writes/students.js` queues `PUT /admin/students/:id/approve` and answers "Application approved successfully" — contradicting `handlers/students.js:158-167` and `coverage.js`, which say approval must not happen offline. Server mints the enrollment number and temporary password, creates the account, bills fees, emails (`admin.routes.js` approve). | The office sees "approved… welcome email sent" when nothing was sent. On replay the engine keeps only `answer.data` and the temporary password is never shown; if the email fails the student can't sign in until an online password reset. Two desktops approving offline is safe on numbers (the server mints them) but each told the user "done". |
| A4 | **Device receipt numbers dropped for the console's year format** [re-read] | Fees pages use `2026/2027` (`web/.../fees/index.tsx:38`); `shared/receipts.js` expects `2026-2027`. Ran it: `RCT-2026/2027-CB6F-0001` → not a device receipt. Server then mints its own (`fees.routes.js:439-449`). | The parent's provisional paper and the school's record never share a number; the only link is the `P-xxxxxxxx` reference printed on both. Same for reversals. |
| A5 | **A second identical payment is swallowed** [re-read] | `web/src/hooks/useAttemptId.ts` keeps the same id while the payload is identical, even after a successful save; on the desktop `writes.js:85` overwrites the local row and mints a new receipt number. | Two genuine 25,000 payments for the same child in one sitting: the server keeps one, the parent may hold provisional paper for a receipt that exists nowhere. Online web has the same id-reuse (server answers the first row). |
| A6 | **School settings save resets a French school's report-card language to English** [re-read] | Desktop `GET /admin/school-info` (`handlers/settings.js:179-232`) omits `defaultLanguage`; the web form falls back to "en" and saves the whole form. | Happens online too. Every report card then prints in English. The same reply also omits `settings` (age ranges → defaults used) and `logo`. |
| A7 | **New school logo silently dropped** [re-read] | `writes/settings.js:207` strips `logoBase64` from the queued request but answers success. | "School saved", logo never uploaded — online or offline. |
| A8 | **Locked / published mark sheets accepted locally** [re-read] | Desktop score write never checks `resultsPublished` / locks (both mirrored); server answers 423 (`resultAudit.service.js:79`). | Admin is never asked for the correction reason (the web prompt opens only on 423); teacher told "saved"; replay refused with 423 → **that user's whole queue blocks**. |
| A9 | **Payment and expense writes skip the permission check** [re-read] | No `fees.manage` / `expenses.manage` check in `desktop/.../writes.js` (payments ~60, expenses ~209); the server requires them. | A fees.view-only clerk can print a provisional receipt; the replay gets 403 and blocks the queue. Same class: student writes (`writes/students.js`, no students.manage/delete/admit check), exam writes (no `exams.manage`), student register (no `attendance.mark`). |
| A10 | **Exam create ignores the web's id** [re-read] | `writes/exams.js:135` mints a new UUID over the web's `draftId` (`exams/create/index.tsx`). | The id that makes a double submit safe is lost; a retry creates a second exam. Also the CA companion exam (`ensureCaExam`) isn't created locally, so CA marks can't be entered offline for a sequence made offline, and archiving doesn't archive its CA locally. |
| A11 | **One stuck row freezes a whole collection, silently** [re-read] | Pull cursor stops at a held row (`engine.js:343-373`); `heldBack`/`refused` are returned (`engine.js:379,463`) but no web code reads them. | One blocked student edit → no new enrolments, withdrawals or edits reach that desktop's student list, possibly for weeks. `lastSyncedAt` keeps moving, so the 21/30-day warning never fires. |
| A12 | **Discarding a blocked marks write keeps the rejected marks** | `writes/exams.js:475` stores the rows once without the pending flag before the normal pending write, so the "previous version" kept for undo is the rejected mark itself. | Discard leaves the refused marks on screen. |

### Medium

- **Receipt-number collisions on a copied PC.** Device code (4 hex chars) and
  counter live in `school.db` (`db/store.js:598`); cloning an image or
  restoring the database onto a second PC gives both the same numbers. Server
  answers 409 RECEIPT_TAKEN; retry resends the same number, so the only exit is
  Discard — for a payment the parent has paper for.
- **Reversal conflicts.** A payment reversed here and elsewhere → 409
  ALREADY_REVERSED blocks the queue; pressing Reverse twice while the first is
  queued sends the second to the network, where the server creates a second
  reversal.
- **Fee structure activation skips the conflict check** (`writes/fees.js:163`)
  → 409 STRUCTURE_CONFLICT blocks the queue.
- **Late-fee preview wrong offline** (`handlers/fees.js:531-582`): includes
  deactivated structures, balances across all years, unnamed deleted/unapproved
  students, days overdue off by one.
- **Reminders preview** reads `settings.notifications.channel` (default SMS);
  the server reads `settings.notificationChannel` (default email) — "reachable"
  is wrong offline and "recently reminded" never greys out.
- **"Families overdue" counts children** (`handlers/fees.js:180`): the server
  groups siblings through portal access codes, which aren't synced. Per
  CLAUDE.md this must not be "fixed" by grouping shared guardian phone/email.
- **Payment plan passes locally, refused on sync** (instalment dates not
  checked; plan total checked against possibly stale balances) → 400 blocks
  the queue.
- **Expense under a stale approval threshold** saved as approved locally; the
  server makes it pending. (Web expenses page ignores `pendingApproval` even
  online.)
- **Publish offline lands on stale results**: Recalculate is disabled offline,
  Publish isn't; marks queued offline go out, then the publish applies to
  results never recalculated.
- **Marks: server checks not repeated before queueing** (score over the
  subject maximum, teacher assignment, CA switched off) → refused on replay.
- **Exam subject defaults** (`writes/examSubjects.js:123`) use max 100 / pass
  50 where the server inherits the exam's totals: on a /20 exam an 18 is graded
  locally as 18% and failing.
- **Timetable shows "Unknown subject / Unassigned" on every desktop screen**,
  online too: `GET /admin/timetable` and `/my-schedule` return raw slots without
  the names the server adds.
- **Changes saved straight to the server take up to 60 s to appear**
  (only queued writes trigger a sync, `main.js:303`; no cache is cleared after
  a pull) — the user doesn't see the row and may enter it again.
- **Attendance: last to arrive wins, not latest marking.** `markedAt` is set at
  replay, so an 07:55 offline mark sent at noon overwrites a phone's 08:30
  mark; absence SMS/emails go out only when the queue drains, hours later.
- **Settings and other full-form saves overwrite colleagues' newer edits**
  (settings, grading, classes, exams, fee structures, templates, timetable,
  student edits — only students log it and interventions version-check).
- **Messages / interventions queued offline** can meet 403/404 (thread
  archived, read-only, left) or 409 VERSION_CONFLICT on replay → queue blocks.
- **Shared PC: reads with no permission guard** answer another account from
  local data: expenses, finance summary (and finance report checks
  fees+expenses+payroll.view instead of `finance.reports`), payroll runs and
  payslip pay, approvals, office accounts, grading, classes/subjects/
  assignments; exam stats and rankings show **unpublished** results to
  non-admins. The `docs:*` and `outbox:list` IPC channels hand any collection
  and every account's queued bodies to the window. Switching user or school
  resets only sync positions; other users' rows stay on disk (one SQLite file
  per installation). Cached student photos are machine-wide.
- **Templates**: the local "unknown placeholder" refusal is returned from a
  write handler, which crashes the dispatcher → network → offline "needs
  internet" (online the server saves with a warning); "make default" ignored
  locally.
- **Admissions & people, smaller**: deleting an already-deleted student queues
  a DELETE the server 404s (blocks); saving the edit form unchanged shows
  "needs internet" offline (server says "No changes"); the progression page
  can't load offline (always sends `?year=`, which the handler declines); two
  desktops creating the same class/subject name or assignment offline → 409 on
  the second (for assignments the wanted state already exists).

### Low

Local 404s treated as success by the adapter (no `settle`); a crash between
"sent" and "confirmed" can freeze a collection; changing the server address
replays the queue to the new server; an unowned payment queued before the
session hand-off can never be sent or discarded (UNSURE); two idempotency edge
cases (11-minute "processing" key; a 5xx after commit → misleading 409 on fee
structures/expense categories); grading of absent/exempt rows locally; no 1–6
check on sequence number; announcement audience/pin replays; payroll
adjustment ordering; receipt counter skips numbers on a failed write.

## 3. B — Web features missing on the desktop

**Online-only by recorded decision (`coverage.js`, with reasons) — correct:**
add student; student/teacher password reset; teacher add/edit/remove; student
photo; document verifications; bulk assignment; period create; promotion
generate/commit/reverse/discard; guardian access codes; exports; applying fee
structures; sending reminders; applying late fees; approve/reject; every payroll
action, payroll settings, My pay; recalculate results; report-card render and
reissue; office accounts; permissions; profile and password; new conversations
and attachments.

**Not handled and not decided (backlog nobody chose):**
- **Term and annual results, even the read-only lists** — the sync feed already
  mirrors them "so the desktop can render term report cards offline"
  (`syncFeed.js:362`) but there is no handler; pages are empty offline.
- **Dashboard health figures** (`GET /admin/stats`) — no handler; the grid reads
  all zeros and the alerts disappear offline. Bell notices (`/sync/overwrites/
  mine`, `/admin/action-items`) vanish the same way.
- Unpublish (online-only, but the exam detail page doesn't disable it offline).
- Template presets, layout sections and versions, layout save, first-time
  default, live preview; academic-structure save and calculation rules
  (reading a year with no structure fails, because the server creates it on
  read).
- Student overview card, change history, unassigned class-subjects; class,
  subject and assignment delete; class lists, ID cards, transcripts (the
  `GET /documents:id` entry in coverage is malformed).
- Changing a payment plan, editing a salary structure, hours preview; all 8
  gate endpoints; the official receipt of a server-confirmed payment (can't be
  reprinted offline); payroll run detail once a staff review was opened.
- Insights (watchlist, intelligence review, student strengths), platform pages,
  `GET /interventions/student/:id` (data is mirrored).

## 4. C — Desktop-only behaviour

- **Device receipt numbers and provisional receipts** (watermark,
  `P-xxxxxxxx` reference, a "voided" banner when an unsynced payment is
  reversed); `source: "desktop"` on rows.
- **Local answers while online** (faster screens; also the root of most A
  bugs).
- **Gate**: this machine's queued payments shown as "pending" without being
  counted as paid.
- **Blocked-queue tools**: Retry, Save a copy (JSON), Discard.

Web/server bugs found along the way (not desktop-specific):
- Subject add/edit send `teacherId`; `POST`/`PUT /admin/subjects`
  (`admin.routes.js:1785,1888`) ignore it, so the chosen teacher is never
  assigned, online or offline [re-read]. The edit page can't clear a code.
- Bursar dashboard "today" sends `from=to=YYYY-MM-DD`, which ends at midnight:
  today's takings show about 0.
- The dashboard's link to a student account has no `?year=`, so "Record
  payment" from there fails with "academicYear is required".
- Web expenses page ignores `pendingApproval`.

## 5. D — Offline status, feature by feature

| Area | Status | Why it isn't fully offline / could it be | Told clearly? |
|---|---|---|---|
| Student list, detail, edit, suspend, restore, move, delete | FULL | — (but A9, deleted-student and no-change edge cases) | — |
| Add student, admissions approve | ONLINE / **falsely offline** (A3) | Server mints enrollment number (the username) and temporary password, creates the account, emails. **Truly needs the server**; local numbering ranges would collide as usernames. Should decline, or say "approved offline, login created when online" | No (A3) |
| Admissions reject | FULL | — | — |
| Teachers add/edit/remove/reset | ONLINE-ONLY | Password minted, hashed, emailed; access revoked. Truly online | Only Edit Teacher warns up front |
| Classes, subjects, periods, assignments | PARTIAL | Creates need a client id and local data; deletes not handled (could be queued with a local tombstone); period create could be offline if the server accepted a client id | Generic or raw "Network Error" |
| Promotion | Reads and decision override FULL; generate/commit/reverse/discard ONLINE-ONLY | Whole-school rewrite — truly online. Progression page can't load offline (bug) | Error after the fact |
| Portal access codes | ONLINE-ONLY | Grants access; codes not synced. Truly online | **No**: shows "no access codes" — the "nobody has access" reading coverage.js says must never happen |
| Exams list/detail/dashboard/CSV | FULL | — | — |
| Exam create/edit/status/archive | PARTIAL | A10; subjects added on create fail silently offline (`create/index.tsx:1076`) | No |
| Marks entry, approve, reject | Queued | A1, A8, A12, server checks not repeated | Shows "saved" |
| Recalculate | ONLINE-ONLY | Server computes; could be local with shared code, but deliberately server-only | Yes, disabled |
| Publish | Queued | Lands on stale results | No |
| Unpublish | ONLINE-ONLY | Reason audit on server | Not on exam detail |
| Term / annual results | ONLINE (no handler) | **Could be offline**: data already mirrored | No |
| Report cards | ONLINE-ONLY | Server mints verification codes and archives the card. Truly online | Yes |
| Templates, academic structure, calculation rules | PARTIAL / ONLINE | Mostly unhandled, not decided | No |
| Timetable | FULL except names | Names missing (bug) | — |
| Fees list, student account | FULL | Families figure counts children | — |
| Record payment, reverse | FULL with caveats | A4, A5, A9, receipt collision, reversal conflicts | Shows success first |
| Fee structures | FULL; apply ONLINE-ONLY | Activation conflict not checked | Apply has no hint |
| Payment plans | FULL; change ONLINE | Can be refused on sync | — |
| Receipts | PARTIAL | Provisional only; confirmed receipt can't be reprinted (could print a marked duplicate from local data) | Generic error |
| Expenses | PARTIAL | Declines at/above the approval threshold — could be FULL by saving as pending and letting the server raise the approval on replay | — |
| Late fees, reminders | Preview PARTIAL (differs); send ONLINE-ONLY | Email/SMS sending truly needs the server | No hint on ChaseArrears |
| Approvals | List FULL; decide ONLINE-ONLY | Server-side decision. Truly online | Error toast only |
| Payroll, My pay, exports | ONLINE-ONLY | Server computation, payslip numbers, files | Yes (disabled with reason) |
| Gate | PARTIAL via the web's own offline layer | Fee snapshot and scan queue in browser storage, outside the desktop queue; stale balances; pass create/revoke not hinted | Partly |
| Attendance marking and reports | FULL (except A2) | — | — |
| Announcements | PARTIAL | Create and mark-all-read need the server — create **could be queued** for admins (server accepts a client id) | No: fill the form, then an error |
| Messages | PARTIAL | Only threads already opened here; new conversations, attachments, reactions, receipts need the server | Yes for new/attachments; receipts fail silently |
| School settings | PARTIAL | Logo is a file (online); A6/A7 | **No** (A7 silent) |
| Grading, ID card, analytics settings | FULL | — | — |
| Office accounts, permissions, profile, password | ONLINE-ONLY | Credentials and access. Truly online | Yes |
| Dashboard | PARTIAL | `/admin/stats` not handled — **could be computed locally** | **No**: shows zeros |
| Insights (watchlist, review, strengths) | ONLINE-ONLY | Early warning could be computed locally from mirrored attendance/results/fees; review and AI explain truly need the server | No |
| Platform pages | ONLINE-ONLY | Cross-school data not synced | No |
| Sign-in, change password | Online by nature | Session kept offline if a refresh can't reach the server | Forced change-password page has no notice |
| Parent portal | Online (own client) | Not needed on the desktop | — |

## 6. What can fail or be lost when the desktop syncs

- **Anything the server refuses** (403, 404, 409, 410, 423, validation the
  desktop didn't copy) blocks that account's whole queue. Discard removes the
  local row (A12: not for marks); Save a copy keeps the JSON. Every such write
  was first shown to the user as a success.
- **Rows queued by an account that never signs in again on that PC**, or with
  no owner, can never be sent or discarded.
- **Another user's newer edit silently replaced** by a full-form replay.
- **Payments**: a second identical payment swallowed (A5); two machines taking
  money for the same child are both kept and nothing flags it (the server has
  no overpayment check; the balance goes into credit, per child); receipt
  collisions on cloned PCs.
- **Marks**: duplicated locally (A1), possibly re-sent stale; refused when the
  sheet was published meanwhile (A8).
- **Attendance**: older offline mark overwrites a newer phone mark; family
  notifications late.
- **Gate scans** sit outside the desktop queue: a scan refused on replay is
  dropped, and late "arrived/left" messages can reach parents hours later.
- **After a server address change**, queued rows go to the new server.

## 7. Suggested order of work (not started)

1. Marks: reuse the existing row's id (A1); answer 423 locally from mirrored
   flags (A8); fix discard (A12).
2. Attendance: add `periodId` to the row id (A2).
3. Admissions approve: decline offline, or answer "approved offline" and show
   the replayed login later (A3).
4. Receipts: accept `2026/2027` in the device format (A4); new attempt id after
   a successful save (A5); a clone-safe device code.
5. School settings: return `defaultLanguage`, `settings`, `logo`; decline a
   save carrying a logo (A6, A7).
6. Show held/stalled collections and blocked counts in `SyncIndicator`; let
   unrelated writes pass a blocked one (A11).
7. Permission checks on payment, expense, student, exam and register writes
   and on the unguarded reads; separate local data per user/school (A9, shared
   PC).
8. Exam create: keep the web's id; create the CA companion (A10).
9. Handlers for term/annual results, `/admin/stats`, timetable names.
10. `<NeedsInternet>` on every online-only page; keep `coverage.js` complete.
