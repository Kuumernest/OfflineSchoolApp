// app/admin/exams/index.js
"use strict";

import React, {
  useState, useEffect, useCallback, useMemo,
} from "react";
import {
  View, Text, StyleSheet, ScrollView, FlatList, TouchableOpacity,
  ActivityIndicator, RefreshControl, StatusBar, Alert, TextInput, Modal,
} from "react-native";
import { useRouter }    from "expo-router";
import { Ionicons }     from "@expo/vector-icons";
import { useAuthStore } from "../../../src/store/auth.store";
import { ExamService }  from "../../../src/services/exam.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { errorText } from "../../../src/utils/appError";
import { nextStatuses } from "../../../src/utils/examStatus";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, IconSquare, Badge, EmptyState } from "../../../src/components/Tinted";
import DateField from "../../../src/components/DateField";
import { hasPermission } from "../../../src/utils/authHelpers";
import { ClassService } from "../../../src/services/class.service";
import { SubjectService } from "../../../src/services/subject.service";
import ExportService from "../../../src/services/export.service";
import { useNeedsInternet } from "../../../src/hooks/useNeedsInternet";
import {
  SORT_KEYS, DEFAULT_SORT, TERM_VALUES, EMPTY_FILTERS,
  filterExams, countPanelFilters,
} from "../../../src/utils/examListFilter";

// ─────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────

// Object keys are the stored status/type values and must not change - only the
// labels are localised.
const STATUS_META = {
// `tone` is the status badge's colour (statusBadge in src/theme/colors.js).
  draft:     { tone: "warning", labelKey: "examStatus.draft"     },
  scheduled: { tone: "info",    labelKey: "examStatus.scheduled" },
  ongoing:   { tone: "info",    labelKey: "examStatus.ongoing"   },
  completed: { tone: "success", labelKey: "examStatus.completed" },
  published: { tone: "success", labelKey: "examStatus.published" },
  archived:  { tone: "error",   labelKey: "examStatus.archived"  },
};

const EXAM_TYPE_KEYS = {
  test:               "examType.test",
  ca:                 "examType.ca",
  practical:          "examType.practical",
  promotion_exam:     "examType.promotion_exam",
};

/** Localised exam-type label, falling back to the raw stored value. */
const examTypeLabel = (t, type) =>
  EXAM_TYPE_KEYS[type] ? t(EXAM_TYPE_KEYS[type]) : (type || "");

// ─────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────

const safe = (val, fallback = "") => {
  if (val == null)              return fallback;
  if (typeof val === "boolean") return fallback;
  if (typeof val === "object")  return fallback;
  const s = String(val).trim();
  return s || fallback;
};

const joinMeta = (parts, sep = " · ") =>
  parts.map((p) => safe(p)).filter(Boolean).join(sep);

// ─────────────────────────────────────────────────────────
// STAT CARD
// ─────────────────────────────────────────────────────────

const StatCard = ({ label, value, accent, icon, onPress }) => (
  <TouchableOpacity
    style={[sc.card, { backgroundColor: ACCENT[accent].wash, borderTopColor: ACCENT[accent].base, borderTopWidth: 3 }]}
    onPress={onPress}
    activeOpacity={onPress ? 0.7 : 1}
  >
    <View style={[sc.iconBox, { backgroundColor: ACCENT[accent].solid }]}>
      <Ionicons name={icon} size={20} color={COLORS.onPrimary} />
    </View>
    <Text style={[sc.value, { color: ACCENT[accent].deep }]}>{safe(value, "0")}</Text>
    <Text style={sc.label}>{label}</Text>
  </TouchableOpacity>
);

const sc = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius:    14,
    padding:         14,
    alignItems:      "center",
    gap:             6,
    flex:            1,
    borderWidth:     1,
    borderColor:     COLORS.border,
    shadowColor:     COLORS.shadow,
    shadowOpacity:   0.04,
    shadowRadius:    6,
    elevation:       2,
  },
  iconBox: {
    width:          40,
    height:         40,
    borderRadius:   10,
    alignItems:     "center",
    justifyContent: "center",
  },
  value: { fontSize: 22, fontWeight: "800" },
  label: {
    fontSize:      10,
    color:         COLORS.textSecondary,
    fontWeight:    "600",
    textTransform: "uppercase",
    textAlign:     "center",
  },
});

// ─────────────────────────────────────────────────────────
// EXAM CARD
// ─────────────────────────────────────────────────────────

