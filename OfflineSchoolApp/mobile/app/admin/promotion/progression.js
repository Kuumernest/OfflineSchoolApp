// app/admin/promotion/progression.js
//
// Which class leads to which, and the bar each class's pupils must reach —
// the web console's "Class progression" page (web/src/pages/promotion/
// progression.tsx) on the phone.
//
// Destinations are saved with PUT /promotion/progression (backend/src/routes/
// promotion.routes.js:124-176, promotion.run); the year's bars through the
// year's rules, PUT /academic-structure/:schoolId/:year/rules
// (backend/src/routes/academicStructure.routes.js:337-400, settings.manage) —
// validated, refused while a draft run exists, audited with a reason. Online
// only, like the web page.

import React, { useState, useEffect, useCallback } from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput, Switch,
  ActivityIndicator, RefreshControl, StatusBar, Alert,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import PromotionService   from "../../../src/services/promotion.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { useAuthStore }   from "../../../src/store/auth.store";
import { hasPermission }  from "../../../src/utils/authHelpers";
import { useNeedsInternet } from "../../../src/hooks/useNeedsInternet";
import { NeedsInternetNote } from "../../../src/components/NeedsInternetNote";
import { OptionSheet }    from "../../../src/components/OptionSheet";
import { COLORS, ACCENT, SEMANTIC, statusBadge } from "../../../src/theme/colors";
import { HeaderIcon } from "../../../src/components/Tinted";

const PROMO = ACCENT.blue;
const ADMIN_ROLES = ["super_admin", "school_admin"];

