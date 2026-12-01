// web/src/pages/finance/payroll.tsx
//
// Generate a month → review the drafts → confirm.
//
// The three-step shape is the whole point: generating writes nothing anybody
// gets paid from, and payslip numbers are only minted on confirmation, so the
// sequence contains no holes for runs that were discarded.
//
// While a draft: lines can be edited (stored on the payslip, never written back
// to the salary record), excluded, added by hand; the whole draft can be
// regenerated from the current salary records (edited lines kept) or discarded.
//
// Once confirmed a run is never edited. It is either corrected by an
// "Adjustment n" run holding only the deltas, or reversed, which appends
// mirror payslips and leaves the originals exactly as issued.

import { Fragment, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Play, ChevronLeft, Info, Pencil, RotateCcw, Trash2, Plus, Ban, Undo2, Send, Lock, MessageSquare } from "lucide-react";

import { useUser }          from "@/store/auth.store";
import { PageHeader }       from "@/components/ui/PageHeader";
import { Card }             from "@/components/ui/Card";
import { Button }           from "@/components/ui/Button";
import { Badge }            from "@/components/ui/Badge";
import { DASH_TINT }        from "@/config/dashboardTint";
import { cn }               from "@/utils/cn";
import { Modal }            from "@/components/ui/Modal";
import { PageSpinner, Spinner } from "@/components/ui/Spinner";
import { FormField, Input, SelectField, Textarea } from "@/components/ui/FormField";
import { useToast }         from "@/components/ui/Toast";
import {
  Table, THead, Th, TBody, Tr, Td, EmptyTable,
} from "@/components/ui/DataTable";
import { useFormat }        from "@/i18n/format";
import { getErrorMessage }  from "@/lib/axios";
import NeedsInternet        from "@/components/offline/NeedsInternet";
import { useNeedsInternet } from "@/hooks/useNeedsInternet";
import {
  fetchRuns, fetchRun, generateRun, confirmRun, reverseRun,
  editPayslipLine, setPayslipExcluded, addPayslipLine,
  regenerateRun, discardRun, createAdjustment, fetchStaff,
  sendRunForReview, closeRunReview, respondToPayrollQuery,
} from "@/services/finance.service";
import type {
  PayrollQuery, PayrollRun, Payslip, PayslipLinePatch, RunStatus, SpendMethod,
} from "@/types/finance.types";
import { PayslipLineModal } from "./PayslipLineModal";
import { QueryList, RespondDialog } from "./PayrollQueries";

const METHODS: SpendMethod[] = ["cash", "mobile_money", "bank", "cheque", "other"];

const STATUS_VARIANT: Record<RunStatus, "warning" | "success" | "danger" | "info"> = {
  draft:     "warning",
  approved:  "info",
  confirmed: "success",
  reversed:  "danger",
};

/** Current month as YYYY-MM, which is what the API expects. */
const thisMonth = () => new Date().toISOString().slice(0, 7);

const isAdjustment = (run?: Pick<PayrollRun, "adjustmentNo"> | null) => (run?.adjustmentNo ?? 0) > 0;

