// src/components/settings/ApprovalsSection.js
"use strict";

/**
 * When a second signature is needed — the phone's copy of
 * web/src/pages/settings/ApprovalsSection.tsx, with the payroll review period
 * card web renders at its foot (PayrollReviewCard.tsx).
 *
 * Empty and zero are different answers: empty means never, zero means always.
 * The fields are text for that reason, as on web; anything else must be a
 * whole number of XAF, or the save stays disabled.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, TextInput, StyleSheet, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../../i18n/useTranslation";
import { formatMoney } from "../../i18n/format";
import { hasPermission } from "../../utils/authHelpers";
import { useNeedsInternet } from "../../hooks/useNeedsInternet";
import NeedsInternetNote from "../NeedsInternetNote";
import { COLORS, SEMANTIC } from "../../theme/colors";
import {
  fetchApprovalSummary, saveApprovalThresholds,
  fetchPayrollReviewSettings, savePayrollReviewSettings,
} from "../../services/settings.service";
import {
  SCard, SCardTitle, Loading, Notice, CheckRow, PrimaryButton, SecondaryButton,
  settingsErrorText, ui,
} from "./SettingsUi";

const ADMIN_ROLES = ["super_admin", "school_admin"];
const AMOUNT_KEYS = ["expenseThreshold", "refundThreshold", "waiverThreshold"];

/** Server thresholds → what the fields hold: "" means never (web :52). */
const toDraft = (th) => ({
  expenseThreshold: th.expenseThreshold == null ? "" : String(th.expenseThreshold),
  refundThreshold:  th.refundThreshold  == null ? "" : String(th.refundThreshold),
  waiverThreshold:  th.waiverThreshold  == null ? "" : String(th.waiverThreshold),
  payrollRequired:  th.payrollRequired === true,
});

/** "" → null (never); a whole number ≥ 0 → that number; anything else → NaN (web :59). */
const parse = (v) => {
  const s = String(v ?? "").trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && Number.isInteger(n) && n >= 0 ? n : NaN;
};

// ─────────────────────────────────────────────────────────────────────────────

const AmountField = ({ label, raw, onChange, disabled, t }) => {
  const value  = parse(raw);
  const broken = Number.isNaN(value);
  let hint = null;
  if (!broken) {
    hint = value === null
      ? t("settingsMore.appr.never")
      : value === 0
        ? t("settingsMore.appr.always")
        : t("settingsMore.appr.atOrAbove", { amount: formatMoney(value) });
  }
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={ui.label}>{label}</Text>
      <TextInput
        style={[ui.input, broken && ui.inputBad]}
        value={raw}
        editable={!disabled}
        keyboardType="number-pad"
        placeholder={t("settingsMore.appr.neverPlaceholder")}
        placeholderTextColor={COLORS.textMuted}
        onChangeText={onChange}
      />
      {broken
        ? <Text style={ui.error}>{t("settingsMore.appr.invalid")}</Text>
        : <Text style={ui.hint}>{hint}</Text>}
    </View>
  );
};

/**
 * How many days a payroll sent to staff stays open for their queries: 1–14.
 * Saving is payroll.setSalary on the server; a bursar sees the value
 * (web PayrollReviewCard.tsx).
 */
