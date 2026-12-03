// mobile/src/components/fees/PaymentPlanPanel.js
//
// One pupil's individual fee agreement (instalment plan), on their fee screen.
// The phone's copy of web/src/pages/fees/PaymentPlanPanel.tsx, rule for rule:
//
//   - It changes WHEN fees are due, never how much. The instalments must add
//     up to the year's whole bill net of waivers, or to what is outstanding
//     (agreements.service.js basisFor); the form says so before sending.
//   - At least two instalments, whole XAF, dates not going backwards
//     (agreements.service.js cleanInstalments); an expiry not before the start.
//   - A reason is required to propose, change or cancel
//     (agreements.service.js:177, :259; fees.routes.js:700-703).
//   - It is proposed pending approval; a change to an approved one waits too.
//   - "Behind" / "on track" is the server's (planStatus), never worked out here.
//   - Gated by fees.plan (fees.routes.js:92), as web's usePermission("fees.plan").
//
// Online only — every action is the server's to accept, so it is never queued.
// The figures passed in are the server's own totals from the account pull,
// not the mirror's: the server checks the schedule against its ledger, which
// does not yet include payments still queued on this phone.

import React, { useMemo, useRef, useState } from "react";
import {
  View, Text, StyleSheet, TouchableOpacity, TextInput, Modal,
  ScrollView, KeyboardAvoidingView, ActivityIndicator, Alert,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import FeeService from "../../services/fee.service";
import DateField from "../DateField";
import { useTranslation } from "../../i18n/useTranslation";
import { formatMoney, formatDateShort } from "../../i18n/format";
import { hasPermission } from "../../utils/authHelpers";
import { generateUUID } from "../../utils/idHelpers";
import { requireOnline, needsInternetFailureText } from "../../hooks/useNeedsInternet";
import { COLORS, ACCENT, SEMANTIC } from "../../theme/colors";
import { IconSquare } from "../Tinted";

/** Who held fees.plan before the permission list existed (permissions.js:140). */
const FINANCE_ROLES = ["super_admin", "school_admin", "bursar"];

const SPLITS = [2, 3, 4, 6];

const iso = (d) => d.toISOString().slice(0, 10);
const day = (v) => (v ? String(v).slice(0, 10) : "");

/**
 * A starting schedule: n equal instalments, a month apart, first next month,
 * the remainder on the FIRST one — web's suggest() (PaymentPlanPanel.tsx:86).
 */
const suggest = (count, total) => {
  const base = Math.floor(total / count);
  const rest = total - base * count;
  return Array.from({ length: count }, (_, i) => {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() + i + 1, 15);
    return { amount: String(i === 0 ? base + rest : base), dueDate: iso(d) };
  });
};

const BADGE = {
  warning: { bg: SEMANTIC.warning.bg, border: SEMANTIC.warning.box, text: SEMANTIC.warning.text },
  info:    { bg: SEMANTIC.info.bg,    border: SEMANTIC.info.box,    text: SEMANTIC.info.text },
  danger:  { bg: SEMANTIC.error.bg,   border: SEMANTIC.error.box,   text: SEMANTIC.error.text },
  success: { bg: SEMANTIC.success.bg, border: SEMANTIC.success.box, text: SEMANTIC.success.text },
};