const ExamCard = ({ exam, onPress, onStatusChange, onViewResults }) => {
  const { t }     = useTranslation();
  const status    = safe(exam.status, "draft");
  const meta      = STATUS_META[status] || STATUS_META.draft;
  const typeLabel = safe(examTypeLabel(t, exam.type));
  const examName  = safe(exam.name, t("examsDash.untitledExam"));
  const className = safe(exam.className || exam.class_name);
  const startDate = safe(exam.startDate || exam.start_date);
  const endDate   = safe(exam.endDate   || exam.end_date);
  const hasResults = status === "completed" || status === "published";

  const subLine = joinMeta([
    typeLabel,
    exam.academicYear || exam.academic_year,
    exam.term,
  ]);

  const hasDate  = startDate || endDate;
  const dateLine = hasDate
    ? `${startDate || "—"} → ${endDate || "—"}`
    : null;

  return (
    <TouchableOpacity
      style={ec.card}
      onPress={onPress}
      activeOpacity={0.7}
    >
      <View style={ec.top}>
        <IconSquare icon="document-text" accent="amber" size={36} style={ec.icon} />
        <View style={ec.info}>
          <Text style={ec.name} numberOfLines={1}>{examName}</Text>
          {!!subLine  && <Text style={ec.sub} numberOfLines={1}>{subLine}</Text>}
          {!!className && <Text style={ec.cls} numberOfLines={1}>{className}</Text>}
        </View>
        <Badge label={t(meta.labelKey)} tone={meta.tone} style={ec.badge} textStyle={ec.badgeText} />
      </View>

      {!!dateLine && (
        <View style={ec.dateRow}>
          <Ionicons name="calendar-outline" size={12} color={ACCENT.amber.solid} />
          <Text style={ec.dateText}>{dateLine}</Text>
        </View>
      )}

      {!!exam.resultsPublished && (
        <View style={ec.publishedBadge}>
          <Ionicons name="checkmark-circle" size={12} color={SEMANTIC.success.icon} />
          <Text style={ec.publishedText}>{t("examsDash.resultsPublished")}</Text>
        </View>
      )}

      <View style={ec.actions}>
        <TouchableOpacity
          style={ec.actionBtn}
          onPress={() => onStatusChange(exam)}
          activeOpacity={0.7}
        >
          <Ionicons name="swap-horizontal-outline" size={14} color={ACCENT.indigo.solid} />
          <Text style={ec.actionText}>{t("common.status")}</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={ec.actionBtn}
          onPress={onPress}
          activeOpacity={0.7}
        >
          <Ionicons name="eye-outline" size={14} color={ACCENT.green.solid} />
          <Text style={[ec.actionText, { color: ACCENT.green.deep }]}>{t("common.view")}</Text>
        </TouchableOpacity>

        {hasResults && (
          <TouchableOpacity
            style={[ec.actionBtn, ec.resultsBtn]}
            onPress={() => onViewResults(exam)}
            activeOpacity={0.7}
          >
            <Ionicons name="trophy-outline" size={14} color={ACCENT.blue.solid} />
            <Text style={[ec.actionText, { color: ACCENT.blue.deep }]}>{t("examsDash.rankings")}</Text>
          </TouchableOpacity>
        )}
      </View>
    </TouchableOpacity>
  );
};

const ec = StyleSheet.create({
  card: {
    backgroundColor: ACCENT.amber.wash,
    borderRadius:    16,
    padding:         16,
    marginBottom:    10,
    borderWidth:     1,
    borderColor:     COLORS.border,
    borderTopWidth:  3,
    borderTopColor:  ACCENT.amber.base,
    shadowColor:     COLORS.shadow,
    shadowOpacity:   0.04,
    shadowRadius:    6,
    elevation:       2,
  },
  top:       { flexDirection: "row", alignItems: "flex-start", marginBottom: 8 },
  icon:      { marginRight: 10 },
  info:      { flex: 1, marginRight: 10 },
  name:      { fontSize: 15, fontWeight: "700", color: COLORS.text },
  sub:       { fontSize: 12, color: COLORS.textSecondary, marginTop: 3 },
  cls:       { fontSize: 12, color: ACCENT.indigo.deep, fontWeight: "600", marginTop: 2 },
  badge:     { alignSelf: "auto", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  badgeText: { fontSize: 11, fontWeight: "700" },
  dateRow:   { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 },
  dateText:  { fontSize: 12, color: COLORS.textSecondary },
  publishedBadge: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               4,
    backgroundColor:   SEMANTIC.success.box,
    alignSelf:         "flex-start",
    borderRadius:      6,
    paddingHorizontal: 8,
    paddingVertical:   3,
    marginBottom:      8,
  },
  publishedText: { fontSize: 10, fontWeight: "600", color: SEMANTIC.success.text },
  actions: {
    flexDirection:  "row",
    gap:            12,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop:     10,
    alignItems:     "center",
  },
  actionBtn:  { flexDirection: "row", alignItems: "center", gap: 4 },
  actionText: { fontSize: 12, color: ACCENT.indigo.deep, fontWeight: "600" },
  resultsBtn: {
    marginLeft:        "auto",
    backgroundColor:   ACCENT.blue.wash,
    paddingHorizontal: 10,
    paddingVertical:   4,
    borderRadius:      8,
  },
});

// ─────────────────────────────────────────────────────────
// FILTER + SORT SHEET — web's advanced filters panel and sort select
// (web/src/pages/exams/index.tsx: class, subject, term, type, date from/to)
// ─────────────────────────────────────────────────────────

// Web's SORT_OPTIONS labels, by sort key.
const SORT_LABEL_KEYS = {
  createdAt_desc: "examMore.sortNewest",
  createdAt_asc:  "examMore.sortOldest",
  name_asc:       "examMore.sortNameAsc",
  name_desc:      "examMore.sortNameDesc",
  startDate_asc:  "examMore.sortDateAsc",
  startDate_desc: "examMore.sortDateDesc",
};

// Who held exams.manage before the permission list existed: the backend's
// ADMIN_ROLES (backend/src/config/roles.js, permissions.js "exams.manage").
// PATCH /exams/:id/status is behind exams.manage (exam.routes.js adminOnly).
const EXAM_MANAGER_ROLES = ["super_admin", "school_admin"];

const TERM_LABEL_KEYS = { 1: "examMore.term1", 2: "examMore.term2", 3: "examMore.term3" };

