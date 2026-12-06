// app/admin/fees/index.js
//
// The arrears list, and the way in to take fees from a pupil.
//
// Matches web's fees page (web/src/pages/fees/index.tsx): an academic year
// picker, a class filter, the total outstanding with the overdue part of it
// (pupils and families), each child's balance and overdue amount, grouped by
// class with the class that owes most first and, inside a class, the biggest
// balance first. Every figure is the server's (GET /fees/outstanding,
// backend/src/routes/fees.routes.js:1070) — the data stays per CHILD; families
// are only counted, so siblings sharing a guardian each keep their own line.
//
// One difference, on purpose: web lists only the pupils who owe; this list
// also keeps every other pupil of the roster below them (balance zero, marked
// settled), because on the phone this screen is also the only way in to take
// a payment from a pupil — a family paying ahead must still be findable.
//
// Reads the local roster, so it opens with no signal. Offline the balances
// come from the local ledger tables and already include payments this device
// has taken but not yet synced; the overdue figures need the server and say so.

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  View, Text, StyleSheet, SectionList, TouchableOpacity, ScrollView,
  TextInput, ActivityIndicator, RefreshControl, StatusBar,
} from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { StudentService }   from "../../../src/services/student.service";
import { ClassService }     from "../../../src/services/class.service";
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
const startYear = () => {
  const now = new Date();
  return now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
};
const currentAcademicYear = () => `${startYear()}/${startYear() + 1}`;

/** Pickable years: two back through one forward — web's academicYearOptions (index.tsx:42). */
const academicYearOptions = () =>
  [-2, -1, 0, 1].map((i) => `${startYear() + i}/${startYear() + i + 1}`);

const idOf = (x) => String(x?._id ?? x?.id ?? "");

