// app/teacher/gate/index.js
//
// The gate, for a teacher on gate duty. Teachers hold gate.scan (and
// gate.verify) by default — backend/src/config/permissions.js:259-266,
// TEACHING_ROLES — and web gives them the gate page.
//
// The screen is the admin one, routed under /teacher so the root layout's
// section guard (app/_layout.js: a teacher belongs in /teacher) lets a teacher
// reach it with the guard unchanged. The screen itself checks gate.scan, as
// web's GatePage does, and the server checks every request.
export { default } from "../../admin/gate/index";
