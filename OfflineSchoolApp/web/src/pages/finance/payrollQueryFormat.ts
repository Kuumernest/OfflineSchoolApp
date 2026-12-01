// web/src/pages/finance/payrollQueryFormat.ts
//
// How a staff payroll query is labelled — shared by the bursar's payroll page
// and the staff member's My pay page.

import { useTranslation } from "react-i18next";

import { useFormat } from "@/i18n/format";
import type { PayrollQuery, PayrollQueryStatus } from "@/types/finance.types";

export const QUERY_STATUS_VARIANT: Record<PayrollQueryStatus, "warning" | "success" | "danger" | "info"> = {
  open:      "warning",
  accepted:  "success",
  rejected:  "danger",
  withdrawn: "info",
};

/** "12 Nov 2026 · Period 3 · 2 periods · replaced Oti" — whatever the query carries. */
export function useQuerySummary() {
  const { t } = useTranslation();
  const fmt   = useFormat();
  return (q: PayrollQuery) =>
    [
      t(`payrollQuery.kind.${q.kind}`),
      q.date ? fmt.date(q.date) : null,
      q.periodName,
      q.kind !== "other" ? t("payrollQuery.periodCount", { count: q.periods }) : null,
      q.replacedUserName ? t("payrollQuery.replacedWho", { name: q.replacedUserName }) : null,
    ].filter(Boolean).join(" · ");
}

