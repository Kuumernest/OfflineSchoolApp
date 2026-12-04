// app/admin/fees/penalties.js
//
// Late fees: preview, then add. The phone's copy of the penalties half of
// web's ChaseArrears (web/src/pages/fees/ChaseArrears.tsx:308-381).
//
// A late fee is money added to a family's bill, so nothing is raised on the
// first tap: the list comes first, with each child's rule and amount, then a
// confirmation. The list is per CHILD — siblings sharing a guardian each have
// their own line, because what is owed and how late it is belong to the pupil.
//
// Every figure is the server's (GET /fees/penalties, fees.routes.js:818):
// the rule lives on the fee structure, and a percentage is taken of what the
// child owes right now. Applying (POST /fees/penalties, fees.routes.js:837)
// recomputes the list on the server, so what is written is never a figure the
// phone worked out. Gated by fees.penalize, like both routes.
//
// Online only: nothing is cached or queued.

import React, { useState, useEffect, useCallback } from "react";
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity,
  ActivityIndicator, Alert, StatusBar, RefreshControl,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import FeeService           from "../../../src/services/fee.service";
import { useTranslation }   from "../../../src/i18n/useTranslation";
import { formatMoney }      from "../../../src/i18n/format";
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
  danger:    SEMANTIC.error.text,
  success:   SEMANTIC.success.text,
  successBg: SEMANTIC.success.bg,
  warning:   SEMANTIC.warning.text,
  warningBg: SEMANTIC.warning.bg,
  ink:       COLORS.text,
  inkMuted:  COLORS.textSecondary,
  inkFaint:  COLORS.textSubtle,
  line:      COLORS.border,
  surface:   COLORS.surface,
  canvas:    COLORS.page,
};

/** Who held fees.penalize before the permission list existed (FINANCE_ROLES,
 *  backend/src/config/permissions.js:146, config/roles.js:127). */
const FINANCE_ROLES = ["super_admin", "school_admin", "bursar"];

