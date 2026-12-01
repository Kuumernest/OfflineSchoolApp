// web/src/pages/settings/PayrollReviewCard.tsx
//
// How many days a payroll run sent to staff stays open for their queries
// before it may be approved or paid. 1–14, default 3. Saving is admin-only on
// the server (payroll.setSalary); a bursar sees the value and a 403 on save.

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MessageSquare, Save } from "lucide-react";

import { Card }   from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { FormField, Input } from "@/components/ui/FormField";
import { useToast } from "@/components/ui/Toast";
import { getErrorMessage } from "@/lib/axios";
import { fetchPayrollSettings, savePayrollSettings } from "@/services/finance.service";

export default function PayrollReviewCard({ schoolId }: { schoolId: string }) {
  const { t }     = useTranslation();
  const { toast } = useToast();
  const qc        = useQueryClient();
  /** What is being typed; null until the field is touched. */
  const [draft, setDraft] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["finance", "payroll-settings", schoolId],
    queryFn:  () => fetchPayrollSettings(schoolId),
    enabled:  Boolean(schoolId),
  });

  const value = draft ?? String(q.data?.reviewDays ?? "");
  const n     = Number(value);
  const valid = Number.isInteger(n) && n >= 1 && n <= 14;
  const dirty = draft !== null && n !== q.data?.reviewDays;

  const save = useMutation({
    mutationFn: () => savePayrollSettings(schoolId, n),
    onSuccess: () => {
      toast({ kind: "success", title: t("payrollReview.settingSaved") });
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["finance", "payroll-settings", schoolId] });
    },
    onError: (err) => toast({ kind: "error", title: t("payrollReview.settingTitle"), message: getErrorMessage(err) }),
  });

  return (
    <Card>
      <div className="flex items-center gap-2">
        <MessageSquare className="h-4 w-4 text-ink-muted" aria-hidden="true" />
        <h3 className="font-semibold text-ink">{t("payrollReview.settingTitle")}</h3>
      </div>
      <p className="mt-1 text-sm text-ink-muted">{t("payrollReview.settingHint")}</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <FormField label={t("payrollReview.settingLabel")} error={draft !== null && !valid ? t("payrollReview.settingRange") : undefined}>
          <Input type="number" min={1} max={14} step={1} className="w-28 text-right tabular"
            value={value} disabled={q.isLoading}
            onChange={(e) => setDraft(e.target.value)} />
        </FormField>
        <Button icon={<Save className="h-4 w-4" />} disabled={!dirty || !valid} loading={save.isPending}
          onClick={() => save.mutate()}>
          {t("common.save")}
        </Button>
      </div>
    </Card>
  );
}
