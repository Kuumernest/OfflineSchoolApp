// src/components/settings/PermissionsSection.js
"use strict";

/**
 * Who may do what — the phone's copy of
 * web/src/pages/settings/PermissionsSection.tsx.
 *
 * Rendered entirely from the server's matrix: the capability list, each one's
 * module, whether it can be changed, and what each adjustable role holds now.
 * Nothing is hard-coded, so a capability added later appears with no app
 * change. Locked rows are shown disabled with their reason, not hidden.
 *
 * Edits are kept per role until saved, so switching roles does not lose them;
 * a dot on a role chip marks unsaved edits, as on web.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet, Alert, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../../i18n/useTranslation";
import { useNeedsInternet } from "../../hooks/useNeedsInternet";
import NeedsInternetNote from "../NeedsInternetNote";
import { IconSquare } from "../Tinted";
import { COLORS, ACCENT, SEMANTIC, categoryAccent } from "../../theme/colors";
import { fetchPermissionMatrix, saveRolePermissions } from "../../services/settings.service";
import {
  SCard, SCardTitle, Loading, Notice, PrimaryButton, SecondaryButton,
  settingsErrorText, ui,
} from "./SettingsUi";

const EMPTY = [];

/** Grouped by module, module order kept from the API (web :126). */
const groupByModule = (rows) => {
  const out = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && last.module === r.module) last.rows.push(r);
    else out.push({ module: r.module, rows: [r] });
  }
  return out;
};

const PermissionRow = ({ row, on, activeRole, disabled, onToggle, t }) => {
  const isDefault = (row.defaults ?? EMPTY).includes(activeRole);
  const changed   = on !== isDefault;
  // Only rows with something to say carry a note (web :263): looked up with an
  // empty default so the others print nothing.
  const note      = t(`settingsMore.perm.note.${row.key}`, { defaultValue: "" });
  const locked    = !row.delegable;

  return (
    <TouchableOpacity
      style={st.permRow}
      onPress={onToggle}
      disabled={locked || disabled}
      activeOpacity={0.8}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on, disabled: locked || disabled }}
    >
      <Ionicons
        name={on ? "checkbox" : "square-outline"}
        size={20}
        color={locked ? COLORS.textMuted : on ? COLORS.primary : COLORS.textSecondary}
        style={locked && { opacity: 0.5 }}
      />
      <View style={{ flex: 1 }}>
        <Text style={[st.permName, locked && { color: COLORS.textSecondary }]}>
          {t(`settingsMore.perm.key.${row.key}`, { defaultValue: row.key })}
        </Text>
        <View style={st.tagRow}>
          {/* The raw key, because it is what a 403 names (web :289). */}
          <Text style={st.code}>{row.key}</Text>
          {locked && (
            <View style={ui.row}>
              <Ionicons name="lock-closed" size={11} color={SEMANTIC.warning.text} />
              <Text style={st.lockText}>{t("settingsMore.perm.locked")}</Text>
            </View>
          )}
          {changed && !locked && (
            <Text style={st.changed}>
              {on ? t("settingsMore.perm.addedToDefault") : t("settingsMore.perm.removedFromDefault")}
            </Text>
          )}
        </View>
        {!!note && <Text style={ui.hint}>{note}</Text>}
      </View>
    </TouchableOpacity>
  );
};

