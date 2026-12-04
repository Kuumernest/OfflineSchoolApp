// mobile/src/config/navigation.js
"use strict";

/**
 * Where every feature of the phone app lives, grouped the way the web/desktop
 * console's sidebar groups it.
 *
 * ── One source, three readers ─────────────────────────────────────────────
 *
 *   - src/components/NavMenu.js draws it on each role's home screen
 *     (admin/bursar dashboard, teacher dashboard, student home);
 *   - scripts/check-navigation.js proves it: every screen under app/ is in it
 *     or opened from a screen that is, every route in it is a screen, and the
 *     office groups match web/src/config/navigation.ts + sections.ts.
 *
 * ── How it mirrors the web ────────────────────────────────────────────────
 *
 * NAV_ITEMS is web's NAV_ITEMS, entry for entry and in the same order, with the
 * same roles and the same `permission` (web sets one only on the Gate). Each
 * entry names the web path it mirrors (`webPath`) and, per surface, the phone
 * screen that does the same job (`routes.office` for /admin, `routes.teacher`
 * for /teacher). An entry with no phone screen on a surface is kept, with
 * `routes` empty for it, so the parity check still sees the whole web list and
 * the gap is written down rather than lost (see `gap`).
 *
 * The group an entry falls in is computed exactly as web's groupIndexFor does
 * (sections.ts): by the entry's own path or its first child's, and anything
 * that matches no group lands in the last one, Administration. That is why
 * Class intelligence sits under Administration — it does on the web too.
 *
 * Entries the web has no counterpart for (`mobileOnly`) name their group
 * explicitly and sit where they are written in the list.
 *
 * ── Who sees what ─────────────────────────────────────────────────────────
 *
 * navVisible() is web's Sidebar hasAccess with the phone's existing rule:
 * an entry with a `permission` follows hasPermission(permission, roles) — the
 * capability when the session carries a permission list, the roles for an
 * older session without one — and every other entry follows its roles. So a
 * bursar a school has given gate.scan sees the Gate, and a teacher it was
 * taken from does not, exactly as on the web.
 *
 * The teacher and student web views do not exist (StaffOnly sends them to
 * this app). The teacher surface is the web list filtered by role "teacher"
 * — the groups the web WOULD show; the student surface has no web entries at
 * all, so STUDENT_NAV places the pupil's screens under the closest web group
 * names.
 */

// ── Groups: web/src/config/sections.ts NAV_GROUPS, same order and words ────

export const NAV_GROUPS = [
  { id: "platform",       labelKey: "navM.group.platform",       webLabelKey: "navGroup.platform",       paths: ["/platform"] },
  { id: "overview",       labelKey: "navM.group.overview",       webLabelKey: "navGroup.overview",       paths: ["/dashboard", "/watchlist", "/approvals", "/gate"] },
  { id: "people",         labelKey: "navM.group.people",         webLabelKey: "navGroup.people",         paths: ["/students", "/teachers"] },
  { id: "academics",      labelKey: "navM.group.academics",      webLabelKey: "navGroup.academics",      paths: ["/classes", "/attendance", "/exams", "/promotion"] },
  { id: "money",          labelKey: "navM.group.money",          webLabelKey: "navGroup.money",          paths: ["/fees", "/finance", "/my-pay"] },
  { id: "documents",      labelKey: "navM.group.documents",      webLabelKey: "navGroup.documents",      paths: ["/documents", "/exports", "/reports"] },
  { id: "communication",  labelKey: "navM.group.communication",  webLabelKey: "navGroup.communication",  paths: ["/announcements", "/messages"] },
  { id: "administration", labelKey: "navM.group.administration", webLabelKey: "navGroup.administration", paths: ["/portal-codes", "/settings"] },
];

