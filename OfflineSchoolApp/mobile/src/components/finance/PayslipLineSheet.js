// src/components/finance/PayslipLineSheet.js
//
// Edit one draft payslip line, or add one by hand — the phone's copy of
// web/src/pages/finance/PayslipLineModal.tsx, with the same rules:
//
//   • whole amounts; negatives only on an adjustment run, where every figure
//     is a delta (PayslipLineModal.tsx:24-25, 74-79; payroll.service.js
//     cleanLines / cleanAmount on the server);
//   • every allowance / deduction row needs a label;
//   • hours are sent only when they were changed, and then the base is left
//     out unless it was edited too — sending hours makes the server recompute
//     base = rate × hours (PayslipLineModal.tsx:94-99);
//   • the change lives on the payslip, never on the salary record.

import React, { useState } from "react";
import { Text, TextInput } from "react-native";

import { useTranslation } from "../../i18n/useTranslation";
import { formatMoney } from "../../i18n/format";
import { Sheet, Field, Btn, AmountRows, StaffPicker, ui, FC } from "./FinanceUi";

const toRows = (lines) =>
  (lines ?? []).map((l) => ({ code: l.code, label: l.label, amount: String(l.amount) }));

const isWhole = (v, allowNegative) =>
  String(v).trim() !== "" && Number.isInteger(Number(v)) && (allowNegative || Number(v) >= 0);

function LineForm({ onClose, line, isAdjustment, staffOptions, saving, onSave }) {
  const { t } = useTranslation();
  const hourly    = line?.payType === "hourly";
  const byPeriods = hourly && line?.periodsTaught != null;

  const [userId, setUserId]         = useState("");
  const [base, setBase]             = useState(String(line?.baseAmount ?? 0));
  const [hours, setHours]           = useState(line?.hoursWorked != null ? String(line.hoursWorked) : "");
  const [allowances, setAllowances] = useState(() => toRows(line?.allowances));
  const [deductions, setDeductions] = useState(() => toRows(line?.deductions));
  const [note, setNote]             = useState(line?.note ?? "");

  const allRows = [...allowances, ...deductions];
  const valid = Boolean(
    (line || userId) &&
    isWhole(base, isAdjustment) &&
    (!hourly || hours === "" || Number(hours) >= 0) &&
    allRows.every((r) => r.label.trim() && isWhole(r.amount, isAdjustment))
  );

  const sum   = (rows) => rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const gross = (Number(base) || 0) + sum(allowances);
  const net   = gross - sum(deductions);

  const submit = () => {
    if (!valid) return;
    const clean = (rows) =>
      rows.map((r) => ({ code: r.code ?? "", label: r.label.trim(), amount: Number(r.amount) }));
    const patch = {
      baseAmount: Number(base),
      allowances: clean(allowances),
      deductions: clean(deductions),
      note:       note.trim() || null,
    };
    if (hourly && hours !== "" && Number(hours) !== line?.hoursWorked) {
      patch.hoursWorked = Number(hours);
      if (Number(base) === line?.baseAmount) delete patch.baseAmount;
    }
    onSave(patch, line ? undefined : userId);
  };

  return (
    <Sheet
      open
      title={line ? t("financeMore.payroll.editLineTitle") : t("financeMore.payroll.addLineTitle")}
      onClose={onClose}
      footer={
        <>
          <Text style={[ui.body, { flex: 1, alignSelf: "center" }]}>
            {t("financeMore.payroll.net")}: <Text style={{ fontWeight: "700", color: FC.ink }}>{formatMoney(net)}</Text>
          </Text>
          <Btn tone="secondary" label={t("common.cancel")} onPress={onClose} />
          <Btn label={t("common.save")} onPress={submit} disabled={!valid} busy={saving} />
        </>
      }
    >
      <Text style={ui.body}>
        {isAdjustment ? t("financeMore.payroll.deltaHint") : t("financeMore.payroll.editLineHint")}
      </Text>

      <Field label={t("financeMore.payroll.staffMember")} required={!line}>
        {line ? (
          <Text style={ui.chosen}>{line.staff?.name ?? line.userId}</Text>
        ) : (
          <StaffPicker
            staff={staffOptions}
            value={userId}
            onChange={setUserId}
            emptyText={t("financeMore.payroll.noStaffLeft")}
          />
        )}
      </Field>

      <Field label={t("financeMore.payroll.base")} required>
        <TextInput
          style={[ui.input, ui.amountInput, { width: "100%" }]}
          value={base}
          onChangeText={setBase}
          keyboardType={isAdjustment ? "numbers-and-punctuation" : "number-pad"}
          accessibilityLabel={t("financeMore.payroll.base")}
        />
      </Field>

      {hourly && (
        <Field
          label={byPeriods ? t("financeMore.payroll.periodsTaught") : t("financeMore.payroll.hoursWorked")}
          hint={line?.hourlyRate != null
            ? byPeriods
              ? t("financeMore.payroll.periodsHint", { rate: formatMoney(line.hourlyRate) })
              : t("financeMore.payroll.hoursHint", { rate: formatMoney(line.hourlyRate) })
            : undefined}
        >
          <TextInput
            style={[ui.input, ui.amountInput, { width: "100%" }]}
            value={hours}
            onChangeText={setHours}
            keyboardType={byPeriods ? "number-pad" : "decimal-pad"}
            accessibilityLabel={byPeriods ? t("financeMore.payroll.periodsTaught") : t("financeMore.payroll.hoursWorked")}
          />
        </Field>
      )}

      <Field label={t("financeMore.payroll.allowances")}>
        <AmountRows
          rows={allowances}
          onChange={setAllowances}
          addLabel={t("financeMore.payroll.addAllowance")}
          allowNegative={isAdjustment}
        />
      </Field>
      <Field label={t("financeMore.payroll.deductions")}>
        <AmountRows
          rows={deductions}
          onChange={setDeductions}
          addLabel={t("financeMore.payroll.addDeduction")}
          allowNegative={isAdjustment}
        />
      </Field>

      <Field label={t("financeMore.payroll.note")}>
        <TextInput
          style={[ui.input, ui.multiline]}
          value={note}
          onChangeText={setNote}
          maxLength={500}
          multiline
          placeholder={t("financeMore.payroll.notePlaceholder")}
          placeholderTextColor={FC.inkFaint}
          accessibilityLabel={t("financeMore.payroll.note")}
        />
      </Field>
    </Sheet>
  );
}

/**
 * Mounted per opening and keyed by the line, so the form starts from that
 * line's figures without an effect copying them into state (as on the web).
 */
export default function PayslipLineSheet({ open, line, ...rest }) {
  if (!open) return null;
  return <LineForm key={line?._id ?? "new"} line={line} {...rest} />;
}

