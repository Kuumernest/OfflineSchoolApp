// app/admin/fees/reminders.js
//
// Chase arrears: remind families what is outstanding. The phone's copy of the
// web's ChaseArrears reminders panel (late fees are not offered here).
//
// Preview first, then send — these are messages to families about money, so
// the bursar sees the list before anything goes out. The list is per CHILD:
// siblings sharing a guardian appear once each, because what is owed and how
// late it is belong to each pupil.
//
// Nothing is hidden from the preview. A pupil whose family has no phone or
// email on file stays on the list, greyed, with the reason; one reminded
// inside the cooldown is shown the same way, with "send anyway". Filtering
// them out would answer "why did only 6 of 9 send?" with silence.
//
// Online only: the list is the server's, and sending is the server's job.
// Nothing is cached or queued.

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, Switch,
  ActivityIndicator, Alert, StatusBar, RefreshControl,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import FeeService           from "../../../src/services/fee.service";
import { useTranslation }   from "../../../src/i18n/useTranslation";
import { formatMoney, formatDateShort } from "../../../src/i18n/format";
import { useAuthStore }     from "../../../src/store/auth.store";
import { hasPermission }    from "../../../src/utils/authHelpers";
import {
  useIsOnline, requireOnline, needsInternetFailureText, isOfflineError, NEEDS_INTERNET_KEY,
} from "../../../src/hooks/useNeedsInternet";
import { NeedsInternetNote } from "../../../src/components/NeedsInternetNote";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, EmptyState } from "../../../src/components/Tinted";

const C = {
  primary:   ACCENT.teal.solid,
  primaryBg: ACCENT.teal.wash,
  danger:    SEMANTIC.error.text,
  dangerBg:  SEMANTIC.error.bg,
  success:   SEMANTIC.success.text,
  successBg: SEMANTIC.success.bg,
  warning:   SEMANTIC.warning.text,
  warningBg: SEMANTIC.warning.bg,
  ink:       COLORS.text,
  inkBody:   COLORS.text,
  inkMuted:  COLORS.textSecondary,
  inkFaint:  COLORS.textSubtle,
  line:      COLORS.border,
  surface:   COLORS.surface,
  canvas:    COLORS.page,
};

const MODES = ["overdue", "dueSoon", "all"];

/** Who held fees.remind before the permission list existed (FINANCE_ROLES). */
const FINANCE_ROLES = ["super_admin", "school_admin", "bursar"];