/** web groupIndexFor, by id: the group of a web path, the last when none. */
export const groupIdForWebPath = (webPath) => {
  const last = NAV_GROUPS[NAV_GROUPS.length - 1].id;
  if (!webPath) return last;
  const g = NAV_GROUPS.find((grp) =>
    grp.paths.some((p) => webPath === p || webPath.startsWith(`${p}/`)));
  return g ? g.id : last;
};

const SUPER = "super_admin";
const ADMIN = ["super_admin", "school_admin"];
const OFFICE = ["super_admin", "school_admin", "bursar"];
const TEACHING = ["super_admin", "school_admin", "teacher"];
const STAFF = ["super_admin", "school_admin", "bursar", "teacher"];

// ── The office and teacher surfaces: web NAV_ITEMS, in order ───────────────

export const NAV_ITEMS = [
  // The platform. The phone has one of these screens: the school picker, which
  // is where an operator chooses the school every admin screen works on.
  { id: "platform",            webPath: "/platform",             labelKey: "navM.platform",            icon: "globe-outline",          kind: "settings",  roles: [SUPER], platform: true, routes: {}, gap: "platform dashboard: web only" },
  { id: "schools",             webPath: "/platform/schools",     labelKey: "navM.schools",             icon: "business-outline",       kind: "settings",  roles: [SUPER], platform: true, routes: { office: "/admin/school-picker" } },
  { id: "platformPerformance", webPath: "/platform/performance", labelKey: "navM.platformPerformance", icon: "bar-chart-outline",      kind: "reports",   roles: [SUPER], platform: true, routes: {}, gap: "web only" },
  { id: "platformReports",     webPath: "/platform/reports",     labelKey: "navM.platformReports",     icon: "document-text-outline",  kind: "reports",   roles: [SUPER], platform: true, routes: {}, gap: "web only" },
  { id: "platformAudit",       webPath: "/platform/audit",       labelKey: "navM.platformAudit",       icon: "list-outline",           kind: "settings",  roles: [SUPER], platform: true, routes: {}, gap: "web only" },
  { id: "platformSettings",    webPath: "/platform/settings",    labelKey: "navM.platformSettings",    icon: "settings-outline",       kind: "settings",  roles: [SUPER], platform: true, routes: {}, gap: "web only" },

  // The dashboard is the screen the menu is drawn on: kept for parity, never
  // drawn as a row (`home`).
  { id: "dashboard", webPath: "/dashboard", labelKey: "nav.dashboard", icon: "grid-outline", kind: "students", roles: STAFF, home: true,
    routes: { office: "/admin/dashboard", teacher: "/teacher/dashboard" } },
  { id: "watchlist", webPath: "/watchlist", labelKey: "watchM.entry", icon: "eye-outline", kind: "students", roles: OFFICE,
    routes: { office: "/admin/watchlist" } },
  { id: "classIntelligence", webPath: "/class-intelligence", labelKey: "classIntel.title", icon: "bulb-outline", kind: "intelligence", roles: TEACHING,
    routes: { teacher: "/teacher/intelligence" }, gap: "office: no admin screen on the phone" },
  { id: "intelligenceReview", webPath: "/intelligence-review", labelKey: "navM.intelligenceReview", icon: "checkmark-done-outline", kind: "intelligence", roles: TEACHING,
    routes: {}, gap: "no phone screen" },

  { id: "students", webPath: "/students", labelKey: "nav.students", icon: "school-outline", kind: "students", roles: TEACHING, children: [
    { id: "allStudents", webPath: "/students", labelKey: "nav.allStudents", icon: "people-outline", kind: "students", roles: TEACHING,
      routes: { office: "/admin/students/approved" }, gap: "teacher: /teacher/students needs a class, opened from My subjects" },
    { id: "admissions", webPath: "/students/admissions", labelKey: "nav.admissions", icon: "person-add-outline", kind: "students", roles: ADMIN,
      routes: { office: "/admin/students/applications" } },
  ] },

  { id: "teachers", webPath: "/teachers", labelKey: "nav.teachers", icon: "person-outline", kind: "teachers", roles: ADMIN, children: [
    { id: "allTeachers", webPath: "/teachers", labelKey: "nav.allTeachers", icon: "people-outline", kind: "teachers", roles: ADMIN,
      routes: { office: "/admin/teachers" } },
    { id: "assignments", webPath: "/teachers/assignments", labelKey: "nav.assignments", icon: "git-branch-outline", kind: "teachers", roles: ADMIN,
      routes: { office: "/admin/assignments" } },
  ] },

  { id: "academic", webPath: "/classes", labelKey: "nav.academic", icon: "book-outline", kind: "classes", roles: TEACHING, children: [
    { id: "classes", webPath: "/classes", labelKey: "nav.classes", icon: "school-outline", kind: "classes", roles: ADMIN,
      routes: { office: "/admin/classes" } },
    { id: "subjects", webPath: "/subjects", labelKey: "nav.subjects", icon: "book-outline", kind: "subjects", roles: TEACHING,
      routes: { office: "/admin/subjects", teacher: "/teacher/subjects" } },
    { id: "timetable", webPath: "/timetable", labelKey: "nav.timetable", icon: "calendar-outline", kind: "timetable", roles: TEACHING,
      routes: { office: "/admin/timetable", teacher: "/teacher/timetable" } },
    { id: "periods", webPath: "/periods", labelKey: "nav.periods", icon: "time-outline", kind: "timetable", roles: ADMIN,
      routes: { office: "/admin/periods" } },
  ] },

  { id: "attendance", webPath: "/attendance", labelKey: "nav.attendance", icon: "checkbox-outline", kind: "attendance", roles: TEACHING, children: [
    { id: "markAttendance", webPath: "/attendance", labelKey: "nav.markAttendance", icon: "checkmark-done-outline", kind: "attendance", roles: TEACHING,
      routes: { office: "/admin/attendance", teacher: "/teacher/attendance" } },
    { id: "attendanceReports", webPath: "/attendance/reports", labelKey: "nav.reports", icon: "stats-chart-outline", kind: "attendance", roles: TEACHING,
      routes: { office: "/admin/attendance/report/students" }, gap: "teacher: the report needs a class, opened from Mark Attendance" },
  ] },

  // Shown by gate.scan (delegable), as on the web.
  { id: "gate", webPath: "/gate", labelKey: "gate.title", icon: "qr-code-outline", kind: "attendance", roles: TEACHING, permission: "gate.scan",
    routes: { office: "/admin/gate", teacher: "/teacher/gate" } },

  { id: "fees", webPath: "/fees", labelKey: "nav.fees", icon: "wallet-outline", kind: "fees", roles: OFFICE, children: [
    { id: "feesOverview", webPath: "/fees", labelKey: "nav.feesOverview", icon: "cash-outline", kind: "fees", roles: OFFICE,
      routes: { office: "/admin/fees" } },
    { id: "feeStructures", webPath: "/fees/structures", labelKey: "nav.feeStructures", icon: "list-outline", kind: "fees", roles: OFFICE,
      routes: { office: "/admin/fees/structures" } },
  ] },

  { id: "approvals", webPath: "/approvals", labelKey: "approvalsM.entry", icon: "shield-checkmark-outline", kind: "settings", roles: OFFICE,
    routes: { office: "/admin/approvals" } },

  { id: "finance", webPath: "/finance/expenses", labelKey: "nav.finance", icon: "cash-outline", kind: "finance", roles: OFFICE, children: [
    { id: "expenses", webPath: "/finance/expenses", labelKey: "nav.expenses", icon: "receipt-outline", kind: "finance", roles: OFFICE,
      routes: { office: "/admin/finance/expenses" } },
    { id: "salaries", webPath: "/finance/salaries", labelKey: "nav.salaries", icon: "wallet-outline", kind: "finance", roles: OFFICE,
      routes: { office: "/admin/finance/salaries" } },
    { id: "payroll", webPath: "/finance/payroll", labelKey: "nav.payroll", icon: "briefcase-outline", kind: "finance", roles: OFFICE,
      routes: { office: "/admin/finance/payroll" } },
    { id: "reportsFinance", webPath: "/finance/reports", labelKey: "nav.reportsFinance", icon: "stats-chart-outline", kind: "finance", roles: OFFICE,
      routes: { office: "/admin/finance/reports" } },
  ] },

  { id: "documents", webPath: "/documents", labelKey: "nav.documents", icon: "print-outline", kind: "reports", roles: TEACHING,
    routes: { office: "/admin/documents" }, gap: "teacher: no printing screen on the phone" },
  { id: "exports", webPath: "/exports", labelKey: "nav.exports", icon: "download-outline", kind: "reports", roles: STAFF,
    routes: { office: "/admin/exports" }, gap: "teacher: no exports screen on the phone" },
  { id: "portalCodes", webPath: "/portal-codes", labelKey: "codes.title", icon: "key-outline", kind: "students", roles: ADMIN,
    routes: { office: "/admin/portal-codes" } },

  { id: "promotion", webPath: "/promotion", labelKey: "nav.promotion", icon: "trending-up-outline", kind: "students", roles: ADMIN, children: [
    { id: "rollover", webPath: "/promotion", labelKey: "nav.rollover", icon: "school-outline", kind: "students", roles: ADMIN,
      routes: { office: "/admin/promotion" } },
    { id: "progression", webPath: "/promotion/progression", labelKey: "nav.progression", icon: "git-network-outline", kind: "classes", roles: ADMIN,
      routes: { office: "/admin/promotion/progression" } },
  ] },

  { id: "exams", webPath: "/exams", labelKey: "nav.exams", icon: "document-text-outline", kind: "exams", roles: TEACHING, children: [
    { id: "allExams", webPath: "/exams", labelKey: "nav.allExams", icon: "trophy-outline", kind: "exams", roles: TEACHING, badge: "marks",
      routes: { office: "/admin/exams", teacher: "/teacher/exams" } },
    { id: "results", webPath: "/exams/results", labelKey: "nav.results", icon: "bar-chart-outline", kind: "results", roles: TEACHING,
      routes: { teacher: "/teacher/results" }, gap: "office: results open per exam, from All Exams" },
    { id: "termResults", webPath: "/exams/term-results", labelKey: "navM.termResults", icon: "bar-chart-outline", kind: "results", roles: TEACHING,
      routes: { office: "/admin/exams/term-results" }, gap: "teacher: no term results screen on the phone" },
    { id: "annualResults", webPath: "/exams/annual-results", labelKey: "navM.annualResults", icon: "bar-chart-outline", kind: "results", roles: TEACHING,
      routes: { office: "/admin/exams/annual-results" }, gap: "teacher: no annual results screen on the phone" },
  ] },

  { id: "announcements", webPath: "/announcements", labelKey: "nav.announcements", icon: "megaphone-outline", kind: "announcements", roles: TEACHING, badge: "announcements",
    routes: { office: "/admin/announcements", teacher: "/teacher/announcements" } },
  { id: "messages", webPath: "/messages", labelKey: "msgMobile.title", icon: "chatbubbles-outline", kind: "messages", roles: STAFF,
    routes: { office: "/messages", teacher: "/messages" } },
  { id: "myPay", webPath: "/my-pay", labelKey: "myPay.modTitle", icon: "cash-outline", kind: "finance", roles: ["school_admin", "bursar", "teacher"],
    routes: { office: "/admin/my-pay", teacher: "/teacher/payroll" } },
  { id: "messageAudit", webPath: "/messages/audit", labelKey: "msgAuditM.entry", icon: "shield-outline", kind: "messages", roles: ADMIN,
    routes: { office: "/admin/message-audit" } },

  { id: "reports", webPath: "/reports", labelKey: "nav.reports", icon: "stats-chart-outline", kind: "reports", roles: ADMIN, children: [
    { id: "reportsOverview", webPath: "/reports", labelKey: "nav.overview", icon: "stats-chart-outline", kind: "reports", roles: ADMIN,
      routes: { office: "/admin/reports" } },
    { id: "reportCards", webPath: "/reports/cards", labelKey: "reportCards.title", icon: "clipboard-outline", kind: "reports", roles: ADMIN,
      routes: { office: "/admin/reports/generate" } },
    { id: "templates", webPath: "/reports/templates", labelKey: "nav.templates", icon: "albums-outline", kind: "reports", roles: ADMIN,
      routes: { office: "/admin/reports/templates" } },
  ] },

  { id: "settings", webPath: "/settings", labelKey: "nav.settings", icon: "settings-outline", kind: "settings", roles: ADMIN,
    routes: { office: "/admin/settings" } },

  // ── The phone's own, with no web entry ──────────────────────────────────
  // A teacher's coursework: the web console never offered it (teachers use
  // the phone), so it sits under Academics, next to Exams.
  { id: "homework", mobileOnly: true, group: "academics", labelKey: "teacherHome.modHomeworkTitle", icon: "clipboard-outline", kind: "homework", roles: ["teacher"],
    routes: { teacher: "/teacher/homework" } },
  { id: "quizzes", mobileOnly: true, group: "academics", labelKey: "teacherHome.modQuizzesTitle", icon: "help-circle-outline", kind: "quizzes", roles: ["teacher"],
    routes: { teacher: "/teacher/quizzes" } },
  { id: "content", mobileOnly: true, group: "academics", labelKey: "teacherHome.modContentTitle", icon: "folder-outline", kind: "content", roles: ["teacher"],
    routes: { teacher: "/teacher/content" } },
  // Edits another device replaced: the dashboard alert opens it when there
  // are new ones; this is the way in the rest of the time.
  { id: "syncOverwrites", mobileOnly: true, group: "administration", labelKey: "syncScreens.listTitle", icon: "git-compare-outline", kind: "settings", roles: OFFICE,
    routes: { office: "/admin/sync-overwrites" } },
  // A teacher's own settings and profile; the web has no teacher settings.
  { id: "teacherSettings", mobileOnly: true, group: "administration", labelKey: "nav.settings", icon: "settings-outline", kind: "settings", roles: ["teacher"],
    routes: { teacher: "/teacher/settings" } },
];

