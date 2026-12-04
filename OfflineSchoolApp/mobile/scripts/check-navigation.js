// mobile/scripts/check-navigation.js
"use strict";

/**
 * Every screen has a way in, and the ways in are grouped as the web's are.
 *
 * The phone's features were reached through loose tile grids on each home
 * screen, written by hand per role, and a screen added on a branch was only
 * reachable if somebody remembered to add a tile. The home screens now draw
 * one grouped menu (src/components/NavMenu.js) from one config
 * (src/config/navigation.js) that mirrors the web console's sidebar. This
 * proves four things about it:
 *
 *  1. EVERY SCREEN IS REACHABLE. A screen file under app/ must be a route in
 *     the config, a role's home, or opened (router.push / replace / navigate,
 *     <Link>/<Redirect> href, a `pathname:` or `route:` object, a *_ROUTE
 *     constant) from a screen that is itself reachable — or from a file such a
 *     screen imports (its components, src/components/…). Reachability is a
 *     walk from the roots, so a detail screen counts only when its parent does.
 *
 *     Not screens, and so not required to be reached:
 *       - every _layout.js (a navigator, never a destination);
 *       - anything in a `components/` folder (helpers that live under app/);
 *     Roots, reached by the root layout's guard rather than by a tap:
 *       - app/index.js (the start-up redirect) and app/auth/* (sign-in flow);
 *       - each role's home from src/services/routes.js getRoleRoute.
 *     A dynamic screen ([id].js, [examId]/…) has no exemption: a link whose
 *     segment is a template value or a [param] matches it, and that link must
 *     sit in a reachable file. A screen that only <Redirect>s passes the
 *     reach on to its target.
 *
 *  2. EVERY MENU ENTRY OPENS A SCREEN, inside a section the root layout lets
 *     that role open (its home section or SHARED_SECTIONS).
 *
 *  3. THE OFFICE GROUPS ARE THE WEB'S. NAV_GROUPS against web sections.ts
 *     (order, label words in en and fr); NAV_ITEMS against web navigation.ts
 *     NAV_ITEMS (order, path, roles, permission, children, label words); and
 *     for super_admin, school_admin, bursar and teacher, the groups the web
 *     rail draws equal the groups the phone config places the same entries in.
 *
 *  4. WHO SEES WHAT: a bursar's menu is the web bursar's rail; gate.scan
 *     given to a bursar adds the Gate and taken from a teacher removes it; the
 *     parent portal's sections are the web portal's.
 */

const fs   = require("fs");
const path = require("path");
const ts   = require("typescript");
const babel = require("@babel/core");

const MOBILE = path.join(__dirname, "..");
const APP    = path.join(MOBILE, "app");
const WEB    = path.join(MOBILE, "..", "web");

let pass = 0, fail = 0;
const ok  = (m) => { pass++; console.log(`  ok   ${m}`); };
const bad = (m, d) => { fail++; console.log(`  FAIL ${m}${d ? `\n       ${String(d).split("\n").join("\n       ")}` : ""}`); };
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) ok(label); else bad(label, `got      ${a}\nexpected ${e}`);
};
const read = (abs) => fs.readFileSync(abs, "utf8");
const rel  = (abs) => path.relative(MOBILE, abs);

// ── The config, as the app runs it ─────────────────────────────────────────
const nav = (() => {
  const { code } = babel.transformFileSync(path.join(MOBILE, "src/config/navigation.js"), {
    presets: [require.resolve("babel-preset-expo")],
    caller: { name: "check", supportsStaticESM: false },
    babelrc: false, configFile: false,
  });
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, require);
  return mod.exports;
})();

const loadJson = (p) => JSON.parse(read(p));
const getKey = (obj, key) => key.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), obj);
const M = { en: loadJson(path.join(MOBILE, "src/i18n/locales/en.json")), fr: loadJson(path.join(MOBILE, "src/i18n/locales/fr.json")) };
const W = { en: loadJson(path.join(WEB, "src/i18n/locales/en.json")),    fr: loadJson(path.join(WEB, "src/i18n/locales/fr.json")) };

// ═══════════════════════════════════════════════════════════════════════════
// Screens and links
// ═══════════════════════════════════════════════════════════════════════════

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(js|jsx|tsx?)$/.test(e.name) ? [path.join(dir, e.name)] : []);

const appFiles = walk(APP);
const isLayout    = (f) => /^_layout\.(js|jsx|tsx?)$/.test(path.basename(f));
const isComponent = (f) => path.relative(APP, f).split(path.sep).includes("components");
const routeOf = (f) => {
  const r = "/" + path.relative(APP, f).replace(/\.(js|jsx|tsx?)$/, "").split(path.sep).join("/");
  return r.replace(/\/index$/, "") || "/";
};
const screens = appFiles.filter((f) => !isLayout(f) && !isComponent(f));
const segs = (r) => r.split("/").filter(Boolean);
const isDyn = (s) => /^\[.+\]$/.test(s) || s === "*";

