// app/admin/teachers/index.js

import React, {
  useCallback,
  useState,
  useEffect,
  useMemo,
  useRef,
} from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  StatusBar,
  ActivityIndicator,
  RefreshControl,
  Alert,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { TeacherService } from "../../../src/services/teacher.service";
import { errorText } from "../../../src/utils/appError";
import { staffNoStatus, staffNoText } from "../../../src/utils/staffNumber";
import { COLORS, ACCENT, SEMANTIC, accentBadge, statusBadge } from "../../../src/theme/colors";
import { tileShell } from "../../../src/components/Tiles";
import { HeaderIcon, IconSquare } from "../../../src/components/Tinted";
import * as Clipboard from "expo-clipboard";
import {
  requireOnline, needsInternetFailureText, isOfflineError,
} from "../../../src/hooks/useNeedsInternet";

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const STALE_THRESHOLD_MS = 30_000;

// The web's options and default (TeachersPage.tsx:62-66, 80). Values are what
// GET /admin/teachers?status= takes (admin.routes.js:378 statusFilter).
const STATUS_OPTIONS = [
  { value: "active",   labelKey: "teacherMore.statusActive"   },
  { value: "inactive", labelKey: "teacherMore.statusInactive" },
  { value: "all",      labelKey: "teacherMore.statusAll"      },
];


// ─────────────────────────────────────────────────────────────────────────────
// SUB-COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────

const TeacherCard = React.memo(({ teacher, onOpen, onEdit, onDelete, onReset, onRestore }) => {
  const { t } = useTranslation();
  const hasAssignments = Number(teacher.subjectCount ?? 0) > 0;
  // The school's number — "pending" for one created here that has not synced.
  const staffNo = staffNoStatus(teacher);
  // A removed teacher (from the server's Inactive / All list) gets one action,
  // as on the web (TeachersPage.tsx:419-452): bring them back. Their details
  // screen reads this phone's roster, which does not hold removed teachers.
  const inactive = teacher.isActive === false;

  return (
    <TouchableOpacity
      style={[styles.card, inactive && styles.cardInactive]}
      activeOpacity={0.7}
      onPress={inactive ? undefined : () => onOpen(teacher)}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={`${teacher.name} · ${t("teachers.detailTitle")}`}
    >
      <View style={styles.cardIcon}>
        <Ionicons name="person" size={22} color={COLORS.onPrimary} />
      </View>

      <View style={styles.cardInfo}>
        <Text style={styles.teacherName} numberOfLines={1}>
          {teacher.name}
        </Text>
        <Text style={styles.teacherEmail} numberOfLines={1}>
          {teacher.email || t("teachers.noEmail")}
        </Text>
        <Text
          style={[styles.teacherStaffNo, staffNo.kind !== "assigned" && styles.teacherStaffNoMuted]}
          numberOfLines={1}
          accessibilityLabel={`${t("staffNo.labelLong")}: ${staffNoText(t, staffNo)}`}
        >
          {t("staffNo.label")} · {staffNoText(t, staffNo)}
        </Text>

        <View style={styles.metaRow}>
          {teacher.isActive !== undefined && (
            <View style={[styles.statusChip, inactive ? styles.statusChipOff : styles.statusChipOn]}>
              <Text style={[styles.statusChipText, inactive ? styles.statusChipTextOff : styles.statusChipTextOn]}>
                {inactive ? t("teacherMore.inactiveBadge") : t("teacherMore.activeBadge")}
              </Text>
            </View>
          )}
          {!inactive && (<>
          <View style={[styles.metaChip, styles.metaChipSubject]}>
            <Ionicons name="book-outline" size={12} color={ACCENT.slate.deep} />
            <Text style={styles.metaChipText}>
              {teacher.subjectCount ?? 0}{" "}
              {Number(teacher.subjectCount ?? 0) === 1
                ? t("teachers.subject")
                : t("teachers.subjects")}
            </Text>
          </View>

          <View style={[styles.metaChip, styles.metaChipClass]}>
            <Ionicons name="school-outline" size={12} color={ACCENT.indigo.deep} />
            <Text style={[styles.metaChipText, styles.metaChipClassText]}>
              {teacher.classCount ?? 0}{" "}
              {Number(teacher.classCount ?? 0) === 1
                ? t("teachers.klass")
                : t("teachers.klasses")}
            </Text>
          </View>

          {!hasAssignments && (
            <View style={styles.warningChip}>
              <Ionicons name="alert-circle-outline" size={12} color={SEMANTIC.warning.text} />
              <Text style={styles.warningChipText}>{t("teachers.unassigned")}</Text>
            </View>
          )}
          </>)}
        </View>
      </View>

      {inactive ? (
        <View style={styles.cardActions}>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={() => onRestore(teacher)}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel={t("teacherMore.restore")}
          >
            <Ionicons name="refresh-circle-outline" size={24} color={ACCENT.green.solid} />
          </TouchableOpacity>
        </View>
      ) : (
      <View style={styles.cardActions}>
        <TouchableOpacity
          style={styles.actionButton}
          onPress={() => onReset(teacher)}
          activeOpacity={0.7}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={t("teacherMore.resetPassword")}
        >
          <Ionicons name="key-outline" size={20} color={ACCENT.amber.solid} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.actionButton}
          onPress={() => onEdit(teacher)}
          activeOpacity={0.7}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={t("common.edit")}
        >
          <Ionicons name="create-outline" size={20} color={ACCENT.violet.solid} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.actionButton}
          onPress={() => onDelete(teacher)}
          activeOpacity={0.7}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Ionicons name="trash-outline" size={20} color={ACCENT.red.solid} />
        </TouchableOpacity>

        <Ionicons name="chevron-forward" size={18} color={COLORS.textSecondary} />
      </View>
      )}
    </TouchableOpacity>
  );
});