export default function PayrollPage() {
  const { t }    = useTranslation();
  const fmt      = useFormat();
  const qc       = useQueryClient();
  const { toast } = useToast();
  const schoolId = useUser()?.schoolId ?? "";

  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Generating, confirming and reversing are computed by the server from
  // salary scales the desktop does not mirror: online-only there.
  const net = useNeedsInternet();
  const [genOpen, setGenOpen]       = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reviewOpen, setReviewOpen]   = useState(false);
  const [closeReviewOpen, setCloseReviewOpen] = useState(false);
  /** The query being answered, and how. */
  const [responding, setResponding] = useState<{ query: PayrollQuery; decision: "accept" | "reject" } | null>(null);
  const [reverseOpen, setReverseOpen] = useState(false);
  const [regenOpen, setRegenOpen]     = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [adjustOpen, setAdjustOpen]   = useState(false);
  /** The line in the editor: a payslip, "new" to add one, or null when closed. */
  const [editing, setEditing] = useState<Payslip | "new" | null>(null);
  const [month, setMonth]   = useState(thisMonth());
  const [method, setMethod] = useState<SpendMethod>("bank");
  const [reason, setReason] = useState("");

  const runsQ = useQuery({
    queryKey: ["finance", "payroll", schoolId],
    queryFn:  () => fetchRuns(schoolId),
    enabled:  !!schoolId,
  });

  const detailQ = useQuery({
    queryKey: ["finance", "payroll", schoolId, selectedId],
    queryFn:  () => fetchRun(selectedId as string, schoolId),
    enabled:  !!schoolId && !!selectedId,
  });

  const invalidate = () => { void qc.invalidateQueries({ queryKey: ["finance"] }); };

  const generateMutation = useMutation({
    mutationFn: () => generateRun(schoolId, month),
    onSuccess: (res) => {
      toast({ kind: "success", title: t("payroll.generated") });
      setGenOpen(false);
      invalidate();
      setSelectedId(res.run._id);
    },
    onError: (err) =>
      toast({ kind: "error", title: t("payroll.generate"), message: getErrorMessage(err) }),
  });

  const confirmMutation = useMutation({
    mutationFn: () => confirmRun(selectedId as string, schoolId, method),
    onSuccess: () => {
      toast({ kind: "success", title: t("payroll.confirmedToast") });
      setConfirmOpen(false);
      invalidate();
    },
    onError: (err) =>
      toast({ kind: "error", title: t("payroll.confirmRun"), message: getErrorMessage(err) }),
  });

  const reverseMutation = useMutation({
    mutationFn: () => reverseRun(selectedId as string, schoolId, reason.trim()),
    onSuccess: () => {
      toast({ kind: "success", title: t("payroll.reversedToast") });
      setReverseOpen(false);
      setReason("");
      invalidate();
    },
    onError: (err) =>
      toast({ kind: "error", title: t("payroll.reverseRun"), message: getErrorMessage(err) }),
  });

  const staffQ = useQuery({
    queryKey: ["finance", "staff", schoolId],
    queryFn:  () => fetchStaff(schoolId),
    enabled:  !!schoolId && editing === "new",
  });

  const fail = (title: string) => (err: unknown) =>
    toast({ kind: "error", title, message: getErrorMessage(err) });

  const lineMutation = useMutation({
    mutationFn: ({ patch, userId }: { patch: PayslipLinePatch; userId?: string }) =>
      editing && editing !== "new"
        ? editPayslipLine(selectedId as string, editing._id, schoolId, patch)
        : addPayslipLine(selectedId as string, schoolId, userId as string, patch),
    onSuccess: () => {
      toast({ kind: "success", title: t("payroll.lineSaved") });
      setEditing(null);
      invalidate();
    },
    onError: fail(t("payroll.editLineTitle")),
  });

  const excludeMutation = useMutation({
    mutationFn: ({ lineId, excluded }: { lineId: string; excluded: boolean }) =>
      setPayslipExcluded(selectedId as string, lineId, schoolId, excluded),
    onSuccess: invalidate,
    onError: fail(t("payroll.exclude")),
  });

  const regenMutation = useMutation({
    mutationFn: () => regenerateRun(selectedId as string, schoolId),
    onSuccess: (res) => {
      toast({ kind: "success", title: t("payroll.regeneratedToast", res) });
      setRegenOpen(false);
      invalidate();
    },
    onError: fail(t("payroll.regenerate")),
  });

  const discardMutation = useMutation({
    mutationFn: () => discardRun(selectedId as string, schoolId),
    onSuccess: () => {
      toast({ kind: "success", title: t("payroll.discardedToast") });
      setDiscardOpen(false);
      setSelectedId(null);
      invalidate();
    },
    onError: fail(t("payroll.discard")),
  });

  const adjustMutation = useMutation({
    mutationFn: () => createAdjustment(selectedId as string, schoolId),
    onSuccess: (res) => {
      toast({ kind: "success", title: t("payroll.adjustmentCreated") });
      setAdjustOpen(false);
      invalidate();
      setSelectedId(res.run._id);
    },
    onError: fail(t("payroll.addAdjustment")),
  });

  const reviewMutation = useMutation({
    mutationFn: () => sendRunForReview(selectedId as string, schoolId),
    onSuccess: (res) => {
      toast({ kind: "success", title: t("payrollReview.sentToast", { count: res.staff, days: res.days }) });
      setReviewOpen(false);
      invalidate();
    },
    onError: fail(t("payrollReview.send")),
  });

  const closeReviewMutation = useMutation({
    mutationFn: () => closeRunReview(selectedId as string, schoolId),
    onSuccess: () => {
      toast({ kind: "success", title: t("payrollReview.closedToast") });
      setCloseReviewOpen(false);
      invalidate();
    },
    onError: fail(t("payrollReview.closeEarly")),
  });

  const respondMutation = useMutation({
    mutationFn: (body: { decision: "accept" | "reject"; response?: string; periods?: number }) =>
      respondToPayrollQuery(selectedId as string, responding!.query._id, schoolId, body),
    onSuccess: () => {
      toast({ kind: "success", title: t("payrollQuery.answeredToast") });
      setResponding(null);
      invalidate();
    },
    onError: fail(t("payrollQuery.respond")),
  });

  const runLabel = (run: PayrollRun) =>
    isAdjustment(run)
      ? t("payroll.adjustmentLabel", { month: fmt.monthLabel(run.periodMonth), n: run.adjustmentNo })
      : fmt.monthLabel(run.periodMonth);

  if (runsQ.isLoading) return <PageSpinner />;

  const runs = runsQ.data ?? [];

  // ── Detail view ────────────────────────────────────────────────────────────
  if (selectedId) {
    const detail   = detailQ.data;
    const run      = detail?.run;
    const payslips = detail?.payslips ?? [];
    const isDraft    = run?.status === "draft";
    const adjustment = isAdjustment(run);
    const excludedCount = payslips.filter((p) => p.excluded && p.status === "draft").length;
    const includedCount = payslips.filter((p) => !p.excluded && !p.reversesId).length;
    const onRun = new Set(payslips.map((p) => p.userId));
    const queries     = detail?.queries ?? [];
    const reviewState = run?.reviewState ?? "none";
    const openQueries = queries.filter((q) => q.status === "open").length;
    const queriesByLine = new Map<string, PayrollQuery[]>();
    for (const q of queries) {
      const k = String(q.lineId);
      queriesByLine.set(k, [...(queriesByLine.get(k) ?? []), q]);
    }
    // Why approval/payment is held back, if it is: the review, then queries.
    const reviewHold =
      reviewState === "open"
        ? t("payrollReview.holdOpen", { date: fmt.dateTime(run?.reviewDeadline) })
        : openQueries > 0
          ? t("payrollReview.holdQueries", { count: openQueries })
          : null;
    const respondingLine = responding
      ? payslips.find((p) => p._id === responding.query.lineId)
      : undefined;

    return (
      <div className="space-y-5">
        <PageHeader
          title={run ? runLabel(run) : t("payroll.title")}
          description={run ? t(`payroll.${run.status}`) : undefined}
          actions={
            <>
              <Button
                variant="ghost"
                icon={<ChevronLeft className="h-4 w-4" />}
                onClick={() => setSelectedId(null)}
              >
                {t("common.back")}
              </Button>
              {isDraft && !adjustment && (
                <Button variant="secondary" icon={<RotateCcw className="h-4 w-4" />}
                  disabled={net.blocked} title={net.hint} onClick={() => setRegenOpen(true)}>
                  {t("payroll.regenerate")}
                </Button>
              )}
              {isDraft && (
                <Button variant="secondary" icon={<Plus className="h-4 w-4" />}
                  disabled={net.blocked} title={net.hint} onClick={() => setEditing("new")}>
                  {t("payroll.addLine")}
                </Button>
              )}
              {(isDraft || run?.status === "approved") && (
                <Button variant="ghost" icon={<Trash2 className="h-4 w-4" />}
                  disabled={net.blocked} title={net.hint} onClick={() => setDiscardOpen(true)}>
                  {t("payroll.discard")}
                </Button>
              )}
              {isDraft && reviewState !== "open" && (
                <Button variant="secondary" icon={<Send className="h-4 w-4" />}
                  disabled={net.blocked || includedCount === 0} title={net.hint}
                  onClick={() => setReviewOpen(true)}>
                  {reviewState === "closed" ? t("payrollReview.sendAgain") : t("payrollReview.send")}
                </Button>
              )}
              {reviewState === "open" && isDraft && (
                <Button variant="secondary" icon={<Lock className="h-4 w-4" />}
                  disabled={net.blocked || openQueries > 0}
                  title={openQueries > 0 ? t("payrollReview.holdQueries", { count: openQueries }) : net.hint}
                  onClick={() => setCloseReviewOpen(true)}>
                  {t("payrollReview.closeEarly")}
                </Button>
              )}
              {(isDraft || run?.status === "approved") && (
                <Button disabled={net.blocked || includedCount === 0 || !!reviewHold}
                  title={reviewHold ?? net.hint}
                  onClick={() => setConfirmOpen(true)}>
                  {t("payroll.confirmRun")}
                </Button>
              )}
              {run?.status === "confirmed" && !adjustment && (
                <Button variant="secondary" icon={<Plus className="h-4 w-4" />}
                  disabled={net.blocked} title={net.hint} onClick={() => setAdjustOpen(true)}>
                  {t("payroll.addAdjustment")}
                </Button>
              )}
              {run?.status === "confirmed" && (
                <Button variant="danger" disabled={net.blocked} title={net.hint} onClick={() => setReverseOpen(true)}>
                  {t("payroll.reverseRun")}
                </Button>
              )}
            </>
          }
        />

        <NeedsInternet />

        {detailQ.isLoading || !run ? (
          <div className="flex justify-center py-12"><Spinner /></div>
        ) : (
          <>
            {(run.status === "draft" || adjustment) && run.status !== "reversed" && (
              <div className="flex items-start gap-2 rounded-card border border-warning/30 bg-warning/8 px-4 py-3 text-sm text-ink-body">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" aria-hidden="true" />
                <p>
                  {run.status === "draft" && t("payroll.draftNotice")}
                  {run.status === "draft" && adjustment && " "}
                  {adjustment && t("payroll.adjustmentNotice")}
                </p>
              </div>
            )}
            {reviewState !== "none" && run.status !== "reversed" && (
              <div className={cn(
                "flex items-start gap-2 rounded-card border px-4 py-3 text-sm text-ink-body",
                reviewState === "open" || openQueries > 0
                  ? "border-info/30 bg-info/8" : "border-success/30 bg-success/8",
              )}>
                <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-info-text" aria-hidden="true" />
                <p>
                  {reviewState === "open"
                    ? t("payrollReview.openNotice", { date: fmt.dateTime(run.reviewDeadline) })
                    : t("payrollReview.closedNotice", { date: fmt.dateTime(run.reviewClosedAt ?? run.reviewDeadline) })}
                  {" "}
                  {openQueries > 0
                    ? t("payrollReview.openQueries", { count: openQueries })
                    : queries.length > 0 ? t("payrollReview.allAnswered") : t("payrollReview.noQueries")}
                </p>
              </div>
            )}
            {run.status === "reversed" && (
              <div className="flex items-start gap-2 rounded-card border border-danger/30 bg-danger/8 px-4 py-3 text-sm text-ink-body">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-danger-text" aria-hidden="true" />
                <p>{t("payroll.reversedNotice", {
                  date:   fmt.dateTime(run.reversedAt),
                  reason: run.reversalReason ?? "—",
                })}</p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {([
                ["payroll.staffLabel", run.staffCount, false],
                ["salaries.gross",           run.totalGross, true],
                ["salaries.deductions",      run.totalDeductions, true],
                ["salaries.net",             run.totalNet, true],
              ] as const).map(([key, value, isMoney]) => (
                <Card key={key} className={DASH_TINT.teal.card}>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">
                    {t(key)}
                  </p>
                  <p
                    className={cn(
                      "mt-2 font-display text-[22px] leading-none tabular",
                      key === "salaries.deductions" ? DASH_TINT.red.number
                        : key === "salaries.net" ? DASH_TINT.green.number
                        : DASH_TINT.teal.number,
                    )}
                  >
                    {isMoney ? fmt.money(value) : fmt.number(value)}
                  </p>
                </Card>
              ))}
            </div>

            <Card padding={false}>
              <Table>
                <THead>
                  <Tr>
                    <Th>{t("salaries.staff")}</Th>
                    <Th>{t("payroll.payslipNo")}</Th>
                    <Th numeric>{t("salaries.base")}</Th>
                    <Th numeric>{t("salaries.allowances")}</Th>
                    <Th numeric>{t("salaries.deductions")}</Th>
                    <Th numeric>{t("salaries.net")}</Th>
                    {isDraft && <Th />}
                  </Tr>
                </THead>
                <TBody>
                  {payslips.length === 0 && (
                    <Tr>
                      <Td className="text-ink-muted">{t("payroll.noLines")}</Td>
                    </Tr>
                  )}
                  {payslips.map((p) => (
                    <Fragment key={p._id}>
                    <Tr className={cn(p.excluded && "opacity-60")}>
                      <Td className="font-medium text-ink">
                        <span className={cn(p.excluded && "line-through")}>{p.staff?.name ?? p.userId}</span>
                        {p.excluded && <Badge variant="danger" className="ml-2">{t("payroll.excludedBadge")}</Badge>}
                        {(queriesByLine.get(p._id) ?? []).some((q) => q.status === "open") && (
                          <Badge variant="warning" className="ml-2">{t("payrollQuery.openBadge")}</Badge>
                        )}
                        {p.editedAt && <Badge variant="info" className="ml-2">{t("payroll.editedBadge")}</Badge>}
                        {p.note && (
                          <span className="block text-[11px] font-normal text-ink-faint">{p.note}</span>
                        )}
                      </Td>
                      <Td className="text-ink-muted">
                        {p.payslipNo ?? (
                          <span className="text-ink-faint">{t("payroll.pendingNumber")}</span>
                        )}
                      </Td>
                      <Td numeric className="text-ink-muted">
                        {fmt.money(p.baseAmount)}
                        {p.payType === "hourly" && p.hoursWorked != null && p.hourlyRate != null && (
                          <span className="block text-[11px] text-ink-faint tabular">
                            {p.periodsTaught != null
                              ? t("payroll.periodsLine", {
                                  count: p.periodsTaught,
                                  rate:  fmt.money(p.hourlyRate),
                                })
                              : t("payroll.hoursLine", {
                                  hours: p.hoursWorked,
                                  rate:  fmt.money(p.hourlyRate),
                                })}
                          </span>
                        )}
                      </Td>
                      <Td numeric className="text-ink-muted">
                        {fmt.money(p.allowances.reduce((s, a) => s + a.amount, 0))}
                      </Td>
                      <Td numeric className="text-ink-muted">{fmt.money(p.totalDeductions)}</Td>
                      <Td numeric className="font-semibold text-ink">{fmt.money(p.net)}</Td>
                      {isDraft && (
                        <Td numeric>
                          <div className="flex justify-end gap-1">
                            <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />}
                              disabled={net.blocked || !!p.excluded} title={net.hint}
                              onClick={() => setEditing(p)}>
                              {t("payroll.editLine")}
                            </Button>
                            <Button size="sm" variant="ghost"
                              icon={p.excluded ? <Undo2 className="h-3.5 w-3.5" /> : <Ban className="h-3.5 w-3.5" />}
                              disabled={net.blocked || excludeMutation.isPending} title={net.hint}
                              onClick={() => excludeMutation.mutate({ lineId: p._id, excluded: !p.excluded })}>
                              {p.excluded ? t("payroll.include") : t("payroll.exclude")}
                            </Button>
                          </div>
                        </Td>
                      )}
                    </Tr>
                    {(queriesByLine.get(p._id)?.length ?? 0) > 0 && (
                      <Tr>
                        <Td colSpan={isDraft ? 7 : 6} wrap className="bg-surface-muted">
                          <QueryList
                            queries={queriesByLine.get(p._id) ?? []}
                            canRespond={isDraft && !net.blocked}
                            onRespond={(query, decision) => setResponding({ query, decision })}
                          />
                        </Td>
                      </Tr>
                    )}
                    </Fragment>
                  ))}
                </TBody>
              </Table>
            </Card>
          </>
        )}

        <Modal
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          title={t("payroll.confirmTitle")}
          size="sm"
        >
          <div className="space-y-4">
            <p className="text-sm text-ink-muted">{t("payroll.confirmBody")}</p>
            {run && (
              <div className="rounded-card border border-line bg-surface-muted px-4 py-3 text-sm">
                <p className="mb-2 font-medium text-ink">{t("payroll.confirmTotals")}</p>
                <dl className="grid grid-cols-2 gap-y-1 tabular">
                  <dt className="text-ink-muted">{t("payroll.staffLabel")}</dt>
                  <dd className="text-right">{fmt.number(run.staffCount)}</dd>
                  <dt className="text-ink-muted">{t("salaries.gross")}</dt>
                  <dd className="text-right">{fmt.money(run.totalGross)}</dd>
                  <dt className="text-ink-muted">{t("salaries.deductions")}</dt>
                  <dd className="text-right">{fmt.money(run.totalDeductions)}</dd>
                  <dt className="font-semibold text-ink">{t("salaries.net")}</dt>
                  <dd className="text-right font-semibold text-ink">{fmt.money(run.totalNet)}</dd>
                </dl>
                {excludedCount > 0 && (
                  <p className="mt-2 text-warning-text">{t("payroll.confirmExcluded", { count: excludedCount })}</p>
                )}
              </div>
            )}
            <FormField label={t("fees.method")} required>
              <SelectField
                value={method}
                onChange={(e) => setMethod(e.target.value as SpendMethod)}
                options={METHODS.map((m) => ({ value: m, label: t(`method.${m}`) }))}
              />
            </FormField>
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <Button variant="secondary" onClick={() => setConfirmOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button loading={confirmMutation.isPending} onClick={() => confirmMutation.mutate()}>
                {t("payroll.confirmRun")}
              </Button>
            </div>
          </div>
        </Modal>

        <Modal
          open={reverseOpen}
          onClose={() => setReverseOpen(false)}
          title={t("payroll.reverseTitle")}
          size="sm"
          closeOnBackdrop={false}
        >
          <div className="space-y-4">
            <p className="text-sm text-ink-muted">{t("payroll.reverseBody")}</p>
            <FormField label={t("payroll.reverseReason")} required>
              <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            </FormField>
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <Button variant="secondary" onClick={() => setReverseOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="danger"
                loading={reverseMutation.isPending}
                disabled={!reason.trim()}
                onClick={() => reverseMutation.mutate()}
              >
                {t("payroll.reverseRun")}
              </Button>
            </div>
          </div>
        </Modal>

        <ConfirmDialog
          open={regenOpen}
          onClose={() => setRegenOpen(false)}
          title={t("payroll.regenerateTitle")}
          body={t("payroll.regenerateBody")}
          action={t("payroll.regenerate")}
          loading={regenMutation.isPending}
          onConfirm={() => regenMutation.mutate()}
        />
        <ConfirmDialog
          open={discardOpen}
          onClose={() => setDiscardOpen(false)}
          title={t("payroll.discardTitle")}
          body={t("payroll.discardBody")}
          action={t("payroll.discard")}
          danger
          loading={discardMutation.isPending}
          onConfirm={() => discardMutation.mutate()}
        />
        <ConfirmDialog
          open={adjustOpen}
          onClose={() => setAdjustOpen(false)}
          title={t("payroll.adjustmentTitle")}
          body={t("payroll.adjustmentBody")}
          action={t("payroll.addAdjustment")}
          loading={adjustMutation.isPending}
          onConfirm={() => adjustMutation.mutate()}
        />

        <ConfirmDialog
          open={reviewOpen}
          onClose={() => setReviewOpen(false)}
          title={t("payrollReview.sendTitle")}
          body={t("payrollReview.sendBody")}
          action={t("payrollReview.send")}
          loading={reviewMutation.isPending}
          onConfirm={() => reviewMutation.mutate()}
        />
        <ConfirmDialog
          open={closeReviewOpen}
          onClose={() => setCloseReviewOpen(false)}
          title={t("payrollReview.closeTitle")}
          body={t("payrollReview.closeBody")}
          action={t("payrollReview.closeEarly")}
          loading={closeReviewMutation.isPending}
          onConfirm={() => closeReviewMutation.mutate()}
        />
        <RespondDialog
          query={responding?.query ?? null}
          decision={responding?.decision ?? "accept"}
          addsPeriods={respondingLine?.payType === "hourly" && responding?.query.kind !== "other"}
          saving={respondMutation.isPending}
          onClose={() => setResponding(null)}
          onSubmit={(body) => respondMutation.mutate(body)}
        />

        <PayslipLineModal
          open={editing !== null}
          onClose={() => setEditing(null)}
          line={editing === "new" ? null : editing}
          isAdjustment={adjustment}
          staffOptions={(staffQ.data ?? []).filter((s) => !onRun.has(s._id))}
          saving={lineMutation.isPending}
          onSave={(patch, userId) => lineMutation.mutate({ patch, userId })}
        />
      </div>
    );
  }

  // ── List view ──────────────────────────────────────────────────────────────
  return (
    <div className="space-y-5">
      <PageHeader
        title={t("payroll.title")}
        description={t("payroll.blurb")}
        actions={
          <Button icon={<Play className="h-4 w-4" />} disabled={net.blocked} title={net.hint} onClick={() => setGenOpen(true)}>
            {t("payroll.generate")}
          </Button>
        }
      />

      <NeedsInternet />

      <Card padding={false}>
        {runs.length === 0 ? (
          <EmptyTable title={t("payroll.none")} subtitle={t("payroll.noneHint")} />
        ) : (
          <Table>
            <THead>
              <Tr>
                <Th>{t("payroll.month")}</Th>
                <Th>{t("common.status")}</Th>
                <Th numeric>{t("salaries.staff")}</Th>
                <Th numeric>{t("salaries.gross")}</Th>
                <Th numeric>{t("salaries.net")}</Th>
                <Th />
              </Tr>
            </THead>
            <TBody>
              {runs.map((r) => (
                <Tr key={r._id} onClick={() => setSelectedId(r._id)}>
                  <Td className="font-medium text-ink">
                    {isAdjustment(r) ? (
                      <span className="pl-4 text-ink-body">
                        ↳ {t("payroll.adjustmentBadge", { n: r.adjustmentNo })}
                      </span>
                    ) : (
                      fmt.monthLabel(r.periodMonth)
                    )}
                  </Td>
                  <Td>
                    <Badge variant={STATUS_VARIANT[r.status]}>{t(`payroll.${r.status}`)}</Badge>
                    {r.reviewState === "open" && r.status === "draft" && (
                      <Badge variant="info" className="ml-2">{t("payrollReview.inReviewBadge")}</Badge>
                    )}
                    {(r.openQueries ?? 0) > 0 && (
                      <Badge variant="warning" className="ml-2">
                        {t("payrollReview.openQueries", { count: r.openQueries })}
                      </Badge>
                    )}
                  </Td>
                  <Td numeric className="text-ink-muted">{fmt.number(r.staffCount)}</Td>
                  <Td numeric className="text-ink-muted">{fmt.money(r.totalGross)}</Td>
                  <Td numeric className="font-semibold text-ink">{fmt.money(r.totalNet)}</Td>
                  <Td numeric>
                    <span className="text-xs font-medium text-primary-600">
                      {t("payroll.review")}
                    </span>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>

      <Modal open={genOpen} onClose={() => setGenOpen(false)} title={t("payroll.generate")} size="sm">
        <form
          className="space-y-4"
          onSubmit={(e) => { e.preventDefault(); generateMutation.mutate(); }}
        >
          <FormField label={t("payroll.month")} required>
            <Input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            />
          </FormField>
          <p className="text-sm text-ink-muted">{t("payroll.draftNotice")}</p>
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button type="button" variant="secondary" onClick={() => setGenOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" loading={generateMutation.isPending} disabled={!month}>
              {t("payroll.generate")}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/** A plain yes/no dialog for the draft actions that need one. */
function ConfirmDialog({
  open, onClose, title, body, action, danger = false, loading, onConfirm,
}: {
  open: boolean; onClose: () => void; title: string; body: string;
  action: string; danger?: boolean; loading: boolean; onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm">
      <div className="space-y-4">
        <p className="text-sm text-ink-muted">{body}</p>
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant={danger ? "danger" : "primary"} loading={loading} onClick={onConfirm}>
            {action}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