/** The screen file a link opens, or null. */
const screenFor = (link) => {
  const ls = segs(link);
  const hits = screens.filter((f) => {
    const ss = segs(routeOf(f));
    if (ss.length !== ls.length) return false;
    return ss.every((s, i) => s === ls[i] || isDyn(s));
  });
  // A literal file beats a dynamic one (/admin/fees/penalties over [studentId]).
  hits.sort((a, b) => segs(routeOf(a)).filter(isDyn).length - segs(routeOf(b)).filter(isDyn).length);
  return hits[0] ?? null;
};

/** The links a file makes: navigation calls and route-shaped values only. */
const LINK = /(?:\b(?:push|replace|navigate|go)\s*\(\s*|\bhref\s*=\s*\{?\s*|\bhref\s*:\s*|\bpathname\s*:\s*|\broute\s*:\s*|_ROUTE\s*=\s*)(["'`])(\/(?:admin|teacher|student|portal|messages|sync|auth)\b[^"'`]*)\1/g;
const normalise = (raw) => raw.split(/[?#]/)[0].replace(/\$\{[^}]*\}/g, "*").replace(/\/+$/, "") || "/";
const linksIn = (src) => [...src.matchAll(LINK)].map((m) => normalise(m[2]));

/** Relative imports a file makes, resolved to files. */
const importsOf = (file, src) => [...src.matchAll(/(?:from\s+|require\(\s*)["'](\.{1,2}\/[^"']+)["']/g)]
  .map((m) => path.resolve(path.dirname(file), m[1]))
  .map((p) => [p, `${p}.js`, `${p}.jsx`, `${p}.ts`, `${p}.tsx`, path.join(p, "index.js")].find((c) => fs.existsSync(c) && fs.statSync(c).isFile()))
  .filter(Boolean);

console.log("\n--- 1. every screen is reachable ---");

const layoutSrc = read(path.join(APP, "_layout.js"));
const routesSrc = read(path.join(MOBILE, "src/services/routes.js"));
const homes = [...new Set([...routesSrc.matchAll(/return\s+"(\/(?:admin|teacher|student)[^"]*)"/g)].map((m) => m[1]))];
const shared = new Set([...(layoutSrc.match(/SHARED_SECTIONS\s*=\s*new Set\(\[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([a-z-]+)"/g)].map((m) => m[1]));
check("the role homes are read from getRoleRoute", [...homes].sort(), ["/admin/dashboard", "/student", "/teacher/dashboard"]);

const reached = new Map();   // file → why
const queue = [];
const reach = (file, why) => { if (file && !reached.has(file)) { reached.set(file, why); queue.push(file); } };

// Roots: the layouts (mounted around every screen of their section), the
// sign-in flow and the start-up redirect, each role's home, and the menu.
appFiles.filter(isLayout).forEach((f) => reach(f, "layout"));
appFiles.filter((f) => routeOf(f) === "/" || routeOf(f).startsWith("/auth/")).forEach((f) => reach(f, "root"));
homes.forEach((h) => reach(screenFor(h), `home ${h}`));
const navRoutes = [...nav.allNavRoutes()];
navRoutes.forEach((r) => reach(screenFor(r), `menu ${r}`));

while (queue.length) {
  const file = queue.shift();
  const src = read(file);
  for (const link of linksIn(src)) reach(screenFor(link), `linked from ${rel(file)}`);
  for (const dep of importsOf(file, src)) reach(dep, `imported by ${rel(file)}`);
}

const unreached = screens.filter((f) => !reached.has(f)).map(rel);
check(`all ${screens.length} screens under app/ are reached from the menu, a home, or a reachable screen`, unreached, []);

console.log("\n--- 2. every menu entry opens a screen its role may open ---");

const deadEntries = navRoutes.filter((r) => !screenFor(r));
check(`the ${navRoutes.length} routes in the menu config are all screens`, deadEntries, []);

const outOfSection = [];
const sectionOf = (r) => segs(r)[0];
const visitItems = (items, fn) => items.forEach((i) => { fn(i); (i.children ?? []).forEach(fn); });
visitItems(nav.NAV_ITEMS, (i) => {
  for (const [surface, r] of Object.entries(i.routes ?? {})) {
    const home = surface === "office" ? "admin" : "teacher";
    if (sectionOf(r) !== home && !shared.has(sectionOf(r))) outOfSection.push(`${i.id}: ${r}`);
  }
});
nav.STUDENT_NAV.forEach((i) => { if (sectionOf(i.route) !== "student" && !shared.has(sectionOf(i.route))) outOfSection.push(`${i.id}: ${i.route}`); });
check("each entry stays in its role's section or a shared one (the guard would bounce it)", outOfSection, []);

const glyphs = loadJson(require.resolve("@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json", { paths: [MOBILE] }));
const allItems = [];
visitItems(nav.NAV_ITEMS, (i) => allItems.push(i));
allItems.push(...nav.STUDENT_NAV);
check("every entry's icon is an Ionicons glyph", allItems.filter((i) => !(i.icon in glyphs)).map((i) => `${i.id}:${i.icon}`), []);
const colours = read(path.join(MOBILE, "src/theme/colors.js"));
const tileBlock = colours.slice(colours.indexOf("export const TILE"), colours.indexOf("};", colours.indexOf("export const TILE")));
const kinds = new Set([...tileBlock.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]));
check("every entry's kind is a tile kind", allItems.filter((i) => !kinds.has(i.kind)).map((i) => `${i.id}:${i.kind}`), []);
check("every label exists in en and fr",
  [...allItems.map((i) => i.labelKey), ...nav.NAV_GROUPS.map((g) => g.labelKey)]
    .filter((k) => typeof getKey(M.en, k) !== "string" || typeof getKey(M.fr, k) !== "string"), []);

for (const [file, surface] of [["app/admin/dashboard/index.js", "office"], ["app/teacher/dashboard.js", "teacher"], ["app/student/index.js", "student"]]) {
  const src = read(path.join(MOBILE, file));
  check(`${file} draws the ${surface} menu and no loose tile grid`,
    [new RegExp(`<NavMenu surface="${surface}"`).test(src), /QUICK_ACTIONS|ALL_MODULES|buildQuickActions|buildModules|<ActionTile\b/.test(src)], [true, false]);
}
check("the bursar's finance panel stays on the dashboard", /role === "bursar" && \(\s*<BursarFinancePanel/.test(read(path.join(APP, "admin/dashboard/index.js"))), true);

// ═══════════════════════════════════════════════════════════════════════════
// 3. The web's groups
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n--- 3. the office groups are the web sidebar's ---");

/** A TS object/array literal as plain data (strings, booleans, arrays, objects; identifiers as their name). */
const literal = (node) => {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
  if (ts.isObjectLiteralExpression(node)) {
    const o = {};
    for (const p of node.properties) if (ts.isPropertyAssignment(p)) o[p.name.getText()] = literal(p.initializer);
    return o;
  }
  if (ts.isIdentifier(node)) return `#${node.text}`;
  return undefined;
};
const exportedArray = (file, name) => {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  let out;
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && n.name.getText() === name) out = literal(n.initializer);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
};

const webGroups = exportedArray(path.join(WEB, "src/config/sections.ts"), "NAV_GROUPS");
const webItems  = exportedArray(path.join(WEB, "src/config/navigation.ts"), "NAV_ITEMS");

check("the groups are the web's, in its order", nav.NAV_GROUPS.map((g) => g.webLabelKey), webGroups.map((g) => g.labelKey));
check("each group matches the same web paths", nav.NAV_GROUPS.map((g) => g.paths), webGroups.map((g) => g.paths));
check("each group's name is the web's words, in English and French",
  nav.NAV_GROUPS.map((g) => [getKey(M.en, g.labelKey), getKey(M.fr, g.labelKey)]),
  webGroups.map((g) => [getKey(W.en, g.labelKey), getKey(W.fr, g.labelKey)]));

const mirrored = nav.NAV_ITEMS.filter((i) => !i.mobileOnly);
const firstPath = (i) => i.path ?? i.children?.find((c) => c.path)?.path;
const shape = (i, pathOf) => ({
  path: pathOf(i), roles: [...i.roles].sort(), permission: i.permission ?? null, platform: !!i.platform,
  children: (i.children ?? []).map((c) => ({ path: pathOf(c), roles: [...c.roles].sort() })),
});
const webRoles = (i) => ({ ...i, roles: i.roles, children: i.children?.map((c) => ({ ...c })) });
check(`the ${webItems.length} web entries are mirrored, in order, with the same paths, roles, permission and children`,
  mirrored.map((i) => shape(i, (x) => (x.children ? x.children[0].webPath : x.webPath))),
  webItems.map(webRoles).map((i) => shape(i, (x) => (x.children ? firstPath(x) : x.path))));

const words = (lang, src, key) => getKey(src[lang], key);
const labelDiffs = [];
mirrored.forEach((m, idx) => {
  const w = webItems[idx];
  if (!w) return;
  const pairs = [[m, w], ...(m.children ?? []).map((c, j) => [c, w.children?.[j]])];
  for (const [mi, wi] of pairs) {
    if (!wi) continue;
    for (const lang of ["en", "fr"]) {
      const mine = words(lang, M, mi.labelKey), theirs = words(lang, W, wi.labelKey) ?? (lang === "en" ? wi.label : undefined);
      if (mine !== theirs) labelDiffs.push(`${mi.id} (${lang}): "${mine}" vs web "${theirs}"`);
    }
  }
});
check("every mirrored entry carries the web's words, in English and French", labelDiffs, []);

// The rail the web draws for a role, as group → entry paths (Sidebar.tsx).
const webGroupIndex = (p) => {
  if (!p) return webGroups.length - 1;
  const i = webGroups.findIndex((g) => g.paths.some((q) => p === q || p.startsWith(`${q}/`)));
  return i === -1 ? webGroups.length - 1 : i;
};
const webRail = (role, perms) => {
  const has = (i) => (i.permission && role !== "super_admin" && perms?.length ? perms.includes(i.permission) : i.roles.includes(role));
  return webGroups.map((g, gi) => [g.labelKey, webItems
    .filter((i) => has(i) && webGroupIndex(firstPath(i)) === gi)
    .filter((i) => !i.children || i.children.some(has))
    .map((i) => firstPath(i))]).filter(([, xs]) => xs.length);
};
const can = (role, perms) => ({
  hasRole: (r) => r.includes(role),
  hasPermission: (k, r) => (perms ? perms.includes(k) : r.includes(role)),
});
const phoneRail = (role, perms) => nav.NAV_GROUPS.map((g) => [g.webLabelKey, nav.NAV_ITEMS
  .filter((i) => !i.mobileOnly && nav.groupOf(i) === g.id && nav.navVisible(i, can(role, perms)))
  .filter((i) => !i.children || i.children.some((c) => nav.navVisible(c, can(role, perms))))
  .map((i) => (i.children ? i.children[0].webPath : i.webPath))]).filter(([, xs]) => xs.length);
for (const role of ["super_admin", "school_admin", "bursar", "teacher"]) {
  check(`${role}: the same entries under the same groups as the web rail`, phoneRail(role, null), webRail(role, null));
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. Who sees what
// ═══════════════════════════════════════════════════════════════════════════
console.log("\n--- 4. who sees what ---");

const menuIds = (surface, role, perms) =>
  nav.buildMenu(surface, can(role, perms)).map(({ group, items }) =>
    `${group.id}: ${items.map((i) => (i.children ? `${i.id}[${i.children.map((c) => c.id).join(",")}]` : i.id)).join(",")}`);

check("a bursar: Students to watch, Approvals, Fees, Finance, My pay, Exports, Messages (+ the phone's replaced edits)",
  menuIds("office", "bursar", null),
  ["overview: watchlist,approvals", "money: fees[feesOverview,feeStructures],finance[expenses,salaries,payroll,reportsFinance],myPay",
   "documents: exports", "communication: messages", "administration: syncOverwrites"]);
check("a bursar the school gave gate.scan also gets the Gate, under Overview",
  menuIds("office", "bursar", ["fees.view", "gate.scan"])[0], "overview: watchlist,gate,approvals");
check("a teacher holding gate.scan gets the Gate; one it was taken from does not",
  [menuIds("teacher", "teacher", ["gate.scan", "exams.view"])[0], menuIds("teacher", "teacher", ["exams.view"])[0]],
  ["overview: gate", "academics: academic[subjects,timetable],attendance[markAttendance],exams[allExams,results],homework,quizzes,content"]);
check("a super_admin also gets the platform group (the school picker); a school_admin does not",
  [menuIds("office", "super_admin", null)[0], menuIds("office", "school_admin", null)[0]],
  ["platform: schools", "overview: watchlist,gate,approvals"]);
check("only the teacher and the office see entries with a web counterpart; the student's sit under web group names",
  nav.buildMenu("student", can("student", null)).map(({ group }) => group.id),
  ["overview", "academics", "money", "communication", "administration"]);

const portalTabs = [...read(path.join(MOBILE, "src/components/portal/BottomTabs.js")).matchAll(/\{ key: "(\w+)",/g)].map((m) => m[1]);
const webPortal = read(path.join(WEB, "src/utils/portalRoutes.ts")).match(/PORTAL_SECTIONS = \[([^\]]*)\]/)?.[1];
check("the parent portal: the config's sections, the bottom bar's and the web portal's are one list",
  [nav.PARENT_NAV, portalTabs, ["home", ...[...(webPortal ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1])]],
  [nav.PARENT_NAV, nav.PARENT_NAV, nav.PARENT_NAV]);

const gaps = [];
visitItems(nav.NAV_ITEMS.filter((i) => !i.mobileOnly), (i) => { if (i.gap) gaps.push(`${i.id}: ${i.gap}`); });
console.log(`\n  note  web entries with no phone screen on a surface (kept in the config, not drawn):\n        ${gaps.join("\n        ")}`);

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
