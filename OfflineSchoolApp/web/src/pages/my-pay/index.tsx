// web/src/pages/my-pay/index.tsx
//
// "My pay": a staff member's own payroll lines — the runs the bursar sent them
// for review, and their confirmed payslips — and the queries they raise while
// a review is open ("I was marked absent in period 3 on 12 Nov", "I replaced
// Mr X in period 2 on 14 Nov", anything else). Every read and write is scoped
// to the signed-in user by the server; a colleague's line is never reachable.
//
// Online-only: the lines and queries are not mirrored to the desktop.

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MessageSquarePlus, Clock } from "lucide-react";

import { PageHeader } from "@/components/ui/PageHeader";
import { Card }       from "@/components/ui/Card";
import { Badge }      from "@/components/ui/Badge";
import { Button }     from "@/components/ui/Button";
import { Modal }      from "@/components/ui/Modal";
import { PageSpinner } from "@/components/ui/Spinner";
import { EmptyTable } from "@/components/ui/DataTable";
import { FormField, Input, SelectField, Textarea } from "@/components/ui/FormField";
import { useToast }   from "@/components/ui/Toast";
import { useFormat }  from "@/i18n/format";
import { getErrorMessage } from "@/lib/axios";
import NeedsInternet  from "@/components/offline/NeedsInternet";
import { useNeedsInternet } from "@/hooks/useNeedsInternet";
import {
  fetchMyPayroll, fetchMyQueryFormOptions, raisePayrollQuery, withdrawPayrollQuery,
  type NewPayrollQuery,
} from "@/services/myPayroll.service";
import type { MyPayrollItem, PayrollQueryKind } from "@/types/finance.types";
import { QUERY_STATUS_VARIANT, useQuerySummary } from "@/pages/finance/payrollQueryFormat";

const KINDS: PayrollQueryKind[] = ["marked_absent", "replacement", "other"];