/** One labelled row of choice chips; "" is the "all" choice. */
const ChipGroup = ({ title, allLabel, options, value, onChange }) => (
  <View style={fs.group}>
    <Text style={fs.groupTitle}>{title}</Text>
    <View style={fs.chips}>
      {allLabel != null && (
        <TouchableOpacity
          style={[fs.chip, !value && fs.chipOn]}
          onPress={() => onChange("")}
          activeOpacity={0.7}
        >
          <Text style={[fs.chipText, !value && fs.chipTextOn]}>{allLabel}</Text>
        </TouchableOpacity>
      )}
      {options.map((o) => (
        <TouchableOpacity
          key={o.value}
          style={[fs.chip, value === o.value && fs.chipOn]}
          onPress={() => onChange(o.value)}
          activeOpacity={0.7}
        >
          <Text style={[fs.chipText, value === o.value && fs.chipTextOn]} numberOfLines={1}>
            {o.label}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  </View>
);

const ExamFilterSheet = ({
  visible, onClose, filters, setFilter, sortBy, setSortBy,
  classes, subjects, types, onClearAll, canClear,
}) => {
  const { t } = useTranslation();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={fs.backdrop}>
        <View style={fs.sheet}>
          <View style={fs.head}>
            <Text style={fs.title}>{t("examMore.filtersTitle")}</Text>
            <TouchableOpacity
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={t("examMore.close")}
            >
              <Ionicons name="close" size={22} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={fs.body} keyboardShouldPersistTaps="handled">
            <ChipGroup
              title={t("examMore.sortBy")}
              options={SORT_KEYS.map((k) => ({ value: k, label: t(SORT_LABEL_KEYS[k]) }))}
              value={sortBy}
              onChange={(v) => setSortBy(v || DEFAULT_SORT)}
            />
            <ChipGroup
              title={t("examMore.term")}
              allLabel={t("exams.allTerms")}
              options={TERM_VALUES.map((v) => ({ value: v, label: t(TERM_LABEL_KEYS[v]) }))}
              value={filters.term}
              onChange={(v) => setFilter("term", v)}
            />
            <ChipGroup
              title={t("examMore.class")}
              allLabel={t("exams.allClasses")}
              options={classes.map((c) => ({ value: String(c.id ?? c._id), label: safe(c.name, "—") }))}
              value={filters.classId}
              onChange={(v) => setFilter("classId", v)}
            />
            <ChipGroup
              title={t("examMore.subject")}
              allLabel={t("exams.allSubjects")}
              options={subjects.map((s) => ({ value: String(s.id ?? s._id), label: safe(s.name, "—") }))}
              value={filters.subjectId}
              onChange={(v) => setFilter("subjectId", v)}
            />
            <ChipGroup
              title={t("examMore.type")}
              allLabel={t("exams.allTypes")}
              options={types.map((ty) => ({ value: ty, label: examTypeLabel(t, ty) }))}
              value={filters.type}
              onChange={(v) => setFilter("type", v)}
            />
            <DateField
              label={t("common.fromDate")}
              value={filters.dateFrom}
              onChange={(v) => setFilter("dateFrom", v)}
            />
            <DateField
              label={t("common.toDate")}
              value={filters.dateTo}
              onChange={(v) => setFilter("dateTo", v)}
            />
            {(filters.dateFrom || filters.dateTo) ? (
              <TouchableOpacity
                onPress={() => { setFilter("dateFrom", ""); setFilter("dateTo", ""); }}
                activeOpacity={0.7}
              >
                <Text style={fs.linkText}>{t("examMore.clearDates")}</Text>
              </TouchableOpacity>
            ) : null}
          </ScrollView>
          <View style={fs.foot}>
            <TouchableOpacity
              style={[fs.clearBtn, !canClear && fs.btnOff]}
              onPress={onClearAll}
              disabled={!canClear}
              activeOpacity={0.7}
            >
              <Text style={fs.clearText}>{t("common.clearAllFilters")}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={fs.doneBtn} onPress={onClose} activeOpacity={0.8}>
              <Text style={fs.doneText}>{t("examMore.showResults")}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const fs = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor:      COLORS.surface,
    borderTopLeftRadius:  20,
    borderTopRightRadius: 20,
    maxHeight:            "85%",
  },
  head: {
    flexDirection:     "row",
    alignItems:        "center",
    justifyContent:    "space-between",
    padding:           16,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  title:      { fontSize: 16, fontWeight: "700", color: COLORS.text },
  body:       { padding: 16, paddingBottom: 8 },
  group:      { marginBottom: 14 },
  groupTitle: { fontSize: 12, fontWeight: "700", color: COLORS.textSecondary, marginBottom: 8, textTransform: "uppercase" },
  chips:      { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical:   6,
    borderRadius:      16,
    borderWidth:       1,
    borderColor:       COLORS.border,
    backgroundColor:   COLORS.surface,
    maxWidth:          220,
  },
  chipOn:     { backgroundColor: ACCENT.amber.wash, borderColor: ACCENT.amber.base },
  chipText:   { fontSize: 12, fontWeight: "600", color: COLORS.textSecondary },
  chipTextOn: { color: ACCENT.amber.deep },
  linkText:   { fontSize: 12, fontWeight: "600", color: ACCENT.indigo.deep, marginBottom: 8 },
  foot: {
    flexDirection:  "row",
    gap:            10,
    padding:        16,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  clearBtn: {
    flex:            1,
    borderWidth:     1,
    borderColor:     COLORS.border,
    borderRadius:    10,
    paddingVertical: 12,
    alignItems:      "center",
  },
  clearText: { fontSize: 14, fontWeight: "600", color: SEMANTIC.error.text },
  btnOff:    { opacity: 0.5 },
  doneBtn: {
    flex:            1,
    backgroundColor: "#4F46E5",
    borderRadius:    10,
    paddingVertical: 12,
    alignItems:      "center",
  },
  doneText: { fontSize: 14, fontWeight: "700", color: "#FFF" },
});

// ─────────────────────────────────────────────────────────
// MAIN SCREEN
// ─────────────────────────────────────────────────────────

export default function ExamsDashboardScreen() {
  const { t } = useTranslation();
  const router   = useRouter();
  const user     = useAuthStore((s) => s.user);
  const schoolId = user?.schoolId;

  const [dashboard,  setDashboard]  = useState(null);
  const [exams,      setExams]      = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeTab,  setActiveTab]  = useState("all");

  // Web's search, sort and advanced filters (web/src/pages/exams/index.tsx
  // ExamsPage), applied to the list on the phone — see examListFilter.
  const [filters,     setFilters]     = useState(EMPTY_FILTERS);
  const [sortBy,      setSortBy]      = useState(DEFAULT_SORT);
  const [showFilters, setShowFilters] = useState(false);
  const [classes,     setClasses]     = useState([]);
  const [subjects,    setSubjects]    = useState([]);
  const setFilter = useCallback(
    (key, value) => setFilters((prev) => ({ ...prev, [key]: value })),
    []
  );

  // The class and subject choices, as web loads them (/admin/classes and
  // /admin/subjects) — through the local-first services, so offline they
  // come from the phone's copy.
  useEffect(() => {
    let alive = true;
    Promise.all([
      ClassService.getAll(false).catch(() => []),
      SubjectService.getAll().catch(() => []),
    ]).then(([cl, su]) => {
      if (!alive) return;
      setClasses(Array.isArray(cl) ? cl : []);
      // One chip per subject name: the filter matches by name (see
      // examListFilter), and the phone keeps a row per class.
      const seen = new Set();
      const uniq = (Array.isArray(su) ? su : []).filter((s) => {
        const k = String(s?.name ?? "").trim().toLowerCase();
        if (!k || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      setSubjects(uniq);
    });
    return () => { alive = false; };
  }, [schoolId]);

  const loadData = useCallback(async (isRefresh = false) => {
    try {
      if (isRefresh) setRefreshing(true);
      else           setLoading(true);

      const [dashRes, examRes] = await Promise.all([
        ExamService.getDashboard(schoolId),
        ExamService.getAllExams({ schoolId }),
      ]);

      setDashboard(dashRes?.dashboard || null);

      const raw  = examRes?.exams || examRes?.data || [];
      const list = Array.isArray(raw) ? raw : [];
      setExams(list);
    } catch (err) {
      console.error("ExamsDashboard load failed:", err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [schoolId]);

  useEffect(() => { loadData(); }, [loadData]);

  const filtered = useMemo(
    () => filterExams(exams, { status: activeTab, filters, sortBy, subjects }),
    [exams, activeTab, filters, sortBy, subjects]
  );

  // Web's availableTypes: the types the loaded exams actually carry.
  const availableTypes = useMemo(
    () => [...new Set(exams.map((e) => e.type).filter(Boolean))],
    [exams]
  );

  const canManage = hasPermission("exams.manage", EXAM_MANAGER_ROLES);
  const [archiving, setArchiving] = useState(false);

  /**
   * Web's "Archive completed exams" (web/src/pages/exams/index.tsx
   * handleArchiveCompleted): the completed exams of the list as web loads it
   * — status, term and class, the filters it sends to GET /exams — after a
   * confirmation, each moved with PATCH /exams/:id/status
   * { status: "archived", schoolId }. A failure skips that exam and the rest
   * carry on, as on web. Offline, each change queues like any status change
   * on this screen (ExamService.updateExamStatus).
   */
  const handleArchiveCompleted = useCallback(() => {
    if (archiving) return;
    const scope = filterExams(exams, {
      status:  activeTab,
      filters: { ...EMPTY_FILTERS, term: filters.term, classId: filters.classId },
    });
    const completed = scope.filter((e) => e.status === "completed");
    if (!completed.length) {
      Alert.alert(t("examMore.archiveTitle"), t("examMore.noCompletedToArchive"));
      return;
    }
    Alert.alert(
      t("examMore.archiveTitle"),
      t("examMore.archiveConfirm", { count: completed.length }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text:    t("examMore.archiveAction"),
          style:   "destructive",
          onPress: async () => {
            setArchiving(true);
            let count  = 0;
            let queued = 0;
            for (const e of completed) {
              try {
                const res = await ExamService.updateExamStatus(String(e._id || e.id), "archived", schoolId);
                count++;
                if (res?.queued) queued++;
              } catch { /* continue — web does the same */ }
            }
            setArchiving(false);
            Alert.alert(
              t("examMore.archiveTitle"),
              t("examMore.archivedCount", { count }) +
                (queued > 0 ? `\n\n${t("examMore.archivedQueued", { count: queued })}` : "")
            );
            loadData(true);
          },
        },
      ]
    );
  }, [archiving, exams, activeTab, filters.term, filters.classId, schoolId, t, loadData]);

  const panelCount = countPanelFilters(filters);
  const anyFilter  = panelCount > 0 || !!filters.search || activeTab !== "all" || sortBy !== DEFAULT_SORT;

  // Web's clearFilters: every filter, the status and the sort.
  const clearFilters = useCallback(() => {
    setFilters(EMPTY_FILTERS);
    setActiveTab("all");
    setSortBy(DEFAULT_SORT);
  }, []);

  const counts = useMemo(() => ({
    completedOrPublished: exams.filter(
      (e) => e.status === "completed" || e.status === "published"
    ).length,
    pendingResults: exams.filter(
      (e) => e.status === "completed" && !e.resultsPublished
    ).length,
  }), [exams]);

  const handleStatusChange = useCallback((exam) => {
    const currentStatus = safe(exam.status, "draft");
    const currentLabel = STATUS_META[currentStatus]?.labelKey
      ? t(STATUS_META[currentStatus].labelKey)
      : currentStatus;
    Alert.alert(
      t("examsDash.changeStatus"),
      t("examsDash.currentStatus", { status: currentLabel }),
      [
        // Only the moves web allows (src/utils/examStatus.js).
        ...nextStatuses(currentStatus)
          .filter((s) => STATUS_META[s])
          .map((s) => ({
            text:    t(STATUS_META[s].labelKey),
            onPress: async () => {
              try {
                await ExamService.updateExamStatus(exam._id || exam.id, s, schoolId);
                loadData(true);
              } catch (err) {
                Alert.alert(t("examsDash.errTitle"), errorText(t, err, "examsDash.errStatusUpdate"));
              }
            },
          })),
        { text: t("common.cancel"), style: "cancel" },
      ]
    );
  }, [schoolId, loadData, t]);

  const handleViewResults = useCallback((exam) => {
    router.push({
      pathname: "/admin/exams/results/[examId]",
      params:   { examId: String(exam._id || exam.id) },
    });
  }, [router]);

  const handleResultsQuickAction = useCallback(() => {
    router.push("/admin/reports");
  }, [router]);

  /**
   * Web's "Export results (CSV)" (web/src/pages/exams/index.tsx): every
   * result the server lets this account read, as the server's CSV
   * (GET /exams/reports/results?format=csv), handed to the share sheet as
   * app/admin/exports does. Online only — an export is a snapshot.
   */
  const { isOnline, requireOnline, failureText } = useNeedsInternet();
  const [exportingCsv, setExportingCsv] = useState(false);
  const handleExportResultsCsv = useCallback(async () => {
    if (exportingCsv) return;
    if (!(await requireOnline())) return;
    setExportingCsv(true);
    try {
      const { fileName, shared } = await ExportService.shareExamResultsCsv({ schoolId });
      if (!shared) Alert.alert(t("fixes4.exportResultsTitle"), fileName);
    } catch (err) {
      Alert.alert(t("fixes4.exportResultsFailed"), failureText(err, "fixes4.exportResultsFailed"));
    } finally {
      setExportingCsv(false);
    }
  }, [exportingCsv, requireOnline, failureText, schoolId, t]);

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#4F46E5" />
        <Text style={styles.loadingText}>{t("examsDash.loading")}</Text>
      </View>
    );
  }

  const d = dashboard?.exams || {};

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor="#F9FAFB" />

      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => router.back()}
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-back" size={24} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon style={styles.headerIcon} />
        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle}>{t("examsDash.title")}</Text>
          <Text style={styles.headerSub}>
            {t("examsDash.examTotal", { count: Number(d.total) || 0 })}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.createBtn}
          onPress={() => router.push("/admin/exams/create")}
          activeOpacity={0.8}
        >
          <Ionicons name="add" size={20} color="#FFF" />
          <Text style={styles.createBtnText}>{t("examsDash.new")}</Text>
        </TouchableOpacity>
      </View>

      {/* Every exam, every page (getAllExams), in a virtualised list: a
          ScrollView of the first 50 dropped the rest of a school's exams. */}
      <FlatList
        data={filtered}
        keyExtractor={(exam) => String(exam._id || exam.id)}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        initialNumToRender={12}
        windowSize={7}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => loadData(true)}
            tintColor="#4F46E5"
            colors={["#4F46E5"]}
          />
        }
        ListHeaderComponent={
          <>
        {/* Stats grid */}
        <View style={styles.statsGrid}>
          <View style={styles.statsRow}>
            <StatCard label={t("examStatus.draft")}     value={d.draft     ?? 0} accent="amber"  icon="document-outline"          onPress={() => setActiveTab("draft")}     />
            <StatCard label={t("examStatus.scheduled")} value={d.scheduled ?? 0} accent="blue"   icon="calendar-outline"          onPress={() => setActiveTab("scheduled")} />
            <StatCard label={t("examStatus.ongoing")}   value={d.ongoing   ?? 0} accent="sky"    icon="time-outline"              onPress={() => setActiveTab("ongoing")}   />
          </View>
          <View style={styles.statsRow}>
            <StatCard label={t("examStatus.completed")} value={d.completed ?? 0} accent="green"  icon="checkmark-circle-outline"  onPress={() => setActiveTab("completed")} />
            <StatCard label={t("examStatus.published")} value={d.published ?? 0} accent="green"  icon="megaphone-outline"         onPress={() => setActiveTab("published")} />
            <StatCard label={t("common.total")}     value={d.total     ?? 0} accent="slate"  icon="list-outline"              onPress={() => setActiveTab("all")}       />
          </View>
        </View>

        {/* Results overview */}
        {!!dashboard?.results && (
          <View style={styles.resultsCard}>
            <View style={styles.resultsCardHeader}>
              <Text style={styles.sectionTitle}>{t("examsDash.resultsOverview")}</Text>
              {counts.completedOrPublished > 0 && (
                <TouchableOpacity
                  style={styles.viewAllBtn}
                  onPress={() => router.push("/admin/reports")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.viewAllText}>{t("examsDash.viewReports")}</Text>
                  <Ionicons name="chevron-forward" size={14} color="#2563EB" />
                </TouchableOpacity>
              )}
            </View>

            <View style={styles.resultsPills}>
              {[
                // Every entry needs an id: it is the key, and the first one
                // did not have one. React logged a component stack pointing
                // at the View below, which reads like a render crash and is
                // not one — it is this line.
                { id: "published", label: t("results.published"), val: dashboard.results.published, accent: "green" },
                { id: "pending",  label: t("common.pending"),          val: dashboard.results.pending,       accent: "amber" },
                { id: "missing",  label: t("examsDash.missing"),       val: dashboard.results.missingGrades, accent: "red" },
                { id: "avg",      label: t("examsDash.avgScore"),      val: `${Number(dashboard.results.averagePerformance ?? 0).toFixed(2)}/20`, accent: "green" },
                { id: "passRate", label: t("examsDash.passRate"),      val: `${dashboard.results.passRate ?? 0}%`,           accent: "indigo" },
              ].map((p) => (
                <View
                  key={p.id}
                  style={[styles.pill, { backgroundColor: ACCENT[p.accent].wash }]}
                >
                  <Text style={[styles.pillVal, { color: ACCENT[p.accent].deep }]}>
                    {safe(p.val, "—")}
                  </Text>
                  <Text style={styles.pillLbl}>{p.label}</Text>
                </View>
              ))}
            </View>

            {counts.pendingResults > 0 && (
              <TouchableOpacity
                style={styles.pendingAlert}
                onPress={() => setActiveTab("completed")}
                activeOpacity={0.7}
              >
                <Ionicons name="alert-circle-outline" size={16} color={SEMANTIC.warning.icon} />
                {/* Was two lines of English with an "s" bolted on by a
                    ternary — untranslated, on a screen where everything
                    around it goes through t(), and a pluralisation rule that
                    only happens to work in English. */}
                <Text style={styles.pendingAlertText}>
                  {t("examsDash.pendingResultsAlert", { count: counts.pendingResults })}
                </Text>
                <Ionicons name="chevron-forward" size={14} color={SEMANTIC.warning.text} />
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Quick Actions */}
        <View style={styles.quickActions}>
          <Text style={styles.sectionTitle}>{t("examsDash.quickActions")}</Text>
          {[
            {
              id:      "createExam",
              label:   t("examsDash.qaCreate"),
              sub:     t("examsDash.qaCreateSub"),
              icon:    "add-circle-outline",
              accent:  "indigo",
              onPress: () => router.push("/admin/exams/create"),
              badge:   null,
            },
            {
              id:      "markEntry",
              label:   t("examsDash.qaMarks"),
              sub:     t("examsDash.qaMarksSub"),
              icon:    "create-outline",
              accent:  "green",
              onPress: () => router.push("/admin/exams/marks"),
              badge:   null,
            },
            {
              id:      "results",
              label:   t("examsDash.qaResults"),
              sub:     t("examsDash.qaResultsSub"),
              icon:    "trophy-outline",
              accent:  "blue",
              onPress: handleResultsQuickAction,
              badge:   counts.completedOrPublished > 0 ? counts.completedOrPublished : null,
            },
            {
              id:      "reportCards",
              label:   t("examsDash.qaReportCards"),
              sub:     t("examsDash.qaReportCardsSub"),
              icon:    "document-text-outline",
              accent:  "amber",
              onPress: () => router.push("/admin/reports/generate"),
              badge:   null,
            },
            {
              id:      "termResults",
              label:   t("termResults.qaTerm"),
              sub:     t("termResults.qaTermSub"),
              icon:    "calendar-outline",
              accent:  "indigo",
              onPress: () => router.push("/admin/exams/term-results"),
              badge:   null,
            },
            {
              id:      "annualResults",
              label:   t("termResults.qaAnnual"),
              sub:     t("termResults.qaAnnualSub"),
              icon:    "ribbon-outline",
              accent:  "violet",
              onPress: () => router.push("/admin/exams/annual-results"),
              badge:   null,
            },
            ...(canManage ? [{
              id:      "archiveCompleted",
              label:   t("examMore.qaArchiveCompleted"),
              sub:     archiving ? t("examMore.archiving") : t("examMore.qaArchiveCompletedSub"),
              icon:    "archive-outline",
              accent:  "slate",
              onPress: handleArchiveCompleted,
              badge:   null,
            }] : []),
            {
              id:      "exportResultsCsv",
              label:   t("fixes4.exportResultsTitle"),
              sub:     exportingCsv
                ? t("fixes4.exportResultsBusy")
                : (isOnline ? t("fixes4.exportResultsSub") : t("common.needsInternet")),
              icon:    "download-outline",
              accent:  "green",
              onPress: handleExportResultsCsv,
              badge:   null,
            },
            {
              id:      "submissions",
              label:   t("examsDash.qaSubmissions"),
              sub:     t("examsDash.qaSubmissionsSub"),
              icon:    "cloud-upload-outline",
              accent:  "red",
              onPress: () => router.push("/admin/exams/monitor"),
              badge:   null,
            },
          ].map((a) => (
            <TouchableOpacity
              key={a.id}
              style={styles.actionRow}
              onPress={a.onPress}
              activeOpacity={0.7}
            >
              <View style={[styles.actionIcon, { backgroundColor: ACCENT[a.accent].solid }]}>
                <Ionicons name={a.icon} size={20} color={COLORS.onPrimary} />
              </View>
              <View style={styles.actionInfo}>
                <Text style={styles.actionLabel}>{a.label}</Text>
                <Text style={styles.actionSub}>{a.sub}</Text>
              </View>
              {a.badge != null && (
                <View style={[styles.actionBadge, { backgroundColor: ACCENT[a.accent].solid }]}>
                  <Text style={styles.actionBadgeText}>{safe(a.badge, "")}</Text>
                </View>
              )}
              <Ionicons name="chevron-forward" size={18} color={COLORS.textSecondary} />
            </TouchableOpacity>
          ))}
        </View>

        {/* Tab filter */}
        <View style={styles.tabsRow}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {[
              { key: "all",       labelKey: "examsDash.tabAll"      },
              { key: "draft",     labelKey: "examStatus.draft"     },
              { key: "scheduled", labelKey: "examStatus.scheduled" },
              { key: "ongoing",   labelKey: "examStatus.ongoing"   },
              { key: "completed", labelKey: "examStatus.completed" },
              { key: "published", labelKey: "examStatus.published" },
            ].map((tab) => (
              <TouchableOpacity
                key={tab.key}
                style={[styles.tab, activeTab === tab.key && styles.tabActive]}
                onPress={() => setActiveTab(tab.key)}
                activeOpacity={0.7}
              >
                <Text style={[
                  styles.tabText,
                  activeTab === tab.key && styles.tabTextActive,
                ]}>
                  {t(tab.labelKey)}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>

        {/* Search, filters and sort */}
        <View style={styles.searchRow}>
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={16} color={COLORS.textSecondary} />
            <TextInput
              style={styles.searchInput}
              value={filters.search}
              onChangeText={(v) => setFilter("search", v)}
              placeholder={t("examMore.searchPh")}
              placeholderTextColor={COLORS.textSecondary}
              autoCorrect={false}
              autoCapitalize="none"
              returnKeyType="search"
            />
            {!!filters.search && (
              <TouchableOpacity
                onPress={() => setFilter("search", "")}
                accessibilityRole="button"
                accessibilityLabel={t("examMore.clearSearch")}
              >
                <Ionicons name="close-circle" size={16} color={COLORS.textSecondary} />
              </TouchableOpacity>
            )}
          </View>
          <TouchableOpacity
            style={[styles.filterBtn, (panelCount > 0 || sortBy !== DEFAULT_SORT) && styles.filterBtnOn]}
            onPress={() => setShowFilters(true)}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={t("examMore.filtersTitle")}
          >
            <Ionicons name="options-outline" size={18} color={ACCENT.amber.deep} />
            {panelCount > 0 && (
              <View style={styles.filterCount}>
                <Text style={styles.filterCountText}>{panelCount}</Text>
              </View>
            )}
          </TouchableOpacity>
        </View>
        <View style={styles.sortLine}>
          <Text style={styles.sortText} numberOfLines={1}>
            {t("examMore.sortedBy", { sort: t(SORT_LABEL_KEYS[sortBy] || SORT_LABEL_KEYS[DEFAULT_SORT]) })}
          </Text>
          {anyFilter && (
            <TouchableOpacity onPress={clearFilters} activeOpacity={0.7}>
              <Text style={styles.clearText}>{t("common.clearAllFilters")}</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Exam list */}
        <View style={styles.examList}>
          <Text style={styles.sectionTitle}>
            {activeTab === "all"
              ? t("examsDash.allExams")
              : t("examsDash.statusExams", {
                  status: STATUS_META[activeTab]?.labelKey
                    ? t(STATUS_META[activeTab].labelKey)
                    : activeTab,
                })}
            {filtered.length > 0 ? (
              <Text style={styles.count}>{`  (${filtered.length})`}</Text>
            ) : null}
          </Text>

        </View>
          </>
        }
        renderItem={({ item: exam }) => (
          <View style={styles.examListItem}>
            <ExamCard
                exam={exam}
                onPress={() =>
                  router.push({
                    pathname: "/admin/exams/[id]",
                    params:   { id: String(exam._id || exam.id) },
                  })
                }
                onStatusChange={handleStatusChange}
                onViewResults={handleViewResults}
              />
          </View>
        )}
        ListEmptyComponent={
          <View style={styles.examListItem}>
            <EmptyState
              icon="document-text"
              accent="amber"
              title={t("examsDash.noneFound")}
              message={exams.length > 0 && anyFilter ? t("examMore.adjustFilters") : t("examsDash.noneFoundHint")}
              style={styles.empty}
              action={exams.length > 0 && anyFilter ? (
                <TouchableOpacity
                  style={styles.emptyBtn}
                  onPress={clearFilters}
                  activeOpacity={0.7}
                >
                  <Text style={styles.emptyBtnText}>{t("common.clearAllFilters")}</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  style={styles.emptyBtn}
                  onPress={() => router.push("/admin/exams/create")}
                  activeOpacity={0.7}
                >
                  <Text style={styles.emptyBtnText}>{t("examsDash.qaCreate")}</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        }
        ListFooterComponent={<View style={{ height: 40 }} />}
      />

      <ExamFilterSheet
        visible={showFilters}
        onClose={() => setShowFilters(false)}
        filters={filters}
        setFilter={setFilter}
        sortBy={sortBy}
        setSortBy={setSortBy}
        classes={classes}
        subjects={subjects}
        types={availableTypes}
        onClearAll={clearFilters}
        canClear={anyFilter}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F9FAFB" },
  centered: {
    flex:            1,
    justifyContent:  "center",
    alignItems:      "center",
    backgroundColor: "#F9FAFB",
    gap:             12,
  },
  loadingText: { color: "#6B7280", fontSize: 14 },
  header: {
    flexDirection:     "row",
    alignItems:        "center",
    paddingHorizontal: 20,
    paddingTop:        60,
    paddingBottom:     16,
    backgroundColor:   COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  backBtn: {
    width:           40,
    height:          40,
    borderRadius:    12,
    backgroundColor: COLORS.border,
    alignItems:      "center",
    justifyContent:  "center",
  },
  headerIcon:    { marginLeft: 12, marginRight: 0 },
  headerCenter:  { flex: 1, marginLeft: 12 },
  headerTitle:   { fontSize: 20, fontWeight: "700", color: COLORS.text },
  headerSub:     { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  createBtn: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               4,
    backgroundColor:   "#4F46E5",
    borderRadius:      10,
    paddingVertical:   8,
    paddingHorizontal: 14,
  },
  createBtnText: { color: "#FFF", fontWeight: "700", fontSize: 13 },
  scroll:        { padding: 16 },
  statsGrid:     { gap: 8, marginBottom: 16 },
  statsRow:      { flexDirection: "row", gap: 8 },
  resultsCard: {
    backgroundColor: "#FFF",
    borderRadius:    16,
    padding:         16,
    marginBottom:    16,
    shadowColor:     "#000",
    shadowOpacity:   0.04,
    shadowRadius:    6,
    elevation:       2,
  },
  resultsCardHeader: {
    flexDirection:  "row",
    alignItems:     "center",
    justifyContent: "space-between",
    marginBottom:   8,
  },
  viewAllBtn:  { flexDirection: "row", alignItems: "center", gap: 2 },
  viewAllText: { fontSize: 12, fontWeight: "600", color: "#2563EB" },
  resultsPills: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  pill: {
    borderRadius:      10,
    paddingHorizontal: 12,
    paddingVertical:   8,
    alignItems:        "center",
    minWidth:          60,
  },
  pillVal: { fontSize: 14, fontWeight: "800" },
  pillLbl: {
    fontSize:      9,
    color:         COLORS.textSecondary,
    fontWeight:    "600",
    textTransform: "uppercase",
  },
  pendingAlert: {
    flexDirection:   "row",
    alignItems:      "center",
    gap:             8,
    backgroundColor: SEMANTIC.warning.box,
    borderRadius:    8,
    padding:         10,
    marginTop:       12,
  },
  pendingAlertText: { fontSize: 12, color: SEMANTIC.warning.text, fontWeight: "500", flex: 1 },
  quickActions: {
    backgroundColor: "#FFF",
    borderRadius:    16,
    padding:         16,
    marginBottom:    16,
    shadowColor:     "#000",
    shadowOpacity:   0.04,
    shadowRadius:    6,
    elevation:       2,
  },
  actionRow: {
    flexDirection:     "row",
    alignItems:        "center",
    paddingVertical:   12,
    borderBottomWidth: 1,
    borderBottomColor: "#F9FAFB",
    gap:               12,
  },
  actionIcon: {
    width:          44,
    height:         44,
    borderRadius:   12,
    alignItems:     "center",
    justifyContent: "center",
  },
  actionInfo:      { flex: 1 },
  actionLabel:     { fontSize: 14, fontWeight: "600", color: COLORS.text },
  actionSub:       { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  actionBadge: {
    borderRadius:      10,
    paddingHorizontal: 8,
    paddingVertical:   2,
    marginRight:       4,
  },
  actionBadgeText: { fontSize: 11, fontWeight: "700", color: COLORS.onPrimary },
  tabsRow:         { marginBottom: 12 },
  searchRow:       { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  searchBox: {
    flex:              1,
    flexDirection:     "row",
    alignItems:        "center",
    gap:               6,
    backgroundColor:   COLORS.surface,
    borderWidth:       1,
    borderColor:       COLORS.border,
    borderRadius:      10,
    paddingHorizontal: 10,
  },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14, color: COLORS.text },
  filterBtn: {
    width:           42,
    height:          42,
    borderRadius:    10,
    borderWidth:     1,
    borderColor:     COLORS.border,
    backgroundColor: COLORS.surface,
    alignItems:      "center",
    justifyContent:  "center",
  },
  filterBtnOn:     { backgroundColor: ACCENT.amber.wash, borderColor: ACCENT.amber.base },
  filterCount: {
    position:          "absolute",
    top:               -5,
    right:             -5,
    minWidth:          18,
    height:            18,
    borderRadius:      9,
    backgroundColor:   ACCENT.amber.solid,
    alignItems:        "center",
    justifyContent:    "center",
    paddingHorizontal: 4,
  },
  filterCountText: { fontSize: 10, fontWeight: "800", color: COLORS.onPrimary },
  sortLine: {
    flexDirection:  "row",
    alignItems:     "center",
    justifyContent: "space-between",
    marginBottom:   12,
    gap:            8,
  },
  sortText:  { flex: 1, fontSize: 12, color: COLORS.textSecondary },
  clearText: { fontSize: 12, fontWeight: "600", color: SEMANTIC.error.text },
  tab: {
    paddingHorizontal: 14,
    paddingVertical:   7,
    borderRadius:      20,
    backgroundColor:   COLORS.surface,
    borderWidth:       1,
    borderColor:       COLORS.border,
    marginRight:       8,
  },
  tabActive:     { backgroundColor: ACCENT.amber.wash, borderColor: ACCENT.amber.base },
  tabText:       { fontSize: 12, fontWeight: "600", color: COLORS.textSecondary },
  tabTextActive: { color: ACCENT.amber.deep },
  examList:      { gap: 0 },
  // Each card in the list, spaced as the list's own children were.
  examListItem:  { marginBottom: 0 },
  sectionTitle: {
    fontSize:     15,
    fontWeight:   "700",
    color:        COLORS.text,
    marginBottom: 12,
  },
  count: { fontSize: 13, color: COLORS.textSecondary, fontWeight: "500" },
  empty: { paddingVertical: 60 },
  emptyBtn: {
    backgroundColor:   "#4F46E5",
    borderRadius:      10,
    paddingVertical:   10,
    paddingHorizontal: 24,
    marginTop:         8,
  },
  emptyBtnText: { color: "#FFF", fontWeight: "700", fontSize: 14 },
});