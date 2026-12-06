// mobile/src/components/students/StudentVerificationsCard.js
//
// The verification codes on this pupil's printed documents — the office side
// of the public /verify page, and the revoke switch. The phone's counterpart
// of VerificationsCard in web/src/pages/students/StudentDetailPage.tsx
// (646-810): same list, same row text, same revoke-with-optional-reason and
// restore, against the same endpoints (backend/src/routes/documents.routes.js
// 580 / 622 / 639, documents.manage).
//
// Online only: revoking changes what the public page answers, which is not a
// change to queue for later.

import { useCallback, useEffect, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, ActivityIndicator, Alert, StyleSheet, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../../i18n/useTranslation";
import { formatDate } from "../../i18n/format";
import { requireOnline, needsInternetFailureText, isOfflineError } from "../../hooks/useNeedsInternet";
import {
  fetchVerifications, revokeVerification, restoreVerification,
} from "../../services/studentDocuments.service";
import { COLORS, ACCENT, SEMANTIC, statusBadge } from "../../theme/colors";
import { IconSquare } from "../Tinted";

export default function StudentVerificationsCard({ studentId, schoolId }) {
  const { t } = useTranslation();
  const [rows, setRows]       = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState(null);
  // Which row has its reason box open, the reason typed, and the row at work.
  const [revoking, setRevoking] = useState(null);
  const [reason, setReason]     = useState("");
  const [busy, setBusy]         = useState(null);

  const load = useCallback(async () => {
    if (!studentId) return;
    setLoading(true);
    setLoadErr(null);
    try {
      setRows(await fetchVerifications(studentId, schoolId));
    } catch (err) {
      setLoadErr(isOfflineError(err) ? t("common.needsInternet") : needsInternetFailureText(t, err, "studentMore.tryAgain"));
    } finally {
      setLoading(false);
    }
  }, [studentId, schoolId, t]);

  useEffect(() => { load(); }, [load]);

  const doRevoke = async (id) => {
    if (!(await requireOnline(t))) return;
    setBusy(id);
    try {
      await revokeVerification(id, schoolId, reason);
      Alert.alert(t("studentMore.verifRevokedOk"));
      setRevoking(null);
      setReason("");
      await load();
    } catch (err) {
      Alert.alert(t("studentMore.verifFailed"), needsInternetFailureText(t, err, "studentMore.tryAgain"));
    } finally {
      setBusy(null);
    }
  };

  const doRestore = async (id) => {
    if (!(await requireOnline(t))) return;
    setBusy(id);
    try {
      await restoreVerification(id, schoolId);
      Alert.alert(t("studentMore.verifRestoredOk"));
      await load();
    } catch (err) {
      Alert.alert(t("studentMore.verifFailed"), needsInternetFailureText(t, err, "studentMore.tryAgain"));
    } finally {
      setBusy(null);
    }
  };

  // As the web (StudentDetailPage.tsx:696-699).
  const kindLabel = (r) => (r.kind === "transcript"
    ? t("studentMore.verifTranscript")
    : [t("studentMore.verifReportCard"), r.examName].filter(Boolean).join(" · "));

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <IconSquare icon="shield-checkmark" accent="slate" size={28} />
        <Text style={styles.title}>{t("studentMore.verifTitle")}</Text>
      </View>
      <Text style={styles.hint}>{t("studentMore.verifHint")}</Text>

      {loading ? (
        <ActivityIndicator style={styles.spinner} color={COLORS.primary} />
      ) : loadErr ? (
        <View style={styles.errRow}>
          <Text style={styles.muted}>{loadErr}</Text>
          <TouchableOpacity onPress={load} accessibilityRole="button">
            <Text style={styles.link}>{t("common.retry")}</Text>
          </TouchableOpacity>
        </View>
      ) : rows.length === 0 ? (
        <Text style={[styles.muted, styles.none]}>{t("studentMore.verifNone")}</Text>
      ) : rows.map((r, i) => {
        const revoked = Boolean(r.revokedAt);
        const badge = statusBadge(revoked ? "warning" : "success");
        const when = [r.term, r.academicYear].filter(Boolean).join(" ");
        return (
          <View key={r._id} style={[styles.row, i > 0 && styles.divider]}>
            <View style={styles.rowTop}>
              <View style={styles.rowText}>
                <Text style={styles.kind}>
                  {kindLabel(r)}
                  {when ? <Text style={styles.when}>{` · ${when}`}</Text> : null}
                </Text>
                <Text style={styles.meta}>
                  <Text style={styles.code}>{r.code}</Text>
                  {" · "}
                  {t("studentMore.verifLastPrinted", { date: r.refreshedAt ? formatDate(r.refreshedAt) : "—" })}
                  {" · "}
                  {t("studentMore.verifPrints", { count: Number(r.printCount ?? 1) })}
                </Text>
                {revoked && r.revokeReason ? <Text style={styles.reason}>{r.revokeReason}</Text> : null}
              </View>
              <View style={[styles.badge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                <Ionicons name={revoked ? "alert-circle-outline" : "checkmark-circle-outline"} size={12} color={badge.text} />
                <Text style={[styles.badgeText, { color: badge.text }]}>
                  {revoked ? t("studentMore.verifRevoked") : t("studentMore.verifActive")}
                </Text>
              </View>
            </View>

            {revoked ? (
              <TouchableOpacity
                onPress={() => doRestore(r._id)}
                disabled={busy === r._id}
                style={[styles.btn, busy === r._id && styles.off]}
                accessibilityRole="button"
              >
                {busy === r._id
                  ? <ActivityIndicator size="small" color={COLORS.text} />
                  : <Text style={styles.btnText}>{t("studentMore.verifRestore")}</Text>}
              </TouchableOpacity>
            ) : revoking === r._id ? (
              <View style={styles.revokeBox}>
                <TextInput
                  value={reason}
                  onChangeText={setReason}
                  placeholder={t("studentMore.verifReasonPh")}
                  placeholderTextColor={COLORS.textMuted}
                  maxLength={200}
                  autoFocus
                  style={styles.input}
                />
                <View style={styles.btnRow}>
                  <TouchableOpacity
                    onPress={() => doRevoke(r._id)}
                    disabled={busy === r._id}
                    style={[styles.btnPrimary, busy === r._id && styles.off]}
                    accessibilityRole="button"
                  >
                    {busy === r._id
                      ? <ActivityIndicator size="small" color={COLORS.onPrimary} />
                      : <Text style={styles.btnPrimaryText}>{t("studentMore.verifConfirm")}</Text>}
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => { setRevoking(null); setReason(""); }}
                    style={styles.btn}
                    accessibilityRole="button"
                  >
                    <Text style={styles.btnText}>{t("common.cancel")}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <TouchableOpacity
                onPress={() => { setRevoking(r._id); setReason(""); }}
                style={styles.btn}
                accessibilityRole="button"
              >
                <Text style={styles.btnText}>{t("studentMore.verifRevoke")}</Text>
              </TouchableOpacity>
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface, borderRadius: 16, borderWidth: 1, borderColor: COLORS.border,
    borderTopWidth: 3, borderTopColor: ACCENT.slate.base, padding: 16,
  },
  head:    { flexDirection: "row", alignItems: "center", gap: 8 },
  title:   { flex: 1, fontSize: 14, fontWeight: "800", color: COLORS.text },
  hint:    { fontSize: 12, color: COLORS.textSecondary, lineHeight: 17, marginTop: 6 },
  spinner: { marginTop: 12 },
  errRow:  { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  muted:   { flex: 1, fontSize: 12, color: COLORS.textSecondary },
  none:    { marginTop: 10 },
  link:    { fontSize: 13, fontWeight: "700", color: COLORS.primary },
  row:     { paddingVertical: 10, gap: 8 },
  divider: { borderTopWidth: 1, borderTopColor: COLORS.border },
  rowTop:  { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  rowText: { flex: 1, minWidth: 0 },
  kind:    { fontSize: 13, fontWeight: "700", color: COLORS.text },
  when:    { fontWeight: "400", color: COLORS.textSecondary },
  meta:    { fontSize: 11, color: COLORS.textSecondary, marginTop: 2 },
  code:    {
    fontFamily: Platform.OS === "ios" ? "Courier" : "monospace",
    fontWeight: "700", color: COLORS.text,
  },
  reason:    { fontSize: 11, color: SEMANTIC.warning.text, marginTop: 2 },
  badge:     {
    flexDirection: "row", alignItems: "center", gap: 4,
    borderRadius: 999, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 3,
  },
  badgeText: { fontSize: 11, fontWeight: "700" },
  revokeBox: { gap: 8 },
  input: {
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 8, fontSize: 13, color: COLORS.text,
  },
  btnRow: { flexDirection: "row", gap: 8 },
  btn: {
    alignSelf: "flex-start", borderRadius: 10, borderWidth: 1, borderColor: COLORS.border,
    backgroundColor: COLORS.surface, paddingHorizontal: 14, paddingVertical: 8, minWidth: 90, alignItems: "center",
  },
  btnText:        { fontSize: 12, fontWeight: "700", color: COLORS.text },
  btnPrimary:     {
    borderRadius: 10, backgroundColor: COLORS.primary,
    paddingHorizontal: 14, paddingVertical: 8, minWidth: 120, alignItems: "center",
  },
  btnPrimaryText: { fontSize: 12, fontWeight: "700", color: COLORS.onPrimary },
  off:            { opacity: 0.6 },
});
