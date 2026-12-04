// mobile/src/components/students/StudentHistoryPanel.js
//
// A pupil's correction history, newest first — the panel the web edit form
// opens with its "Correction history" button (web/src/pages/students/
// EditStudentPage.tsx:381-425). Same endpoint: GET /students/:id/history
// (backend/src/routes/students.routes.js:2440, students.viewFull), one row per
// field: what it was, what it became, when, by whom, and the reason given.
//
// Read from the server: the log is written there, by the save that the
// outbox sends. Offline, the panel says it needs a connection.

import { useCallback, useEffect, useState } from "react";
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from "react-native";

import StudentService from "../../services/student.service";
import { useTranslation } from "../../i18n/useTranslation";
import { formatDateTime } from "../../i18n/format";
import { isOfflineError } from "../../hooks/useNeedsInternet";
import { errorText } from "../../utils/appError";
import { COLORS, ACCENT } from "../../theme/colors";
import { IconSquare } from "../Tinted";

const GENDER_KEYS = { male: "common.male", female: "common.female", other: "common.unknown" };

/**
 * @param {{ studentId: string, labelFor: (field: string) => string }} props
 *   labelFor: the form's own label for a field, so the history names a field
 *   the way the form above it does.
 */
export default function StudentHistoryPanel({ studentId, labelFor }) {
  const { t } = useTranslation();
  const [rows, setRows]       = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);

  const load = useCallback(async () => {
    if (!studentId) return;
    setLoading(true);
    setError(null);
    try {
      setRows(await StudentService.getStudentHistory(studentId));
    } catch (err) {
      setError(isOfflineError(err) ? t("common.needsInternet") : errorText(t, err, "studentMore.tryAgain"));
    } finally {
      setLoading(false);
    }
  }, [studentId, t]);

  useEffect(() => { load(); }, [load]);

  // As the web: gender in words, an empty value as "(empty)".
  const show = (field, value) => {
    if (field === "gender" && value) return GENDER_KEYS[value] ? t(GENDER_KEYS[value]) : String(value);
    return value == null || value === "" ? t("studentMore.historyEmptyValue") : String(value);
  };

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <IconSquare icon="time" accent="blue" size={28} />
        <Text style={styles.title}>{t("studentMore.history")}</Text>
      </View>

      {loading ? (
        <ActivityIndicator style={styles.spinner} color={COLORS.primary} />
      ) : error ? (
        <View style={styles.errRow}>
          <Text style={styles.muted}>{error}</Text>
          <TouchableOpacity onPress={load} accessibilityRole="button">
            <Text style={styles.link}>{t("common.retry")}</Text>
          </TouchableOpacity>
        </View>
      ) : rows.length === 0 ? (
        <Text style={styles.muted}>{t("studentMore.historyEmpty")}</Text>
      ) : rows.map((h, i) => (
        <View key={h._id ?? i} style={[styles.row, i > 0 && styles.divider]}>
          <Text style={styles.line}>
            <Text style={styles.field}>{labelFor(h.field)}</Text>
            <Text style={styles.faint}>{` ${t("studentMore.historyWas")} `}</Text>
            {show(h.field, h.previousValue)}
            <Text style={styles.faint}>{"  →  "}</Text>
            {show(h.field, h.newValue)}
          </Text>
          <Text style={styles.meta}>
            {formatDateTime(h.changedAt)}
            {h.changedByName ? ` · ${t("studentMore.historyBy", { name: h.changedByName })}` : ""}
            {h.reason ? ` · ${h.reason}` : ""}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface, borderRadius: 14, padding: 14,
    borderWidth: 1, borderColor: COLORS.border, borderTopWidth: 3, borderTopColor: ACCENT.blue.base, gap: 8,
  },
  head:    { flexDirection: "row", alignItems: "center", gap: 8 },
  title:   { flex: 1, fontSize: 13, fontWeight: "700", color: COLORS.text },
  spinner: { marginVertical: 12 },
  errRow:  { flexDirection: "row", alignItems: "center", gap: 8 },
  muted:   { flex: 1, fontSize: 13, color: COLORS.textSecondary },
  link:    { fontSize: 13, fontWeight: "700", color: COLORS.primary },
  row:     { paddingVertical: 8 },
  divider: { borderTopWidth: 1, borderTopColor: COLORS.border },
  line:    { fontSize: 13, color: COLORS.text, lineHeight: 19 },
  field:   { fontWeight: "700" },
  faint:   { color: COLORS.textMuted },
  meta:    { fontSize: 11, color: COLORS.textMuted, marginTop: 2 },
});