export const PayrollReviewCard = ({ schoolId }) => {
  const { t } = useTranslation();
  const { isOnline, requireOnline } = useNeedsInternet();
  const canSet = hasPermission("payroll.setSalary", ADMIN_ROLES);

  const [reviewDays, setReviewDays] = useState(null);
  const [loading,    setLoading]    = useState(true);
  const [draft,      setDraft]      = useState(null);
  const [saving,     setSaving]     = useState(false);

  useEffect(() => {
    if (!schoolId) return undefined;
    let live = true;
    fetchPayrollReviewSettings(schoolId)
      .then((d) => { if (live) setReviewDays(d?.reviewDays ?? null); })
      .catch(() => {})
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [schoolId]);

  const value = draft ?? String(reviewDays ?? "");
  const n     = Number(value);
  const valid = value.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= 14;
  const dirty = draft !== null && n !== reviewDays;

  const save = async () => {
    if (!(await requireOnline())) return;
    setSaving(true);
    try {
      const res = await savePayrollReviewSettings(schoolId, n);
      setReviewDays(res?.reviewDays ?? n);
      setDraft(null);
      Alert.alert(t("settingsMore.payrollReview.settingSaved"));
    } catch (err) {
      Alert.alert(t("settingsMore.payrollReview.settingTitle"), settingsErrorText(t, err, "settingsMore.common.somethingWrong"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SCard>
      <SCardTitle icon="chatbubble-ellipses" accent="slate">{t("settingsMore.payrollReview.settingTitle")}</SCardTitle>
      <Text style={ui.blurb}>{t("settingsMore.payrollReview.settingHint")}</Text>
      <Text style={ui.label}>{t("settingsMore.payrollReview.settingLabel")}</Text>
      <View style={[ui.row, { alignItems: "flex-start" }]}>
        <View style={{ width: 110 }}>
          <TextInput
            style={[ui.input, { textAlign: "right" }, draft !== null && !valid && ui.inputBad]}
            value={value}
            editable={!loading && !saving}
            keyboardType="number-pad"
            maxLength={2}
            onChangeText={setDraft}
          />
        </View>
        <PrimaryButton
          style={{ flex: 1, paddingVertical: 10 }}
          label={t("settingsMore.common.save")}
          busy={saving}
          disabled={!dirty || !valid || !canSet || !isOnline}
          onPress={save}
        />
      </View>
      {draft !== null && !valid && <Text style={ui.error}>{t("settingsMore.payrollReview.settingRange")}</Text>}
      {!canSet && <Text style={ui.hint}>{t("settingsMore.noPermission")}</Text>}
    </SCard>
  );
};

// ─────────────────────────────────────────────────────────────────────────────

export default function ApprovalsSection({ schoolId }) {
  const { t } = useTranslation();
  const { isOnline, requireOnline } = useNeedsInternet();
  // PUT /approvals/thresholds is approvals.configure (approvals.routes.js:56).
  const canConfigure = hasPermission("approvals.configure", ADMIN_ROLES);

  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [draft,   setDraft]   = useState(null);
  const [saving,  setSaving]  = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSummary(await fetchApprovalSummary(schoolId));
    } catch {
      setSummary(null);
    } finally {
      setLoading(false);
    }
  }, [schoolId]);

  useEffect(() => { if (schoolId) load(); }, [schoolId, load]);

  const saved = useMemo(() => (summary?.thresholds ? toDraft(summary.thresholds) : null), [summary]);
  const form  = draft ?? saved;

  const dirty = useMemo(() => {
    if (!draft || !saved) return false;
    return AMOUNT_KEYS.some((k) => draft[k] !== saved[k]) || draft.payrollRequired !== saved.payrollRequired;
  }, [draft, saved]);

  const invalid = useMemo(
    () => Boolean(form) && AMOUNT_KEYS.some((k) => Number.isNaN(parse(form[k]))),
    [form]
  );

  const set = (patch) => setDraft((prev) => ({ ...(prev ?? saved), ...patch }));

  const save = async () => {
    if (!form || invalid) return;
    if (!(await requireOnline())) return;
    setSaving(true);
    try {
      await saveApprovalThresholds(schoolId, {
        expenseThreshold: parse(form.expenseThreshold),
        refundThreshold:  parse(form.refundThreshold),
        waiverThreshold:  parse(form.waiverThreshold),
        payrollRequired:  form.payrollRequired,
      });
      Alert.alert(t("settingsMore.appr.saved"));
      setDraft(null);
      await load();
    } catch (err) {
      Alert.alert(t("settingsMore.appr.saveFailed"), settingsErrorText(t, err, "settingsMore.common.somethingWrong"));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !summary) return <Loading />;
  if (!form) {
    return (
      <View>
        <Notice text={t("settingsMore.appr.unavailable")} />
        <PayrollReviewCard schoolId={schoolId} />
      </View>
    );
  }

  const anyOn = AMOUNT_KEYS.some((k) => parse(form[k]) !== null) || form.payrollRequired;
  const disabled = saving || !canConfigure;

  return (
    <View>
      <SCard>
        <SCardTitle icon="shield-checkmark" accent="slate">{t("settingsMore.appr.title")}</SCardTitle>
        <Text style={ui.blurb}>{t("settingsMore.appr.intro")}</Text>
        <Text style={ui.hint}>{t("settingsMore.appr.fourEyes")}</Text>
      </SCard>

      {!anyOn && (
        <View style={st.offBox}>
          <Ionicons name="information-circle-outline" size={17} color={SEMANTIC.warning.text} />
          <Text style={st.offText}>{t("settingsMore.appr.allOff")}</Text>
        </View>
      )}

      <SCard>
        <Text style={ui.sectionHead}>{t("settingsMore.appr.amounts")}</Text>
        {AMOUNT_KEYS.map((k) => (
          <AmountField
            key={k}
            t={t}
            label={t(`settingsMore.appr.${k}`)}
            raw={form[k]}
            disabled={disabled}
            onChange={(v) => set({ [k]: v })}
          />
        ))}
        <Text style={ui.hint}>{t("settingsMore.appr.recommendation")}</Text>
      </SCard>

      <SCard>
        <Text style={ui.sectionHead}>{t("settingsMore.appr.payroll")}</Text>
        <CheckRow
          checked={form.payrollRequired}
          disabled={disabled}
          onToggle={() => set({ payrollRequired: !form.payrollRequired })}
          label={t("settingsMore.appr.payrollRequired")}
        />
        <Text style={ui.hint}>{t("settingsMore.appr.payrollHint")}</Text>
      </SCard>

      {!canConfigure && <Text style={ui.hint}>{t("settingsMore.noPermission")}</Text>}
      <NeedsInternetNote />
      <View style={ui.btnRow}>
        <PrimaryButton
          style={{ flex: 1 }}
          label={saving ? t("settingsMore.common.saving") : t("settingsMore.common.save")}
          onPress={save}
          busy={saving}
          disabled={!dirty || invalid || !canConfigure || !isOnline}
        />
        <SecondaryButton
          label={t("settingsMore.common.cancel")}
          disabled={!dirty || saving}
          onPress={() => setDraft(null)}
        />
      </View>
      {dirty && <Text style={[ui.hint, { marginTop: 6, marginBottom: 12 }]}>{t("settingsMore.appr.takesEffect")}</Text>}

      <View style={{ marginTop: 12 }}>
        <PayrollReviewCard schoolId={schoolId} />
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  offBox:  { flexDirection: "row", gap: 8, alignItems: "flex-start", borderWidth: 1, borderColor: SEMANTIC.warning.box, backgroundColor: SEMANTIC.warning.bg, borderRadius: 12, padding: 12, marginBottom: 12 },
  offText: { flex: 1, fontSize: 13, lineHeight: 18, color: SEMANTIC.warning.text },
});
