// web/src/pages/finance/PayslipLineModal.tsx
//
// Edit one draft payslip line, or add one by hand.
//
// The change is stored on the payslip only — the staff member's salary record
// is never written back — so the hint says so in the dialog itself. On an
// adjustment run every figure is a delta and may be negative.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, X } from "lucide-react";

import { Modal }  from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { FormField, Input, SelectField, Textarea } from "@/components/ui/FormField";
import { useFormat } from "@/i18n/format";
import type { Payslip, PayslipLinePatch, StaffRef } from "@/types/finance.types";

interface Row { code?: string; label: string; amount: string }

const toRows = (lines: Payslip["allowances"] | undefined): Row[] =>
  (lines ?? []).map((l) => ({ code: l.code, label: l.label, amount: String(l.amount) }));

const isWhole = (v: string, allowNegative: boolean) =>
  v.trim() !== "" && Number.isInteger(Number(v)) && (allowNegative || Number(v) >= 0);

interface Props {
  open:          boolean;
  onClose:       () => void;
  /** The line being edited; null to add a new one. */
  line:          Payslip | null;
  /** Adjustment runs hold deltas, so negatives are allowed. */
  isAdjustment:  boolean;
  /** For "add": who can be chosen (people already on the run are left out). */
  staffOptions?: StaffRef[];
  saving:        boolean;
  onSave:        (patch: PayslipLinePatch, userId?: string) => void;
}

export function PayslipLineModal(props: Props) {
  const { t } = useTranslation();
  const { open, onClose, line } = props;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={line ? t("payroll.editLineTitle") : t("payroll.addLineTitle")}
      size="md"
      closeOnBackdrop={false}
    >
      {/* Mounted per opening, keyed by line, so the form starts from that
          line's figures without an effect copying them into state. */}
      {open && <LineForm key={line?._id ?? "new"} {...props} />}
    </Modal>
  );
}

function LineForm({
  onClose, line, isAdjustment, staffOptions = [], saving, onSave,
}: Props) {
  const { t } = useTranslation();
  const fmt   = useFormat();
  const hourly = line?.payType === "hourly";
  /** Paid by periods taught (each one hour) rather than clocked hours. */
  const byPeriods = hourly && line?.periodsTaught != null;

  const [userId, setUserId]         = useState("");
  const [base, setBase]             = useState(String(line?.baseAmount ?? 0));
  const [hours, setHours]           = useState(line?.hoursWorked != null ? String(line.hoursWorked) : "");
  const [allowances, setAllowances] = useState<Row[]>(() => toRows(line?.allowances));
  const [deductions, setDeductions] = useState<Row[]>(() => toRows(line?.deductions));
  const [note, setNote]             = useState(line?.note ?? "");

  const allRows = [...allowances, ...deductions];
  const valid =
    (line || userId) &&
    isWhole(base, isAdjustment) &&
    (!hourly || hours === "" || Number(hours) >= 0) &&
    allRows.every((r) => r.label.trim() && isWhole(r.amount, isAdjustment));

  const sum = (rows: Row[]) => rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const gross = (Number(base) || 0) + sum(allowances);
  const net   = gross - sum(deductions);

  const submit = () => {
    const clean = (rows: Row[]) =>
      rows.map((r) => ({ code: r.code ?? "", label: r.label.trim(), amount: Number(r.amount) }));
    const patch: PayslipLinePatch = {
      baseAmount: Number(base),
      allowances: clean(allowances),
      deductions: clean(deductions),
      note:       note.trim() || null,
    };
    // Hours only when they were actually changed: sending them makes the
    // server recompute base = rate × hours, which must not undo a base edit.
    if (hourly && hours !== "" && Number(hours) !== line?.hoursWorked) {
      patch.hoursWorked = Number(hours);
      if (Number(base) === line?.baseAmount) delete patch.baseAmount;
    }
    onSave(patch, line ? undefined : userId);
  };

  const rowEditor = (
    rows: Row[],
    set: (r: Row[]) => void,
    addLabel: string,
  ) => (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input
            className="flex-1"
            placeholder={t("payroll.lineLabel")}
            aria-label={t("payroll.lineLabel")}
            value={r.label}
            onChange={(e) => set(rows.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
          />
          <Input
            className="w-32 text-right tabular"
            type="number"
            step={1}
            aria-label={t("payroll.amount")}
            value={r.amount}
            onChange={(e) => set(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
          />
          <button
            type="button"
            className="rounded p-1.5 text-ink-muted hover:bg-canvas hover:text-danger-text"
            aria-label={t("common.remove")}
            onClick={() => set(rows.filter((_, j) => j !== i))}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        icon={<Plus className="h-4 w-4" />}
        onClick={() => set([...rows, { label: "", amount: "0" }])}
      >
        {addLabel}
      </Button>
    </div>
  );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => { e.preventDefault(); if (valid) submit(); }}
    >
      <p className="text-sm text-ink-muted">
        {isAdjustment ? t("payroll.deltaHint") : t("payroll.editLineHint")}
      </p>

      {line ? (
        <p className="font-medium text-ink">{line.staff?.name ?? line.userId}</p>
      ) : (
        <FormField label={t("payroll.staffMember")} required>
          <SelectField
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            options={[
              { value: "", label: "—" },
              ...staffOptions.map((s) => ({ value: s._id, label: s.name })),
            ]}
          />
        </FormField>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField label={t("salaries.base")} required>
          <Input
            type="number"
            step={1}
            className="text-right tabular"
            value={base}
            onChange={(e) => setBase(e.target.value)}
          />
        </FormField>
        {hourly && (
          <FormField
            label={byPeriods ? t("payroll.periodsTaught") : t("payroll.hoursWorked")}
            hint={line?.hourlyRate != null
              ? byPeriods
                ? t("payroll.periodsHint", { rate: fmt.money(line.hourlyRate) })
                : `× ${fmt.money(line.hourlyRate)}/h`
              : undefined}
          >
            <Input
              type="number"
              step={byPeriods ? 1 : 0.25}
              min={0}
              className="text-right tabular"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
            />
          </FormField>
        )}
      </div>

      <FormField label={t("salaries.allowances")}>
        {rowEditor(allowances, setAllowances, t("payroll.addAllowance"))}
      </FormField>
      <FormField label={t("salaries.deductions")}>
        {rowEditor(deductions, setDeductions, t("payroll.addDeduction"))}
      </FormField>

      <FormField label={t("payroll.note")}>
        <Textarea
          rows={2}
          maxLength={500}
          placeholder={t("payroll.notePlaceholder")}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </FormField>

      <div className="flex items-center justify-between gap-2 border-t border-line pt-4">
        <p className="text-sm text-ink-muted">
          {t("salaries.net")}: <span className="font-semibold text-ink tabular">{fmt.money(net)}</span>
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={saving} disabled={!valid}>
            {t("common.save")}
          </Button>
        </div>
      </div>
    </form>
  );
}

export default PayslipLineModal;