export default function PermissionsSection({ schoolId }) {
  const { t } = useTranslation();
  const { isOnline, requireOnline } = useNeedsInternet();

  const [data,    setData]    = useState(null);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState(null);
  const [role,    setRole]    = useState("bursar");
  const [drafts,  setDrafts]  = useState({});
  const [saving,  setSaving]  = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchPermissionMatrix(schoolId));
    } catch (err) {
      setData(null);
      setError(settingsErrorText(t, err, "settingsMore.perm.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [schoolId, t]);

  useEffect(() => { if (schoolId) load(); }, [schoolId, load]);

  const roles = data?.adjustableRoles ?? EMPTY;
  // The role the chips are on, corrected if the server does not offer it (web :104).
  const activeRole = roles.includes(role) ? role : roles[0] ?? role;
  const rows  = data?.matrix ?? EMPTY;
  const saved = data?.effective?.[activeRole] ?? EMPTY;
  const held  = useMemo(() => new Set(drafts[activeRole] ?? saved), [drafts, activeRole, saved]);
  const dirty = useMemo(() => {
    const draft = drafts[activeRole];
    if (!draft) return false;
    const savedSet = new Set(saved);
    return draft.length !== savedSet.size || draft.some((k) => !savedSet.has(k));
  }, [drafts, activeRole, saved]);
  const grouped = useMemo(() => groupByModule(rows), [rows]);

  const toggle = (key) => setDrafts((prev) => {
    const current = new Set(prev[activeRole] ?? saved);
    if (current.has(key)) current.delete(key); else current.add(key);
    return { ...prev, [activeRole]: [...current] };
  });

  const discard = () => setDrafts((prev) => {
    const next = { ...prev };
    delete next[activeRole];
    return next;
  });

  const save = async () => {
    if (!(await requireOnline())) return;
    setSaving(true);
    try {
      await saveRolePermissions(schoolId, activeRole, [...held]);
      Alert.alert(t("settingsMore.perm.saved"));
      discard();
      await load();
    } catch (err) {
      Alert.alert(t("settingsMore.perm.saveFailed"), settingsErrorText(t, err, "settingsMore.common.somethingWrong"));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) return <Loading />;
  if (!data) return <Notice text={error || t("settingsMore.perm.unavailable")} />;

  return (
    <View>
      <SCard>
        <SCardTitle icon="shield-checkmark" accent="slate">{t("settingsMore.perm.title")}</SCardTitle>
        <Text style={ui.blurb}>{t("settingsMore.perm.intro")}</Text>
        <Text style={ui.hint}>{t("settingsMore.perm.lockedIntro")}</Text>
      </SCard>

      {/* ── Which role (web :214) ── */}
      <View style={st.roleRow}>
        {roles.map((r) => {
          const active = r === activeRole;
          return (
            <TouchableOpacity
              key={r}
              onPress={() => setRole(r)}
              style={[st.roleChip, active && st.roleChipOn]}
            >
              <Text style={[st.roleText, active && st.roleTextOn]}>
                {t(`settingsMore.perm.role.${r}`, { defaultValue: r })}
                {drafts[r] ? " •" : ""}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
      <Text style={[ui.hint, { marginBottom: 10 }]}>
        {t("settingsMore.perm.heldCount", { held: held.size, total: rows.length })}
      </Text>

      {/* ── The matrix (web :242) ── */}
      {grouped.map(({ module, rows: moduleRows }) => {
        const accent = categoryAccent(module);
        return (
          <SCard key={module} accent={accent}>
            <View style={[ui.row, { marginBottom: 4 }]}>
              <IconSquare icon="key" accent={accent} size={28} />
              <Text style={st.moduleTitle}>
                {t(`settingsMore.perm.module.${module}`, { defaultValue: module })}
              </Text>
            </View>
            {moduleRows.map((r) => (
              <PermissionRow
                key={r.key}
                t={t}
                row={r}
                on={held.has(r.key)}
                activeRole={activeRole}
                disabled={saving}
                onToggle={() => toggle(r.key)}
              />
            ))}
          </SCard>
        );
      })}

      <NeedsInternetNote />
      <View style={ui.btnRow}>
        <PrimaryButton
          style={{ flex: 1 }}
          label={saving ? t("settingsMore.common.saving") : t("settingsMore.common.save")}
          onPress={save}
          busy={saving}
          disabled={!dirty || !isOnline}
        />
        <SecondaryButton
          icon="refresh"
          label={t("settingsMore.perm.reset")}
          disabled={!dirty || saving}
          onPress={discard}
        />
      </View>
      {dirty && <Text style={[ui.hint, { marginTop: 6 }]}>{t("settingsMore.perm.takesEffect")}</Text>}
    </View>
  );
}

const st = StyleSheet.create({
  roleRow:    { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 6 },
  roleChip:   { borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 7 },
  roleChipOn: { borderColor: ACCENT.indigo.base, backgroundColor: ACCENT.indigo.wash },
  roleText:   { fontSize: 13, fontWeight: "500", color: COLORS.textSecondary },
  roleTextOn: { color: ACCENT.indigo.deep, fontWeight: "700" },
  moduleTitle: { fontSize: 11, fontWeight: "700", color: COLORS.textSecondary, textTransform: "uppercase", letterSpacing: 0.5, flexShrink: 1 },
  permRow:    { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  permName:   { fontSize: 14, fontWeight: "600", color: COLORS.text },
  tagRow:     { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 3 },
  code:       { fontSize: 11, color: COLORS.textSecondary, backgroundColor: ACCENT.slate.wash, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
  lockText:   { fontSize: 11, fontWeight: "600", color: SEMANTIC.warning.text },
  changed:    { fontSize: 11, fontWeight: "600", color: ACCENT.indigo.deep },
});
