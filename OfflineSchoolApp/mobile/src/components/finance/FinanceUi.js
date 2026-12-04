// src/components/finance/FinanceUi.js
//
// The small pieces the payroll and salary screens share: a bottom sheet for a
// form, a labelled field, buttons, chips and the editor for allowance /
// deduction rows. Styling only — none of these fetch or store anything.
//
// Module scope on purpose: a component defined inside a screen remounts on
// every render, which drops the keyboard on every keystroke.

import React from "react";
import {
  View, Text, StyleSheet, Modal, TouchableOpacity, TextInput, ScrollView,
  KeyboardAvoidingView, Platform, ActivityIndicator,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../../i18n/useTranslation";
import { COLORS, ACCENT, SEMANTIC } from "../../theme/colors";

export const FC = {
  primary:   ACCENT.teal.solid,
  primaryBg: ACCENT.teal.wash,
  deep:      ACCENT.teal.deep,
  danger:    SEMANTIC.error.text,
  dangerBg:  SEMANTIC.error.bg,
  success:   SEMANTIC.success.text,
  successBg: SEMANTIC.success.bg,
  warning:   SEMANTIC.warning.text,
  warningBg: SEMANTIC.warning.bg,
  info:      SEMANTIC.info.text,
  infoBg:    SEMANTIC.info.bg,
  ink:       COLORS.text,
  inkMuted:  COLORS.textSecondary,
  inkFaint:  COLORS.textSubtle,
  line:      COLORS.border,
  surface:   COLORS.surface,
  canvas:    COLORS.page,
};

/** A form in a sheet from the bottom of the screen. */
export function Sheet({ open, title, onClose, children, footer }) {
  const { t } = useTranslation();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={ui.backdrop}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={ui.sheet}>
          <View style={ui.sheetHead}>
            <Text style={ui.sheetTitle} numberOfLines={2}>{title}</Text>
            <TouchableOpacity
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t("common.cancel")}
            >
              <Ionicons name="close" size={22} color={FC.inkMuted} />
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={ui.sheetBody} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={ui.sheetFoot}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** A label above its control, with an optional hint below. */
export function Field({ label, required, hint, children }) {
  return (
    <View style={ui.field}>
      {label ? (
        <Text style={ui.label}>
          {label}{required ? <Text style={{ color: FC.danger }}> *</Text> : null}
        </Text>
      ) : null}
      {children}
      {hint ? <Text style={ui.hint}>{hint}</Text> : null}
    </View>
  );
}

/** A button. `tone`: primary (default), secondary, danger, ghost. */
export function Btn({ label, onPress, tone = "primary", icon, disabled, busy, small, style }) {
  const look = BTN[tone] ?? BTN.primary;
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled || busy}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!(disabled || busy) }}
      style={[ui.btn, small && ui.btnSmall, look.box, (disabled || busy) && ui.off, style]}
    >
      {busy ? (
        <ActivityIndicator color={look.fg} size="small" />
      ) : (
        <>
          {icon ? <Ionicons name={icon} size={small ? 14 : 16} color={look.fg} /> : null}
          <Text style={[ui.btnText, small && ui.btnTextSmall, { color: look.fg }]}>{label}</Text>
        </>
      )}
    </TouchableOpacity>
  );
}

const BTN = {
  primary:   { box: { backgroundColor: FC.primary, borderColor: FC.primary }, fg: COLORS.onPrimary },
  secondary: { box: { backgroundColor: FC.surface, borderColor: FC.line }, fg: FC.ink },
  danger:    { box: { backgroundColor: SEMANTIC.error.text, borderColor: SEMANTIC.error.text }, fg: COLORS.onPrimary },
  ghost:     { box: { backgroundColor: "transparent", borderColor: "transparent" }, fg: FC.deep },
};

/** One choice among a few. */
export function Chip({ label, selected, onPress, disabled }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={[ui.chip, selected && ui.chipOn, disabled && ui.off]}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
    >
      <Text style={[ui.chipText, selected && ui.chipTextOn]}>{label}</Text>
    </TouchableOpacity>
  );
}

