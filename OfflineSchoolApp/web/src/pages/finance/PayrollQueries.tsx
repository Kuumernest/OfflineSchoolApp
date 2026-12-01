// web/src/pages/finance/PayrollQueries.tsx
//
// Staff queries on a payroll line, as the bursar sees them under that line,
// and the dialog that answers one.
//
// Accepting a period query ("marked absent but taught", "replaced a
// colleague") on an hourly line adds the periods to the line at the teacher's
// rate — each period is paid as one hour — so the dialog lets the bursar
// accept fewer periods than claimed, or none. Rejecting needs a reason, which
// the staff member sees.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, X } from "lucide-react";

import { Badge }  from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal }  from "@/components/ui/Modal";
import { FormField, Input, Textarea } from "@/components/ui/FormField";
import type { PayrollQuery } from "@/types/finance.types";
import { QUERY_STATUS_VARIANT, useQuerySummary } from "./payrollQueryFormat";

export function QueryList({
  queries, canRespond, onRespond,
}: {
  queries:    PayrollQuery[];
  canRespond: boolean;
  onRespond:  (q: PayrollQuery, decision: "accept" | "reject") => void;
}) {
  const { t } = useTranslation();
  const summary = useQuerySummary();
  return (
    <ul className="space-y-2">
      {queries.map((q) => (
        <li key={q._id} className="rounded-card border border-line bg-surface px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={QUERY_STATUS_VARIANT[q.status]}>{t(`payrollQuery.status.${q.status}`)}</Badge>
            <span className="text-ink-muted">{summary(q)}</span>
            {q.periodsAdded > 0 && (
              <span className="text-success-text">{t("payrollQuery.periodsAdded", { count: q.periodsAdded })}</span>
            )}
          </div>
          <p className="mt-1 whitespace-pre-wrap text-ink">{q.message}</p>
          {q.response && (
            <p className="mt-1 text-ink-muted">
              <span className="font-medium">{t("payrollQuery.response")}:</span> {q.response}
            </p>
          )}
          {canRespond && q.status === "open" && (
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="secondary" icon={<Check className="h-3.5 w-3.5" />}
                onClick={() => onRespond(q, "accept")}>
                {t("payrollQuery.accept")}
              </Button>
              <Button size="sm" variant="ghost" icon={<X className="h-3.5 w-3.5" />}
                onClick={() => onRespond(q, "reject")}>
                {t("payrollQuery.reject")}
              </Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function RespondDialog({
  query, decision, addsPeriods, saving, onClose, onSubmit,
}: {
  query:       PayrollQuery | null;
  decision:    "accept" | "reject";
  /** True when accepting will add periods (hourly line, period query). */
  addsPeriods: boolean;
  saving:      boolean;
  onClose:     () => void;
  onSubmit:    (body: { decision: "accept" | "reject"; response?: string; periods?: number }) => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      open={query !== null}
      onClose={onClose}
      title={decision === "accept" ? t("payrollQuery.acceptTitle") : t("payrollQuery.rejectTitle")}
      size="sm"
    >
      {query && (
        <RespondForm key={`${query._id}-${decision}`} query={query} decision={decision}
          addsPeriods={addsPeriods} saving={saving} onClose={onClose} onSubmit={onSubmit} />
      )}
    </Modal>
  );
}

function RespondForm({
  query, decision, addsPeriods, saving, onClose, onSubmit,
}: Omit<Parameters<typeof RespondDialog>[0], "query"> & { query: PayrollQuery }) {
  const { t } = useTranslation();
  const summary = useQuerySummary();
  const [response, setResponse] = useState("");
  const [periods, setPeriods]   = useState(String(query.periods));

  const n = Number(periods);
  const periodsOk = !addsPeriods || (Number.isInteger(n) && n >= 0 && n <= 20);
  const valid = periodsOk && (decision === "accept" || response.trim().length > 0);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onSubmit({
          decision,
          response: response.trim() || undefined,
          periods:  decision === "accept" && addsPeriods ? n : undefined,
        });
      }}
    >
      <div className="rounded-card border border-line bg-surface-muted px-3 py-2 text-sm">
        <p className="text-ink-muted">{summary(query)}</p>
        <p className="mt-1 text-ink">{query.message}</p>
      </div>

      {decision === "accept" && (
        <p className="text-sm text-ink-muted">
          {addsPeriods ? t("payrollQuery.acceptAddsHint") : t("payrollQuery.acceptNoPayHint")}
        </p>
      )}

      {decision === "accept" && addsPeriods && (
        <FormField label={t("payrollQuery.periodsToAdd")} required>
          <Input type="number" min={0} max={20} step={1} className="w-28 text-right tabular"
            value={periods} onChange={(e) => setPeriods(e.target.value)} />
        </FormField>
      )}

      <FormField
        label={decision === "reject" ? t("payrollQuery.rejectReason") : t("payrollQuery.responseOptional")}
        required={decision === "reject"}
      >
        <Textarea rows={3} maxLength={1000} value={response} onChange={(e) => setResponse(e.target.value)} />
      </FormField>

      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" variant={decision === "reject" ? "danger" : "primary"} loading={saving} disabled={!valid}>
          {decision === "accept" ? t("payrollQuery.accept") : t("payrollQuery.reject")}
        </Button>
      </div>
    </form>
  );
}
