"use strict";

/**
 * Report-layout routes answered from local data, plus the deliberately online
 * routes whose source data or persistence is not mirrored.
 *
 * Run with `node scripts/check-report-layout.js`.
 */

const api = require("../src/main/api");
const { open, documents } = require("../src/main/db/store");
const { SECTIONS } = require("../../shared/reportSections");
const { PRESET_DESCRIPTORS } = require("../../shared/reportPresets");

const db = open(":memory:");
let initialSyncReady = true;
const ctx = {
  docs: documents(db),
  meta: {
    get: (key) => key === "initialSyncFor" && initialSyncReady
      ? "http://school-server|school-1"
      : null,
  },
  server: { serverUrl: () => "http://school-server" },
  session: {
    userId: "admin-1",
    schoolId: "school-1",
    role: "school_admin",
    permissions: ["reports.manage"],
  },
  queue: { add: () => ({ seq: 1, duplicate: false }) },
};

let failed = 0;
const check = (what, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}` +
    (ok ? "" : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
};
const call = (method, path, body = {}, query = {}) =>
  api.handle({ method, path, body, query }, ctx);

const sections = call("GET", "/api/templates/sections", {}, { schoolId: "school-2" });
check("section catalogue matches shared IDs, labels, descriptions, and default flags",
  sections?.data,
  {
    success: true,
    sections: SECTIONS.map(({ id, label, description }) => ({
      id, label, description, default: true,
    })),
  });
check("section catalogue route is registered before the /:id template route",
  api.routes().indexOf("read GET /api/templates/sections") <
    api.routes().indexOf("read GET /api/templates/:id"),
  true);

ctx.docs.putMany("reportTemplate", [
  { _id: "preset-default", schoolId: "school-1", name: "Compact report card",
    isDefault: true, deletedAt: null },
]);
const presets = call("GET", "/api/templates/presets");
check("presets match shared metadata and report the mirrored default",
  presets?.data,
  {
    success: true,
    presets: PRESET_DESCRIPTORS.map(({ id, name, description }) => ({
      id, name, description, inUse: name === "Compact report card",
    })),
    custom: null,
  });
check("preset route is registered before the /:id template route",
  api.routes().indexOf("read GET /api/templates/presets") <
    api.routes().indexOf("read GET /api/templates/:id"),
  true);
initialSyncReady = false;
check("presets decline until this school has completed an initial sync",
  call("GET", "/api/templates/presets"), null);
initialSyncReady = true;

ctx.docs.putMany("reportTemplate", [
  { _id: "preset-default", schoolId: "school-1", name: "Compact report card",
    isDefault: false, deletedAt: null },
  { _id: "custom-default", schoolId: "school-1", name: "Term Summary",
    isDefault: true, deletedAt: null },
]);
const customPreset = call("GET", "/api/templates/presets");
check("custom default is reported without marking a preset in use",
  [customPreset?.data?.presets?.filter((preset) => preset.inUse).length,
    customPreset?.data?.custom],
  [0, "Term Summary"]);
ctx.docs.putMany("reportTemplate", [
  { _id: "second-default", schoolId: "school-1", name: "Ambiguous",
    isDefault: true, deletedAt: null },
]);
check("conflicting defaults decline instead of guessing",
  call("GET", "/api/templates/presets"), null);

ctx.session.permissions = [];
check("section catalogue declines without reports.manage",
  call("GET", "/api/templates/sections"), null);
check("preset catalogue declines without reports.manage",
  call("GET", "/api/templates/presets"), null);
ctx.session.permissions = ["reports.manage"];

for (const [method, path, body] of [
  ["GET", "/api/templates/layout"],
  ["GET", "/api/templates/layout/versions"],
  ["POST", "/api/templates/presets/classic/use", { schoolId: "school-1" }],
  ["PUT", "/api/templates/layout", { sections: { results: false } }],
]) {
  check(`${method} ${path} remains online-only`, call(method, path, body), null);
}

console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILURE(S)`);
process.exit(failed === 0 ? 0 : 1);