/** A coloured line of text in a box: info, warning, error or success. */
export function Notice({ tone = "info", icon = "information-circle-outline", text }) {
  const c = {
    info:    [FC.infoBg, FC.info],
    warning: [FC.warningBg, FC.warning],
    error:   [FC.dangerBg, FC.danger],
    success: [FC.successBg, FC.success],
  }[tone] ?? [FC.infoBg, FC.info];
  return (
    <View style={[ui.notice, { backgroundColor: c[0] }]}>
      <Ionicons name={icon} size={16} color={c[1]} />
      <Text style={[ui.noticeText, { color: c[1] }]}>{text}</Text>
    </View>
  );
}

/**
 * Choose one member of staff from a searchable list. When `disabled` the
 * chosen name is shown and nothing can be changed.
 */
export function StaffPicker({ staff, value, onChange, disabled, emptyText }) {
  const { t } = useTranslation();
  const [q, setQ] = React.useState("");
  const chosen = staff.find((s) => String(s._id) === String(value));
  if (disabled) {
    return <Text style={ui.chosen}>{chosen?.name ?? "—"}</Text>;
  }
  const needle = q.trim().toLowerCase();
  const shown = staff
    .filter((s) => !needle || String(s.name ?? "").toLowerCase().includes(needle))
    .slice(0, 30);
  return (
    <View style={{ gap: 6 }}>
      <TextInput
        style={ui.input}
        value={q}
        onChangeText={setQ}
        placeholder={t("financeMore.shared.searchStaff")}
        placeholderTextColor={FC.inkFaint}
        accessibilityLabel={t("financeMore.shared.searchStaff")}
      />
      {shown.length === 0 ? (
        <Text style={ui.hint}>{emptyText ?? t("financeMore.shared.noStaff")}</Text>
      ) : (
        <View style={ui.staffList}>
          {shown.map((s) => {
            const on = String(s._id) === String(value);
            return (
              <TouchableOpacity
                key={s._id}
                style={[ui.staffRow, on && ui.staffRowOn]}
                onPress={() => onChange(String(s._id))}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
              >
                <Ionicons
                  name={on ? "radio-button-on" : "radio-button-off"}
                  size={18}
                  color={on ? FC.primary : FC.inkFaint}
                />
                <Text style={[ui.staffName, on && ui.chipTextOn]} numberOfLines={1}>{s.name}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </View>
  );
}

/**
 * Allowance or deduction rows: [code?] label, amount, remove; and "add".
 * `withCode` for a salary structure (the server needs a code — finance.routes
 * cleanComponents); a payslip line derives its own.
 */
export function AmountRows({ rows, onChange, addLabel, withCode, allowNegative }) {
  const { t } = useTranslation();
  const set = (i, patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <View style={{ gap: 8 }}>
      {rows.map((r, i) => (
        // Rows have no id of their own until saved; position is the identity.
        <View key={i} style={ui.amountRow}>
          {withCode ? (
            <TextInput
              style={[ui.input, ui.codeInput]}
              value={r.code ?? ""}
              onChangeText={(v) => set(i, { code: v })}
              placeholder={t("financeMore.shared.code")}
              placeholderTextColor={FC.inkFaint}
              autoCapitalize="characters"
              accessibilityLabel={t("financeMore.shared.code")}
            />
          ) : null}
          <TextInput
            style={[ui.input, { flex: 1 }]}
            value={r.label}
            onChangeText={(v) => set(i, { label: v })}
            placeholder={t("financeMore.payroll.lineLabel")}
            placeholderTextColor={FC.inkFaint}
            accessibilityLabel={t("financeMore.payroll.lineLabel")}
          />
          <TextInput
            style={[ui.input, ui.amountInput]}
            value={String(r.amount)}
            onChangeText={(v) => set(i, { amount: v })}
            keyboardType={allowNegative ? "numbers-and-punctuation" : "number-pad"}
            accessibilityLabel={t("financeMore.payroll.amount")}
          />
          <TouchableOpacity
            onPress={() => onChange(rows.filter((_, j) => j !== i))}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t("common.remove")}
          >
            <Ionicons name="close-circle-outline" size={22} color={FC.inkMuted} />
          </TouchableOpacity>
        </View>
      ))}
      <Btn
        small
        tone="ghost"
        icon="add"
        label={addLabel}
        style={{ alignSelf: "flex-start" }}
        onPress={() => onChange([...rows, { code: "", label: "", amount: "0" }])}
      />
    </View>
  );
}

export const ui = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(15,23,42,0.45)" },
  sheet: {
    maxHeight: "92%", backgroundColor: FC.surface,
    borderTopLeftRadius: 18, borderTopRightRadius: 18,
  },
  sheetHead: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 18, paddingTop: 16, paddingBottom: 10,
    borderBottomWidth: 1, borderBottomColor: FC.line,
  },
  sheetTitle: { flex: 1, fontSize: 16, fontWeight: "700", color: FC.ink },
  sheetBody:  { padding: 18, gap: 12, paddingBottom: 24 },
  sheetFoot: {
    flexDirection: "row", justifyContent: "flex-end", gap: 8,
    paddingHorizontal: 18, paddingVertical: 12, borderTopWidth: 1, borderTopColor: FC.line,
  },

  field: { gap: 5 },
  label: { fontSize: 12, fontWeight: "600", color: FC.ink },
  hint:  { fontSize: 11, color: FC.inkMuted },
  body:  { fontSize: 13, color: FC.inkMuted, lineHeight: 19 },

  input: {
    minHeight: 42, borderRadius: 9, borderWidth: 1, borderColor: FC.line,
    paddingHorizontal: 12, fontSize: 15, color: FC.ink, backgroundColor: FC.surface,
  },
  multiline:   { minHeight: 72, paddingTop: 10, textAlignVertical: "top" },
  amountRow:   { flexDirection: "row", alignItems: "center", gap: 6 },
  codeInput:   { width: 72 },
  amountInput: { width: 96, textAlign: "right", fontVariant: ["tabular-nums"] },

  btn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    minHeight: 42, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1,
  },
  btnSmall:     { minHeight: 32, paddingHorizontal: 10, borderRadius: 8 },
  btnText:      { fontSize: 14, fontWeight: "600" },
  btnTextSmall: { fontSize: 12 },
  off:          { opacity: 0.45 },

  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8,
    borderWidth: 1, borderColor: FC.line, backgroundColor: FC.surface,
  },
  chipOn:     { backgroundColor: ACCENT.teal.wash, borderColor: ACCENT.teal.base },
  chipText:   { fontSize: 12, color: FC.ink, fontWeight: "500" },
  chipTextOn: { color: ACCENT.teal.deep, fontWeight: "700" },

  notice: {
    flexDirection: "row", alignItems: "flex-start", gap: 8,
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10,
  },
  noticeText: { flex: 1, fontSize: 12, fontWeight: "500", lineHeight: 17 },

  chosen:     { fontSize: 15, fontWeight: "600", color: FC.ink },
  staffList:  { borderWidth: 1, borderColor: FC.line, borderRadius: 10, overflow: "hidden" },
  staffRow: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 12, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: FC.line,
  },
  staffRowOn: { backgroundColor: ACCENT.teal.wash },
  staffName:  { flex: 1, fontSize: 14, color: FC.ink },

  totals: {
    flexDirection: "row", flexWrap: "wrap", gap: 16, padding: 12, borderRadius: 10,
    backgroundColor: ACCENT.teal.wash, borderWidth: 1, borderColor: FC.line,
    borderTopWidth: 3, borderTopColor: ACCENT.teal.base,
  },
  totalLabel: {
    fontSize: 10, fontWeight: "700", color: FC.inkMuted,
    textTransform: "uppercase", letterSpacing: 0.6,
  },
  totalValue: { marginTop: 2, fontSize: 16, fontWeight: "700", color: ACCENT.teal.deep, fontVariant: ["tabular-nums"] },
});
