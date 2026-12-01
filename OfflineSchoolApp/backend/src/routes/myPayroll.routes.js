// backend/src/routes/myPayroll.routes.js
"use strict";

/**
 * A staff member's own payroll: the lines on runs the bursar sent them for
 * review (and their confirmed payslips), and the queries they raise on them.
 *
 * Mounted at /api/my-payroll behind authenticate. No permission beyond being
 * staff of the school: everything here is scoped to req.user._id at the query,
 * so a line or query id belonging to somebody else answers 404, exactly like
 * one that does not exist.
 *
 *   GET  /                         my lines, newest first, with my queries
 *   GET  /form-options             periods and colleagues for the query form
 *   POST /lines/:lineId/queries    raise a query (while the review is open)
 *   POST /queries/:queryId/withdraw
 */

const express = require("express");
const payroll = require("../services/payroll.service");

const router = express.Router();

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

/** Staff only: pupils and parents have no payslip. */
router.use((req, res, next) => {
  const role = req.user?.role;
  if (!req.user?._id || !req.user?.schoolId || role === "student" || role === "super_admin") {
    return res.status(403).json({ success: false, code: "FORBIDDEN", message: "Staff only" });
  }
  next();
});

const me = (req) => ({ schoolId: String(req.user.schoolId), userId: String(req.user._id) });

const send = (res, err) => {
  if (err.status) return res.status(err.status).json({ success: false, code: err.code, message: err.message });
  if (err?.name === "ValidationError") {
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: err.message });
  }
  throw err;
};

router.get("/", asyncHandler(async (req, res) => {
  const data = await payroll.listMyPayroll(me(req));
  return res.json({ success: true, count: data.length, data });
}));

router.get("/form-options", asyncHandler(async (req, res) => {
  return res.json({ success: true, data: await payroll.myQueryFormOptions(me(req)) });
}));

router.post("/lines/:lineId/queries", asyncHandler(async (req, res) => {
  try {
    const { query, duplicate } = await payroll.raiseQuery({
      ...me(req), lineId: req.params.lineId, body: req.body ?? {},
    });
    return res.status(duplicate ? 200 : 201).json({ success: true, data: query });
  } catch (err) { return send(res, err); }
}));

router.post("/queries/:queryId/withdraw", asyncHandler(async (req, res) => {
  try {
    const { query } = await payroll.withdrawQuery({ ...me(req), queryId: req.params.queryId });
    return res.json({ success: true, data: query });
  } catch (err) { return send(res, err); }
}));

router.use((err, req, res, _next) => {
  console.error("myPayroll.routes error:", err.message);
  res.status(err.status || 500).json({ success: false, message: err.message || "Internal server error" });
});

module.exports = router;
