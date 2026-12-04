// src/components/settings/ReportLayoutSection.js
"use strict";

/**
 * Which sections the school's report cards print — the phone's copy of
 * web/src/pages/settings/ReportLayoutSection.tsx.
 *
 * Presentation only: a hidden section is still computed, stored and published.
 * Every change is a new version, issued cards keep theirs, and that is said in
 * the confirmation before saving. A section the school's own template prints
 * regardless is named rather than silently ignored.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, StyleSheet, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../../i18n/useTranslation";
import { hasPermission } from "../../utils/authHelpers";
import { useNeedsInternet } from "../../hooks/useNeedsInternet";
import NeedsInternetNote from "../NeedsInternetNote";
import { COLORS, SEMANTIC, accentBadge } from "../../theme/colors";
import {
  fetchReportSections, fetchReportLayout, fetchReportLayoutVersions, saveReportLayout,
} from "../../services/settings.service";
import {
  SCard, SCardTitle, Loading, Notice, CheckRow, PrimaryButton, SecondaryButton,
  settingsErrorText, confirmAsync, ui,
} from "./SettingsUi";

const ADMIN_ROLES = ["super_admin", "school_admin"];

export default function ReportLayoutSection({ schoolId }) {
  const { t } = useTranslation();
  const { isOnline, requireOnline } = useNeedsInternet();
  // The whole /templates router is reports.manage (template.routes.js:33).
  const canManage = hasPermission("reports.manage", ADMIN_ROLES);

  const [sections, setSections] = useState(null);
  const [state,    setState]    = useState(null);   // { layout, sectionsNotHiddenByTemplate }
  const [versions, setVersions] = useState([]);
  const [loading,  setLoading]  = useState(true);
  const [error,    setError]    = useState(null);
  const [draft,    setDraft]    = useState(null);
  const [saving,   setSaving]   = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [secs, current] = await Promise.all([
        fetchReportSections(schoolId),
        fetchReportLayout(schoolId),
      ]);
      setSections(secs);
      setState(current);
    } catch (err) {
      setError(settingsErrorText(t, err, "settingsMore.layout.unavailable"));
    } finally {
      setLoading(false);
    }
    // The history is a separate query on web too; its failure hides only the list.
    fetchReportLayoutVersions(schoolId).then(setVersions).catch(() => setVersions([]));
  }, [schoolId, t]);

  useEffect(() => { if (schoolId) load(); }, [schoolId, load]);

  const saved = state?.layout?.sections ?? null;
  const form  = draft ?? saved;
  const dirty = useMemo(
    () => Boolean(draft && saved && Object.keys(draft).some((k) => draft[k] !== saved[k])),
    [draft, saved]
  );

  const sectionLabel = (s) => t(`settingsMore.layout.section.${s.id}.label`, { defaultValue: s.label ?? s.id });

  // web :165 onSave — confirm with the version it becomes and what is hidden.
  const onSave = async () => {
    if (!(await requireOnline())) return;
    const byId = new Map((sections ?? []).map((s) => [s.id, s]));
    const off = Object.entries(draft ?? {})
      .filter(([, on]) => !on)
      .map(([id]) => sectionLabel(byId.get(id) ?? { id }));
    const ok = await confirmAsync({
      title:   t("settingsMore.layout.confirmTitle"),
      message: t("settingsMore.layout.confirmMessage", {
        version: (state?.layout?.version ?? 0) + 1,
        hidden:  off.length ? off.join(", ") : t("settingsMore.layout.nothingHidden"),
      }),
      confirmLabel: t("settingsMore.common.save"),
      cancelLabel:  t("settingsMore.common.cancel"),
    });
    if (!ok) return;
    setSaving(true);
    try {
      const res = await saveReportLayout(schoolId, draft);
      Alert.alert(res.changed
        ? t("settingsMore.layout.saved", { version: res.layout?.version ?? "" })
        : t("settingsMore.layout.unchanged"));
      setDraft(null);
      await load();
    } catch (err) {
      Alert.alert(t("settingsMore.layout.saveFailed"), settingsErrorText(t, err, "settingsMore.common.somethingWrong"));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !state) return <Loading />;
  if (!form || !sections) {
    return <Notice text={error || t("settingsMore.layout.unavailable")} />;
  }

  const layout    = state.layout;
  const notHidden = new Set(state.sectionsNotHiddenByTemplate ?? []);
  const isDefault = layout.source === "default";
  const badge     = accentBadge(isDefault ? "sky" : "indigo");

  return (
    <View>
      <SCard>
        <SCardTitle icon="document-text" accent="slate">{t("settingsMore.layout.title")}</SCardTitle>
        <Text style={ui.blurb}>{t("settingsMore.layout.intro")}</Text>
        <View style={[st.badge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
          <Text style={[st.badgeText, { color: badge.text }]}>
            {isDefault
              ? t("settingsMore.layout.defaultLayout")
              : t("settingsMore.layout.version", { version: layout.version })}
          </Text>
        </View>
      </SCard>

      <SCard>
        {sections.map((s) => {
          const on = form[s.id] ?? true;
          return (
            <View key={s.id} style={st.sectionBox}>
              <CheckRow
                checked={on}
                disabled={!canManage || saving}
                onToggle={() => setDraft({ ...(draft ?? saved), [s.id]: !on })}
                label={sectionLabel(s)}
                hint={t(`settingsMore.layout.section.${s.id}.desc`, { defaultValue: s.description ?? "" })}
              />
              {notHidden.has(s.id) && !on && (
                <View style={[ui.row, { alignItems: "flex-start", marginTop: 4 }]}>
                  <Ionicons name="warning-outline" size={14} color={SEMANTIC.warning.text} />
                  <Text style={[ui.warn, { marginTop: 0, flex: 1 }]}>{t("settingsMore.layout.templatePrintsIt")}</Text>
                </View>
              )}
            </View>
          );
        })}
        <Text style={[ui.hint, { marginTop: 8 }]}>{t("settingsMore.layout.presentationOnly")}</Text>
      </SCard>

      {!canManage && <Text style={ui.hint}>{t("settingsMore.noPermission")}</Text>}
      <NeedsInternetNote />
      <View style={ui.btnRow}>
        <PrimaryButton
          style={{ flex: 1 }}
          label={saving ? t("settingsMore.common.saving") : t("settingsMore.common.save")}
          onPress={onSave}
          busy={saving}
          disabled={!dirty || !canManage || !isOnline}
        />
        <SecondaryButton
          label={t("settingsMore.common.cancel")}
          disabled={!dirty || saving}
          onPress={() => setDraft(null)}
        />
      </View>
      {dirty && <Text style={[ui.hint, { marginTop: 6 }]}>{t("settingsMore.layout.takesEffect")}</Text>}

      {versions.length > 0 && (
        <SCard style={{ marginTop: 12 }}>
          <Text style={ui.sectionHead}>{t("settingsMore.layout.history")}</Text>
          {versions.map((v) => (
            <View key={v.id ?? v.version} style={st.versionRow}>
              <Text style={st.versionText}>{t("settingsMore.layout.version", { version: v.version })}</Text>
              <Text style={st.versionCount}>
                {t("settingsMore.layout.hiddenCount", {
                  count: Object.values(v.sections ?? {}).filter((on) => !on).length,
                })}
              </Text>
            </View>
          ))}
        </SCard>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  badge:       { alignSelf: "flex-start", borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText:   { fontSize: 12, fontWeight: "600" },
  sectionBox:  { borderWidth: 1, borderColor: COLORS.border, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, marginBottom: 8 },
  versionRow:  { flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, gap: 8 },
  versionText: { fontSize: 13, color: COLORS.textSecondary },
  versionCount: { fontSize: 12, color: COLORS.textSecondary },
});