const EmptyState = React.memo(({ showOnlyUnassigned, onAdd }) => {
                                const { t } = useTranslation();
                                return (
  <View style={styles.emptyState}>
    <IconSquare
      icon={showOnlyUnassigned ? "checkmark-circle-outline" : "people-outline"}
      accent={showOnlyUnassigned ? "green" : "violet"}
      size={80}
      radius={20}
      style={styles.emptyIconWrap}
    />
    <Text style={[styles.emptyTitle, showOnlyUnassigned && styles.emptyTitleSuccess]}>
      {showOnlyUnassigned ? t("teachers.allAssigned") : t("teachers.none")}
    </Text>
    <Text style={styles.emptySubtitle}>
      {showOnlyUnassigned ? t("teachers.allAssignedHint") : t("teachers.noneHint")}
    </Text>
    {!showOnlyUnassigned && (
      <TouchableOpacity style={styles.emptyButton} onPress={onAdd} activeOpacity={0.7}>
        <Ionicons name="add-circle" size={18} color={ACCENT.violet.deep} />
        <Text style={styles.emptyButtonText}>{t("teachers.add")}</Text>
      </TouchableOpacity>
    )}
  </View>
);
                              });

const StatsBanner = React.memo(({ stats }) => {
                                 const { t } = useTranslation();
                                 return (
  <View style={styles.statsBanner}>
    <View style={styles.statItem}>
      <Text style={styles.statNumber}>{stats.total}</Text>
      <Text style={styles.statLabel}>{t("common.total")}</Text>
    </View>
    <View style={styles.statDivider} />
    <View style={styles.statItem}>
      <Text style={[styles.statNumber, { color: SEMANTIC.success.text }]}>
        {stats.total - stats.unassigned}
      </Text>
      <Text style={styles.statLabel}>{t("teachers.assigned")}</Text>
    </View>
    <View style={styles.statDivider} />
    <View style={styles.statItem}>
      <Text style={[styles.statNumber, stats.unassigned > 0 && { color: SEMANTIC.warning.text }]}>
        {stats.unassigned}
      </Text>
      <Text style={styles.statLabel}>{t("teachers.unassigned")}</Text>
    </View>
  </View>
);
                               });

const ErrorBanner = React.memo(({ message, onRetry }) => {
                                 const { t } = useTranslation();
                                 return (
  <View style={styles.errorBanner}>
    <Ionicons name="alert-circle" size={18} color={SEMANTIC.error.icon} />
    <Text style={styles.errorText}>{message}</Text>
    <TouchableOpacity
      onPress={onRetry}
      activeOpacity={0.75}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
    >
      <Text style={styles.retryText}>{t("common.retry")}</Text>
    </TouchableOpacity>
  </View>
);
                               });