export default function MyPayPage() {
  const { t }  = useTranslation();
  const fmt    = useFormat();
  const qc     = useQueryClient();
  const { toast } = useToast();
  const net    = useNeedsInternet();
  const summary = useQuerySummary();
  /** The line a query is being raised on. */
  const [asking, setAsking] = useState<MyPayrollItem | null>(null);

  const listQ = useQuery({ queryKey: ["my-payroll"], queryFn: fetchMyPayroll });

  const withdraw = useMutation({
    mutationFn: (id: string) => withdrawPayrollQuery(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["my-payroll"] }); },
    onError: (err) => toast({ kind: "error", title: t("myPay.withdraw"), message: getErrorMessage(err) }),
  });

  if (listQ.isLoading) return <PageSpinner />;
  const items = listQ.data ?? [];

  const label = (item: MyPayrollItem) =>
    (item.run.adjustmentNo ?? 0) > 0
      ? t("payroll.adjustmentLabel", { month: fmt.monthLabel(item.run.periodMonth), n: item.run.adjustmentNo })
      : fmt.monthLabel(item.run.periodMonth);

  return (
    <div className="space-y-5">
      <PageHeader title={t("myPay.title")} description={t("myPay.blurb")} />
      <NeedsInternet />

      {items.length === 0 ? (
        <Card padding={false}>
          <EmptyTable title={t("myPay.none")} subtitle={t("myPay.noneHint")} />
        </Card>
      ) : (
        items.map((item) => {
          const { run, line, queries } = item;
          const reviewOpen = run.status === "draft" && run.reviewState === "open";
          const allowances = line.allowances.reduce((s, a) => s + a.amount, 0);
          return (
            <Card key={line._id} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg text-ink">{label(item)}</h2>
                  <Badge variant={run.status === "confirmed" ? "success" : run.status === "reversed" ? "danger" : "warning"}>
                    {run.status === "confirmed" || run.status === "reversed"
                      ? t(`payroll.${run.status}`) : t("myPay.notYetPaid")}
                  </Badge>
                  {line.excluded && <Badge variant="danger">{t("myPay.excluded")}</Badge>}
                </div>
                {reviewOpen && (
                  <Button icon={<MessageSquarePlus className="h-4 w-4" />} disabled={net.blocked} title={net.hint}
                    onClick={() => setAsking(item)}>
                    {t("myPay.raise")}
                  </Button>
                )}
              </div>

              {reviewOpen && (
                <p className="flex items-center gap-2 text-sm text-info-text">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  {t("myPay.reviewOpen", { date: fmt.dateTime(run.reviewDeadline) })}
                </p>
              )}
              {run.status === "draft" && run.reviewState === "closed" && (
                <p className="text-sm text-ink-muted">{t("myPay.reviewClosed")}</p>
              )}

              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm tabular sm:grid-cols-4">
                <div>
                  <dt className="text-ink-muted">{t("salaries.base")}</dt>
                  <dd className="text-ink">{fmt.money(line.baseAmount)}</dd>
                  {line.payType === "hourly" && line.hourlyRate != null && (
                    <dd className="text-[11px] text-ink-faint">
                      {line.periodsTaught != null
                        ? t("payroll.periodsLine", { count: line.periodsTaught, rate: fmt.money(line.hourlyRate) })
                        : t("payroll.hoursLine", { hours: line.hoursWorked ?? 0, rate: fmt.money(line.hourlyRate) })}
                    </dd>
                  )}
                </div>
                <div><dt className="text-ink-muted">{t("salaries.allowances")}</dt><dd className="text-ink">{fmt.money(allowances)}</dd></div>
                <div><dt className="text-ink-muted">{t("salaries.deductions")}</dt><dd className="text-ink">{fmt.money(line.totalDeductions)}</dd></div>
                <div><dt className="text-ink-muted">{t("salaries.net")}</dt><dd className="font-semibold text-ink">{fmt.money(line.net)}</dd></div>
              </dl>
              {line.payslipNo && (
                <p className="text-xs text-ink-faint">{t("payroll.payslipNo")}: {line.payslipNo}</p>
              )}

              {queries.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-ink">{t("myPay.myQueries")}</h3>
                  <ul className="space-y-2">
                    {queries.map((q) => (
                      <li key={q._id} className="rounded-card border border-line bg-surface-muted px-3 py-2 text-sm">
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
                        {q.status === "open" && (
                          <Button size="sm" variant="ghost" className="mt-1"
                            disabled={net.blocked || withdraw.isPending} title={net.hint}
                            onClick={() => withdraw.mutate(q._id)}>
                            {t("myPay.withdraw")}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          );
        })
      )}

      <Modal open={asking !== null} onClose={() => setAsking(null)} title={t("myPay.raiseTitle")} size="md" closeOnBackdrop={false}>
        {asking && (
          <QueryForm
            key={asking.line._id}
            item={asking}
            onClose={() => setAsking(null)}
            onDone={() => {
              setAsking(null);
              toast({ kind: "success", title: t("myPay.sentToast") });
              void qc.invalidateQueries({ queryKey: ["my-payroll"] });
            }}
          />
        )}
      </Modal>
    </div>
  );
}

function QueryForm({ item, onClose, onDone }: { item: MyPayrollItem; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const month = item.run.periodMonth;

  const optsQ = useQuery({ queryKey: ["my-payroll", "form-options"], queryFn: fetchMyQueryFormOptions });

  const [kind, setKind]         = useState<PayrollQueryKind>("marked_absent");
  const [date, setDate]         = useState("");
  const [periodId, setPeriodId] = useState("");
  const [periods, setPeriods]   = useState("1");
  const [colleague, setColleague] = useState("");
  const [message, setMessage]   = useState("");

  const isPeriod = kind !== "other";
  const n = Number(periods);
  const valid = isPeriod
    ? date.startsWith(`${month}-`) && Number.isInteger(n) && n >= 1 && n <= 20 &&
      (kind !== "replacement" || colleague !== "")
    : message.trim().length > 0;

  const send = useMutation({
    mutationFn: () => {
      const body: NewPayrollQuery = { kind, message: message.trim() || undefined };
      if (isPeriod) {
        body.date = date;
        body.periods = n;
        if (periodId) body.periodId = periodId;
        if (kind === "replacement") body.replacedUserId = colleague;
      }
      return raisePayrollQuery(item.line._id, body);
    },
    onSuccess: onDone,
    onError: (err) => toast({ kind: "error", title: t("myPay.raiseTitle"), message: getErrorMessage(err) }),
  });

  // The last day of the run's month, for the date picker's bounds.
  const [y, m] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (valid) send.mutate(); }}>
      <FormField label={t("myPay.kind")} required>
        <SelectField value={kind} onChange={(e) => setKind(e.target.value as PayrollQueryKind)}
          options={KINDS.map((k) => ({ value: k, label: t(`payrollQuery.kind.${k}`) }))} />
      </FormField>

      {isPeriod && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FormField label={t("myPay.date")} required>
              <Input type="date" min={`${month}-01`} max={`${month}-${String(lastDay).padStart(2, "0")}`}
                value={date} onChange={(e) => setDate(e.target.value)} />
            </FormField>
            <FormField label={t("myPay.period")}>
              <SelectField value={periodId} onChange={(e) => setPeriodId(e.target.value)}
                options={[{ value: "", label: "—" }, ...(optsQ.data?.periods ?? []).map((p) => ({
                  value: p._id, label: `${p.name} (${p.startTime}–${p.endTime})`,
                }))]} />
            </FormField>
            <FormField label={t("myPay.periods")} required>
              <Input type="number" min={1} max={20} step={1} className="text-right tabular"
                value={periods} onChange={(e) => setPeriods(e.target.value)} />
            </FormField>
          </div>
          {kind === "replacement" && (
            <FormField label={t("myPay.colleague")} required>
              <SelectField value={colleague} onChange={(e) => setColleague(e.target.value)}
                options={[{ value: "", label: "—" }, ...(optsQ.data?.colleagues ?? []).map((c) => ({ value: c._id, label: c.name }))]} />
            </FormField>
          )}
        </>
      )}

      <FormField label={isPeriod ? t("myPay.messageOptional") : t("myPay.message")} required={!isPeriod}>
        <Textarea rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
      </FormField>

      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" loading={send.isPending} disabled={!valid}>{t("myPay.send")}</Button>
      </div>
    </form>
  );
}
