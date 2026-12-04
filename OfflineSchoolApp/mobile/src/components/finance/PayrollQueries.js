// src/components/finance/PayrollQueries.js
//
// Staff queries on a payroll line as the bursar sees them under that line, and
// the sheet that answers one — web/src/pages/finance/PayrollQueries.tsx and
// payrollQueryFormat.ts, with the same rules:
//
//   • accepting a period query on an hourly line adds the periods at the
//     teacher's rate (one period = one hour); the bursar may accept fewer, or
//     none: a whole number from 0 to 20 (PayrollQueries.tsx:107-108, and the
//     server's check in payroll.service.js respondToQuery);
//   • rejecting needs a reason, which the staff member sees.

import React, { useState } from "react";
import { View, Text, TextInput, StyleSheet } from "react-native";

import { useTranslation } from "../../i18n/useTranslation";
import { formatDateShort } from "../../i18n/format";
import { Badge } from "../Tinted";
import { Sheet, Field, Btn, ui, FC } from "./FinanceUi";

export const QUERY_TONE = { open: "warning", accepted: "success", rejected: "error", withdrawn: "info" };

/** "Marked absent but taught · 12/11/2026 · Period 3 · 2 periods · for Oti". */
export const querySummary = (t, q) =>
  [
    t(`financeMore.query.kind.${q.kind}`),
    q.date ? formatDateShort(q.date) : null,
    q.periodName,
    q.kind !== "other" ? t("financeMore.query.periodCount", { count: q.periods }) : null,
    q.replacedUserName ? t("financeMore.query.replacedWho", { name: q.replacedUserName }) : null,
  ].filter(Boolean).join(" · ");

export function QueryList({ queries, canRespond, onRespond }) {
  const { t } = useTranslation();
  return (
    <View style={{ gap: 8 }}>
      {queries.map((q) => (
        <View key={q._id} style={s.query}>
          <View style={s.head}>
            <Badge tone={QUERY_TONE[q.status] ?? "info"} label={t(`financeMore.query.status.${q.status}`)} />
            {q.periodsAdded > 0 && (
              <Text style={s.added}>{t("financeMore.query.periodsAdded", { count: q.periodsAdded })}</Text>
            )}
          </View>
          <Text style={s.summary}>{querySummary(t, q)}</Text>
          {!!q.message && <Text style={s.message}>{q.message}</Text>}
          {!!q.response && (
            <Text style={s.summary}>
              <Text style={{ fontWeight: "700" }}>{t("financeMore.query.response")}:</Text> {q.response}
            </Text>
          )}
          {canRespond && q.status === "open" && (
            <View style={s.actions}>
              <Btn small tone="secondary" icon="checkmark" label={t("financeMore.query.accept")}
                onPress={() => onRespond(q, "accept")} />
              <Btn small tone="ghost" icon="close" label={t("financeMore.query.reject")}
                onPress={() => onRespond(q, "reject")} />
            </View>
          )}
        </View>
      ))}
    </View>
  );
}

function RespondForm({ query, decision, addsPeriods, saving, onClose, onSubmit }) {
  const { t } = useTranslation();
  const [response, setResponse] = useState("");
  const [periods, setPeriods]   = useState(String(query.periods ?? 0));

  const n = Number(periods);
  const periodsOk = !addsPeriods || (periods.trim() !== "" && Number.isInteger(n) && n >= 0 && n <= 20);
  const valid = periodsOk && (decision === "accept" || response.trim().length > 0);

  const submit = () => {
    if (!valid) return;
    onSubmit({
      decision,
      response: response.trim() || undefined,
      periods:  decision === "accept" && addsPeriods ? n : undefined,
    });
  };

  return (
    <Sheet
      open
      title={decision === "accept" ? t("financeMore.query.acceptTitle") : t("financeMore.query.rejectTitle")}
      onClose={onClose}
      footer={
        <>
          <Btn tone="secondary" label={t("common.cancel")} onPress={onClose} />
          <Btn
            tone={decision === "reject" ? "danger" : "primary"}
            label={decision === "accept" ? t("financeMore.query.accept") : t("financeMore.query.reject")}
            onPress={submit}
            disabled={!valid}
            busy={saving}
          />
        </>
      }
    >
      <View style={s.quoted}>
        <Text style={s.summary}>{querySummary(t, query)}</Text>
        {!!query.message && <Text style={s.message}>{query.message}</Text>}
      </View>

      {decision === "accept" && (
        <Text style={ui.body}>
          {addsPeriods ? t("financeMore.query.acceptAddsHint") : t("financeMore.query.acceptNoPayHint")}
        </Text>
      )}

      {decision === "accept" && addsPeriods && (
        <Field label={t("financeMore.query.periodsToAdd")} required>
          <TextInput
            style={[ui.input, ui.amountInput]}
            value={periods}
            onChangeText={setPeriods}
            keyboardType="number-pad"
            accessibilityLabel={t("financeMore.query.periodsToAdd")}
          />
        </Field>
      )}

      <Field
        label={decision === "reject" ? t("financeMore.query.rejectReason") : t("financeMore.query.responseOptional")}
        required={decision === "reject"}
      >
        <TextInput
          style={[ui.input, ui.multiline]}
          value={response}
          onChangeText={setResponse}
          maxLength={1000}
          multiline
          accessibilityLabel={decision === "reject" ? t("financeMore.query.rejectReason") : t("financeMore.query.responseOptional")}
        />
      </Field>
    </Sheet>
  );
}

/** Mounted per query and decision, so each opening starts blank. */
export function RespondSheet({ query, decision, ...rest }) {
  if (!query) return null;
  return <RespondForm key={`${query._id}-${decision}`} query={query} decision={decision} {...rest} />;
}

const s = StyleSheet.create({
  query: {
    borderWidth: 1, borderColor: FC.line, borderRadius: 10,
    backgroundColor: FC.surface, padding: 10, gap: 4,
  },
  head:    { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  added:   { fontSize: 12, color: FC.success, fontWeight: "600" },
  summary: { fontSize: 12, color: FC.inkMuted },
  message: { fontSize: 13, color: FC.ink },
  actions: { flexDirection: "row", gap: 8, marginTop: 6 },
  quoted: {
    borderWidth: 1, borderColor: FC.line, borderRadius: 10,
    backgroundColor: FC.canvas, padding: 10, gap: 4,
  },
});
