// app/admin/fees/index.js
//
// Pick a student to take fees from.
//
// Reads the local roster, so it opens with no signal. Balances come from the
// local ledger tables and already include payments this device has taken but
// not yet synced — a bursar must never be shown a pre-payment figure, because
// that is how the same fee gets collected twice.

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity,
  TextInput, ActivityIndicator, RefreshControl, StatusBar,
} from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { StudentService }   from "../../../src/services/student.service";
import FeeService           from "../../../src/services/fee.service";
import { useTranslation }   from "../../../src/i18n/useTranslation";
import { formatMoney }      from "../../../src/i18n/format";
import { useAuthStore }     from "../../../src/store/auth.store";
import { hasPermission }    from "../../../src/utils/authHelpers";
import { COLORS, ACCENT, SEMANTIC, accentBadge } from "../../../src/theme/colors";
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
const STRUCT_BADGE = accentBadge("indigo");
const REMIND_BADGE = accentBadge("amber");

/** Who held fees.remind before the permission list existed (FINANCE_ROLES). */
const FINANCE_ROLES = ["super_admin", "school_admin", "bursar"];

/** Cameroonian school years run September–July. */
const currentAcademicYear = () => {
  const now = new Date();
  const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}/${start + 1}`;
};

export default function FeesIndexScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");

  const [students, setStudents]   = useState([]);
  const [balances, setBalances]   = useState({});
  const [loading,  setLoading]    = useState(true);
  const [refreshing, setRefresh]  = useState(false);
  const [query, setQuery]         = useState("");
  const [pendingCount, setPending] = useState(0);

  const year = useMemo(currentAcademicYear, []);
  // Chasing arrears is its own delegable right; a school may take it away.
  const canRemind = hasPermission("fees.remind", FINANCE_ROLES);
  // Late fees are a separate delegable right (fees.penalize,
  // backend/src/routes/fees.routes.js:94), as on web's ChaseArrears.tsx:60.
  const canPenalize = hasPermission("fees.penalize", FINANCE_ROLES);

  const load = useCallback(async () => {
    try {
      const list = await StudentService.getApprovedStudentsLocal();
      const rows = Array.isArray(list) ? list : (list?.students ?? []);
      setStudents(rows);

      /*
       * The school's own balances, in one request, falling back to the mirror.
       *
       * This read the local SQLite mirror and nothing else, and nothing was
       * filling it — FeeService.pullStudentAccount existed and had no call
       * site anywhere — so every row on this screen showed a balance of zero
       * whatever the pupil actually owed.
       *
       * One request rather than one per pupil: /fees/outstanding answers for
       * the whole school, and a pupil missing from the reply owes nothing,
       * which is what this list should show for them. See pullOutstanding for
       * why it is not written into the mirror.
       *
       * Offline the mirror is all there is, so the per-student read stays as
       * the fallback. It will under-report a pupil whose charges have never
       * reached this device, and saying zero is then the honest answer: this
       * phone has never been told.
       */
      let next = null;
      if (schoolId) {
        next = await FeeService
          .pullOutstanding({ schoolId, academicYear: year })
          .catch((err) => {
            console.warn("[fees] balances not refreshed:", err.message);
            return null;
          });
      }

      if (!next) {
        next = {};
        for (const s of rows) {
          const id = s._id || s.id;
          if (!id) continue;
          const acct = await FeeService.getStudentAccount(id, year);
          next[id] = acct.totals;
        }
      }
      setBalances(next);

      const pending = await FeeService.listPendingPayments();
      setPending(pending.length);
    } catch (err) {
      console.warn("[fees] load failed:", err.message);
    } finally {
      setLoading(false);
      setRefresh(false);
    }
  }, [year, schoolId]);

  useEffect(() => { load(); }, [load]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return students;
    return students.filter((s) =>
      (s.name || "").toLowerCase().includes(q) ||
      (s.admissionNo || s.enrollmentNo || "").toLowerCase().includes(q)
    );
  }, [students, query]);

  if (loading) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={C.primary} />
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <HeaderIcon style={styles.headerIcon} />
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{t("fees.title")}</Text>
          <Text style={styles.subtitle}>{year}</Text>
        </View>

        {/* The fee schedule itself. There was no way to it from the phone —
            structures were only ever visible on the desktop. */}
        <TouchableOpacity
          style={styles.structuresBtn}
          onPress={() => router.push("/admin/fees/structures")}
          activeOpacity={0.8}
        >
          <Ionicons name="document-text-outline" size={16} color={ACCENT.indigo.solid} />
          <Text style={styles.structuresText}>{t("feeStructures.short")}</Text>
        </TouchableOpacity>
      </View>

      {/* Remind families what is outstanding — preview first, online only. */}
      {canRemind && (
        <TouchableOpacity
          style={styles.remindBtn}
          onPress={() => router.push(`/admin/fees/reminders?year=${encodeURIComponent(year)}`)}
          activeOpacity={0.8}
          accessibilityRole="button"
        >
          <Ionicons name="notifications-outline" size={16} color={REMIND_BADGE.text} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.remindTitle}>{t("feeChase.entry")}</Text>
            <Text style={styles.remindSub} numberOfLines={1}>{t("feeChase.entryHint")}</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={REMIND_BADGE.text} />
        </TouchableOpacity>
      )}

      {/* Add late fees — preview first, online only. */}
      {canPenalize && (
        <TouchableOpacity
          style={styles.remindBtn}
          onPress={() => router.push(`/admin/fees/penalties?year=${encodeURIComponent(year)}`)}
          activeOpacity={0.8}
          accessibilityRole="button"
        >
          <Ionicons name="alarm-outline" size={16} color={REMIND_BADGE.text} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.remindTitle}>{t("feeMore.penEntry")}</Text>
            <Text style={styles.remindSub} numberOfLines={1}>{t("feeMore.penEntryHint")}</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={REMIND_BADGE.text} />
        </TouchableOpacity>
      )}

      {/* Anything this device is still holding. Shown before the list so a
          bursar closing up for the day can see it without scrolling. */}
      {pendingCount > 0 && (
        <View style={styles.pendingBanner}>
          <Ionicons name="cloud-upload-outline" size={16} color={C.warning} />
          <Text style={styles.pendingText}>
            {t("fees.pendingSync", { count: pendingCount })}
          </Text>
        </View>
      )}

      <View style={styles.searchWrap}>
        <Ionicons name="search" size={16} color={C.inkFaint} />
        <TextInput
          style={styles.search}
          value={query}
          onChangeText={setQuery}
          placeholder={t("students.searchPh")}
          placeholderTextColor={C.inkFaint}
          autoCorrect={false}
        />
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => String(item._id || item.id)}
        contentContainerStyle={filtered.length ? styles.list : styles.listEmpty}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefresh(true); load(); }}
            tintColor={C.primary}
          />
        }
        ListEmptyComponent={
          <View style={styles.centre}>
            <EmptyState icon="people-outline" accent="teal" message={t("students.none")} />
          </View>
        }
        renderItem={({ item }) => {
          const id      = String(item._id || item.id);
          const totals  = balances[id];
          const balance = totals?.balance ?? 0;
          const owes    = balance > 0;

          return (
            <TouchableOpacity
              style={styles.row}
              activeOpacity={0.7}
              onPress={() => router.push(`/admin/fees/${id}?year=${encodeURIComponent(year)}`)}
            >
              <View style={styles.rowMain}>
                <Text style={styles.rowName} numberOfLines={1}>
                  {item.name || t("academic.student")}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {item.admissionNo || item.enrollmentNo || "—"}
                </Text>
              </View>

              <View style={styles.rowRight}>
                <Text
                  style={[
                    styles.rowAmount,
                    { color: owes ? C.danger : C.success },
                  ]}
                >
                  {formatMoney(balance)}
                </Text>
                <Text style={styles.rowLabel}>
                  {owes ? t("fees.owes") : t("fees.settled")}
                </Text>
              </View>

              <Ionicons name="chevron-forward" size={16} color={COLORS.textSecondary} />
            </TouchableOpacity>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen:   { flex: 1, backgroundColor: C.canvas },
  centre:   { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },

  header: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8,
    backgroundColor: COLORS.surface,
  },
  headerIcon: { marginRight: 0 },
  structuresBtn: {
    flexDirection: "row", alignItems: "center", gap: 6,
    borderWidth: 1, borderColor: STRUCT_BADGE.border, borderRadius: 999,
    paddingHorizontal: 12, paddingVertical: 7, backgroundColor: STRUCT_BADGE.bg,
  },
  structuresText: { color: STRUCT_BADGE.text, fontWeight: "700", fontSize: 12.5 },
  remindBtn: {
    flexDirection: "row", alignItems: "center", gap: 10,
    marginHorizontal: 16, marginTop: 4, marginBottom: 8,
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10,
    borderWidth: 1, borderColor: REMIND_BADGE.border, backgroundColor: REMIND_BADGE.bg,
  },
  remindTitle: { fontSize: 13, fontWeight: "700", color: REMIND_BADGE.text },
  remindSub:   { marginTop: 1, fontSize: 11, color: COLORS.textSecondary },
  title:    { fontSize: 22, fontWeight: "700", color: C.ink },
  subtitle: { marginTop: 2, fontSize: 12, color: C.inkMuted },

  pendingBanner: {
    flexDirection: "row", alignItems: "center", gap: 8,
    marginHorizontal: 16, marginBottom: 8,
    paddingHorizontal: 12, paddingVertical: 10,
    borderRadius: 10, backgroundColor: C.warningBg,
    borderWidth: 1, borderColor: SEMANTIC.warning.box,
  },
  pendingText: { flex: 1, fontSize: 12, color: C.warning, fontWeight: "500" },

  searchWrap: {
    flexDirection: "row", alignItems: "center", gap: 8,
    marginHorizontal: 16, marginBottom: 8,
    paddingHorizontal: 12, height: 40,
    borderRadius: 10, backgroundColor: C.surface,
    borderWidth: 1, borderColor: C.line,
  },
  search: { flex: 1, fontSize: 14, color: C.inkBody, padding: 0 },

  list:      { paddingHorizontal: 16, paddingBottom: 24 },
  listEmpty: { flexGrow: 1 },

  row: {
    flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: ACCENT.teal.wash, borderRadius: 10,
    borderWidth: 1, borderColor: COLORS.border,
    borderLeftWidth: 3, borderLeftColor: ACCENT.teal.base,
    paddingHorizontal: 12, paddingVertical: 12, marginBottom: 8,
  },
  rowMain:  { flex: 1, minWidth: 0 },
  rowName:  { fontSize: 14, fontWeight: "600", color: C.ink },
  rowMeta:  { marginTop: 2, fontSize: 11, color: COLORS.textSecondary },
  rowRight: { alignItems: "flex-end" },
  rowAmount:{ fontSize: 14, fontWeight: "700", fontVariant: ["tabular-nums"] },
  rowLabel: { marginTop: 1, fontSize: 10, color: COLORS.textSecondary, textTransform: "uppercase" },
});
