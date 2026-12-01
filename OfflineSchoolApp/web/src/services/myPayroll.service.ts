// web/src/services/myPayroll.service.ts
//
// A staff member's own payroll lines and the queries they raise on them while
// a run is with staff for review. Every call is scoped server-side to the
// signed-in user; there is no schoolId or userId to pass.

import api from "@/services/api";
import type {
  MyPayrollItem, MyQueryFormOptions, PayrollQuery, PayrollQueryKind,
} from "@/types/finance.types";

const BASE = "/my-payroll";

export async function fetchMyPayroll(): Promise<MyPayrollItem[]> {
  const { data } = await api.get(BASE);
  return (data?.data ?? []) as MyPayrollItem[];
}

export async function fetchMyQueryFormOptions(): Promise<MyQueryFormOptions> {
  const { data } = await api.get(`${BASE}/form-options`);
  return (data?.data ?? { periods: [], colleagues: [] }) as MyQueryFormOptions;
}

export interface NewPayrollQuery {
  kind:            PayrollQueryKind;
  date?:           string;
  periodId?:       string;
  periods?:        number;
  replacedUserId?: string;
  message?:        string;
}

export async function raisePayrollQuery(lineId: string, body: NewPayrollQuery): Promise<PayrollQuery> {
  const { data } = await api.post(`${BASE}/lines/${lineId}/queries`, body);
  return data?.data as PayrollQuery;
}

export async function withdrawPayrollQuery(queryId: string): Promise<PayrollQuery> {
  const { data } = await api.post(`${BASE}/queries/${queryId}/withdraw`);
  return data?.data as PayrollQuery;
}