/** Cameroonian school years run September–July. Same rule as the fees list. */
const currentAcademicYear = () => {
  const now = new Date();
  const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}/${start + 1}`;
};

export default function FeeRemindersScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const { year } = useLocalSearchParams();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");
  const isOnline = useIsOnline();
  const allowed  = hasPermission("fees.remind", FINANCE_ROLES);

  const academicYear = String(year || "") || currentAcademicYear();

  const [mode,  setMode]  = useState("overdue");
  const [force, setForce] = useState(false);
  const [rows,  setRows]  = useState([]);
  const [cooldownDays, setCooldown] = useState(0);
  const [loading,    setLoading]    = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError,  setLoadError]  = useState(null);
  const [sending,    setSending]    = useState(false);
  const [result,     setResult]     = useState(null);

  const load = useCallback(async () => {
    if (!schoolId || !allowed) { setLoading(false); return; }
    setLoadError(null);
    try {
      const data = await FeeService.fetchReminderCandidates({ schoolId, academicYear, mode });
      setRows(data.rows);
      setCooldown(data.cooldownDays);
    } catch (err) {
      setRows([]);
      setLoadError(
        isOfflineError(err) ? t(NEEDS_INTERNET_KEY) : needsInternetFailureText(t, err, "feeChase.loadFailed")
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [schoolId, academicYear, mode, allowed, t]);

  useEffect(() => { setLoading(true); load(); }, [load]);

  const changeMode = (m) => {
    if (m === mode) return;
    setForce(false);
    setResult(null);
    setMode(m);
  };

  /** How many would actually go out, given the cooldown and missing contacts. */
  const { willSend, unreachableCount, recentCount } = useMemo(() => ({
    willSend:         rows.filter((r) => r.reachable && (force || !r.recentlyReminded)).length,
    unreachableCount: rows.filter((r) => !r.reachable).length,
    recentCount:      rows.filter((r) => r.reachable && r.recentlyReminded).length,
  }), [rows, force]);

  const doSend = async () => {
    if (!(await requireOnline(t, { title: t("feeChase.title") }))) return;
    setSending(true);
    try {
      const r = await FeeService.sendReminders({ schoolId, academicYear, mode, force });
      setResult(r);
      setForce(false);
      await load();
    } catch (err) {
      Alert.alert(t("feeChase.sendFailed"), needsInternetFailureText(t, err, "feeChase.sendFailed"));
    } finally {
      setSending(false);
    }
  };

  const confirmSend = async () => {
    if (willSend === 0 || sending) return;
    if (!(await requireOnline(t, { title: t("feeChase.title") }))) return;
    Alert.alert(
      t("feeChase.confirmTitle"),
      t("feeChase.confirmBody", { count: willSend }),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("feeChase.send"), onPress: doSend },
      ],
    );
  };

  const renderRow = ({ item: r }) => {
    const skipped = !r.reachable || (!force && r.recentlyReminded);
    return (
      <View style={[styles.row, skipped && styles.rowSkipped]}>
        <View style={styles.rowMain}>
          <Text style={[styles.rowName, skipped && styles.faint]} numberOfLines={1}>
            {r.name || t("academic.student")}
          </Text>
          {(r.guardianName || r.enrollmentNo) ? (
            <Text style={styles.rowMeta} numberOfLines={1}>
              {[r.enrollmentNo, r.guardianName ? t("feeChase.guardian", { name: r.guardianName }) : null]
                .filter(Boolean).join(" · ")}
            </Text>
          ) : null}
          <Text style={[styles.rowMeta, skipped && styles.faint]}>
            {r.earliestDue
              ? t("feeChase.dueOn", { date: formatDateShort(r.earliestDue) })
              : t("feeChase.noDueDate")}
          </Text>
          {r.isOverdue && (
            <Text style={[styles.rowMeta, { color: skipped ? C.inkFaint : C.danger }]}>
              {r.earliestDue ? t("feeChase.daysLate", { count: r.daysOverdue }) : t("feeChase.overdue")}
            </Text>
          )}
          {r.undatedCharges > 0 && (
            <Text style={styles.rowFaintMeta}>
              {t("feeChase.undatedCharges", { count: r.undatedCharges })}
            </Text>
          )}
          {!r.reachable && (
            <View style={styles.tag}>
              <Ionicons name="call-outline" size={11} color={C.warning} />
              <Text style={[styles.tagText, { color: C.warning }]}>{t("feeChase.noContact")}</Text>
            </View>
          )}
          {r.reachable && r.recentlyReminded && (
            <View style={styles.tag}>
              <Ionicons name="time-outline" size={11} color={C.inkMuted} />
              <Text style={[styles.tagText, { color: C.inkMuted }]}>
                {t("feeChase.alreadyReminded", { count: cooldownDays })}
              </Text>
            </View>
          )}
        </View>
        <Text style={[styles.rowAmount, { color: skipped ? C.inkFaint : C.danger }]}>
          {formatMoney(r.balance)}
        </Text>
      </View>
    );
  };

  const header = (
    <View style={styles.headerBlock}>
      <View style={styles.modes}>
        {MODES.map((m) => (
          <TouchableOpacity
            key={m}
            style={[styles.mode, mode === m && styles.modeOn]}
            onPress={() => changeMode(m)}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityState={{ selected: mode === m }}
          >
            <Text style={[styles.modeText, mode === m && styles.modeTextOn]}>
              {t(`feeChase.mode_${m}`)}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={styles.hint}>{t("feeChase.modeHint")}</Text>

      <NeedsInternetNote online={isOnline} />

      {result && (
        <View style={[styles.result, result.queued > 0 ? styles.resultOk : styles.resultInfo]}>
          <Text style={[styles.resultTitle, { color: result.queued > 0 ? C.success : C.inkBody }]}>
            {t("feeChase.resultQueued", { count: result.queued })}
          </Text>
          {result.skippedRecent > 0 && (
            <Text style={styles.resultLine}>{t("feeChase.resultSkippedRecent", { count: result.skippedRecent })}</Text>
          )}
          {result.skippedUnreachable > 0 && (
            <Text style={styles.resultLine}>
              {t("feeChase.resultSkippedUnreachable", { count: result.skippedUnreachable })}
            </Text>
          )}
          {result.unreachable.length > 0 && (
            <Text style={styles.resultNames} numberOfLines={4}>
              {result.unreachable.map((u) => u.name || t("academic.student")).join(", ")}
            </Text>
          )}
          {result.failed > 0 && (
            <Text style={[styles.resultLine, { color: C.danger }]}>
              {t("feeChase.resultFailed", { count: result.failed })}
            </Text>
          )}
          <TouchableOpacity onPress={() => setResult(null)} hitSlop={8} style={styles.resultClose}>
            <Text style={styles.resultCloseText}>{t("feeChase.dismiss")}</Text>
          </TouchableOpacity>
        </View>
      )}

      {rows.length > 0 && (
        <View style={styles.summary}>
          <Text style={styles.summaryItem}>{t("feeChase.totalCandidates", { count: rows.length })}</Text>
          {willSend > 0 && (
            <Text style={[styles.summaryItem, { color: C.success, fontWeight: "700" }]}>
              {t("feeChase.willSend", { count: willSend })}
            </Text>
          )}
          {unreachableCount > 0 && (
            <Text style={[styles.summaryItem, { color: C.warning }]}>
              {t("feeChase.unreachable", { count: unreachableCount })}
            </Text>
          )}
          {recentCount > 0 && (
            <Text style={[styles.summaryItem, { color: C.inkFaint }]}>
              {t("feeChase.recentlyReminded", { count: recentCount })}
            </Text>
          )}
        </View>
      )}
    </View>
  );

  if (!allowed) {
    return (
      <View style={styles.centre}>
        <EmptyState icon="lock-closed-outline" accent="teal" message={t("feeChase.notAllowed")} />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={C.inkBody} />
        </TouchableOpacity>
        <HeaderIcon style={styles.headerIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("feeChase.title")}</Text>
          <Text style={styles.subtitle}>{academicYear}</Text>
        </View>
      </View>

      {loading ? (
        <View style={styles.centre}>
          <ActivityIndicator color={C.primary} />
        </View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => String(r.studentId)}
          renderItem={renderRow}
          ListHeaderComponent={header}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(); }}
              tintColor={C.primary}
            />
          }
          ListEmptyComponent={
            loadError ? (
              <View style={styles.emptyWrap}>
                <Text style={styles.errorText}>{loadError}</Text>
                <TouchableOpacity style={styles.retry} onPress={() => { setLoading(true); load(); }}>
                  <Text style={styles.retryText}>{t("common.retry")}</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.emptyWrap}>
                <EmptyState icon="checkmark-done-outline" accent="teal" message={t("feeChase.nobody")} />
              </View>
            )
          }
        />
      )}

      {!loading && rows.length > 0 && (
        <View style={styles.footer}>
          {rows.some((r) => r.recentlyReminded) && (
            <View style={styles.forceRow}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.forceLabel}>{t("feeChase.forceLabel")}</Text>
                <Text style={styles.forceHint}>{t("feeChase.forceHint", { count: cooldownDays })}</Text>
              </View>
              <Switch
                value={force}
                onValueChange={setForce}
                disabled={sending}
                trackColor={{ true: ACCENT.teal.base + "66", false: COLORS.border }}
                thumbColor={force ? ACCENT.teal.solid : COLORS.textMuted}
                accessibilityLabel={t("feeChase.forceLabel")}
              />
            </View>
          )}
          <TouchableOpacity
            style={[styles.submit, (willSend === 0 || sending || !isOnline) && styles.submitOff]}
            onPress={confirmSend}
            disabled={willSend === 0 || sending || !isOnline}
            activeOpacity={0.85}
          >
            {sending
              ? <ActivityIndicator color={COLORS.onPrimary} />
              : (
                <View style={styles.submitInner}>
                  <Ionicons name="send-outline" size={16} color={COLORS.onPrimary} />
                  <Text style={styles.submitText}>{t("feeChase.sendN", { count: willSend })}</Text>
                </View>
              )}
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.canvas },
  centre: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },

  header: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10,
    backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.line,
  },
  title:    { fontSize: 16, fontWeight: "700", color: C.ink },
  subtitle: { marginTop: 1, fontSize: 11, color: C.inkMuted },
  headerIcon: { marginRight: 0 },

  list: { padding: 16, paddingBottom: 24 },
  headerBlock: { marginBottom: 8 },

  modes: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  mode: {
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: C.surface,
  },
  modeOn:     { backgroundColor: ACCENT.teal.wash, borderColor: ACCENT.teal.base },
  modeText:   { fontSize: 12, color: C.inkBody, fontWeight: "500" },
  modeTextOn: { color: ACCENT.teal.deep, fontWeight: "700" },
  hint: { marginTop: 8, fontSize: 11, color: C.inkFaint },

  summary: { flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 2, marginTop: 10 },
  summaryItem: { fontSize: 12, color: C.inkMuted },

  result: { marginTop: 10, borderRadius: 10, borderWidth: 1, padding: 12 },
  resultOk:   { backgroundColor: C.successBg, borderColor: SEMANTIC.success.box },
  resultInfo: { backgroundColor: C.surface, borderColor: C.line },
  resultTitle: { fontSize: 14, fontWeight: "700" },
  resultLine:  { marginTop: 4, fontSize: 12, color: C.inkBody },
  resultNames: { marginTop: 2, fontSize: 11, color: C.inkMuted },
  resultClose: { alignSelf: "flex-end", marginTop: 6 },
  resultCloseText: { fontSize: 12, fontWeight: "600", color: C.primary },

  row: {
    flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: ACCENT.teal.wash, borderRadius: 10,
    borderWidth: 1, borderColor: COLORS.border,
    borderLeftWidth: 3, borderLeftColor: ACCENT.teal.base,
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8,
  },
  rowSkipped: { backgroundColor: C.surface, borderLeftColor: COLORS.border },
  rowMain:  { flex: 1, minWidth: 0 },
  rowName:  { fontSize: 14, fontWeight: "600", color: C.ink },
  rowMeta:  { marginTop: 2, fontSize: 11, color: COLORS.textSecondary },
  rowFaintMeta: { marginTop: 2, fontSize: 11, color: C.inkFaint },
  rowAmount: { fontSize: 14, fontWeight: "700", fontVariant: ["tabular-nums"] },
  faint: { color: C.inkFaint },

  tag: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
  tagText: { fontSize: 11, fontWeight: "600" },

  emptyWrap: { paddingVertical: 32, alignItems: "center" },
  errorText: { fontSize: 13, color: C.danger, textAlign: "center", marginBottom: 12 },
  retry: {
    paddingHorizontal: 16, paddingVertical: 9, borderRadius: 9,
    borderWidth: 1, borderColor: ACCENT.teal.base, backgroundColor: ACCENT.teal.wash,
  },
  retryText: { fontSize: 13, fontWeight: "600", color: ACCENT.teal.deep },

  footer: {
    padding: 16, paddingTop: 10, backgroundColor: C.surface,
    borderTopWidth: 1, borderTopColor: C.line, gap: 10,
  },
  forceRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  forceLabel: { fontSize: 13, fontWeight: "600", color: C.ink },
  forceHint:  { marginTop: 2, fontSize: 11, color: C.inkMuted },

  submit: {
    height: 46, borderRadius: 10, backgroundColor: C.primary,
    alignItems: "center", justifyContent: "center",
  },
  submitOff:   { opacity: 0.45 },
  submitInner: { flexDirection: "row", alignItems: "center", gap: 8 },
  submitText:  { color: COLORS.onPrimary, fontSize: 15, fontWeight: "600" },
});
