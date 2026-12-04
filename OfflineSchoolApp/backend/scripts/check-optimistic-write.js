"use strict";

const fs = require("fs");
const path = require("path");
const {
  readIfMatch,
  filterForVersion,
  versionedUpdate,
  versionedOptions,
  sendVersionConflict,
} = require("../src/utils/optimisticWrite");

let pass = 0;
let fail = 0;
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass++;
  else {
    fail++;
    console.log(`  FAIL ${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
};

const stamp = "2026-08-01T10:00:00.000Z";
const date = new Date(stamp);

check("no precondition preserves legacy online behavior",
  readIfMatch({ headers: {} }), { provided: false });
check("a desktop precondition is parsed as a timestamp",
  readIfMatch({ headers: { "if-match": stamp } }).updatedAt.toISOString(), stamp);
check("malformed preconditions are rejected",
  readIfMatch({ headers: { "if-match": "not-a-date" } }).invalid, true);
check("the expected timestamp participates in the atomic update filter",
  filterForVersion({ _id: "record-1" }, { provided: true, updatedAt: date }),
  { _id: "record-1", updatedAt: date });
check("an absent precondition leaves the update filter unchanged",
  filterForVersion({ _id: "record-1" }, { provided: false }),
  { _id: "record-1" });
const future = new Date("2099-12-31T23:59:59.999Z");
check("accepted conditional writes always advance the version timestamp",
  versionedUpdate({ name: "updated" }, { provided: true, updatedAt: future }).updatedAt.toISOString(),
  "2100-01-01T00:00:00.000Z");
check("operator updates carry the timestamp in $set",
  versionedUpdate({ $set: { name: "updated" } }, { provided: true, updatedAt: future })
    .$set.updatedAt.toISOString(),
  "2100-01-01T00:00:00.000Z");
check("Mongoose does not overwrite the explicit version timestamp",
  versionedOptions({ runValidators: true }, { provided: true, updatedAt: date }),
  { runValidators: true, timestamps: false });

let status = null;
let body = null;
sendVersionConflict({
  status(value) { status = value; return this; },
  json(value) { body = value; return this; },
}, { _id: "record-1", updatedAt: stamp });
check("stale writes expose the reviewable conflict code", status, 412);
check("the conflict response preserves the server copy", body.current._id, "record-1");
check("the queue's conflict handler recognizes the response", body.code, "VERSION_CONFLICT");

const root = path.join(__dirname, "../src/routes");
for (const [file, routeMarker] of [
  ["admin.routes.js", 'router.put("/school-info"'],
  ["admin.routes.js", 'router.put("/settings/grading"'],
  ["admin.routes.js", 'router.put("/classes/:id"'],
  ["admin.routes.js", 'router.put("/subjects/:id"'],
  ["admin.routes.js", 'router.put("/settings/id-card"'],
  ["academicStructure.routes.js", 'router.put(\n  "/:schoolId/:year"'],
  ["exam.routes.js", 'router.put("/:id"'],
  ["exam.routes.js", 'router.patch("/:id/status"'],
  ["exam.routes.js", 'router.delete("/:id"'],
  ["exam.routes.js", 'router.put(\n  "/:examId/subjects/:id"'],
  ["fees.routes.js", 'router.patch("/structures/:id/deactivate"'],
  ["fees.routes.js", 'router.patch("/structures/:id/activate"'],
  ["template.routes.js", 'router.put("/:id"'],
  ["template.routes.js", 'router.delete("/:id"'],
  ["template.routes.js", 'router.patch("/:id/default"'],
  ["timetable.routes.js", 'router.put(\n  "/:id"'],
  ["timetable.routes.js", 'router.delete(\n  "/:id"'],
]) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  const start = source.indexOf(routeMarker);
  const nextRoute = start < 0
    ? -1
    : source.slice(start + routeMarker.length).search(/\nrouter\.(?:get|put|post|patch|delete)\b/);
  const route = start < 0
    ? ""
    : source.slice(start, nextRoute < 0 ? undefined : start + routeMarker.length + nextRoute);
  check(`${file} guards ${routeMarker.split("\n").at(-1)}`,
    route.includes("readIfMatch") && route.includes("filterForVersion") &&
      route.includes("versionedUpdate") && route.includes("versionedOptions"),
    true);
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
