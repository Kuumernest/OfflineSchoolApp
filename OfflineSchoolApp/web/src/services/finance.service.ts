// web/src/services/finance.service.ts
import api from "@/services/api";
import type {
  ExpenseCategory,
  Expense,
  SalaryStructure,
  SalaryComponent,
  PayType,
  PayrollRun,
  PayrollDetail,
  Payslip,
  PayslipLinePatch,
  PayrollQuery,
  StaffRef,
  FinanceReport,
  SpendMethod,
} from "@/types/finance.types";

const BASE = "/finance";

const qs = (params: Record<string, string | number | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") p.append(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
};

const unwrap = <T,>(body: unknown, key = "data"): T =>
  (body as Record<string, T>)?.[key] ?? (body as T);

// ─── Expense categories ───────────────────────────────────────────────────────

export async function fetchCategories(schoolId: string): Promise<ExpenseCategory[]> {
  const { data } = await api.get(`${BASE}/expense-categories${qs({ schoolId })}`);
  return unwrap<ExpenseCategory[]>(data) ?? [];
}

export async function createCategory(payload: {
  schoolId: string;
  code:     string;
  label:    string;
  labelFr?: string | null;
}): Promise<ExpenseCategory> {
  const { data } = await api.post(`${BASE}/expense-categories`, payload);
  return unwrap<ExpenseCategory>(data);
}

// ─── Expenses ─────────────────────────────────────────────────────────────────

export async function fetchExpenses(
  schoolId: string,
  opts: { from?: string; to?: string; categoryId?: string } = {}
): Promise<{ rows: Expense[]; total: number }> {
  const { data } = await api.get(`${BASE}/expenses${qs({ schoolId, ...opts })}`);
  const body = data as { data: Expense[]; total: number };
  return { rows: body.data ?? [], total: body.total ?? 0 };
}

export async function recordExpense(payload: {
  /** Optional client id. Supplying one makes the request safe to retry. */
  _id?:         string;
  schoolId:     string;
  categoryId:   string;
  amount:       number;
  description?: string | null;
  vendor?:      string | null;
  method:       SpendMethod;
  reference?:   string | null;
  incurredAt?:  string;
}): Promise<Expense> {
  const { data } = await api.post(`${BASE}/expenses`, payload);
  return unwrap<Expense>(data);
}

/** Voids never delete — the row stays visible and drops out of the totals. */
export async function voidExpense(
  id: string,
  schoolId: string,
  reason: string
): Promise<Expense> {
  const { data } = await api.post(`${BASE}/expenses/${id}/void`, { schoolId, reason });
  return unwrap<Expense>(data);
}

// ─── Staff ────────────────────────────────────────────────────────────────────

/**
 * Everyone who can be put on payroll.
 *
 * Not /admin/teachers — that returns role "teacher" only, which would leave the
 * head and the bursar off the payroll.
 */
export async function fetchStaff(schoolId: string): Promise<StaffRef[]> {
  const { data } = await api.get(`${BASE}/staff${qs({ schoolId })}`);
  return unwrap<StaffRef[]>(data) ?? [];
}

// ─── Salary structures ────────────────────────────────────────────────────────

export async function fetchSalaryStructures(
  schoolId: string,
  history = false
): Promise<SalaryStructure[]> {
  const { data } = await api.get(
    `${BASE}/salary-structures${qs({ schoolId, history: history ? 1 : undefined })}`
  );
  return unwrap<SalaryStructure[]>(data) ?? [];
}

/**
 * Publish a structure for a staff member.
 *
 * The server closes the previous one at `effectiveFrom - 1ms` rather than
 * overwriting it, so an old payslip still reproduces the figures that were in
 * force when it was issued.
 */
export async function createSalaryStructure(payload: {
  schoolId:      string;
  userId:        string;
  payType:       PayType;
  baseAmount:    number;
  allowances:    SalaryComponent[];
  deductions:    SalaryComponent[];
  effectiveFrom: string;
}): Promise<SalaryStructure> {
  const { data } = await api.post(`${BASE}/salary-structures`, payload);
  return unwrap<SalaryStructure>(data);
}

/**
 * Correct the salary currently in force.
 *
 * For a raise, or an allowance that starts next month, POST a new structure —
 * that is what effective dating is for, and it is what keeps an old payslip
 * reproducible. This is for the figure entered wrong this morning, or the
 * deduction somebody forgot, before any payroll has run against it. The server
 * refuses anything a payslip already references (409 STRUCTURE_IN_USE) or that
 * has been superseded (409 STRUCTURE_SUPERSEDED).
 *
 * Every field is optional: whatever is left out keeps the value already stored,
 * so adding one deduction cannot silently blank the allowances.
 */
export async function updateSalaryStructure(
  id: string,
  payload: {
    schoolId:       string;
    payType?:       PayType;
    baseAmount?:    number;
    allowances?:    SalaryComponent[];
    deductions?:    SalaryComponent[];
    effectiveFrom?: string;
  },
): Promise<SalaryStructure> {
  const { data } = await api.patch(`${BASE}/salary-structures/${id}`, payload);
  return unwrap<SalaryStructure>(data);
}

/**
 * The hours each hourly teacher actually worked in a month, as payroll will
 * read them — shown before a run is generated so a mis-marked register can be
 * fixed before it becomes a payslip.
 */
export interface HoursPreviewRow {
  userId:       string;
  hourlyRate:   number;
  /** Timetabled periods taught on days marked present (or late, from check-in). */
  periods:      number;
  /** Equal to periods: one period is paid as one hour. */
  hours:        number;
  daysWorked:   number;
  estimatedPay: number;
}