export default function FeesIndexScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");

  const [year,     setYear]       = useState(currentAcademicYear);
  const [classId,  setClassId]    = useState("");
  const [students, setStudents]   = useState([]);
  const [classes,  setClasses]    = useState([]);
  // The server's report, or null when it could not be reached.
  const [report,   setReport]     = useState(null);
  // Offline fallback: per-pupil totals from the local mirror.
  const [localTotals, setLocal]   = useState({});
  const [loading,  setLoading]    = useState(true);
  const [refreshing, setRefresh]  = useState(false);
  const [query, setQuery]         = useState("");
  const [pendingCount, setPending] = useState(0);

  const years = useMemo(() => [...new Set([year, ...academicYearOptions()])], [year]);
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

      // getAll(includeInactive) takes no schoolId; it reads the local mirror
      // and refreshes it when it can.
      const cls = await ClassService.getAll().catch(() => []);
      setClasses(Array.isArray(cls) ? cls : []);

      /*
       * The school's own figures, in one request, falling back to the mirror.
       *
       * The mirror on its own showed zero for every pupil whose charges had
       * never reached this phone. /fees/outstanding answers for the whole
       * school (or one class) in one request; a pupil missing from the reply
       * owes nothing. See pullOutstanding for why it is not written into the
       * mirror.
       *
       * Offline the mirror is all there is, so the per-student read stays as
       * the fallback. It will under-report a pupil whose charges have never
       * reached this device, and saying zero is then the honest answer: this
       * phone has never been told.
       */
      let next = null;
      if (schoolId) {
        next = await FeeService
          .pullOutstandingReport({ schoolId, academicYear: year, classId: classId || undefined })
          .catch((err) => {
            console.warn("[fees] balances not refreshed:", err.message);
            return null;
          });
      }
      setReport(next);

      if (!next) {
        const totals = {};
        for (const s of rows) {
          const id = idOf(s);
          if (!id) continue;
          const acct = await FeeService.getStudentAccount(id, year);
          totals[id] = acct.totals;
        }
        setLocal(totals);
      } else {
        setLocal({});
      }

      const pending = await FeeService.listPendingPayments();
      setPending(pending.length);
    } catch (err) {
      console.warn("[fees] load failed:", err.message);
    } finally {
      setLoading(false);
      setRefresh(false);
    }
  }, [year, classId, schoolId]);

  useEffect(() => { load(); }, [load]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const classNames = useMemo(
    () => new Map(classes.map((c) => [idOf(c), c.name])),
    [classes]
  );

  /** One line per child: the roster, joined to the server's row when there is one. */
  const lines = useMemo(() => {
    const byId = new Map((report?.rows ?? []).map((r) => [String(r.studentId), r]));
    const out = [];
    const seen = new Set();

    for (const s of students) {
      const id = idOf(s);
      if (!id) continue;
      const sClass = s.classId ? String(s.classId) : "";
      if (classId && sClass !== classId) continue;
      seen.add(id);
      const r = byId.get(id);
      const local = localTotals[id];
      out.push({
        id,
        name:         s.name || r?.name || null,
        enrollmentNo: s.admissionNo || s.enrollmentNo || r?.enrollmentNo || null,
        classId:      sClass || (r?.classId ? String(r.classId) : ""),
        className:    s.className || null,
        balance:      report ? (r?.balance ?? 0) : (local?.balance ?? 0),
        overdue:      r?.overdue ?? 0,
        isOverdue:    Boolean(r?.isOverdue),
      });
    }
    // A pupil the server says owes but this phone's roster does not hold yet.
    for (const r of report?.rows ?? []) {
      const id = String(r.studentId);
      if (seen.has(id)) continue;
      out.push({
        id,
        name:         r.name || null,
        enrollmentNo: r.enrollmentNo || null,
        classId:      r.classId ? String(r.classId) : "",
        className:    null,
        balance:      r.balance ?? 0,
        overdue:      r.overdue ?? 0,
        isOverdue:    Boolean(r.isOverdue),
      });
    }
    return out;
  }, [students, report, localTotals, classId]);

  /** Searched, sorted by balance, grouped by class — web index.tsx:73-112. */
  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = lines
      .filter((l) => !q
        || (l.name || "").toLowerCase().includes(q)
        || (l.enrollmentNo || "").toLowerCase().includes(q))
      .sort((a, b) => b.balance - a.balance);

    const byClass = new Map();
    for (const l of shown) {
      const key = l.classId || "";
      if (!byClass.has(key)) {
        byClass.set(key, {
          key: key || "no-class",
          title: (key && classNames.get(key)) || l.className || t("feeMore.noClass"),
          owing: 0, overdue: 0, total: 0, data: [],
        });
      }
      const g = byClass.get(key);
      g.data.push(l);
      g.total += l.balance > 0 ? l.balance : 0;
      if (l.balance > 0) g.owing += 1;
      if (l.isOverdue) g.overdue += 1;
    }
    // The class that owes most first; inside it, the biggest balance first.
    return [...byClass.values()].sort((a, b) => b.total - a.total);
  }, [lines, query, classNames, t]);

  // One class means one heading, which is noise — same rule as web.
  const showClassHeads = sections.length > 1;

  // Offline, the headline is summed from the mirror and says so.
  const offlineTotal = useMemo(
    () => lines.reduce((s, l) => s + (l.balance > 0 ? l.balance : 0), 0),
    [lines]
  );
  const offlineOwing = useMemo(() => lines.filter((l) => l.balance > 0).length, [lines]);

  if (loading) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={C.primary} />
      </View>
    );
  }

  const header = (
    <View>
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

      {/* The headline figure, before the detail (web index.tsx:148-185). */}
      <View style={styles.summary}>
        <Text style={styles.summaryLabel}>{t("fees.totalOutstanding")}</Text>
        <Text style={styles.summaryValue}>
          {formatMoney(report ? report.totalOutstanding : offlineTotal)}
        </Text>
        <Text style={styles.summaryMeta}>
          {t("feeMore.studentsOwing", { count: report ? report.count : offlineOwing })}
        </Text>
        {report ? (
          report.overdueCount > 0 ? (
            <Text style={styles.summaryMeta}>
              <Text style={styles.overdueChip}>
                {t("feeMore.overdueOfIt", { amount: formatMoney(report.overdueTotal) })}
              </Text>
              {" · "}
              {t("feeMore.overduePupils", {
                count:    report.overdueCount,
                families: t("feeMore.families", { count: report.overdueFamilies }),
              })}
            </Text>
          ) : (
            <Text style={styles.summaryMeta}>{t("feeMore.noneOverdue")}</Text>
          )
        ) : (
          <Text style={styles.summaryMeta}>{t("feeMore.offlineFigures")}</Text>
        )}
      </View>

      {/* Anything this device is still holding. */}
      {pendingCount > 0 && (
        <View style={styles.pendingBanner}>
          <Ionicons name="cloud-upload-outline" size={16} color={C.warning} />
          <Text style={styles.pendingText}>
            {t("fees.pendingSync", { count: pendingCount })}
          </Text>
        </View>
      )}

      {/* Picked, not typed — web index.tsx:196. */}
      <Text style={styles.filterLabel}>{t("fees.academicYear")}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {years.map((y) => (
          <TouchableOpacity
            key={y}
            style={[styles.chip, year === y && styles.chipOn]}
            onPress={() => { if (y !== year) { setLoading(true); setYear(y); } }}
            accessibilityRole="button"
            accessibilityState={{ selected: year === y }}
          >
            <Text style={[styles.chipText, year === y && styles.chipTextOn]}>{y}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <Text style={styles.filterLabel}>{t("academic.class")}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {[{ id: "", name: t("fees.allClasses") }, ...classes.map((c) => ({ id: idOf(c), name: c.name }))].map((c) => (
          <TouchableOpacity
            key={c.id || "all"}
            style={[styles.chip, classId === c.id && styles.chipOn]}
            onPress={() => { if (c.id !== classId) { setLoading(true); setClassId(c.id); } }}
            accessibilityRole="button"
            accessibilityState={{ selected: classId === c.id }}
          >
            <Text style={[styles.chipText, classId === c.id && styles.chipTextOn]}>{c.name}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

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
    </View>
  );

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <HeaderIcon style={styles.headerIcon} />
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{t("fees.title")}</Text>
          <Text style={styles.subtitle}>{year}</Text>
        </View>

        {/* The fee schedule itself. */}
        <TouchableOpacity
          style={styles.structuresBtn}
          onPress={() => router.push("/admin/fees/structures")}
          activeOpacity={0.8}
        >
          <Ionicons name="document-text-outline" size={16} color={ACCENT.indigo.solid} />
          <Text style={styles.structuresText}>{t("feeStructures.short")}</Text>
        </TouchableOpacity>
      </View>

      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        contentContainerStyle={styles.list}
        stickySectionHeadersEnabled={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefresh(true); load(); }}
            tintColor={C.primary}
          />
        }
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <EmptyState icon="people-outline" accent="teal" message={t("students.none")} />
          </View>
        }
        renderSectionHeader={({ section }) => (showClassHeads ? (
          // "Form 5 – 5 owing · 2 overdue", then what the class owes (C7).
          <View style={styles.classHead}>
            <Text style={styles.classHeadName} numberOfLines={1}>
              {section.title}
              <Text style={styles.classHeadMeta}>
                {" – "}{t("feeMore.owingCount", { count: section.owing })}
                {section.overdue > 0 ? ` · ${t("feeMore.overdueCount", { count: section.overdue })}` : ""}
              </Text>
            </Text>
            <Text style={styles.classHeadTotal}>{formatMoney(section.total)}</Text>
          </View>
        ) : null)}
        renderItem={({ item }) => {
          const owes = item.balance > 0;
          return (
            <TouchableOpacity
              style={styles.row}
              activeOpacity={0.7}
              onPress={() => router.push(`/admin/fees/${item.id}?year=${encodeURIComponent(year)}`)}
            >
              <View style={styles.rowMain}>
                <Text style={styles.rowName} numberOfLines={1}>
                  {item.name || t("academic.student")}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {item.enrollmentNo || "—"}
                </Text>
              </View>

              <View style={styles.rowRight}>
                <Text style={[styles.rowAmount, { color: owes ? C.danger : C.success }]}>
                  {formatMoney(item.balance)}
                </Text>
                {/* Each child's own overdue figure (web index.tsx:307). */}
                {item.overdue > 0 ? (
                  <Text style={styles.rowOverdue}>
                    {t("feeMore.overdueAmount", { amount: formatMoney(item.overdue) })}
                  </Text>
                ) : (
                  <Text style={styles.rowLabel}>
                    {owes ? t("fees.owes") : item.balance < 0 ? t("fees.credit") : t("fees.settled")}
                  </Text>
                )}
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
  emptyWrap: { paddingVertical: 32, alignItems: "center" },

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
    marginTop: 4, marginBottom: 8,
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10,
    borderWidth: 1, borderColor: REMIND_BADGE.border, backgroundColor: REMIND_BADGE.bg,
  },
  remindTitle: { fontSize: 13, fontWeight: "700", color: REMIND_BADGE.text },
  remindSub:   { marginTop: 1, fontSize: 11, color: COLORS.textSecondary },
  title:    { fontSize: 22, fontWeight: "700", color: C.ink },
  subtitle: { marginTop: 2, fontSize: 12, color: C.inkMuted },

  summary: {
    marginTop: 4, marginBottom: 8, padding: 14, borderRadius: 12,
    backgroundColor: ACCENT.teal.wash, borderWidth: 1, borderColor: COLORS.border,
    borderTopWidth: 3, borderTopColor: ACCENT.teal.base,
  },
  summaryLabel: { fontSize: 12, fontWeight: "600", color: C.inkMuted },
  summaryValue: { marginTop: 6, fontSize: 26, fontWeight: "800", color: ACCENT.teal.deep, fontVariant: ["tabular-nums"] },
  summaryMeta:  { marginTop: 4, fontSize: 12, color: C.inkMuted },
  overdueChip:  { color: C.danger, fontWeight: "700", backgroundColor: C.dangerBg },

  pendingBanner: {
    flexDirection: "row", alignItems: "center", gap: 8,
    marginBottom: 8, paddingHorizontal: 12, paddingVertical: 10,
    borderRadius: 10, backgroundColor: C.warningBg,
    borderWidth: 1, borderColor: SEMANTIC.warning.box,
  },
  pendingText: { flex: 1, fontSize: 12, color: C.warning, fontWeight: "500" },

  filterLabel: { marginTop: 6, marginBottom: 6, fontSize: 12, fontWeight: "600", color: C.inkBody },
  chips: { flexDirection: "row", gap: 6, paddingBottom: 2 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: C.surface,
  },
  chipOn:     { backgroundColor: ACCENT.teal.wash, borderColor: ACCENT.teal.base },
  chipText:   { fontSize: 12, color: C.inkBody, fontWeight: "500" },
  chipTextOn: { color: ACCENT.teal.deep, fontWeight: "700" },

  searchWrap: {
    flexDirection: "row", alignItems: "center", gap: 8,
    marginTop: 10, marginBottom: 8,
    paddingHorizontal: 12, height: 40,
    borderRadius: 10, backgroundColor: C.surface,
    borderWidth: 1, borderColor: C.line,
  },
  search: { flex: 1, fontSize: 14, color: C.inkBody, padding: 0 },

  list: { paddingHorizontal: 16, paddingBottom: 24 },

  classHead: {
    flexDirection: "row", alignItems: "center", gap: 8,
    marginTop: 8, marginBottom: 6, paddingHorizontal: 10, paddingVertical: 7,
    borderRadius: 8, backgroundColor: ACCENT.teal.wash,
  },
  classHeadName:  { flex: 1, fontSize: 12, fontWeight: "700", color: ACCENT.teal.deep },
  classHeadMeta:  { fontSize: 11, fontWeight: "500", color: C.inkMuted },
  classHeadTotal: { fontSize: 12, fontWeight: "700", color: C.danger, fontVariant: ["tabular-nums"] },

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
  rowOverdue: { marginTop: 1, fontSize: 11, fontWeight: "700", color: C.danger, fontVariant: ["tabular-nums"] },
});