/** Cameroonian school years run September–July. Same rule as the fees list. */
const currentAcademicYear = () => {
  const now = new Date();
  const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}/${start + 1}`;
};

export default function FeePenaltiesScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const { year } = useLocalSearchParams();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");
  const isOnline = useIsOnline();
  const allowed  = hasPermission("fees.penalize", FINANCE_ROLES);

  const academicYear = String(year || "") || currentAcademicYear();

  const [rows,       setRows]       = useState([]);
  const [total,      setTotal]      = useState(0);
  const [loading,    setLoading]    = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError,  setLoadError]  = useState(null);
  const [applying,   setApplying]   = useState(false);
  const [result,     setResult]     = useState(null);

  const load = useCallback(async () => {
    if (!schoolId || !allowed) { setLoading(false); return; }
    setLoadError(null);
    try {
      const data = await FeeService.fetchPenaltyCandidates({ schoolId, academicYear });
      setRows(data.rows);
      setTotal(data.total);
    } catch (err) {
      setRows([]);
      setTotal(0);
      setLoadError(
        isOfflineError(err) ? t(NEEDS_INTERNET_KEY) : needsInternetFailureText(t, err, "feeMore.penLoadFailed")
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [schoolId, academicYear, allowed, t]);

  useEffect(() => { setLoading(true); load(); }, [load]);

  const doApply = async () => {
    if (!(await requireOnline(t, { title: t("feeMore.penTitle") }))) return;
    setApplying(true);
    try {
      const r = await FeeService.applyPenalties({ schoolId, academicYear });
      setResult(r);
      await load();
    } catch (err) {
      Alert.alert(t("feeMore.penFailed"), needsInternetFailureText(t, err, "feeMore.penFailed"));
    } finally {
      setApplying(false);
    }
  };

  const confirmApply = async () => {
    if (rows.length === 0 || applying) return;
    if (!(await requireOnline(t, { title: t("feeMore.penTitle") }))) return;
    Alert.alert(
      t("feeMore.penConfirmTitle"),
      t("feeMore.penConfirmBody", { count: rows.length, amount: formatMoney(total) }),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("feeMore.penConfirm"), style: "destructive", onPress: doApply },
      ],
    );
  };

  const renderRow = ({ item: r }) => (
    <View style={styles.row}>
      <View style={styles.rowMain}>
        <Text style={styles.rowName} numberOfLines={1}>{r.name || t("academic.student")}</Text>
        {r.enrollmentNo ? <Text style={styles.rowMeta} numberOfLines={1}>{r.enrollmentNo}</Text> : null}
        <Text style={styles.rowMeta}>
          {t("feeMore.penOwesSince", { amount: formatMoney(r.outstanding), count: r.daysOverdue })}
        </Text>
        <Text style={styles.rowFaintMeta}>
          {r.mode === "percent"
            ? t("feeMore.penRulePercent", { rate: r.rate })
            : t("feeMore.penRuleFixed", { amount: formatMoney(r.rate) })}
        </Text>
      </View>
      <Text style={styles.rowAmount}>{formatMoney(r.amount)}</Text>
    </View>
  );

  const header = (
    <View style={styles.headerBlock}>
      {/* The warning web shows above the list (ChaseArrears.tsx:314-317). */}
      <View style={styles.warn}>
        <Ionicons name="warning-outline" size={16} color={C.warning} />
        <Text style={styles.warnText}>{t("feeMore.penWarning")}</Text>
      </View>

      <NeedsInternetNote online={isOnline} />

      {result && (
        <View style={[styles.result, result.raised > 0 ? styles.resultOk : styles.resultInfo]}>
          <Text style={[styles.resultTitle, { color: result.raised > 0 ? C.success : C.ink }]}>
            {t("feeMore.penRaised", { count: result.raised })}
          </Text>
          {result.raised > 0 && (
            <Text style={styles.resultLine}>{formatMoney(result.total)}</Text>
          )}
          <TouchableOpacity onPress={() => setResult(null)} hitSlop={8} style={styles.resultClose}>
            <Text style={styles.resultCloseText}>{t("feeChase.dismiss")}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  if (!allowed) {
    return (
      <View style={styles.centre}>
        <EmptyState icon="lock-closed-outline" accent="teal" message={t("feeMore.penNotAllowed")} />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="chevron-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <HeaderIcon style={styles.headerIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("feeMore.penTitle")}</Text>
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
          keyExtractor={(r) => `${r.studentId}-${r.structureId}`}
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
                <EmptyState
                  icon="checkmark-done-outline"
                  accent="teal"
                  title={t("feeMore.penNobody")}
                  message={t("feeMore.penNobodyHint")}
                />
              </View>
            )
          }
        />
      )}

      {!loading && rows.length > 0 && (
        <View style={styles.footer}>
          <Text style={styles.totalText}>
            {t("feeMore.penTotal", { amount: formatMoney(total) })}
          </Text>
          <TouchableOpacity
            style={[styles.submit, (applying || !isOnline) && styles.submitOff]}
            onPress={confirmApply}
            disabled={applying || !isOnline}
            activeOpacity={0.85}
          >
            {applying
              ? <ActivityIndicator color={COLORS.onPrimary} />
              : (
                <View style={styles.submitInner}>
                  <Ionicons name="alarm-outline" size={16} color={COLORS.onPrimary} />
                  <Text style={styles.submitText}>{t("feeMore.penRaiseN", { count: rows.length })}</Text>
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
  headerBlock: { marginBottom: 8, gap: 10 },

  warn: {
    flexDirection: "row", alignItems: "flex-start", gap: 8,
    padding: 12, borderRadius: 10, borderWidth: 1,
    backgroundColor: C.warningBg, borderColor: SEMANTIC.warning.box,
  },
  warnText: { flex: 1, fontSize: 12, lineHeight: 17, color: C.warning },

  result: { borderRadius: 10, borderWidth: 1, padding: 12 },
  resultOk:   { backgroundColor: C.successBg, borderColor: SEMANTIC.success.box },
  resultInfo: { backgroundColor: C.surface, borderColor: C.line },
  resultTitle: { fontSize: 14, fontWeight: "700" },
  resultLine:  { marginTop: 4, fontSize: 12, color: C.ink, fontVariant: ["tabular-nums"] },
  resultClose: { alignSelf: "flex-end", marginTop: 6 },
  resultCloseText: { fontSize: 12, fontWeight: "600", color: C.primary },

  row: {
    flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: ACCENT.amber.wash, borderRadius: 10,
    borderWidth: 1, borderColor: COLORS.border,
    borderLeftWidth: 3, borderLeftColor: ACCENT.amber.base,
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8,
  },
  rowMain:  { flex: 1, minWidth: 0 },
  rowName:  { fontSize: 14, fontWeight: "600", color: C.ink },
  rowMeta:  { marginTop: 2, fontSize: 11, color: COLORS.textSecondary },
  rowFaintMeta: { marginTop: 2, fontSize: 11, color: C.inkFaint },
  rowAmount: { fontSize: 14, fontWeight: "700", color: C.warning, fontVariant: ["tabular-nums"] },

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
  totalText: { fontSize: 13, color: C.inkMuted, fontVariant: ["tabular-nums"] },

  submit: {
    height: 46, borderRadius: 10, backgroundColor: C.primary,
    alignItems: "center", justifyContent: "center",
  },
  submitOff:   { opacity: 0.45 },
  submitInner: { flexDirection: "row", alignItems: "center", gap: 8 },
  submitText:  { color: COLORS.onPrimary, fontSize: 15, fontWeight: "600" },
});