export async function fetchHoursPreview(
  schoolId: string,
  periodMonth: string
): Promise<HoursPreviewRow[]> {
  const { data } = await api.get(
    `${BASE}/payroll/hours-preview${qs({ schoolId, periodMonth })}`
  );
  return unwrap<HoursPreviewRow[]>(data) ?? [];
}

// ─── Payroll ──────────────────────────────────────────────────────────────────

export async function fetchRuns(schoolId: string): Promise<PayrollRun[]> {
  const { data } = await api.get(`${BASE}/payroll${qs({ schoolId })}`);
  return unwrap<PayrollRun[]>(data) ?? [];
}

export async function fetchRun(runId: string, schoolId: string): Promise<PayrollDetail> {
  const { data } = await api.get(`${BASE}/payroll/${runId}${qs({ schoolId })}`);
  return unwrap<PayrollDetail>(data);
}

/** Produces DRAFTS. Nobody is paid until the run is confirmed. */
export async function generateRun(
  schoolId: string,
  periodMonth: string
): Promise<{ run: PayrollRun; message: string }> {
  const { data } = await api.post(`${BASE}/payroll/generate`, { schoolId, periodMonth });
  return data as { run: PayrollRun; message: string };
}

export async function confirmRun(
  runId: string,
  schoolId: string,
  method: SpendMethod
): Promise<{ paid: number }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/confirm`, { schoolId, method });
  return data as { paid: number };
}

export async function reverseRun(
  runId: string,
  schoolId: string,
  reason: string
): Promise<{ reversed: number }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/reverse`, { schoolId, reason });
  return data as { reversed: number };
}

// ─── Reviewing a draft run ────────────────────────────────────────────────────
//
// All online-only. Edits live on the payslip; the salary structure is never
// written back.

export async function editPayslipLine(
  runId: string,
  lineId: string,
  schoolId: string,
  patch: PayslipLinePatch
): Promise<{ run: PayrollRun; line: Payslip }> {
  const { data } = await api.patch(`${BASE}/payroll/${runId}/lines/${lineId}`, { schoolId, ...patch });
  return data as { run: PayrollRun; line: Payslip };
}

export async function setPayslipExcluded(
  runId: string,
  lineId: string,
  schoolId: string,
  excluded: boolean
): Promise<{ run: PayrollRun; line: Payslip }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/lines/${lineId}/exclude`, { schoolId, excluded });
  return data as { run: PayrollRun; line: Payslip };
}

export async function addPayslipLine(
  runId: string,
  schoolId: string,
  userId: string,
  patch: PayslipLinePatch
): Promise<{ run: PayrollRun; line: Payslip }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/lines`, { schoolId, userId, ...patch });
  return data as { run: PayrollRun; line: Payslip };
}

/** Rebuild unedited lines from the salary structures as they stand now. */
export async function regenerateRun(
  runId: string,
  schoolId: string
): Promise<{ run: PayrollRun; recomputed: number; kept: number; added: number; removed: number }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/regenerate`, { schoolId });
  return data as { run: PayrollRun; recomputed: number; kept: number; added: number; removed: number };
}

/** Throw a draft away; the month can then be generated again. */
export async function discardRun(runId: string, schoolId: string): Promise<{ run: PayrollRun }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/discard`, { schoolId });
  return data as { run: PayrollRun };
}

// ─── Staff review ─────────────────────────────────────────────────────────────

/** Send a draft to the staff on it; approval and payment wait for the review. */
export async function sendRunForReview(
  runId: string,
  schoolId: string
): Promise<{ run: PayrollRun; days: number; staff: number }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/review/send`, { schoolId });
  return data as { run: PayrollRun; days: number; staff: number };
}

/** End the review before its deadline (refused while a query is open). */
export async function closeRunReview(runId: string, schoolId: string): Promise<{ run: PayrollRun }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/review/close`, { schoolId });
  return data as { run: PayrollRun };
}

export async function respondToPayrollQuery(
  runId: string,
  queryId: string,
  schoolId: string,
  body: { decision: "accept" | "reject"; response?: string; periods?: number }
): Promise<{ query: PayrollQuery }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/queries/${queryId}/respond`, { schoolId, ...body });
  return data as { query: PayrollQuery };
}

export async function fetchPayrollSettings(schoolId: string): Promise<{ reviewDays: number }> {
  const { data } = await api.get(`${BASE}/payroll/settings${qs({ schoolId })}`);
  return unwrap<{ reviewDays: number }>(data);
}

export async function savePayrollSettings(schoolId: string, reviewDays: number): Promise<{ reviewDays: number }> {
  const { data } = await api.put(`${BASE}/payroll/settings`, { schoolId, reviewDays });
  return unwrap<{ reviewDays: number }>(data);
}

/** Open "Adjustment n" against a confirmed month. */
export async function createAdjustment(runId: string, schoolId: string): Promise<{ run: PayrollRun }> {
  const { data } = await api.post(`${BASE}/payroll/${runId}/adjustments`, { schoolId });
  return data as { run: PayrollRun };
}

// ─── Reports ──────────────────────────────────────────────────────────────────

/**
 * Income against expenditure, plus arrears as they stand.
 *
 * Derived server-side on every call — there is no stored total to go stale.
 */
export async function fetchReport(
  schoolId: string,
  opts: { from?: string; to?: string; academicYear?: string } = {}
): Promise<FinanceReport> {
  const { data } = await api.get(`${BASE}/reports/summary${qs({ schoolId, ...opts })}`);
  return unwrap<FinanceReport>(data);
}