export default function PaymentPlanPanel({
  schoolId, studentId, academicYear, balance, billed, paid,
  plan, status, applies = true, onChanged,
}) {
  const { t } = useTranslation();
  const canPlan = hasPermission("fees.plan", FINANCE_ROLES);

  const [mode,   setMode]   = useState(null); // "create" | "change" | null
  const [ending, setEnding] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [reason, setReason] = useState("");
  const [covers, setCovers] = useState("total");
  const [rows,   setRows]   = useState(() => suggest(3, billed));
  const [from,   setFrom]   = useState("");
  const [until,  setUntil]  = useState("");
  const [notes,  setNotes]  = useState("");
  const [busy,   setBusy]   = useState(false);
  // The id a new agreement carries, fixed while the form is open, so pressing
  // again after a lost reply is a replay on the server (fees.routes.js:657).
  const planIdRef = useRef(null);

  const sameTarget = billed === balance;
  const target  = covers === "total" ? billed : balance;
  const planned = useMemo(() => rows.reduce((s, r) => s + (Number(r.amount) || 0), 0), [rows]);
  const matches = planned === target;
  const dated   = rows.every((r) => r.dueDate);
  const datesOk = !from || !until || until >= from;
  // The server refuses fewer than two, a non-whole or zero amount, and dates
  // going backwards (agreements.service.js cleanInstalments); said here first.
  const amountsOk = rows.every((r) => {
    const n = Number(r.amount);
    return Number.isInteger(n) && n > 0;
  });
  const orderOk = rows.every((r, i) => i === 0 || !r.dueDate || !rows[i - 1].dueDate || r.dueDate >= rows[i - 1].dueDate);
  const canSave = rows.length >= 2 && matches && dated && datesOk && amountsOk && orderOk
    && reason.trim().length > 0 && !busy;

  if (!canPlan && !plan) return null;
  if (!plan && balance <= 0) return null;

  const openCreate = async () => {
    if (!(await requireOnline(t, { title: t("feeMore.planTitle") }))) return;
    planIdRef.current = generateUUID();
    setCovers("total");
    setRows(suggest(3, billed));
    setReason(""); setFrom(""); setUntil(""); setNotes("");
    setMode("create");
  };

  const openChange = async () => {
    if (!plan) return;
    if (!(await requireOnline(t, { title: t("feeMore.planTitle") }))) return;
    setCovers(plan.basis === "balance" ? "balance" : "total");
    setRows([...plan.instalments].sort((a, b) => a.seq - b.seq)
      .map((i) => ({ amount: String(i.amount), dueDate: day(i.dueDate) })));
    setReason("");
    setFrom(day(plan.effectiveFrom)); setUntil(day(plan.expiresAt)); setNotes(plan.notes ?? "");
    setMode("change");
  };

  const openCancel = async () => {
    if (!(await requireOnline(t, { title: t("feeMore.planTitle") }))) return;
    setReason("");
    setEnding(true);
  };

  const setRow = (i, patch) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const save = async () => {
    if (!canSave) return;
    if (!(await requireOnline(t, { title: t("feeMore.planTitle") }))) return;
    setBusy(true);
    const common = {
      schoolId,
      reason:        reason.trim(),
      instalments:   rows.map((r) => ({ amount: Number(r.amount), dueDate: r.dueDate })),
      effectiveFrom: from || null,
      expiresAt:     until || null,
      notes:         notes.trim() || null,
    };
    try {
      if (mode === "change" && plan) {
        await FeeService.updatePlan(plan._id, common);
      } else {
        await FeeService.createPlan({ ...common, planId: planIdRef.current, studentId, academicYear });
      }
      const doneKey = mode === "change" ? "feeMore.planChangeSent" : "feeMore.planSentForApproval";
      setMode(null);
      setReason("");
      Alert.alert(t(doneKey), t("feeMore.planApprovalNote"));
      onChanged?.();
    } catch (err) {
      Alert.alert(t("feeMore.planSaveFailed"), needsInternetFailureText(t, err, "feeMore.planSaveFailed"));
    } finally {
      setBusy(false);
    }
  };

  const doCancel = async () => {
    if (!plan || !reason.trim() || busy) return;
    if (!(await requireOnline(t, { title: t("feeMore.planTitle") }))) return;
    setBusy(true);
    try {
      await FeeService.cancelPlan(plan._id, { schoolId, reason: reason.trim() });
      setEnding(false);
      setReason("");
      Alert.alert(t("feeMore.planCancelled"));
      onChanged?.();
    } catch (err) {
      Alert.alert(t("feeMore.planCancelFailed"), needsInternetFailureText(t, err, "feeMore.planCancelFailed"));
    } finally {
      setBusy(false);
    }
  };

  // ── The form (create or change) ──────────────────────────────────────────
  const form = (
    <Modal visible={mode !== null} transparent animationType="fade" onRequestClose={() => !busy && setMode(null)}>
      <KeyboardAvoidingView style={st.backdrop} behavior="padding">
        <View style={st.sheet}>
          <ScrollView contentContainerStyle={st.sheetBody} keyboardShouldPersistTaps="handled">
            <Text style={st.modalTitle}>
              {t(mode === "change" ? "feeMore.planChangeTitle" : "feeMore.planAgreeTitle")}
            </Text>
            <Text style={st.modalBody}>{t("feeMore.planBlurb")}</Text>

            {/* What the schedule covers — offered only when the two differ. */}
            {!sameTarget && (
              <>
                <Text style={st.label}>{t("feeMore.planCovers")}</Text>
                <View style={st.chips}>
                  {["total", "balance"].map((c) => (
                    <TouchableOpacity
                      key={c}
                      style={[st.chip, covers === c && st.chipOn]}
                      onPress={() => { setCovers(c); setRows(suggest(rows.length, c === "total" ? billed : balance)); }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: covers === c }}
                    >
                      <Text style={[st.chipText, covers === c && st.chipTextOn]}>
                        {c === "total"
                          ? t("feeMore.planCoversTotal", { amount: formatMoney(billed) })
                          : t("feeMore.planCoversBalance", { amount: formatMoney(balance) })}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </>
            )}

            <View style={[st.chips, { marginTop: 12, alignItems: "center" }]}>
              <Text style={st.faint}>{t("feeMore.planSplit")}</Text>
              {SPLITS.map((n) => (
                <TouchableOpacity
                  key={n}
                  style={[st.chip, rows.length === n && st.chipOn]}
                  onPress={() => setRows(suggest(n, target))}
                  accessibilityRole="button"
                >
                  <Text style={[st.chipText, rows.length === n && st.chipTextOn]}>{n}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {rows.map((r, i) => (
              <View key={i} style={st.instRow}>
                <Text style={st.instSeq}>{i + 1}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={st.label}>{t("feeMore.planInstalmentAmount", { n: i + 1 })}</Text>
                  <TextInput
                    style={st.input}
                    value={r.amount}
                    onChangeText={(v) => setRow(i, { amount: v.replace(/[^0-9]/g, "") })}
                    keyboardType="number-pad"
                    placeholder="0"
                    placeholderTextColor={COLORS.textSubtle}
                    accessibilityLabel={t("feeMore.planInstalmentAmount", { n: i + 1 })}
                  />
                  <DateField
                    label={t("feeMore.planInstalmentDate", { n: i + 1 })}
                    value={r.dueDate}
                    onChange={(v) => setRow(i, { dueDate: v })}
                  />
                </View>
                {rows.length > 2 && (
                  <TouchableOpacity
                    onPress={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={t("common.delete")}
                    style={st.instDelete}
                  >
                    <Ionicons name="trash-outline" size={18} color={SEMANTIC.error.text} />
                  </TouchableOpacity>
                )}
              </View>
            ))}

            <TouchableOpacity
              onPress={() => setRows((rs) => [...rs, { amount: "0", dueDate: "" }])}
              style={st.linkBtn}
              accessibilityRole="button"
            >
              <Ionicons name="add" size={14} color={ACCENT.teal.deep} />
              <Text style={st.linkText}>{t("feeMore.planAddInstalment")}</Text>
            </TouchableOpacity>

            {/* The total and whether it is allowed — said before the tap. */}
            <View style={[st.totalBox, matches ? st.totalOk : st.totalBad]}>
              <Ionicons
                name={matches ? "checkmark-circle-outline" : "warning-outline"}
                size={16}
                color={matches ? SEMANTIC.success.text : SEMANTIC.warning.text}
              />
              <Text style={[st.totalText, { color: matches ? SEMANTIC.success.text : SEMANTIC.warning.text }]}>
                {matches
                  ? t("feeMore.planTotalMatches")
                  : t("feeMore.planTotalMismatch", { planned: formatMoney(planned), target: formatMoney(target) })}
              </Text>
            </View>
            {!orderOk && <Text style={st.error}>{t("feeMore.planDatesOutOfOrder")}</Text>}
            {!amountsOk && <Text style={st.error}>{t("fees.amountHint")}</Text>}

            <DateField
              label={t("feeMore.planEffectiveFrom")}
              hint={t("feeMore.planEffectiveFromHint")}
              value={from}
              onChange={setFrom}
            />
            {!!from && (
              <TouchableOpacity onPress={() => setFrom("")} style={st.linkBtn} accessibilityRole="button">
                <Text style={st.linkText}>{t("feeMore.planClearDate")}</Text>
              </TouchableOpacity>
            )}
            <DateField
              label={t("feeMore.planExpiresAt")}
              hint={t("feeMore.planExpiresAtHint")}
              value={until}
              onChange={setUntil}
            />
            {!!until && (
              <TouchableOpacity onPress={() => setUntil("")} style={st.linkBtn} accessibilityRole="button">
                <Text style={st.linkText}>{t("feeMore.planClearDate")}</Text>
              </TouchableOpacity>
            )}
            {!datesOk && <Text style={st.error}>{t("feeMore.planDatesBackwards")}</Text>}

            <Text style={st.label}>{t("feeMore.planReason")} *</Text>
            <TextInput
              style={[st.input, st.multi]}
              value={reason}
              onChangeText={setReason}
              placeholder={t("feeMore.planReasonPh")}
              placeholderTextColor={COLORS.textSubtle}
              multiline
              editable={!busy}
            />
            <Text style={st.hint}>{t("feeMore.planReasonHint")}</Text>

            <Text style={st.label}>{t("feeMore.planNotes")}</Text>
            <TextInput
              style={[st.input, st.multi]}
              value={notes}
              onChangeText={setNotes}
              multiline
              editable={!busy}
            />
            <Text style={st.hint}>{t("feeMore.planNotesHint")}</Text>

            <View style={st.noteRow}>
              <Ionicons name="hourglass-outline" size={13} color={COLORS.textSubtle} />
              <Text style={[st.faint, { flex: 1 }]}>{t("feeMore.planApprovalNote")}</Text>
            </View>

            <View style={st.actions}>
              <TouchableOpacity style={st.cancelBtn} onPress={() => setMode(null)} disabled={busy}>
                <Text style={st.cancelText}>{t("common.cancel")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[st.primaryBtn, !canSave && st.off]}
                onPress={save}
                disabled={!canSave}
              >
                {busy
                  ? <ActivityIndicator color={COLORS.onPrimary} />
                  : (
                    <Text style={st.primaryText}>
                      {t(mode === "change" ? "feeMore.planProposeChange" : "feeMore.planAgree")}
                    </Text>
                  )}
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );

  // ── No agreement: offer one ──────────────────────────────────────────────
  if (!plan) {
    return (
      <View style={st.card}>
        <View style={st.head}>
          <IconSquare icon="calendar" accent="teal" size={28} />
          <Text style={st.title}>{t("feeMore.planTitle")}</Text>
        </View>
        <Text style={st.muted}>{t("feeMore.planNone")}</Text>
        <TouchableOpacity style={st.outlineBtn} onPress={openCreate} accessibilityRole="button">
          <Ionicons name="calendar-outline" size={15} color={ACCENT.teal.deep} />
          <Text style={st.outlineText}>{t("feeMore.planAgree")}</Text>
        </TouchableOpacity>
        {form}
      </View>
    );
  }

  // ── On an agreement: approval, standing, schedule, history ───────────────
  const schedule = [...(plan.instalments ?? [])].sort((a, b) => a.seq - b.seq);
  const pending  = plan.approvalStatus === "pending";
  // A "balance" agreement's schedule starts after what was paid before it.
  const towardPlan = Math.max(0, paid - (plan.baselinePaid ?? 0));
  const total = plan.agreedTotal ?? plan.total ?? schedule.reduce((s, i) => s + i.amount, 0);

  const badge = pending
    ? { tone: BADGE.warning, text: t("feeMore.planPendingApproval") }
    : !applies
      ? { tone: BADGE.info, text: t("feeMore.planNotInForce") }
      : status?.isBehind
        ? { tone: BADGE.danger, text: t("feeMore.planBehind", { amount: formatMoney(status.behindBy) }) }
        : { tone: BADGE.success, text: t("feeMore.planOnTrack") };

  const history = plan.history ?? [];

  return (
    <View style={st.card}>
      <View style={st.head}>
        <IconSquare icon="calendar" accent="teal" size={28} />
        <Text style={st.title}>{t("feeMore.planTitle")}</Text>
      </View>

      <View style={st.badges}>
        <View style={[st.badge, { backgroundColor: badge.tone.bg, borderColor: badge.tone.border }]}>
          <Text style={[st.badgeText, { color: badge.tone.text }]}>{badge.text}</Text>
        </View>
        {plan.pendingChange && (
          <View style={[st.badge, { backgroundColor: BADGE.warning.bg, borderColor: BADGE.warning.border }]}>
            <Text style={[st.badgeText, { color: BADGE.warning.text }]}>{t("feeMore.planChangePending")}</Text>
          </View>
        )}
      </View>

      <Text style={st.muted}>
        {t("feeMore.planSummary", { count: schedule.length, total: formatMoney(total) })}
        {plan.basis === "balance" ? ` · ${t("feeMore.planBasisBalance")}` : ""}
      </Text>
      {(plan.effectiveFrom || plan.expiresAt) && (
        <Text style={st.faint}>
          {t("feeMore.planInForce", {
            from:  plan.effectiveFrom ? formatDateShort(plan.effectiveFrom) : "—",
            until: plan.expiresAt ? formatDateShort(plan.expiresAt) : t("feeMore.planNoExpiry"),
          })}
        </Text>
      )}
      {!!plan.reason && <Text style={[st.faint, { fontStyle: "italic" }]}>{plan.reason}</Text>}
      {!!plan.notes && <Text style={st.muted}>{plan.notes}</Text>}

      <Text style={[st.faint, { marginTop: 6 }]}>
        {pending
          ? t("feeMore.planPendingApprovalHint")
          : !applies
            ? t("feeMore.planNotInForceHint")
            : status?.isBehind ? t("feeMore.planBehindHint") : t("feeMore.planOnTrackHint")}
      </Text>

      <View style={{ marginTop: 10 }}>
        {schedule.map((inst) => {
          // Cumulative: an instalment is covered once payments toward the
          // plan reach the running total up to and including it.
          const upTo = schedule.filter((x) => x.seq <= inst.seq).reduce((s, x) => s + x.amount, 0);
          const covered = towardPlan >= upTo;
          const overdue = Boolean(
            applies && status?.missedSince && new Date(inst.dueDate) <= new Date(status.missedSince)
          );
          return (
            <View key={inst.seq} style={st.instLine}>
              <Text style={st.instSeqSmall}>{inst.seq}</Text>
              <Text style={[st.instDate, overdue && { color: SEMANTIC.error.text }]}>
                {formatDateShort(inst.dueDate)}
              </Text>
              {covered && (
                <Ionicons
                  name="checkmark-circle"
                  size={14}
                  color={SEMANTIC.success.text}
                  accessibilityLabel={t("feeMore.planCovered")}
                />
              )}
              <Text style={st.instAmount}>{formatMoney(inst.amount)}</Text>
            </View>
          );
        })}
      </View>

      {plan.pendingChange && (
        <View style={st.pendingBox}>
          <Text style={st.pendingTitle}>{t("feeMore.planChangePendingHint")}</Text>
          {[...(plan.pendingChange.instalments ?? [])].sort((a, b) => a.seq - b.seq).map((i) => (
            <View key={i.seq} style={st.pendingLine}>
              <Text style={st.pendingText}>{i.seq}. {formatDateShort(i.dueDate)}</Text>
              <Text style={st.pendingText}>{formatMoney(i.amount)}</Text>
            </View>
          ))}
        </View>
      )}

      {history.length > 0 && (
        <View style={{ marginTop: 10 }}>
          <TouchableOpacity
            onPress={() => setShowHistory((v) => !v)}
            style={st.linkBtn}
            accessibilityRole="button"
            accessibilityState={{ expanded: showHistory }}
          >
            <Ionicons name="time-outline" size={14} color={ACCENT.teal.deep} />
            <Text style={st.linkText}>{t("feeMore.planHistory", { count: history.length })}</Text>
          </TouchableOpacity>
          {showHistory && [...history].reverse().map((h, i) => (
            <View key={i} style={st.histItem}>
              <Text style={st.histHead}>
                {t(`feeMore.planAction_${h.action}`, { defaultValue: h.action })}
                <Text style={st.faint}> · {formatDateShort(h.at)}</Text>
              </Text>
              {!!h.note && <Text style={[st.muted, { fontStyle: "italic" }]}>{h.note}</Text>}
              {h.before?.instalments && h.after?.instalments && (
                <Text style={st.faint}>
                  {h.before.instalments.map((x) => formatMoney(x.amount)).join(" + ")}
                  {" → "}
                  {h.after.instalments.map((x) => formatMoney(x.amount)).join(" + ")}
                </Text>
              )}
            </View>
          ))}
        </View>
      )}

      {canPlan && (
        <View style={st.actionsRow}>
          {!plan.pendingChange && (
            <TouchableOpacity style={st.outlineBtn} onPress={openChange} accessibilityRole="button">
              <Ionicons name="create-outline" size={15} color={ACCENT.teal.deep} />
              <Text style={st.outlineText}>{t("feeMore.planProposeChange")}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={st.outlineBtn} onPress={openCancel} accessibilityRole="button">
            <Ionicons name="close-circle-outline" size={15} color={SEMANTIC.error.text} />
            <Text style={[st.outlineText, { color: SEMANTIC.error.text }]}>{t("feeMore.planCancel")}</Text>
          </TouchableOpacity>
        </View>
      )}

      {form}

      <Modal visible={ending} transparent animationType="fade" onRequestClose={() => !busy && setEnding(false)}>
        <KeyboardAvoidingView style={st.backdrop} behavior="padding">
          <View style={[st.sheet, st.sheetBody]}>
            <Text style={st.modalTitle}>{t("feeMore.planCancelTitle")}</Text>
            <Text style={st.modalBody}>{t("feeMore.planCancelBlurb")}</Text>
            <Text style={st.label}>{t("feeMore.planReason")} *</Text>
            <TextInput
              style={[st.input, st.multi]}
              value={reason}
              onChangeText={setReason}
              placeholder={t("feeMore.planCancelPh")}
              placeholderTextColor={COLORS.textSubtle}
              multiline
              editable={!busy}
              autoFocus
            />
            <View style={st.actions}>
              <TouchableOpacity style={st.cancelBtn} onPress={() => setEnding(false)} disabled={busy}>
                <Text style={st.cancelText}>{t("common.cancel")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[st.dangerBtn, (!reason.trim() || busy) && st.off]}
                onPress={doCancel}
                disabled={!reason.trim() || busy}
              >
                {busy
                  ? <ActivityIndicator color={COLORS.onPrimary} />
                  : <Text style={st.primaryText}>{t("feeMore.planCancel")}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const st = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface, borderRadius: 12,
    borderWidth: 1, borderColor: COLORS.border, padding: 14,
  },
  head:  { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  title: { flex: 1, fontSize: 13, fontWeight: "700", color: COLORS.text },
  muted: { marginTop: 2, fontSize: 12, color: COLORS.textSecondary, lineHeight: 17 },
  faint: { marginTop: 2, fontSize: 11, color: COLORS.textSubtle, lineHeight: 16 },
  hint:  { marginTop: 4, fontSize: 11, color: COLORS.textSubtle },
  error: { marginTop: 4, fontSize: 12, color: SEMANTIC.error.text },

  badges: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 6 },
  badge:  { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1 },
  badgeText: { fontSize: 11, fontWeight: "700" },

  instLine: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  instSeqSmall: { width: 18, fontSize: 11, color: COLORS.textSubtle },
  instDate:     { fontSize: 13, color: COLORS.text },
  instAmount:   { marginLeft: "auto", fontSize: 13, fontWeight: "600", color: COLORS.text, fontVariant: ["tabular-nums"] },

  pendingBox: {
    marginTop: 10, padding: 10, borderRadius: 10, borderWidth: 1,
    backgroundColor: SEMANTIC.warning.bg, borderColor: SEMANTIC.warning.box,
  },
  pendingTitle: { fontSize: 12, fontWeight: "600", color: SEMANTIC.warning.text, marginBottom: 4 },
  pendingLine:  { flexDirection: "row", justifyContent: "space-between" },
  pendingText:  { fontSize: 12, color: SEMANTIC.warning.text, fontVariant: ["tabular-nums"] },

  histItem: { marginTop: 6, paddingLeft: 10, borderLeftWidth: 1, borderLeftColor: COLORS.border },
  histHead: { fontSize: 12, fontWeight: "600", color: COLORS.text },

  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  outlineBtn: {
    flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start",
    marginTop: 10, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  outlineText: { fontSize: 13, fontWeight: "600", color: ACCENT.teal.deep },
  linkBtn:  { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", marginTop: 8, paddingVertical: 2 },
  linkText: { fontSize: 12, fontWeight: "600", color: ACCENT.teal.deep },

  backdrop: { flex: 1, justifyContent: "center", padding: 16, backgroundColor: "rgba(17, 24, 39, 0.45)" },
  sheet: {
    maxHeight: "92%", backgroundColor: COLORS.surface, borderRadius: 14,
    borderWidth: 1, borderColor: COLORS.border,
  },
  sheetBody:  { padding: 18 },
  modalTitle: { fontSize: 16, fontWeight: "700", color: COLORS.text },
  modalBody:  { marginTop: 6, fontSize: 13, color: COLORS.textSecondary, lineHeight: 18 },

  label: { fontSize: 12, fontWeight: "600", color: COLORS.text, marginBottom: 5, marginTop: 10 },
  input: {
    minHeight: 42, borderRadius: 9, borderWidth: 1, borderColor: COLORS.border,
    paddingHorizontal: 12, fontSize: 15, color: COLORS.text, backgroundColor: COLORS.surface,
  },
  multi: { height: 72, paddingTop: 10, textAlignVertical: "top" },

  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  chipOn:     { backgroundColor: ACCENT.teal.wash, borderColor: ACCENT.teal.base },
  chipText:   { fontSize: 12, color: COLORS.text, fontWeight: "500" },
  chipTextOn: { color: ACCENT.teal.deep, fontWeight: "700" },

  instRow: {
    flexDirection: "row", alignItems: "flex-start", gap: 8, marginTop: 10,
    paddingTop: 6, borderTopWidth: 1, borderTopColor: COLORS.border,
  },
  instSeq:    { width: 18, marginTop: 34, fontSize: 12, color: COLORS.textSubtle },
  instDelete: { marginTop: 34, padding: 4 },

  totalBox: {
    flexDirection: "row", alignItems: "center", gap: 8, marginTop: 12,
    padding: 10, borderRadius: 10, borderWidth: 1,
  },
  totalOk:   { backgroundColor: SEMANTIC.success.bg, borderColor: SEMANTIC.success.box },
  totalBad:  { backgroundColor: SEMANTIC.warning.bg, borderColor: SEMANTIC.warning.box },
  totalText: { flex: 1, fontSize: 12, fontWeight: "500" },

  noteRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 12 },

  actions:   { flexDirection: "row", gap: 10, marginTop: 16 },
  cancelBtn: {
    flex: 1, height: 44, borderRadius: 10, borderWidth: 1, borderColor: COLORS.border,
    alignItems: "center", justifyContent: "center", backgroundColor: COLORS.surface,
  },
  cancelText: { fontSize: 14, fontWeight: "600", color: COLORS.text },
  primaryBtn: {
    flex: 1, height: 44, borderRadius: 10, backgroundColor: ACCENT.teal.solid,
    alignItems: "center", justifyContent: "center",
  },
  dangerBtn: {
    flex: 1, height: 44, borderRadius: 10, backgroundColor: SEMANTIC.error.text,
    alignItems: "center", justifyContent: "center",
  },
  primaryText: { color: COLORS.onPrimary, fontSize: 14, fontWeight: "600" },
  off: { opacity: 0.45 },
});
