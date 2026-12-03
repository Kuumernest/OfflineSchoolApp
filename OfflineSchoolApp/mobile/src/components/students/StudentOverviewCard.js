// mobile/src/components/students/StudentOverviewCard.js
//
// The student profile's summary (C10): latest published results, the last
// month's attendance, this year's fee balance and the guardian's contact.
// The phone's counterpart of web/src/components/students/StudentOverviewCard.tsx,
// from the same endpoint — GET /admin/students/:id/overview
// (backend/src/routes/admin.routes.js:2973, students.viewFull). Every figure is
// computed by the server (services/studentOverview.service.js); the fee panel
// is absent for a reader without fees.view, as on the web.
//
// Read from the server each time and not stored: offline, the card says it
// needs a connection.

import { useCallback, useEffect, useState } from "react";
import { View, Text, TouchableOpacity, ActivityIndicator, Linking, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../../i18n/useTranslation";
import { formatDecimal, formatMoney } from "../../i18n/format";
import { isOfflineError } from "../../hooks/useNeedsInternet";
import { fetchStudentOverview } from "../../services/studentDocuments.service";
import { COLORS, ACCENT, SEMANTIC } from "../../theme/colors";
import { IconSquare } from "../Tinted";

function Panel({ icon, accent, title, action, tinted, children }) {
  return (
    <View style={[
      styles.panel,
      tinted && { backgroundColor: ACCENT[accent].wash, borderTopWidth: 3, borderTopColor: ACCENT[accent].base },
    ]}>
      <View style={styles.panelHead}>
        <IconSquare icon={icon} accent={accent} size={28} />
        <Text style={styles.panelTitle}>{title}</Text>
        {action ?? null}
      </View>
      {children}
    </View>
  );
}

export default function StudentOverviewCard({ studentId }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [state, setState] = useState({ loading: true, data: null, error: null });

  const load = useCallback(async () => {
    if (!studentId) return;
    setState({ loading: true, data: null, error: null });
    try {
      const data = await fetchStudentOverview(studentId);
      setState({ loading: false, data, error: data ? null : "unavailable" });
    } catch (err) {
      setState({ loading: false, data: null, error: isOfflineError(err) ? "offline" : "unavailable" });
    }
  }, [studentId]);

  useEffect(() => { load(); }, [load]);

  if (state.loading) {
    return (
      <View style={[styles.panel, styles.center]}>
        <ActivityIndicator color={COLORS.primary} />
      </View>
    );
  }

  if (state.error || !state.data) {
    return (
      <View style={[styles.panel, styles.errorRow]}>
        <Ionicons name={state.error === "offline" ? "cloud-offline-outline" : "alert-circle-outline"} size={16} color={COLORS.textSecondary} />
        <Text style={styles.muted}>
          {state.error === "offline" ? t("common.needsInternet") : t("studentMore.overviewUnavailable")}
        </Text>
        <TouchableOpacity onPress={load} accessibilityRole="button">
          <Text style={styles.link}>{t("common.retry")}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const { results = [], attendance = {}, fees, guardian = {} } = state.data;

  return (
    <View style={styles.wrap}>
      {/* ── Results ── */}
      <Panel icon="bar-chart" accent="slate" title={t("studentMore.overviewResults")}>
        {results.length === 0 ? (
          <Text style={styles.muted}>{t("studentMore.overviewNoResults")}</Text>
        ) : results.map((r, i) => (
          <View key={r.examId ?? i} style={[styles.resultRow, i > 0 && styles.divider]}>
            <Text style={styles.resultName} numberOfLines={1}>{r.examName ?? "—"}</Text>
            {r.position != null && r.outOf != null ? (
              <Text style={styles.resultPos}>
                {t("studentMore.overviewPosition", { position: r.position, outOf: r.outOf })}
              </Text>
            ) : null}
            <Text style={[
              styles.resultAvg,
              r.passed === false ? styles.fail : r.passed ? styles.pass : styles.mutedAvg,
            ]}>
              {r.average != null ? `${formatDecimal(r.average, 2)}/20` : "—"}
            </Text>
          </View>
        ))}
      </Panel>

      {/* ── Attendance ── */}
      <Panel icon="calendar" accent="green" tinted title={t("studentMore.overviewAttendance", { days: attendance.days ?? 0 })}>
        <Text style={[styles.figure, { color: ACCENT.green.deep }]}>
          {attendance.rate != null ? `${formatDecimal(attendance.rate, 1)}%` : "–"}
        </Text>
        <Text style={styles.small}>
          {attendance.marked
            ? t("studentMore.overviewAttendanceBreakdown", {
                present: attendance.present ?? 0, late: attendance.late ?? 0,
                absent: attendance.absent ?? 0, excused: attendance.excused ?? 0,
              })
            : t("studentMore.overviewNotMarked")}
        </Text>
      </Panel>

      {/* ── Fees ── (absent for a reader without fees.view) */}
      {fees ? (
        <Panel
          icon="wallet"
          accent="teal"
          tinted
          title={t("studentMore.overviewFees", { year: fees.academicYear })}
          action={(
            <TouchableOpacity
              onPress={() => router.push(`/admin/fees/${studentId}?year=${encodeURIComponent(fees.academicYear)}`)}
              accessibilityRole="link"
            >
              <Text style={styles.link}>{t("studentMore.overviewOpenAccount")}</Text>
            </TouchableOpacity>
          )}
        >
          <Text style={[styles.figure, { color: fees.balance > 0 ? SEMANTIC.error.text : SEMANTIC.success.text }]}>
            {fees.balance > 0 ? formatMoney(fees.balance) : t("studentMore.overviewSettled")}
          </Text>
          <Text style={styles.small}>
            {t("studentMore.overviewFeesBreakdown", { charged: formatMoney(fees.charged), paid: formatMoney(fees.paid) })}
          </Text>
        </Panel>
      ) : null}

      {/* ── Guardian ── */}
      <Panel icon="people" accent="blue" title={t("studentMore.overviewGuardian")}>
        {!guardian.name && !guardian.phone && !guardian.email ? (
          <Text style={styles.muted}>{t("studentMore.overviewNoGuardian")}</Text>
        ) : (
          <View style={styles.guardian}>
            {guardian.name ? <Text style={styles.guardianName}>{guardian.name}</Text> : null}
            {guardian.phone ? (
              <TouchableOpacity onPress={() => Linking.openURL(`tel:${guardian.phone}`).catch(() => {})} style={styles.contact} accessibilityRole="link">
                <Ionicons name="call-outline" size={14} color={COLORS.primary} />
                <Text style={styles.link}>{guardian.phone}</Text>
              </TouchableOpacity>
            ) : null}
            {guardian.email ? (
              <TouchableOpacity onPress={() => Linking.openURL(`mailto:${guardian.email}`).catch(() => {})} style={styles.contact} accessibilityRole="link">
                <Ionicons name="mail-outline" size={14} color={COLORS.primary} />
                <Text style={styles.link}>{guardian.email}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        )}
      </Panel>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap:   { gap: 12 },
  panel:  {
    backgroundColor: COLORS.surface, borderRadius: 16, borderWidth: 1, borderColor: COLORS.border,
    padding: 16,
  },
  center:   { alignItems: "center", justifyContent: "center", minHeight: 80 },
  errorRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  panelHead:  { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
  panelTitle: { flex: 1, fontSize: 13, fontWeight: "800", color: COLORS.text },
  muted:      { flex: 1, fontSize: 13, color: COLORS.textSecondary },
  small:      { fontSize: 12, color: COLORS.textSecondary, marginTop: 4 },
  link:       { fontSize: 13, fontWeight: "700", color: COLORS.primary },
  figure:     { fontSize: 24, fontWeight: "800" },
  resultRow:  { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  divider:    { borderTopWidth: 1, borderTopColor: COLORS.border },
  resultName: { flex: 1, fontSize: 13, color: COLORS.text },
  resultPos:  { fontSize: 11, color: COLORS.textSecondary },
  resultAvg:  { fontSize: 13, fontWeight: "700" },
  pass:       { color: SEMANTIC.success.text },
  fail:       { color: SEMANTIC.error.text },
  mutedAvg:   { color: COLORS.textSecondary },
  guardian:     { gap: 6 },
  guardianName: { fontSize: 14, fontWeight: "600", color: COLORS.text },
  contact:      { flexDirection: "row", alignItems: "center", gap: 6 },
});