// ── The student surface: no web entries, so the closest web group names ────

export const STUDENT_NAV = [
  // Overview: the pupil's own reading of how they are doing — the web's
  // Overview holds the school's equivalent (Students to watch).
  { id: "intelligence", group: "overview", labelKey: "intel.title",              icon: "sparkles-outline",       kind: "intelligence", route: "/student/intelligence" },
  { id: "explore",      group: "overview", labelKey: "explore.title",            icon: "compass-outline",        kind: "intelligence", route: "/student/explore" },
  { id: "development",  group: "overview", labelKey: "development.studentTitle", icon: "trending-up-outline",    kind: "intelligence", route: "/student/development" },
  { id: "plans",        group: "overview", labelKey: "devPlan.studentTitle",     icon: "clipboard-outline",      kind: "intelligence", route: "/student/plans" },
  // Academics: the web's Academic, Attendance and Exams entries.
  { id: "subjects",     group: "academics", labelKey: "studentHome.qaSubjects",   icon: "book-outline",          kind: "subjects",   route: "/student/subjects" },
  { id: "timetable",    group: "academics", labelKey: "studentHome.qaTimetable",  icon: "time-outline",          kind: "timetable",  route: "/student/timetable" },
  { id: "attendance",   group: "academics", labelKey: "studentHome.qaAttendance", icon: "calendar-outline",      kind: "attendance", route: "/student/attendance" },
  { id: "homework",     group: "academics", labelKey: "studentHome.qaHomework",   icon: "document-text-outline", kind: "homework",   route: "/student/homework", badge: "homework" },
  { id: "quizzes",      group: "academics", labelKey: "studentHome.qaQuizzes",    icon: "help-circle-outline",   kind: "quizzes",    route: "/student/quizzes" },
  { id: "results",      group: "academics", labelKey: "studentHome.qaResults",    icon: "trophy-outline",        kind: "results",    route: "/student/results" },
  // Money: the pupil's own fees, read-only.
  { id: "fees",         group: "money",     labelKey: "studentHome.qaFees",       icon: "wallet-outline",        kind: "fees",       route: "/student/fees" },
  // Communication.
  { id: "announcements", group: "communication", labelKey: "studentHome.qaAnnouncements", icon: "megaphone-outline", kind: "announcements", route: "/student/announcements", badge: "announcements" },
  { id: "messages",     group: "communication", labelKey: "studentHome.qaMessages", icon: "chatbubbles-outline", kind: "messages", route: "/messages" },
  // Administration: the web's Settings.
  { id: "settings",     group: "administration", labelKey: "studentHome.qaSettings", icon: "settings-outline", kind: "settings", route: "/student/settings" },
];