/** The calendar's year, September to August (web useSchoolYear.ts:14-17). */
const calendarAcademicYear = (now = new Date()) => {
  const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}/${start + 1}`;
};

/** The year before, the school's year and the two after (useSchoolYear.ts:20-23). */
const yearOptionsAround = (year) => {
  const start = Number(String(year).split(/[/-]/)[0]) || new Date().getFullYear();
  return [-1, 0, 1, 2].map((d) => `${start + d}/${start + d + 1}`);
};

/** A bar as typed: "" is none, NaN is invalid (progression.tsx:50-56). */
const parseBar = (raw) => {
  const s = String(raw).trim();
  if (s === "") return null;
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n <= 20 ? n : NaN;
};

export default function ProgressionScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");
  const { isOnline, requireOnline, failureText } = useNeedsInternet();
  const canRun   = hasPermission("promotion.run", ADMIN_ROLES);

  const [schoolYear, setSchoolYear] = useState(calendarAcademicYear());
  const [pickedYear, setYear]       = useState(null);
  const year        = pickedYear ?? schoolYear;
  const yearOptions = yearOptionsAround(schoolYear);

  const [classes, setClasses] = useState([]);
  const [yr, setYr]           = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed]   = useState(false);
  const [saving, setSaving]   = useState(false);

  // Only what the user has CHANGED is held here (progression.tsx:70-77).
  const [overrides, setOverrides] = useState({});
  const [barEdits, setBarEdits]   = useState({});
  const [schoolBarEdit, setSchoolBarEdit] = useState(null);
  const [reason, setReason]       = useState("");
  const [sheetFor, setSheetFor]   = useState(null);

  useEffect(() => {
    PromotionService.fetchSchoolYear({ schoolId })
      .then((y) => { if (y) setSchoolYear(y); })
      .catch(() => {});
  }, [schoolId]);

  const load = useCallback(async () => {
    try {
      const res = await PromotionService.fetchProgression({ schoolId, year });
      setClasses(res.data);
      setYr(res.year);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [schoolId, year]);

  useEffect(() => {
    (async () => {
      try { await load(); } finally { setLoading(false); }
    })();
  }, [load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try { await load(); } finally { setRefreshing(false); }
  }, [load]);

  const entryFor = (c) => ({
    classId:     c._id,
    nextClassId: c.nextClassId ?? null,
    isFinalYear: Boolean(c.isFinalYear),
    ...overrides[c._id],
  });

  // The bar edits as the API takes them; null removes a class's own bar
  // (progression.tsx:95-108).
  const barWrite = () => {
    const out = {};
    if (schoolBarEdit !== null) out.promotionThreshold = parseBar(schoolBarEdit);
    const ct = {};
    for (const [id, raw] of Object.entries(barEdits)) ct[id] = parseBar(raw);
    if (Object.keys(ct).length) out.classThresholds = ct;
    return Object.keys(out).length ? out : null;
  };
  const pendingBars = barWrite();
  const invalidBar = pendingBars !== null && [
    pendingBars.promotionThreshold, ...Object.values(pendingBars.classThresholds ?? {}),
  ].some((v) => typeof v === "number" && Number.isNaN(v));
  const barsLocked = (yr?.draftRuns ?? 0) > 0;

  const canSave = !invalidBar && (!pendingBars || (!barsLocked && reason.trim().length > 0));

  const save = async () => {
    if (!(await requireOnline())) return;
    setSaving(true);
    try {
      await PromotionService.saveProgression({ schoolId, entries: classes.map(entryFor) });
      if (pendingBars) {
        await PromotionService.saveBars({ schoolId, year, bars: pendingBars, reason: reason.trim() });
      }
      Alert.alert(t("prog.saved"));
      setOverrides({}); setBarEdits({}); setSchoolBarEdit(null); setReason("");
      await load();
    } catch (err) {
      Alert.alert(t("prog.title"), failureText(err, "promoMore.actionFailed"));
    } finally {
      setSaving(false);
    }
  };

  const update = (classId, patch) =>
    setOverrides((prev) => ({ ...prev, [classId]: { ...prev[classId], ...patch } }));

  const pickYear = (y) => { setYear(y); setBarEdits({}); setSchoolBarEdit(null); };

  if (loading) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={PROMO.solid} />
      </View>
    );
  }

  // Counted from what is on screen (progression.tsx:129-133).
  const incomplete = classes.map(entryFor).filter((e) => !e.isFinalYear && !e.nextClassId).length;

  const withoutResults = yr
    ? classes.filter((c) => !entryFor(c).isFinalYear && (yr.classes?.[c._id]?.pupils ?? 0) > 0
        && (yr.classes?.[c._id]?.publishedAnnual ?? 0) === 0)
    : [];

  const sheetClass = classes.find((c) => c._id === sheetFor);
  const nameOf = (id) => classes.find((c) => c._id === id)?.name;

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={10} accessibilityLabel={t("common.back")}>
          <Ionicons name="chevron-back" size={22} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("prog.title")}</Text>
          <Text style={styles.subtitle} numberOfLines={3}>{t("promoMore.progBlurb")}</Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={PROMO.solid} />}
      >
        {failed && (
          <View style={styles.warn}>
            <Ionicons name="cloud-offline-outline" size={15} color={SEMANTIC.warning.text} />
            <Text style={styles.warnText}>{t("common.needsInternet")}</Text>
          </View>
        )}

        {incomplete > 0 ? (
          <View style={styles.warn}>
            <Ionicons name="warning-outline" size={15} color={SEMANTIC.warning.text} />
            <View style={{ flex: 1 }}>
              <Text style={styles.warnText}>{t("prog.incomplete", { count: incomplete })}</Text>
              <Text style={styles.muted}>{t("prog.incompleteHint")}</Text>
            </View>
          </View>
        ) : (
          <View style={styles.ok}>
            <Ionicons name="checkmark" size={15} color={SEMANTIC.success.text} />
            <Text style={styles.okText}>{t("prog.complete")}</Text>
          </View>
        )}

        {/* Year and the school's bar (progression.tsx:174-217) */}
        <View style={[styles.card, styles.edge]}>
          <Text style={styles.label}>{t("promoMore.year")}</Text>
          <View style={styles.chips}>
            {yearOptions.map((y) => (
              <TouchableOpacity
                key={y}
                style={[styles.chip, y === year && styles.chipOn]}
                onPress={() => pickYear(y)}
              >
                <Text style={[styles.chipText, y === year && styles.chipTextOn]}>{y}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {yr && (
            <>
              <Text style={styles.label}>{t("promoMore.schoolBar")}</Text>
              <TextInput
                style={[styles.input, barsLocked && styles.inputOff]}
                editable={!barsLocked}
                keyboardType="decimal-pad"
                placeholder={String(yr.passMark)}
                value={schoolBarEdit ?? (yr.promotionThreshold == null ? "" : String(yr.promotionThreshold))}
                onChangeText={setSchoolBarEdit}
              />
              <Text style={styles.muted}>{t("promoMore.schoolBarHint", { passMark: yr.passMark })}</Text>
            </>
          )}

          <Text style={[styles.muted, { marginTop: 10 }]}>{t("promoMore.rule")}</Text>
          {yr && !yr.hasStructure && <Text style={styles.warnLine}>{t("promoMore.noStructure")}</Text>}
          {barsLocked && <Text style={styles.warnLine}>{t("promoMore.draftLocks")}</Text>}
          {withoutResults.length > 0 && (
            <View style={[styles.warn, { marginTop: 10 }]}>
              <Ionicons name="warning-outline" size={15} color={SEMANTIC.warning.text} />
              <View style={{ flex: 1 }}>
                <Text style={styles.warnText}>{t("promoMore.noResults", { count: withoutResults.length })}</Text>
                <Text style={styles.muted}>
                  {withoutResults.map((c) => c.name).join(", ")} — {t("promoMore.noResultsHint")}
                </Text>
              </View>
            </View>
          )}
        </View>

        {/* One card per class (progression.tsx:219-305) */}
        {classes.length === 0 && !failed && (
          <View style={styles.card}><Text style={styles.muted}>{t("promoMore.noClasses")}</Text></View>
        )}
        {classes.map((c) => {
          const entry = entryFor(c);
          const final = entry.isFinalYear;
          const yc    = yr?.classes?.[c._id];
          const missing = !final && !entry.nextClassId;
          return (
            <View key={c._id} style={styles.card}>
              <Text style={styles.className}>{c.name}</Text>

              <Text style={styles.label}>{t("prog.nextClass")}</Text>
              <TouchableOpacity
                style={[styles.select, missing && styles.selectInvalid, final && styles.inputOff]}
                disabled={final}
                onPress={() => setSheetFor(c._id)}
              >
                <Text style={[styles.selectText, !entry.nextClassId && { color: COLORS.textMuted }]}>
                  {nameOf(entry.nextClassId) ?? t("prog.notSet")}
                </Text>
                <Ionicons name="chevron-down" size={16} color={COLORS.textSecondary} />
              </TouchableOpacity>

              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.label}>{t("prog.finalYear")}</Text>
                  <Text style={styles.muted}>{t("prog.finalYearHint")}</Text>
                </View>
                <Switch
                  value={final}
                  onValueChange={(v) => update(c._id, {
                    isFinalYear: v,
                    // A stale destination would resurface when unticked (progression.tsx:265-267).
                    nextClassId: v ? null : entry.nextClassId,
                  })}
                />
              </View>

              <Text style={styles.label}>{t("promoMore.bar")}</Text>
              {final ? (
                <Text style={styles.muted}>{t("promoMore.graduates")}</Text>
              ) : yr ? (
                <>
                  <TextInput
                    style={[styles.input, barsLocked && styles.inputOff]}
                    editable={!barsLocked}
                    keyboardType="decimal-pad"
                    placeholder={t("promoMore.barDefault", { bar: yr.defaultBar })}
                    value={barEdits[c._id] ?? (yc?.bar == null ? "" : String(yc.bar))}
                    onChangeText={(v) => setBarEdits((prev) => ({ ...prev, [c._id]: v }))}
                  />
                  {!yc?.confirmed && c.promotionAverage != null && (
                    <Text style={styles.muted}>{t("promoMore.oldAverage", { value: c.promotionAverage })}</Text>
                  )}
                </>
              ) : null}

              {yc && (
                <View style={styles.resultsRow}>
                  <Text style={styles.label}>{t("promoMore.results")}</Text>
                  {yc.publishedAnnual === 0 && yc.pupils > 0 ? (
                    <View style={styles.badgeWarn}>
                      <Text style={styles.badgeWarnText}>{t("promoMore.noneOf", { pupils: yc.pupils })}</Text>
                    </View>
                  ) : (
                    <Text style={styles.resultsText}>
                      {t("promoMore.publishedOf", { published: yc.publishedAnnual, pupils: yc.pupils })}
                    </Text>
                  )}
                </View>
              )}
            </View>
          );
        })}

        {pendingBars && (
          <View style={[styles.card, styles.edge]}>
            <Text style={styles.label}>{t("promoMore.reason")}</Text>
            <TextInput style={styles.input} value={reason} onChangeText={setReason} />
            <Text style={styles.muted}>{t("promoMore.reasonHint")}</Text>
          </View>
        )}

        {canRun && (
          <TouchableOpacity
            style={[styles.saveBtn, (!canSave || saving || !isOnline) && styles.btnOff]}
            disabled={!canSave || saving || !isOnline}
            onPress={save}
          >
            {saving
              ? <ActivityIndicator color={COLORS.onPrimary} />
              : <Text style={styles.saveText}>{t("common.save")}</Text>}
          </TouchableOpacity>
        )}
        <NeedsInternetNote />
      </ScrollView>

      <OptionSheet
        visible={Boolean(sheetFor)}
        title={sheetClass ? `${sheetClass.name} — ${t("prog.nextClass")}` : t("prog.nextClass")}
        // A class leading to itself would promote a year group into the room
        // it just left (progression.tsx:251-255; routes :151-155).
        options={classes.filter((o) => o._id !== sheetFor).map((o) => ({ value: o._id, label: o.name }))}
        emptyOption={{ value: null, label: t("prog.notSet") }}
        value={sheetClass ? entryFor(sheetClass).nextClassId : null}
        onPick={(v) => { if (sheetFor) update(sheetFor, { nextClassId: v || null }); setSheetFor(null); }}
        onClose={() => setSheetFor(null)}
        closeLabel={t("common.cancel")}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.page },
  centre: { flex: 1, alignItems: "center", justifyContent: "center" },
  header: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10,
    backgroundColor: COLORS.surface, borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  title:    { fontSize: 16, fontWeight: "700", color: COLORS.text },
  subtitle: { marginTop: 1, fontSize: 11, color: COLORS.textSecondary },
  body: { padding: 16, gap: 12, paddingBottom: 40 },

  card: {
    backgroundColor: COLORS.surface, borderRadius: 12,
    borderWidth: 1, borderColor: COLORS.border, padding: 14, gap: 4,
  },
  edge: { borderTopWidth: 3, borderTopColor: PROMO.base },
  className: { fontSize: 15, fontWeight: "700", color: COLORS.text },
  label: { fontSize: 12, fontWeight: "600", color: COLORS.text, marginTop: 8 },
  muted: { fontSize: 11, color: COLORS.textSecondary, marginTop: 2 },

  warn: {
    flexDirection: "row", alignItems: "flex-start", gap: 8, padding: 12, borderRadius: 10,
    backgroundColor: SEMANTIC.warning.bg, borderWidth: 1, borderColor: statusBadge("warning").border,
  },
  warnText: { flex: 1, fontSize: 12, fontWeight: "600", color: SEMANTIC.warning.text },
  warnLine: { fontSize: 12, color: SEMANTIC.warning.text, marginTop: 6 },
  ok: {
    flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 10,
    backgroundColor: SEMANTIC.success.bg, borderWidth: 1, borderColor: statusBadge("success").border,
  },
  okText: { flex: 1, fontSize: 12, fontWeight: "600", color: SEMANTIC.success.text },

  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  chipOn:     { backgroundColor: PROMO.wash, borderColor: PROMO.base },
  chipText:   { fontSize: 12, color: COLORS.textSecondary, fontWeight: "600" },
  chipTextOn: { color: PROMO.deep },

  input: {
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 9, fontSize: 14, color: COLORS.text, marginTop: 4,
  },
  inputOff: { opacity: 0.5 },
  select: {
    flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4,
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10,
  },
  selectInvalid: { borderColor: SEMANTIC.error.icon },
  selectText: { flex: 1, fontSize: 14, color: COLORS.text },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 10 },

  resultsRow:  { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  resultsText: { fontSize: 12, color: COLORS.text, marginTop: 8 },
  badgeWarn: {
    marginTop: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6,
    backgroundColor: SEMANTIC.warning.bg, borderWidth: 1, borderColor: statusBadge("warning").border,
  },
  badgeWarnText: { fontSize: 11, fontWeight: "700", color: SEMANTIC.warning.text },

  saveBtn: {
    backgroundColor: PROMO.solid, borderRadius: 10, paddingVertical: 13, alignItems: "center",
  },
  saveText: { color: COLORS.onPrimary, fontWeight: "700", fontSize: 14 },
  btnOff:   { opacity: 0.45 },
});
