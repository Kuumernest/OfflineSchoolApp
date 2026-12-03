// src/components/settings/SettingsUi.js
"use strict";

/**
 * Small building blocks shared by the settings sections that live in their
 * own files (academic structure, calculation rules, report layout,
 * permissions, approvals). They look like the cards in
 * app/admin/settings/index.js, and every one is a module-level component so
 * a section can render them as tags without remounting its inputs on each
 * keystroke (scripts/check-nested-components.js).
 */

import React, { useEffect, useState } from "react";
import {
  View, Text, TextInput, TouchableOpacity, ScrollView, ActivityIndicator,
  StyleSheet, Alert,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { IconSquare } from "../Tinted";
import { COLORS, ACCENT, SEMANTIC } from "../../theme/colors";
import { isOfflineError, NEEDS_INTERNET_KEY } from "../../hooks/useNeedsInternet";
import { errorText, SERVER_CODE_KEYS } from "../../utils/appError";

// ─────────────────────────────────────────────────────────────────────────────
// YEARS
// ─────────────────────────────────────────────────────────────────────────────

/** The calendar's year, September to August (web hooks/useSchoolYear.ts:13). */
export const calendarAcademicYear = (now = new Date()) => {
  const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}/${start + 1}`;
};

/** The year before, the given year and the two after (web hooks/useSchoolYear.ts:20). */
export const yearOptionsAround = (year) => {
  const start = Number(String(year || "").split(/[/-]/)[0]) || new Date().getFullYear();
  return [-1, 0, 1, 2].map((d) => `${start + d}/${start + d + 1}`);
};

// ─────────────────────────────────────────────────────────────────────────────
// ERRORS AND CONFIRMATIONS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a failed settings request says. "Needs an internet connection" when it
 * never reached the server; a refusal the app knows by its code in the
 * reader's language; otherwise the server's own sentence, read the way web
 * reads it (AcademicStructureSection.tsx:115 extractMessage: message, then
 * error, then the first of errors[]).
 */
export const settingsErrorText = (t, err, fallbackKey) => {
  if (isOfflineError(err)) return t(NEEDS_INTERNET_KEY);
  const data = err?.response?.data;
  const code = data?.code;
  if (err?.i18nKey || (typeof code === "string" && Object.prototype.hasOwnProperty.call(SERVER_CODE_KEYS, code))) {
    return errorText(t, err, fallbackKey);
  }
  return data?.message ?? data?.error ?? data?.errors?.[0]?.message ??
    (fallbackKey ? t(fallbackKey) : err?.message ?? "");
};

/** Alert.alert as a promise: true when the person confirms. */
export const confirmAsync = ({ title, message, confirmLabel, cancelLabel, destructive = false }) =>
  new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: cancelLabel, style: "cancel", onPress: () => resolve(false) },
      { text: confirmLabel, style: destructive ? "destructive" : "default", onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });

// ─────────────────────────────────────────────────────────────────────────────
// COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────

export const SCard = ({ children, accent = "slate", style }) => (
  <View style={[ui.card, { borderTopColor: (ACCENT[accent] ?? ACCENT.slate).base }, style]}>
    {children}
  </View>
);

export const SCardTitle = ({ icon, accent = "slate", children, style }) => (
  <View style={[ui.titleRow, style]}>
    <IconSquare icon={icon} accent={accent} size={28} />
    <Text style={ui.title}>{children}</Text>
  </View>
);

export const Loading = ({ accent = "slate" }) => (
  <View style={ui.centered}>
    <ActivityIndicator color={(ACCENT[accent] ?? ACCENT.slate).solid} />
  </View>
);

/** A message in a card: a load that failed, or a section with nothing to show. */
export const Notice = ({ text, tone = "warning" }) => (
  <SCard accent={tone === "warning" ? "amber" : "slate"}>
    <View style={ui.noticeRow}>
      <Ionicons
        name="alert-circle-outline"
        size={18}
        color={tone === "warning" ? SEMANTIC.warning.text : COLORS.textSecondary}
      />
      <Text style={[ui.noticeText, tone === "warning" && { color: SEMANTIC.warning.text }]}>{text}</Text>
    </View>
  </SCard>
);

/** One row of chips; the selected one tinted. Values stay as given. */
export const ChipRow = ({ options, value, onChange, accent = "indigo", scroll = true, disabled = false }) => {
  const a = ACCENT[accent] ?? ACCENT.indigo;
  const chips = options.map((o) => {
    const active = o.value === value;
    return (
      <TouchableOpacity
        key={String(o.value)}
        disabled={disabled}
        onPress={() => onChange(o.value)}
        style={[ui.chip, active && { backgroundColor: a.wash, borderColor: a.base }, disabled && ui.disabled]}
        activeOpacity={0.8}
      >
        <Text style={[ui.chipText, active && { color: a.deep, fontWeight: "700" }]}>{o.label}</Text>
      </TouchableOpacity>
    );
  });
  if (!scroll) return <View style={ui.chipWrap}>{chips}</View>;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={ui.chipScroll}>
      {chips}
    </ScrollView>
  );
};

/**
 * A number field that keeps what is being typed ("12." or an empty box) while
 * handing the screen a number, as web's <input type="number"> does with
 * Number(e.target.value). Empty is 0, or null when `allowEmpty`.
 */
export const NumberInput = ({ value, onChangeNumber, allowEmpty = false, style, ...rest }) => {
  const [text, setText] = useState(value == null ? "" : String(value));

  // Follow a value changed from outside (a reload, a reshaped year) without
  // overwriting a half-typed "12." that already means the same number.
  useEffect(() => {
    setText((prev) => {
      const trimmed = prev.replace(",", ".").trim();
      const prevNum = trimmed === "" ? (allowEmpty ? null : 0) : Number(trimmed);
      const next    = value == null ? null : value;
      if (prevNum === next) return prev;
      return next == null ? "" : String(next);
    });
  }, [value, allowEmpty]);

  return (
    <TextInput
      {...rest}
      style={[ui.input, style]}
      value={text}
      keyboardType="decimal-pad"
      onChangeText={(s) => {
        setText(s);
        const c = s.replace(",", ".").trim();
        if (c === "") { onChangeNumber(allowEmpty ? null : 0); return; }
        const n = Number(c);
        if (Number.isFinite(n)) onChangeNumber(n);
      }}
    />
  );
};

export const PrimaryButton = ({ label, onPress, disabled, busy, icon = "save-outline", style }) => (
  <TouchableOpacity
    style={[ui.btn, ui.btnPrimary, (disabled || busy) && ui.disabled, style]}
    onPress={onPress}
    disabled={disabled || busy}
    activeOpacity={0.85}
  >
    {busy
      ? <ActivityIndicator color={COLORS.onPrimary} size="small" />
      : <Ionicons name={icon} size={17} color={COLORS.onPrimary} />}
    <Text style={ui.btnText}>{label}</Text>
  </TouchableOpacity>
);

export const SecondaryButton = ({ label, onPress, disabled, icon, style }) => (
  <TouchableOpacity
    style={[ui.btn, ui.btnSecondary, disabled && ui.disabled, style]}
    onPress={onPress}
    disabled={disabled}
    activeOpacity={0.85}
  >
    {!!icon && <Ionicons name={icon} size={16} color={COLORS.text} />}
    <Text style={ui.btnSecondaryText}>{label}</Text>
  </TouchableOpacity>
);

/** A tick box with a label and an optional hint below it. */
export const CheckRow = ({ checked, onToggle, label, hint, disabled = false, children }) => (
  <TouchableOpacity
    style={[ui.checkRow, disabled && ui.disabledSoft]}
    onPress={onToggle}
    disabled={disabled}
    activeOpacity={0.8}
    accessibilityRole="checkbox"
    accessibilityState={{ checked, disabled }}
  >
    <Ionicons
      name={checked ? "checkbox" : "square-outline"}
      size={20}
      color={checked ? COLORS.primary : COLORS.textSecondary}
    />
    <View style={{ flex: 1 }}>
      <Text style={ui.checkLabel}>{label}</Text>
      {!!hint && <Text style={ui.hint}>{hint}</Text>}
      {children}
    </View>
  </TouchableOpacity>
);

export const ui = StyleSheet.create({
  card:       { backgroundColor: COLORS.surface, borderRadius: 14, padding: 16, borderWidth: 1, borderColor: COLORS.border, borderTopWidth: 3, marginBottom: 12 },
  titleRow:   { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
  title:      { fontSize: 15, fontWeight: "700", color: COLORS.text, flexShrink: 1 },
  centered:   { paddingVertical: 32, alignItems: "center" },
  noticeRow:  { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  noticeText: { flex: 1, fontSize: 13, color: COLORS.textSecondary, lineHeight: 18 },
  blurb:      { fontSize: 12, color: COLORS.textSecondary, lineHeight: 18, marginBottom: 10 },
  hint:       { fontSize: 11, color: COLORS.textSubtle, lineHeight: 16, marginTop: 2 },
  label:      { fontSize: 12, fontWeight: "600", color: COLORS.textSecondary, marginBottom: 6 },
  sectionHead: { fontSize: 11, fontWeight: "700", color: COLORS.textSecondary, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 8 },
  error:      { fontSize: 12, color: SEMANTIC.error.text, marginTop: 4 },
  warn:       { fontSize: 12, color: SEMANTIC.warning.text, marginTop: 4 },
  input:      { backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, color: COLORS.text },
  inputBad:   { borderColor: SEMANTIC.error.text },
  chipScroll: { gap: 8, paddingVertical: 2 },
  chipWrap:   { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip:       { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  chipText:   { fontSize: 13, color: COLORS.textSecondary, fontWeight: "500" },
  btn:        { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16 },
  btnPrimary: { backgroundColor: COLORS.primary },
  btnText:    { color: COLORS.onPrimary, fontSize: 15, fontWeight: "600" },
  btnSecondary: { backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  btnSecondaryText: { color: COLORS.text, fontSize: 14, fontWeight: "600" },
  btnRow:     { flexDirection: "row", gap: 10, alignItems: "center", flexWrap: "wrap" },
  disabled:   { opacity: 0.5 },
  disabledSoft: { opacity: 0.6 },
  checkRow:   { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 8 },
  checkLabel: { fontSize: 14, color: COLORS.text, fontWeight: "500" },
  row:        { flexDirection: "row", alignItems: "center", gap: 8 },
});