// ── The parent surface: the portal's own five sections ─────────────────────
//
// A guardian has no account and never reaches the console; the web gives them
// /portal, whose sections are web/src/utils/portalRoutes.ts. The phone draws
// the same five, in the same order, in the portal's bottom bar
// (src/components/portal/BottomTabs.js PORTAL_SCREENS); this list is what the
// check holds both against.
export const PARENT_NAV = ["home", "results", "attendance", "fees", "messages"];

// ── Visibility ─────────────────────────────────────────────────────────────

/**
 * Is this entry for this person? Web Sidebar hasAccess, with the phone's
 * rule: `can.hasPermission(key, roles)` for an entry tied to a capability,
 * `can.hasRole(roles)` for every other. NavMenu passes the real functions
 * from src/utils/authHelpers; the check passes fakes.
 */
export const navVisible = (item, can) =>
  item.permission
    ? can.hasPermission(item.permission, item.roles ?? [])
    : can.hasRole(item.roles ?? []);

/** The group an office/teacher entry falls in. */
export const groupOf = (item) =>
  item.mobileOnly ? item.group : groupIdForWebPath(item.webPath ?? item.children?.[0]?.webPath);

/**
 * The menu for a surface: [{ group, items: [{ ...item, route, children? }] }],
 * groups in web order, empty groups dropped, entries with no screen on this
 * surface and the home entry left out.
 *
 * @param {"office"|"teacher"|"student"} surface
 * @param {{ hasPermission: Function, hasRole: Function }} can
 */
export const buildMenu = (surface, can) => {
  if (surface === "student") {
    return NAV_GROUPS
      .map((group) => ({ group, items: STUDENT_NAV.filter((i) => i.group === group.id) }))
      .filter((g) => g.items.length);
  }
  const placed = (item) => {
    if (!navVisible(item, can)) return null;
    if (item.children) {
      const children = item.children
        .filter((c) => navVisible(c, can) && c.routes?.[surface])
        .map((c) => ({ ...c, route: c.routes[surface] }));
      return children.length ? { ...item, children } : null;
    }
    const route = item.routes?.[surface];
    return route && !item.home ? { ...item, route } : null;
  };
  return NAV_GROUPS
    .map((group) => ({
      group,
      items: NAV_ITEMS.filter((i) => groupOf(i) === group.id).map(placed).filter(Boolean),
    }))
    .filter((g) => g.items.length);
};

/** Every route the config names, for the check. */
export const allNavRoutes = () => {
  const out = new Set();
  const add = (i) => {
    Object.values(i.routes ?? {}).forEach((r) => out.add(r));
    (i.children ?? []).forEach(add);
  };
  NAV_ITEMS.forEach(add);
  STUDENT_NAV.forEach((i) => out.add(i.route));
  return out;
};
