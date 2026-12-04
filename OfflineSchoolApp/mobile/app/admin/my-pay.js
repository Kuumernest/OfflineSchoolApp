// app/admin/my-pay.js
//
// My pay for the office: an administrator's or a bursar's own payslips and
// payroll queries.
//
// On the web /my-pay is open to every member of staff (web/src/App.tsx:285-287,
// the STAFF gate), and GET /api/my-payroll answers any staff member of the
// school, scoped to the caller (backend/src/routes/myPayroll.routes.js:27-33 —
// a super_admin, who belongs to no school, is refused). On the phone the
// screen lived only under /teacher, and the root navigation guard keeps an
// admin or bursar inside /admin — so it is shared here rather than copied:
// the same screen, the same cache and the same outbox for queries raised
// offline (drained by the admin layout's upload queue as by the teacher's).

export { default } from "../teacher/payroll/index";