// ─────────────────────────────────────────────────────────────────────────────
// MAIN COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function AdminTeachers() {
  const { t } = useTranslation();
  const router = useRouter();

  const isMountedRef   = useRef(true);
  const requestIdRef   = useRef(0);
  const lastLoadedRef  = useRef(null);

  const [allTeachers,        setAllTeachers]        = useState([]);
  const [loading,            setLoading]            = useState(true);
  const [refreshing,         setRefreshing]         = useState(false);
  const [error,              setError]              = useState(null);
  const [showOnlyUnassigned, setShowOnlyUnassigned] = useState(false);
  // Active / Inactive / All, as the web's status filter (TeachersPage.tsx:62-66,
  // 80: active by default). Active is this phone's roster (offline-first);
  // Inactive and All are the server's answer (GET /admin/teachers?status=),
  // because removed teachers are not kept on the phone.
  const [status,       setStatus]       = useState("active");
  const [serverRows,   setServerRows]   = useState([]);
  const [serverState,  setServerState]  = useState({ loading: false, error: null });

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  const loadServer = useCallback(async (which) => {
    if (which === "active") return;
    setServerState({ loading: true, error: null });
    try {
      const rows = await TeacherService.listFromServer(which);
      if (!isMountedRef.current) return;
      setServerRows(rows);
      setServerState({ loading: false, error: null });
    } catch (err) {
      if (!isMountedRef.current) return;
      setServerRows([]);
      setServerState({
        loading: false,
        error: isOfflineError(err) ? t("common.needsInternet") : needsInternetFailureText(t, err, "teacherMore.loadFailed"),
      });
    }
  }, [t]);

  useEffect(() => { loadServer(status); }, [status, loadServer]);

  // ── Derived data ────────────────────────────────────────────────────────────

  const teachers = useMemo(() => {
    if (status !== "active") {
      // The server's rows, with the subject / class counts the phone holds
      // for the active ones.
      const local = new Map(allTeachers.map((x) => [String(x.id), x]));
      return serverRows.map((r) => {
        const own = local.get(r.id);
        return own ? { ...own, ...r, subjectCount: own.subjectCount, classCount: own.classCount } : r;
      });
    }
    return showOnlyUnassigned
      ? allTeachers.filter((t) => Number(t.subjectCount ?? 0) === 0)
      : allTeachers;
  }, [allTeachers, showOnlyUnassigned, status, serverRows]);

  const stats = useMemo(() => {
    const total      = allTeachers.length;
    const unassigned = allTeachers.filter(
      (t) => Number(t.subjectCount ?? 0) === 0
    ).length;
    return { total, unassigned };
  }, [allTeachers]);

  // ── Data fetching ───────────────────────────────────────────────────────────

  const loadTeachers = useCallback(async (isRefresh = false) => {
    const requestId = ++requestIdRef.current;

    try {
      isRefresh ? setRefreshing(true) : setLoading(true);
      setError(null);

      const data = await TeacherService.getAll();

      if (!isMountedRef.current || requestId !== requestIdRef.current) return;

      // FIX #1: Guard against null / non-array responses from the service.
      // TeacherService.getAll() returns [] on error but calling code
      // could theoretically receive undefined if the service is swapped.
      setAllTeachers(Array.isArray(data) ? data : []);
      lastLoadedRef.current = Date.now();
    } catch (err) {
      console.error("Failed to load teachers:", err);
      if (!isMountedRef.current || requestId !== requestIdRef.current) return;
      setError(t("teachers.loadFailed"));
    } finally {
      if (isMountedRef.current && requestId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [t]);

  useEffect(() => {
    loadTeachers();
  }, [loadTeachers]);

  // FIX #2: The original useFocusEffect ran on the very first focus (mount),
  // causing a double-fetch immediately after the useEffect above.
  // We skip the first focus with a ref so we only re-fetch when the user
  // actually navigates away and returns.
  const isFirstFocusRef = useRef(true);

  useFocusEffect(
    useCallback(() => {
      if (isFirstFocusRef.current) {
        isFirstFocusRef.current = false;
        return;
      }

      const now     = Date.now();
      const isStale =
        !lastLoadedRef.current ||
        now - lastLoadedRef.current > STALE_THRESHOLD_MS;

      if (isStale) {
        loadTeachers(true);
      }
    }, [loadTeachers])
  );

  // ── Actions ─────────────────────────────────────────────────────────────────

  // The card opens the teacher's details; the pencil goes straight to edit.
  const handleOpen = useCallback(
    (teacher) => router.push(`/admin/teachers/detail?id=${teacher.id}`),
    [router]
  );

  const handleEdit = useCallback(
    (teacher) => router.push(`/admin/teachers/edit?id=${teacher.id}`),
    [router]
  );

  const handleAddTeacher = useCallback(
    () => router.push("/admin/teachers/add"),
    [router]
  );

  // FIX #3: handleDelete was missing isMountedRef and loadTeachers from its
  // dependency array. Adding them makes the closure correct and prevents
  // stale-closure bugs where the rollback state setter fires after unmount.
  const handleDelete = useCallback(
    (teacher) => {
      Alert.alert(
        t("teachers.delTitle"),
        t("teachers.delBody", { name: teacher.name }),
        [
          { text: t("common.cancel"), style: "cancel" },
          {
            text:  t("common.delete"),
            style: "destructive",
            onPress: async () => {
              // Optimistic removal
              setAllTeachers((prev) => prev.filter((t) => t.id !== teacher.id));

              try {
                await TeacherService.delete(teacher.id);

                if (isMountedRef.current) {
                  Alert.alert(
                    t("teachers.deletedTitle"),
                    t("teachers.delDone", { name: teacher.name })
                  );
                }
              } catch (err) {
                // Roll back on failure
                if (isMountedRef.current) {
                  setAllTeachers((prev) => {
                    const exists = prev.some((t) => t.id === teacher.id);
                    return exists ? prev : [...prev, teacher];
                  });

                  const message =
                    err.response?.data?.message ||
                    errorText(t, err, "teachers.errDelete");

                  Alert.alert(t("teachers.errTitle"), message);
                }
              }
            },
          },
        ]
      );
    },
    // FIX #3: dependency array was empty [] — added missing deps
    [t]
  );

  /**
   * A password shown on screen, with a way to copy it. The web shows it in a
   * toast that does not time out, only when the email did not carry it
   * (TeachersPage.tsx:128-148, 162-183); the phone does the same in an alert.
   */
  const showResult = useCallback((title, message, password) => {
    Alert.alert(title, message, password
      ? [
          { text: t("teacherMore.copyPassword"), onPress: () => { Clipboard.setStringAsync(password).catch(() => {}); } },
          { text: t("common.ok") },
        ]
      : [{ text: t("common.ok") }]);
  }, [t]);

  // Reset password — POST /admin/teachers/:id/reset-password
  // (admin.routes.js:1408, teachers.manage). Online only.
  const handleReset = useCallback((teacher) => {
    Alert.alert(
      t("teacherMore.resetTitle"),
      t("teacherMore.resetBody", { name: teacher.name }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("teacherMore.resetPassword"),
          style: "destructive",
          onPress: async () => {
            if (!(await requireOnline(t))) return;
            try {
              const res = await TeacherService.resetPassword(teacher.id);
              showResult(
                t("teacherMore.passwordReset"),
                res.emailSent
                  ? t("teacherMore.resetEmailed")
                  : res.tempPassword
                    ? t("teacherMore.resetPasswordShown", { password: res.tempPassword })
                    : t("teacherMore.resetNoPassword"),
                res.emailSent ? null : res.tempPassword
              );
            } catch (err) {
              Alert.alert(t("teacherMore.errResetPassword"), needsInternetFailureText(t, err, "teacherMore.tryAgain"));
            }
          },
        },
      ]
    );
  }, [t, showResult]);

  // Restore — POST /admin/teachers with name + email, no id (admin.routes.js
  // :1153, the dormant account is reactivated). Online only.
  const handleRestore = useCallback((teacher) => {
    Alert.alert(
      t("teacherMore.restoreConfirm"),
      t("teacherMore.restoreBody", { name: teacher.name }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("teacherMore.restore"),
          onPress: async () => {
            if (!(await requireOnline(t))) return;
            try {
              const res = await TeacherService.restore(teacher);
              showResult(
                t("teacherMore.restored"),
                res.emailSent
                  ? t("teacherMore.restoredEmailed")
                  : res.tempPassword
                    ? t("teacherMore.restoredPassword", { password: res.tempPassword })
                    : t("teacherMore.restoredNoPassword"),
                res.emailSent ? null : res.tempPassword
              );
              await Promise.all([loadServer(status), loadTeachers(true)]);
            } catch (err) {
              Alert.alert(t("teacherMore.errRestore"), needsInternetFailureText(t, err, "teacherMore.tryAgain"));
            }
          },
        },
      ]
    );
  }, [t, showResult, loadServer, loadTeachers, status]);

  // ── FlatList helpers ────────────────────────────────────────────────────────

  const keyExtractor = useCallback((item) => String(item.id), []);

  const renderItem = useCallback(
    ({ item }) => (
      <TeacherCard
        teacher={item}
        onOpen={handleOpen}
        onEdit={handleEdit}
        onDelete={handleDelete}
        onReset={handleReset}
        onRestore={handleRestore}
      />
    ),
    [handleOpen, handleEdit, handleDelete, handleReset, handleRestore]
  );

  // FIX #4: ListHeaderComponent was memoised on allTeachers.length and stats,
  // but stats is already derived from allTeachers so this was a double-dep.
  // Simplified to depend on stats only, which already captures the length.
  const ListHeaderComponent = useMemo(
    () =>
      status === "active" && stats.total > 0 ? (
        <>
          <StatsBanner stats={stats} />
          <View style={{ height: 12 }} />
        </>
      ) : null,
    [stats, status]
  );

  const ListEmptyComponent = useMemo(
    () => {
      if (status === "active") {
        return <EmptyState showOnlyUnassigned={showOnlyUnassigned} onAdd={handleAddTeacher} />;
      }
      if (serverState.loading) {
        return <ActivityIndicator style={styles.serverSpinner} color={ACCENT.violet.solid} />;
      }
      if (serverState.error) {
        return <ErrorBanner message={serverState.error} onRetry={() => loadServer(status)} />;
      }
      return (
        <View style={styles.emptyState}>
          <Text style={styles.emptyTitle}>
            {status === "inactive" ? t("teacherMore.noneInactive") : t("teachers.none")}
          </Text>
          {status === "inactive" && (
            <Text style={styles.emptySubtitle}>{t("teacherMore.noneInactiveHint")}</Text>
          )}
        </View>
      );
    },
    [showOnlyUnassigned, handleAddTeacher, status, serverState, loadServer, t]
  );

  // FIX #5: ListFooterComponent was re-created on every render because
  // useMemo had no dependency array entry — it was []. A plain constant
  // outside the component is cheaper and avoids even the memo overhead.
  // Moved to a module-level constant below.

  // ── Loading state ───────────────────────────────────────────────────────────

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#4F46E5" />
        <Text style={styles.loadingText}>{t("teachers.loading")}</Text>
      </View>
    );
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor="#F9FAFB" />

      {/* HEADER */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backButton}
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-back" size={24} color={COLORS.text} />
        </TouchableOpacity>

        <HeaderIcon style={styles.headerIcon} />

        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle}>{t("teachers.title")}</Text>
          <Text style={styles.headerSubtitle}>
            {stats.total}{" "}
            {stats.total === 1 ? t("teachers.singular") : t("teachers.plural")}
            {stats.unassigned > 0 ? t("teachers.headerUnassigned", { count: stats.unassigned }) : ""}
          </Text>
        </View>

        <TouchableOpacity
          style={styles.addButton}
          onPress={handleAddTeacher}
          activeOpacity={0.7}
        >
          <Ionicons name="add" size={24} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      {/* STATUS — Active / Inactive / All, as the web (TeachersPage.tsx:62-66) */}
      <View style={styles.filterRow}>
        {STATUS_OPTIONS.map((o) => {
          const on = status === o.value;
          return (
            <TouchableOpacity
              key={o.value}
              style={[styles.filterChip, on && styles.filterChipActive]}
              onPress={() => setStatus(o.value)}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
            >
              <Text style={[styles.filterChipText, on && styles.filterChipTextActive]}>{t(o.labelKey)}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      {status !== "active" && (
        <Text style={styles.serverNote}>{t("teacherMore.serverListNote")}</Text>
      )}

      {/* FILTER CHIPS */}
      {status === "active" && (
      <View style={styles.filterRow}>
        <TouchableOpacity
          style={[styles.filterChip, !showOnlyUnassigned && styles.filterChipActive]}
          onPress={() => setShowOnlyUnassigned(false)}
          activeOpacity={0.7}
        >
          <Text style={[styles.filterChipText, !showOnlyUnassigned && styles.filterChipTextActive]}>
            {t("teachers.filterAll", { count: stats.total })}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.filterChip, showOnlyUnassigned && styles.filterChipActive]}
          onPress={() => setShowOnlyUnassigned(true)}
          activeOpacity={0.7}
        >
          <Text style={[styles.filterChipText, showOnlyUnassigned && styles.filterChipTextActive]}>
            {t("teachers.filterUnassigned", { count: stats.unassigned })}
          </Text>

          {stats.unassigned > 0 && !showOnlyUnassigned && (
            <View style={styles.filterBadge}>
              <Text style={styles.filterBadgeText}>{stats.unassigned}</Text>
            </View>
          )}
        </TouchableOpacity>
      </View>
      )}

      {/* ERROR BANNER */}
      {!!error && (
        <ErrorBanner message={error} onRetry={() => loadTeachers()} />
      )}

      {/* TEACHER LIST */}
      <FlatList
        data={teachers}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        ListHeaderComponent={ListHeaderComponent}
        ListEmptyComponent={ListEmptyComponent}
        ListFooterComponent={LIST_FOOTER}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { loadTeachers(true); loadServer(status); }}
            tintColor="#4F46E5"
            colors={["#4F46E5"]}
          />
        }
      />
    </View>
  );
}

// Module-level constant — avoids re-creating the footer view on every render
const LIST_FOOTER = <View style={{ height: 32 }} />;

// ─────────────────────────────────────────────────────────────────────────────
// STYLES
// ─────────────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container:   { flex: 1, backgroundColor: "#F9FAFB" },
  centered:    { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#F9FAFB" },
  loadingText: { marginTop: 12, fontSize: 14, color: "#6B7280", fontWeight: "500" },
  scrollContent: { paddingBottom: 40 },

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
  backButton: {
    width:           40,
    height:          40,
    borderRadius:    12,
    backgroundColor: COLORS.border,
    alignItems:      "center",
    justifyContent:  "center",
  },
  headerIcon:     { marginLeft: 12, marginRight: 0 },
  headerCenter:   { flex: 1, marginLeft: 12, marginRight: 8 },
  headerTitle:    { fontSize: 20, fontWeight: "700", color: COLORS.text },
  headerSubtitle: { fontSize: 13, color: COLORS.textSecondary, marginTop: 2 },
  addButton: {
    width:           40,
    height:          40,
    borderRadius:    12,
    backgroundColor: "#4F46E5",
    alignItems:      "center",
    justifyContent:  "center",
  },

  errorBanner: {
    flexDirection:   "row",
    alignItems:      "center",
    backgroundColor: "#FEE2E2",
    marginHorizontal: 20,
    marginTop:       16,
    padding:         12,
    borderRadius:    10,
    gap:             8,
  },
  errorText: { flex: 1, fontSize: 13, color: "#991B1B", fontWeight: "500" },
  retryText:  { fontSize: 13, color: "#DC2626", fontWeight: "700" },

  filterRow: {
    flexDirection:   "row",
    paddingHorizontal: 20,
    marginTop:       16,
    marginBottom:    4,
    gap:             8,
  },
  filterChip: {
    flexDirection:   "row",
    alignItems:      "center",
    backgroundColor: "#FFFFFF",
    borderWidth:     1,
    borderColor:     "#E5E7EB",
    borderRadius:    20,
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap:             6,
  },
  filterChipActive:     { backgroundColor: "#4F46E5", borderColor: "#4F46E5" },
  filterChipText:       { fontSize: 13, fontWeight: "600", color: "#6B7280" },
  filterChipTextActive: { color: "#FFFFFF" },
  filterBadge: {
    backgroundColor:  "#EF4444",
    borderRadius:     8,
    paddingHorizontal: 5,
    paddingVertical:  1,
    minWidth:         18,
    alignItems:       "center",
  },
  filterBadgeText: { color: "#FFFFFF", fontSize: 10, fontWeight: "700" },

  statsBanner: {
    flexDirection:   "row",
    alignItems:      "center",
    justifyContent:  "center",
    paddingVertical: 12,
    borderBottomWidth: 1,
    ...tileShell("teachers"),
    gap:             24,
  },
  statItem:   { alignItems: "center" },
  statNumber: { fontSize: 18, fontWeight: "700", color: ACCENT.violet.deep },
  statLabel:  { fontSize: 11, color: COLORS.textSecondary, fontWeight: "500", marginTop: 1 },
  statDivider:{ width: 1, height: 24, backgroundColor: COLORS.border },

  card: {
    flexDirection:   "row",
    alignItems:      "center",
    backgroundColor: ACCENT.violet.wash,
    borderRadius:    14,
    padding:         14,
    marginHorizontal: 20,
    marginBottom:    8,
    borderWidth:     1,
    borderColor:     COLORS.border,
    borderLeftWidth: 3,
    borderLeftColor: ACCENT.violet.base,
  },
  cardIcon: {
    width:           44,
    height:          44,
    borderRadius:    12,
    backgroundColor: ACCENT.violet.solid,
    alignItems:      "center",
    justifyContent:  "center",
    marginRight:     12,
    flexShrink:      0,
  },
  cardInfo:     { flex: 1, marginRight: 8 },
  teacherName:  { fontSize: 15, fontWeight: "700", color: COLORS.text },
  teacherEmail: { fontSize: 12, color: COLORS.textSecondary, marginTop: 1 },
  teacherStaffNo:      { fontSize: 12, color: COLORS.text, marginTop: 1, fontWeight: "600" },
  teacherStaffNoMuted: { color: COLORS.textSecondary, fontWeight: "400", fontStyle: "italic" },
  metaRow: {
    flexDirection: "row",
    flexWrap:      "wrap",
    gap:           6,
    marginTop:     8,
  },
  metaChip: {
    flexDirection:   "row",
    alignItems:      "center",
    gap:             4,
    borderRadius:    6,
    borderWidth:     1,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  metaChipSubject:   { backgroundColor: accentBadge("slate").bg, borderColor: accentBadge("slate").border },
  metaChipClass:     { backgroundColor: accentBadge("indigo").bg, borderColor: accentBadge("indigo").border },
  metaChipText:      { fontSize: 11, fontWeight: "600", color: accentBadge("slate").text },
  metaChipClassText: { color: accentBadge("indigo").text },
  warningChip: {
    flexDirection:   "row",
    alignItems:      "center",
    gap:             4,
    backgroundColor: statusBadge("warning").bg,
    borderColor:     statusBadge("warning").border,
    borderWidth:     1,
    borderRadius:    6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  warningChipText: { fontSize: 11, fontWeight: "600", color: statusBadge("warning").text },
  cardActions: {
    flexDirection: "row",
    alignItems:    "center",
    gap:           4,
    flexShrink:    0,
  },
  actionButton: { padding: 6 },
  cardInactive: { backgroundColor: COLORS.surface, borderLeftColor: COLORS.border },
  statusChip: {
    borderRadius: 6, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 4,
  },
  statusChipOn:      { backgroundColor: statusBadge("success").bg, borderColor: statusBadge("success").border },
  statusChipOff:     { backgroundColor: statusBadge("error").bg, borderColor: statusBadge("error").border },
  statusChipText:    { fontSize: 11, fontWeight: "600" },
  statusChipTextOn:  { color: statusBadge("success").text },
  statusChipTextOff: { color: statusBadge("error").text },
  serverNote:    { fontSize: 12, color: COLORS.textSecondary, paddingHorizontal: 20, marginTop: 8 },
  serverSpinner: { marginTop: 40 },

  emptyState: {
    alignItems:      "center",
    justifyContent:  "center",
    paddingVertical: 60,
    paddingHorizontal: 40,
  },
  emptyIconWrap: { marginBottom: 8 },
  emptyTitle:    { fontSize: 16, fontWeight: "600", color: COLORS.text, marginTop: 8 },
  emptyTitleSuccess: { color: SEMANTIC.success.text },
  emptySubtitle: { fontSize: 13, color: COLORS.textSecondary, marginTop: 4, textAlign: "center", lineHeight: 18 },
  emptyButton: {
    flexDirection:   "row",
    alignItems:      "center",
    backgroundColor: ACCENT.violet.wash,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius:    10,
    marginTop:       20,
    gap:             8,
  },
  emptyButtonText: { fontSize: 14, fontWeight: "600", color: ACCENT.violet.deep },
});
import { useTranslation } from "../../../src/i18n/useTranslation";
