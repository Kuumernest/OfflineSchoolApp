// app/admin/timetable/index.js
"use strict";

import React, {
  useEffect, useState, useCallback, useMemo, useRef,
} from "react";
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  ActivityIndicator, Alert, RefreshControl, StatusBar,
} from "react-native";
import { useRouter, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { getDatabase }    from "../../../src/db/database";
import { ClassService }   from "../../../src/services/class.service";
import { PeriodsService } from "../../../src/services/periods.service";
import { SubjectService } from "../../../src/services/subject.service";
import timetableService, {
  pushUnsyncedTimetableSlots,
  syncTimetableFromServer,
}                         from "../../../src/services/timetableService";

// ✅ canonicalDay and VALID_DAYS now live in timetableMappers — import from there
import {
  canonicalDay,
  VALID_DAYS,
}                         from "../../../src/utils/timetableMappers";

import { useTranslation } from "../../../src/i18n/useTranslation";

import SlotEditorModal from "./components/SlotEditorModal";
import {
  teacherWorkload, WORKLOAD_SHOWN, WORKLOAD_HEAVY, findGaps, GAPS_SHOWN,
  buildTimetablePrintHtml,
} from "../../../src/utils/timetableInsights";
import { errorText } from "../../../src/utils/appError";
import { printDocument, shareDocument } from "../../../src/services/document.service";
import {
  COLORS, ACCENT, SEMANTIC, TONE_EDGE, levelAccent, categoryAccent,
} from "../../../src/theme/colors";
import { HeaderIcon, IconSquare } from "../../../src/components/Tinted";

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * DAYS uses the canonical uppercase 3-letter keys that match the Mongoose enum
 * ("MON", "TUE" … "SUN") and what timetableService stores in SQLite after the
 * repairLegacyDayNames migration.
 *
 * The label field is for display only.
 */
const DAYS = [
  { key: "MON", labelKey: "timetable.mon" },
  { key: "TUE", labelKey: "timetable.tue" },
  { key: "WED", labelKey: "timetable.wed" },
  { key: "THU", labelKey: "timetable.thu" },
  { key: "FRI", labelKey: "timetable.fri" },
];

/** Full day names for the printed sheet's columns (web DAY_LABEL_KEYS). */
const DAY_FULL_KEYS = {
  MON: "timetable.monday",
  TUE: "timetable.tuesday",
  WED: "timetable.wednesday",
  THU: "timetable.thursday",
  FRI: "timetable.friday",
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Resolves a display name for a slot's related entity (subject / teacher).
 */
const resolveName = (slot, { objectKey, nameKey, idKey, altIdKey }, lookupMap) => {
  if (slot[nameKey] && typeof slot[nameKey] === "string") return slot[nameKey];
  if (slot[objectKey] && typeof slot[objectKey] === "object")
    return slot[objectKey].name || slot[objectKey].label || "";
  const id = slot[idKey] ? String(slot[idKey]).trim() : null;
  if (id && lookupMap?.has(id)) return lookupMap.get(id);
  if (altIdKey) {
    const altId = slot[altIdKey] ? String(slot[altIdKey]).trim() : null;
    if (altId && lookupMap?.has(altId)) return lookupMap.get(altId);
  }
  return "";
};

/** A slot's accent: its subject's colour, teal (timetable) with no subject. */
const slotAccent = (slot) => ACCENT[slot?.subjectName ? categoryAccent(slot.subjectName) : "teal"];

const getPeriodTime = (period) => ({
  start: period.startTime || period.starttime || "",
  end:   period.endTime   || period.endtime   || "",
});

// ─────────────────────────────────────────────────────────────────────────────

export default function AdminTimetableBuilder() {
  const router     = useRouter();
  const { t }      = useTranslation();
  // "Open in timetable" from the conflicts screen: which class to show and
  // which lesson to pick out.
  const params      = useLocalSearchParams();
  const paramClass  = typeof params.classId   === "string" ? params.classId   : null;
  const highlightId = typeof params.highlight === "string" ? params.highlight : null;
  const mountedRef = useRef(true);
  const initialLoadDoneRef = useRef(false);

  const selectedClassIdRef = useRef(null);

  const [classes,    setClasses]    = useState([]);
  const [periods,    setPeriods]    = useState([]);
  // The same periods with the breaks kept: the printed sheet shows break rows,
  // as the web grid does (web/src/pages/timetable/index.tsx:466-477).
  const [printPeriods, setPrintPeriods] = useState([]);
  const [slots,      setSlots]      = useState([]);
  // Every slot in the school, not just this class: teacher load is a
  // school-wide figure (web/src/pages/timetable/index.tsx:136-143).
  const [allSlots,   setAllSlots]   = useState([]);
  const [subjectMap, setSubjectMap] = useState(new Map());
  const [teacherMap, setTeacherMap] = useState(new Map());

  const [selectedClassId, setSelectedClassId] = useState(null);
  const [loading,         setLoading]         = useState(true);
  const [refreshing,      setRefreshing]       = useState(false);
  const [syncing,         setSyncing]          = useState(false);
  const [error,           setError]            = useState(null);
  const [unsyncedCount,   setUnsyncedCount]    = useState(0);

  const [modalVisible, setModalVisible] = useState(false);
  const [modalMode,    setModalMode]    = useState("create");
  const [selectedCell, setSelectedCell] = useState(null);
  const [selectedSlot, setSelectedSlot] = useState(null);

  // Keep ref in sync with state
  useEffect(() => {
    selectedClassIdRef.current = selectedClassId;
  }, [selectedClassId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // ── Unsynced count ──────────────────────────────────────────────────────────
  const refreshUnsyncedCount = useCallback(async () => {
    try {
      const db  = await getDatabase();
      const row = await db.getFirstAsync(
        `SELECT COUNT(*) AS count
         FROM   timetable
         WHERE  (_synced = 0 OR _synced IS NULL)
           AND  (deleted_at IS NULL OR deleted_at = '')`
      ).catch(() => null);
      if (mountedRef.current) setUnsyncedCount(row?.count ?? 0);
    } catch { /* non-fatal */ }
  }, []);

  // ── Lookup maps ─────────────────────────────────────────────────────────────
  const buildLookupMaps = useCallback(async (db) => {
    let newSubjectMap = new Map();
    let newTeacherMap = new Map();

    const resolvePkCol = (cols) =>
      (cols || []).find((c) => c.pk === 1)?.name
      || (cols || []).find((c) => c.name === "_id")?.name
      || (cols || []).find((c) => c.name === "id")?.name
      || null;

    // ── Subjects ──────────────────────────────────────────────────────────
    try {
      const cols  = await db.getAllAsync(`PRAGMA table_info(subjects)`).catch(() => []);
      const pkCol = resolvePkCol(cols);

      if (pkCol) {
        const readSubjects = async () =>
          db.getAllAsync(
            `SELECT ${pkCol} AS pk, name
             FROM   subjects
             WHERE  (deleted_at IS NULL OR deleted_at = '')
               AND  name IS NOT NULL AND name != ''`
          ).catch(() => []);

        let rows = await readSubjects();

        if (!rows.length) {
          console.warn("[timetable] subjectMap empty — syncing subjects from server…");
          try {
            await SubjectService.getAll();
            rows = await readSubjects();
          } catch (syncErr) {
            console.warn("[timetable] Subject sync failed:", syncErr.message);
          }
        }

        rows.forEach((s) => {
          if (s.pk && s.name) newSubjectMap.set(String(s.pk).trim(), s.name);
        });
        console.log(`🗂️ subjectMap: ${newSubjectMap.size} entries`);
      }
    } catch (err) {
      console.warn("[timetable] buildLookupMaps subjects error:", err.message);
    }

    // ── Teachers ──────────────────────────────────────────────────────────
    try {
      const cols  = await db.getAllAsync(`PRAGMA table_info(users)`).catch(() => []);
      const pkCol = resolvePkCol(cols);

      if (pkCol) {
        const rows = await db.getAllAsync(
          `SELECT ${pkCol} AS pk, name
           FROM   users
           WHERE  LOWER(role) = 'teacher'
             AND  (deleted_at IS NULL OR deleted_at = '')
             AND  name IS NOT NULL AND name != ''`
        ).catch(() => []);

        rows.forEach((t) => {
          if (t.pk && t.name) newTeacherMap.set(String(t.pk).trim(), t.name);
        });
        console.log(`🗂️ teacherMap: ${newTeacherMap.size} entries`);
      }
    } catch (err) {
      console.warn("[timetable] buildLookupMaps teachers error:", err.message);
    }

    return { newSubjectMap, newTeacherMap };
  }, []);

  // ── Load slots for selected class ───────────────────────────────────────────
  const loadSlots = useCallback(async () => {
    if (!selectedClassIdRef.current) {
      setSlots([]);
      return;
    }
    try {
      const data = await timetableService.getByClass(selectedClassIdRef.current);
      if (mountedRef.current) setSlots(data || []);
      await refreshUnsyncedCount();
    } catch (err) {
      console.error("loadSlots failed:", err);
      if (mountedRef.current) Alert.alert(t("ttAdmin.errorTitle"), t("ttAdmin.loadSlotsFailed"));
    }
  }, [refreshUnsyncedCount, t]);

  // ── Every slot in the school, for the teacher-load panel ────────────────────
  // `pull` asks the server for the whole school first (GET /admin/timetable
  // with no classId — what web fetchSlots({ schoolId }) reads); without a
  // signal, or after a local edit, the phone's own copy answers.
  const loadAllSlots = useCallback(async (pull = false) => {
    try {
      if (pull) await syncTimetableFromServer();
      const rows = await timetableService.getAll();
      if (mountedRef.current) setAllSlots(rows || []);
    } catch (err) {
      console.warn("[timetable] loadAllSlots failed:", err.message);
    }
  }, []);

  // ── Full initial load ───────────────────────────────────────────────────────
  const loadInitialData = useCallback(async (isRefresh = false) => {
    try {
      if (isRefresh) setRefreshing(true);
      else           setLoading(true);
      setError(null);

      if (isRefresh) {
        try {
          setSyncing(true);
          await pushUnsyncedTimetableSlots();
        } catch (err) {
          console.warn("pushUnsyncedTimetableSlots failed:", err.message);
        } finally {
          if (mountedRef.current) setSyncing(false);
        }
      }

      const db = await getDatabase();

      const [classRows, periodRows] = await Promise.all([
        ClassService.getAll(false),
        PeriodsService.getAll(false),
      ]);

      const { newSubjectMap, newTeacherMap } = await buildLookupMaps(db);

      if (!mountedRef.current) return;

      const activeClasses = (classRows || []).filter(
        (c) => c.isActive !== 0 && c.isActive !== false
      );

      const sortedActive = (periodRows || [])
        .filter((p) => p.isActive !== 0 && p.isActive !== false)
        .sort((a, b) => {
          const ao = a.sortOrder ?? a.sortorder ?? a.periodNumber ?? 0;
          const bo = b.sortOrder ?? b.sortorder ?? b.periodNumber ?? 0;
          return ao - bo;
        });
      const activePeriods = sortedActive.filter((p) => !p.isbreak && !p.isBreak);

      setClasses(activeClasses);
      setPeriods(activePeriods);
      setPrintPeriods(sortedActive);
      setSubjectMap(newSubjectMap);
      setTeacherMap(newTeacherMap);

      if (paramClass && activeClasses.some((c) => c.id === paramClass)) {
        selectedClassIdRef.current = paramClass;
        setSelectedClassId(paramClass);
      } else if (activeClasses.length > 0 && !selectedClassIdRef.current) {
        setSelectedClassId(activeClasses[0].id);
      }

      await refreshUnsyncedCount();
      await loadAllSlots(true);
    } catch (err) {
      console.error("loadInitialData failed:", err);
      if (mountedRef.current) setError(t("ttAdmin.loadConfigFailed"));
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
        initialLoadDoneRef.current = true;
      }
    }
  }, [buildLookupMaps, refreshUnsyncedCount, loadAllSlots, t, paramClass]);

  // A second "Open in timetable" while this screen is already mounted.
  useEffect(() => {
    if (paramClass && initialLoadDoneRef.current && classes.some((c) => c.id === paramClass)) {
      setSelectedClassId(paramClass);
    }
  }, [paramClass, classes]);

  // ── Boot ────────────────────────────────────────────────────────────────────
  useEffect(() => {
    loadInitialData();
  }, []);

  // ── Focus effect ────────────────────────────────────────────────────────────
  useFocusEffect(
    useCallback(() => {
      if (!initialLoadDoneRef.current) return;

      const run = async () => {
        await loadSlots();
        await refreshUnsyncedCount();
        if (unsyncedCount > 0) {
          await loadInitialData(true);
        }
      };

      run().catch(console.warn);
    }, [loadSlots, refreshUnsyncedCount, unsyncedCount, loadInitialData])
  );

  // ── Re-load slots when selected class changes ───────────────────────────────
  useEffect(() => {
    if (selectedClassId) loadSlots();
  }, [selectedClassId]);

  // ── Rebuild lookup maps if any slot has a missing subject name ───────────────
  useEffect(() => {
    if (!slots.length) return;

    const rebuildIfNeeded = async () => {
      const missingSubject = slots.some((s) => {
        const sid = s.subjectId   ? String(s.subjectId).trim()   :
                    s.subject_id  ? String(s.subject_id).trim()  : null;
        return sid && !subjectMap.has(sid);
      });

      if (missingSubject) {
        console.log("[timetable] Detected missing subject names — rebuilding lookup maps…");
        try {
          const db = await getDatabase();
          const { newSubjectMap, newTeacherMap } = await buildLookupMaps(db);
          if (mountedRef.current) {
            setSubjectMap(newSubjectMap);
            setTeacherMap(newTeacherMap);
          }
        } catch (err) {
          console.warn("[timetable] Lookup map rebuild failed:", err.message);
        }
      }
    };

    rebuildIfNeeded();
  }, [slots]);

  // ── Handlers ────────────────────────────────────────────────────────────────
  const handleRefresh = useCallback(async () => {
    await loadInitialData(true);
    if (selectedClassIdRef.current) await loadSlots();
  }, [loadInitialData, loadSlots]);

  const handleManualSync = useCallback(async () => {
    if (syncing) return;
    try {
      setSyncing(true);
      await pushUnsyncedTimetableSlots();

      if (selectedClassIdRef.current) {
        await syncTimetableFromServer(selectedClassIdRef.current);
        await loadSlots();
      }
      await loadAllSlots(true);

      await refreshUnsyncedCount();
      if (mountedRef.current) Alert.alert(t("ttAdmin.syncedTitle"), t("ttAdmin.syncedBody"));
    } catch (err) {
      Alert.alert(t("ttAdmin.syncFailedTitle"), errorText(t, err, "ttAdmin.syncFailedBody"));
    } finally {
      if (mountedRef.current) setSyncing(false);
    }
  }, [syncing, loadSlots, loadAllSlots, refreshUnsyncedCount, t]);

  // ── Derived data ─────────────────────────────────────────────────────────────
  const selectedClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) || null,
    [classes, selectedClassId]
  );

  /**
   * Builds a Map keyed by "DAY|periodId" for O(1) grid cell lookup.
   *
   * canonicalDay is now imported from timetableMappers and returns
   * "MON", "TUE" etc. — matching the DAYS[].key values above.
   */
  const slotMap = useMemo(() => {
    const map = new Map();

    slots.forEach((s) => {
      // Accept both camelCase (JS objects from service) and snake_case (raw SQLite rows)
      const rawDay    = s.dayOfWeek   ?? s.day_of_week   ?? null;
      const rawPeriod = s.periodId    ?? s.period_id      ?? null;

      // canonicalDay returns "MON","TUE" … or null if unresolvable
      const dayKey    = rawDay    ? canonicalDay(rawDay)          : null;
      const periodKey = rawPeriod ? String(rawPeriod).trim()      : null;

      if (!dayKey || !periodKey) {
        console.warn(
          "[timetable] slotMap: skipping slot — missing day or period",
          { id: s._id || s.id, rawDay, rawPeriod }
        );
        return;
      }

      // Normalise IDs — trim whitespace so map lookups never silently miss
      const rawSubjectId =
        (s.subjectId  ? String(s.subjectId).trim()  : null) ||
        (s.subject_id ? String(s.subject_id).trim() : null) ||
        null;

      const rawTeacherId =
        (s.teacherId  ? String(s.teacherId).trim()  : null) ||
        (s.teacher_id ? String(s.teacher_id).trim() : null) ||
        null;

      const subjectName =
        (rawSubjectId && subjectMap.get(rawSubjectId)) ||
        resolveName(s, {
          objectKey: "subject",
          nameKey:   "subjectName",
          idKey:     "subjectId",
          altIdKey:  "subject_id",
        }, subjectMap) ||
        "—";

      const teacherName =
        (rawTeacherId && teacherMap.get(rawTeacherId)) ||
        resolveName(s, {
          objectKey: "teacher",
          nameKey:   "teacherName",
          idKey:     "teacherId",
          altIdKey:  "teacher_id",
        }, teacherMap) ||
        "—";

      map.set(`${dayKey}|${periodKey}`, {
        ...s,
        dayOfWeek:   dayKey,     // always canonical "MON","TUE" etc.
        periodId:    periodKey,
        subjectName,
        teacherName,
      });
    });

    return map;
  }, [slots, subjectMap, teacherMap]);

  /**
   * day.key is already canonical ("MON" etc.) — lookup is direct and O(1).
   */
  /**
   * The highlighted lesson's cell. Found from the raw rows, not slotMap: when
   * a class is booked twice in one period the map shows only one of the two,
   * and the highlighted one may be the one it hid.
   */
  const highlightSlot = useMemo(() => {
    if (!highlightId) return null;
    return slots.find((s) => String(s._id || s.id) === highlightId) || null;
  }, [slots, highlightId]);

  const highlightKey = highlightSlot
    ? `${canonicalDay(highlightSlot.dayOfWeek ?? highlightSlot.day_of_week)}|${String(highlightSlot.periodId ?? highlightSlot.period_id).trim()}`
    : null;

  const getSlot = useCallback(
    (dayOfWeek, periodId) => slotMap.get(`${dayOfWeek}|${periodId}`) || null,
    [slotMap]
  );

  // Lessons per teacher across the school, busiest first — the web's counting
  // (web/src/services/timetable.service.ts:313-331). The name is the teacher's
  // as the phone knows it, as the web uses the slot's populated teacher.
  const workload = useMemo(
    () => teacherWorkload(allSlots, (id, s) =>
      teacherMap.get(id) || s?.teacherName || s?.teacher?.name || t("ttMore.unknownTeacher")),
    [allSlots, teacherMap, t]
  );

  // This class's empty teaching periods — the web's rule (timetable.service.ts:
  // 338-350): every school day × every period, breaks skipped. `periods` here
  // already holds the active non-break periods.
  const gaps = useMemo(
    () => findGaps((day, periodId) => slotMap.has(`${day}|${periodId}`), DAYS.map((d) => d.key), periods),
    [slotMap, periods]
  );

  // ── Print ───────────────────────────────────────────────────────────────────
  // What the web prints from this page (window.print(), web/src/pages/
  // timetable/index.tsx:392): the class's week, then the unfilled periods and
  // the teacher load. Built from the phone's own copy, so it prints offline.
  const handlePrint = useCallback(() => {
    if (!selectedClass) return;
    const html = buildTimetablePrintHtml({
      title:   `${t("timetable.title")} — ${selectedClass.name}`,
      days:    DAYS.map((d) => ({ key: d.key, label: t(DAY_FULL_KEYS[d.key]), short: t(d.labelKey) })),
      periods: printPeriods,
      lessonAt: (day, periodId) => getSlot(day, periodId),
      gaps,
      workload,
      labels: {
        period:      t("periods.period"),
        break:       t("timetable.break"),
        unfilled:    t("timetable.unfilled"),
        noGaps:      t("ttMore.noGaps"),
        gapsCount:   t("ttMore.gapsCount", { count: gaps.length }),
        gapsMore:    t("ttMore.gapsMore", { count: gaps.length - GAPS_SHOWN }),
        teacherLoad: t("timetable.teacherLoad"),
        blurb:       t("timetable.blurb"),
        nothingYet:  t("timetable.nothingYet"),
      },
    });
    const share = async () => {
      try {
        const { uri, shared } = await shareDocument(html, `${t("timetable.title")} — ${selectedClass.name}`);
        if (!shared) Alert.alert(t("ttMore.pdfSaved"), t("ttMore.savedTo", { uri }));
      } catch (err) {
        Alert.alert(t("ttAdmin.errorTitle"), errorText(t, err, "ttMore.printFailed"));
      }
    };
    const print = async () => {
      try { await printDocument(html); } catch (err) {
        Alert.alert(t("ttAdmin.errorTitle"), errorText(t, err, "ttMore.printFailed"));
      }
    };
    Alert.alert(t("ttMore.printTitle"), t("ttMore.printBody"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("ttMore.sharePdf"), onPress: share },
      { text: t("common.print"), onPress: print },
    ]);
  }, [selectedClass, printPeriods, getSlot, gaps, workload, t]);

  const openCreateModal = useCallback((dayOfWeek, period) => {
    setModalMode("create");
    setSelectedSlot(null);
    setSelectedCell({ dayOfWeek, period });
    setModalVisible(true);
  }, []);

  const openEditModal = useCallback((slot, dayOfWeek, period) => {
    setModalMode("edit");
    setSelectedSlot(slot);
    setSelectedCell({ dayOfWeek, period });
    setModalVisible(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalVisible(false);
    setSelectedSlot(null);
    setSelectedCell(null);
  }, []);

  const handleSaveSlot = useCallback(async ({
    subjectId, teacherId, room, dayOfWeek, periodId, force = false,
  }) => {
    // The editor may have moved the lesson to a free period before saving.
    const day    = dayOfWeek ?? selectedCell.dayOfWeek;
    const period = periodId  ?? selectedCell.period.id;
    try {
      if (modalMode === "edit" && selectedSlot) {
        const slotId = selectedSlot._id || selectedSlot.id;
        if (!slotId) throw new Error("Cannot update slot — missing id");

        await timetableService.updateSlot(slotId, {
          classId:   selectedClassIdRef.current,
          subjectId,
          teacherId,
          dayOfWeek: day,   // already canonical "MON" etc.
          periodId:  period,
          room,
          force,
        });
      } else {
        await timetableService.createSlot({
          classId:   selectedClassIdRef.current,
          subjectId,
          teacherId,
          dayOfWeek: day,   // already canonical "MON" etc.
          periodId:  period,
          room,
          force,
        });
      }

      if (mountedRef.current) {
        closeModal();
        const db = await getDatabase();
        const { newSubjectMap, newTeacherMap } = await buildLookupMaps(db);
        if (mountedRef.current) {
          setSubjectMap(newSubjectMap);
          setTeacherMap(newTeacherMap);
        }
        await loadSlots();
        await loadAllSlots();
        if (mountedRef.current) Alert.alert(t("ttAdmin.savedTitle"), t("ttAdmin.savedBody"));
      }
    } catch (err) {
      // A conflict goes back to the editor, which shows it inline with fixes.
      if (err?.isConflict) throw err;
      console.error("handleSaveSlot failed:", err);
      Alert.alert(t("ttAdmin.saveFailedTitle"), errorText(t, err, "ttAdmin.saveFailedBody"));
    }
  }, [modalMode, selectedSlot, selectedCell, loadSlots, loadAllSlots, closeModal, buildLookupMaps, t]);

  const handleDeleteSlot = useCallback(async () => {
    if (!selectedSlot) return;

    Alert.alert(
      t("ttAdmin.removeTitle"),
      t("ttAdmin.removeBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text:  t("common.remove"),
          style: "destructive",
          onPress: async () => {
            try {
              const slotId = selectedSlot._id || selectedSlot.id;
              if (!slotId) throw new Error("Cannot delete slot — missing id");

              await timetableService.deleteSlot(slotId);

              if (mountedRef.current) {
                closeModal();
                await loadSlots();
                await loadAllSlots();
                if (mountedRef.current) Alert.alert(t("ttAdmin.removedTitle"), t("ttAdmin.removedBody"));
              }
            } catch (err) {
              Alert.alert(t("ttAdmin.errorTitle"), errorText(t, err, "ttAdmin.removeFailed"));
            }
          },
        },
      ]
    );
  }, [selectedSlot, loadSlots, loadAllSlots, closeModal, t]);

  // ── Render ───────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={ACCENT.teal.solid} />
        <Text style={styles.loadingText}>{t("ttAdmin.initializing")}</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor="#F9FAFB" />

      {/* ── Header ── */}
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
          <Text style={styles.headerTitle}>{t("ttAdmin.title")}</Text>
          <Text style={styles.headerSubtitle}>{t("ttAdmin.subtitle")}</Text>
        </View>

        <TouchableOpacity
          style={[styles.syncButton, unsyncedCount > 0 && styles.syncButtonPending]}
          onPress={handleManualSync}
          activeOpacity={0.7}
          disabled={syncing}
        >
          {syncing ? (
            <ActivityIndicator size="small" color={ACCENT.teal.solid} />
          ) : (
            <>
              <Ionicons
                name="cloud-upload-outline"
                size={20}
                color={unsyncedCount > 0 ? SEMANTIC.warning.text : ACCENT.teal.solid}
              />
              {unsyncedCount > 0 && (
                <View style={styles.syncBadge}>
                  <Text style={styles.syncBadgeText}>
                    {unsyncedCount > 99 ? "99+" : unsyncedCount}
                  </Text>
                </View>
              )}
            </>
          )}
        </TouchableOpacity>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={ACCENT.teal.solid}
            colors={[ACCENT.teal.solid]}
          />
        }
      >
        {/* ── Error banner ── */}
        {!!error && (
          <View style={styles.errorBanner}>
            <Ionicons name="alert-circle" size={18} color={SEMANTIC.error.icon} />
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity
              onPress={() => loadInitialData()}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={styles.retryText}>{t("common.retry")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* ── Unsynced banner ── */}
        {unsyncedCount > 0 && !syncing && (
          <TouchableOpacity
            style={styles.unsyncedBanner}
            onPress={handleManualSync}
            activeOpacity={0.8}
          >
            <Ionicons name="warning-outline" size={18} color={SEMANTIC.warning.icon} />
            <Text style={styles.unsyncedText}>
              {t("ttAdmin.unsyncedSlots", { count: unsyncedCount })}
            </Text>
            <Ionicons name="chevron-forward" size={16} color={SEMANTIC.warning.text} />
          </TouchableOpacity>
        )}

        {/* ── Syncing banner ── */}
        {syncing && (
          <View style={styles.syncingBanner}>
            <ActivityIndicator size="small" color={SEMANTIC.info.icon} />
            <Text style={styles.syncingText}>{t("ttAdmin.syncing")}</Text>
          </View>
        )}

        {/* ── Class selector ── */}
        <Text style={styles.sectionLabel}>{t("ttAdmin.selectClass")}</Text>

        {classes.length === 0 ? (
          <View style={styles.emptyBox}>
            <IconSquare icon="school-outline" accent="indigo" size={40} />
            <Text style={styles.emptyText}>{t("ttAdmin.noActiveClasses")}</Text>
          </View>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.classChipsScroll}
            contentContainerStyle={styles.classChipsContent}
          >
            {classes.map((cls) => {
              const isSelected = selectedClassId === cls.id;
              const level      = ACCENT[levelAccent(cls.level)];
              return (
                <TouchableOpacity
                  key={cls.id}
                  style={[
                    styles.classChip,
                    isSelected && { backgroundColor: level.wash, borderColor: level.base },
                  ]}
                  onPress={() => setSelectedClassId(cls.id)}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.classChipText, isSelected && { color: level.deep }]}>
                    {cls.name}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}

        {/* ── Period config hint ── */}
        <View style={styles.configBanner}>
          <Ionicons name="time-outline" size={18} color={ACCENT.teal.solid} />
          <Text style={styles.configBannerText}>
            {t("ttAdmin.periodsFromServer")}
          </Text>
          <TouchableOpacity onPress={() => router.push("/admin/periods")} activeOpacity={0.7}>
            <Text style={styles.configAction}>{t("ttAdmin.configure")}</Text>
          </TouchableOpacity>
        </View>

        {/* ── Grid ── */}
        {!selectedClassId ? (
          <View style={styles.emptyState}>
            <IconSquare icon="school-outline" accent="indigo" size={48} />
            <Text style={styles.emptyText}>{t("ttAdmin.selectClassAbove")}</Text>
          </View>
        ) : periods.length === 0 ? (
          <View style={styles.emptyState}>
            <IconSquare icon="hourglass-outline" accent="amber" size={48} />
            <Text style={styles.emptyText}>
              {t("ttAdmin.noActivePeriods")}
            </Text>
          </View>
        ) : (
          <View>
            <View style={styles.gridMetaRow}>
              <Text style={[styles.gridMetaTitle, { flex: 1, marginBottom: 0 }]}>
                {`${t("ttAdmin.editing")} `}
                <Text style={styles.highlightText}>{selectedClass?.name || ""}</Text>
              </Text>
              <TouchableOpacity
                style={styles.printButton}
                onPress={handlePrint}
                activeOpacity={0.7}
                accessibilityRole="button"
              >
                <Ionicons name="print-outline" size={16} color={ACCENT.teal.deep} />
                <Text style={styles.printButtonText}>{t("common.print")}</Text>
              </TouchableOpacity>
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} bounces={false}>
              <View>
                {/* Column headers */}
                <View style={styles.gridHeader}>
                  <View style={styles.periodHeaderCell}>
                    <Text style={styles.gridHeaderText}>{t("periods.period")}</Text>
                  </View>
                  {DAYS.map((day) => (
                    <View key={day.key} style={styles.dayHeaderCell}>
                      <Text style={styles.gridHeaderText}>{t(day.labelKey)}</Text>
                    </View>
                  ))}
                </View>

                {/* Rows */}
                {periods.map((period) => {
                  const { start, end } = getPeriodTime(period);
                  return (
                    <View key={period.id} style={styles.gridRow}>
                      {/* Period label */}
                      <View style={styles.periodCell}>
                        <Text style={styles.periodName} numberOfLines={1}>
                          {period.name}
                        </Text>
                        {(start || end) && (
                          <Text style={styles.periodTime}>
                            {start}{start && end ? " – " : ""}{end}
                          </Text>
                        )}
                      </View>

                      {/* Slot cells — day.key is "MON","TUE" etc. */}
                      {DAYS.map((day) => {
                        const cellKey     = `${day.key}|${period.id}`;
                        const highlighted = cellKey === highlightKey;
                        // The highlighted lesson opens itself, even where the
                        // grid shows its double-booked neighbour.
                        const slot    = highlighted && highlightSlot
                          ? {
                              ...getSlot(day.key, period.id),
                              ...highlightSlot,
                              dayOfWeek:   day.key,
                              periodId:    period.id,
                              subjectName: subjectMap.get(String(highlightSlot.subjectId)) || getSlot(day.key, period.id)?.subjectName,
                              teacherName: teacherMap.get(String(highlightSlot.teacherId)) || getSlot(day.key, period.id)?.teacherName,
                            }
                          : getSlot(day.key, period.id);
                        const pending = slot && slot._synced === 0;
                        const tint    = slot ? slotAccent(slot) : null;

                        return (
                          <TouchableOpacity
                            key={`${day.key}-${period.id}`}
                            style={[
                              styles.slotCell,
                              slot
                                ? pending ? styles.pendingSlot : styles.filledSlot
                                : styles.emptySlot,
                              tint && { backgroundColor: tint.wash, borderTopColor: tint.base },
                              // A slot in a listed conflict, outlined over its subject tint.
                              highlighted && styles.highlightSlot,
                            ]}
                            onPress={() =>
                              slot
                                ? openEditModal(slot, day.key, period)
                                : openCreateModal(day.key, period)
                            }
                            activeOpacity={0.7}
                          >
                            {slot ? (
                              <View style={styles.slotInner}>
                                <Text style={styles.subjectText} numberOfLines={2}>
                                  {slot.subjectName}
                                </Text>
                                <Text style={[styles.teacherText, { color: tint.deep }]} numberOfLines={1}>
                                  {slot.teacherName}
                                </Text>
                                {!!slot.room && (
                                  <Text style={styles.roomText} numberOfLines={1}>
                                    {t("ttAdmin.roomShort", { room: slot.room })}
                                  </Text>
                                )}
                                {pending && (
                                  <View style={styles.pendingDot}>
                                    <Ionicons
                                      name="cloud-offline-outline"
                                      size={10}
                                      color={SEMANTIC.warning.text}
                                    />
                                  </View>
                                )}
                              </View>
                            ) : (
                              <Ionicons name="add" size={20} color={COLORS.textMuted} />
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        )}

        {/* ── Unfilled periods (web/src/pages/timetable/index.tsx:527-561) ── */}
        {!!selectedClassId && periods.length > 0 && (
          <View style={styles.panel}>
            <View style={styles.panelHead}>
              <IconSquare icon="calendar-clear-outline" accent="teal" size={32} />
              <View style={{ flex: 1 }}>
                <Text style={styles.panelTitle}>{t("timetable.unfilled")}</Text>
                <Text style={styles.panelSub}>
                  {gaps.length === 0 ? t("ttMore.noGaps") : t("ttMore.gapsCount", { count: gaps.length })}
                </Text>
              </View>
            </View>
            {gaps.length > 0 && (
              <View style={styles.gapChips}>
                {gaps.slice(0, GAPS_SHOWN).map(({ day, period }) => (
                  <TouchableOpacity
                    key={`${day}-${period.id}`}
                    style={styles.gapChip}
                    onPress={() => openCreateModal(day, period)}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.gapChipText}>
                      {t(DAYS.find((d) => d.key === day).labelKey)} · {period.name}
                    </Text>
                  </TouchableOpacity>
                ))}
                {gaps.length > GAPS_SHOWN && (
                  <Text style={styles.panelSub}>{t("ttMore.gapsMore", { count: gaps.length - GAPS_SHOWN })}</Text>
                )}
              </View>
            )}
          </View>
        )}

        {/* ── Teacher load (web/src/pages/timetable/index.tsx:563-588) ── */}
        {!!selectedClassId && periods.length > 0 && (
          <View style={styles.panel}>
            <View style={styles.panelHead}>
              <IconSquare icon="people-outline" accent="teal" size={32} />
              <View style={{ flex: 1 }}>
                <Text style={styles.panelTitle}>{t("timetable.teacherLoad")}</Text>
                <Text style={styles.panelSub}>{t("timetable.blurb")}</Text>
              </View>
            </View>
            {workload.length === 0 ? (
              <Text style={styles.panelSub}>{t("timetable.nothingYet")}</Text>
            ) : (
              workload.slice(0, WORKLOAD_SHOWN).map((w) => {
                const heavy = w.slots > WORKLOAD_HEAVY;
                return (
                  <View key={w.teacherId} style={styles.loadRow}>
                    <Ionicons name="people-outline" size={14} color={ACCENT.teal.solid} />
                    <Text style={styles.loadName} numberOfLines={1}>{w.name}</Text>
                    <View style={[styles.loadBadge, heavy ? styles.loadBadgeHeavy : null]}>
                      <Text style={[styles.loadBadgeText, heavy ? styles.loadBadgeTextHeavy : null]}>
                        {w.slots}
                      </Text>
                    </View>
                  </View>
                );
              })
            )}
          </View>
        )}

        <View style={styles.bottomSpacer} />
      </ScrollView>

      {/* ── Slot editor modal ── */}
      {modalVisible && (
        <SlotEditorModal
          mode={modalMode}
          slot={selectedSlot}
          cell={selectedCell}
          classId={selectedClassId}
          onClose={closeModal}
          onSave={handleSaveSlot}
          onDelete={handleDeleteSlot}
        />
      )}
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container:   { flex: 1, backgroundColor: "#F9FAFB" },
  centered: {
    flex: 1, justifyContent: "center", alignItems: "center",
    backgroundColor: "#F9FAFB", gap: 12,
  },
  loadingText: { fontSize: 14, color: COLORS.textSecondary, fontWeight: "500" },

  scrollContent: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 40 },
  bottomSpacer:  { height: 40 },

  header: {
    flexDirection: "row", alignItems: "center",
    paddingHorizontal: 20, paddingTop: 60, paddingBottom: 16,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  backButton: {
    width: 40, height: 40, borderRadius: 12,
    backgroundColor: COLORS.page,
    alignItems: "center", justifyContent: "center",
  },
  headerIcon:     { marginLeft: 12, marginRight: 0 },
  headerCenter:   { flex: 1, marginLeft: 12 },
  headerTitle:    { fontSize: 20, fontWeight: "700", color: COLORS.text },
  headerSubtitle: { fontSize: 13, color: COLORS.textSecondary, marginTop: 2 },

  syncButton: {
    width: 40, height: 40, borderRadius: 12,
    backgroundColor: ACCENT.teal.wash,
    alignItems: "center", justifyContent: "center", marginLeft: 8,
  },
  syncButtonPending: { backgroundColor: SEMANTIC.warning.box },
  syncBadge: {
    position: "absolute", top: 4, right: 4,
    backgroundColor: ACCENT.amber.solid, borderRadius: 6,
    minWidth: 12, height: 12,
    alignItems: "center", justifyContent: "center", paddingHorizontal: 2,
  },
  syncBadgeText: { fontSize: 8, color: COLORS.onPrimary, fontWeight: "700" },

  errorBanner: {
    flexDirection: "row", alignItems: "center",
    backgroundColor: SEMANTIC.error.box, padding: 12, borderRadius: 10,
    marginBottom: 12, gap: 8,
  },
  errorText:  { flex: 1, fontSize: 13, color: SEMANTIC.error.text, fontWeight: "500" },
  retryText:  { fontSize: 13, fontWeight: "700", color: SEMANTIC.error.text },

  unsyncedBanner: {
    flexDirection: "row", alignItems: "center",
    backgroundColor: SEMANTIC.warning.box, padding: 12, borderRadius: 10,
    marginBottom: 12, gap: 8,
  },
  unsyncedText: { flex: 1, fontSize: 13, color: SEMANTIC.warning.text, fontWeight: "500" },

  syncingBanner: {
    flexDirection: "row", alignItems: "center",
    backgroundColor: SEMANTIC.info.bg, padding: 12, borderRadius: 10,
    marginBottom: 12, gap: 8,
  },
  syncingText: { flex: 1, fontSize: 13, color: SEMANTIC.info.text, fontWeight: "500" },

  configBanner: {
    flexDirection: "row", alignItems: "center",
    backgroundColor: ACCENT.teal.wash, padding: 12, borderRadius: 12,
    borderWidth: 1, borderColor: COLORS.border,
    borderLeftWidth: 3, borderLeftColor: ACCENT.teal.base,
    marginBottom: 20, gap: 8,
  },
  configBannerText: { flex: 1, fontSize: 12, color: ACCENT.teal.deep, fontWeight: "500" },
  configAction:     { fontSize: 12, fontWeight: "700", color: ACCENT.teal.deep },

  sectionLabel:  { fontSize: 14, fontWeight: "700", color: COLORS.text, marginBottom: 8 },
  gridMetaTitle: { fontSize: 14, fontWeight: "600", color: COLORS.textSecondary, marginBottom: 12 },
  highlightText: { color: COLORS.text, fontWeight: "700" },
  gridMetaRow:   { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 },
  printButton: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10,
    backgroundColor: ACCENT.teal.wash, borderWidth: 1, borderColor: ACCENT.teal.base,
  },
  printButtonText: { fontSize: 13, fontWeight: "700", color: ACCENT.teal.deep },

  classChipsScroll:  { marginBottom: 16, marginHorizontal: -20 },
  classChipsContent: { paddingHorizontal: 20 },
  classChip: {
    backgroundColor: COLORS.surface, paddingHorizontal: 16, paddingVertical: 8,
    borderRadius: 20, marginRight: 8, borderWidth: 1, borderColor: COLORS.border,
  },
  classChipText:       { fontSize: 13, fontWeight: "600", color: COLORS.textSecondary },

  gridHeader:       { flexDirection: "row", marginBottom: 6 },
  periodHeaderCell: { width: 110, padding: 8 },
  dayHeaderCell:    { width: 110, padding: 8, alignItems: "center" },
  gridHeaderText:   { fontWeight: "700", color: ACCENT.teal.deep, fontSize: 13 },

  gridRow: { flexDirection: "row", marginBottom: 6 },
  periodCell: {
    width: 110, minHeight: 82,
    backgroundColor: ACCENT.teal.wash, borderRadius: 12, padding: 10,
    justifyContent: "center", marginRight: 4,
    borderWidth: 1, borderColor: COLORS.border,
    borderLeftWidth: 3, borderLeftColor: ACCENT.teal.base,
  },
  periodName: { fontWeight: "700", color: COLORS.text, fontSize: 13 },
  periodTime: { fontSize: 11, color: ACCENT.teal.deep, marginTop: 3 },

  slotCell: {
    width: 110, minHeight: 82, borderRadius: 12,
    marginHorizontal: 2, padding: 6,
    alignItems: "center", justifyContent: "center", borderWidth: 1.5,
  },
  emptySlot:   { backgroundColor: COLORS.surface, borderColor: COLORS.border, borderStyle: "dashed" },
  filledSlot:  { borderColor: COLORS.border, borderTopWidth: 3 },
  highlightSlot: { borderColor: TONE_EDGE.error, borderWidth: 3, borderStyle: "solid" },
  pendingSlot: { borderColor: TONE_EDGE.warning, borderStyle: "dashed", borderTopWidth: 3 },

  slotInner:   { alignItems: "center", justifyContent: "center", width: "100%" },
  subjectText: { fontSize: 12, fontWeight: "700", color: COLORS.text, textAlign: "center" },
  teacherText: { fontSize: 11, marginTop: 3, textAlign: "center", fontWeight: "500" },
  roomText:    { fontSize: 10, color: COLORS.textSecondary, marginTop: 2, textAlign: "center" },
  pendingDot:  { marginTop: 4 },

  emptyState: {
    backgroundColor: COLORS.surface, borderRadius: 14, padding: 24,
    alignItems: "center", marginTop: 10,
    borderWidth: 1, borderColor: COLORS.border, gap: 8,
  },
  emptyBox: {
    backgroundColor: COLORS.surface, borderRadius: 12, padding: 16,
    alignItems: "center", borderWidth: 1, borderColor: COLORS.border,
    marginBottom: 16, gap: 6,
  },
  emptyText: { color: COLORS.textSecondary, fontSize: 13, textAlign: "center" },

  panel: {
    backgroundColor: COLORS.surface, borderRadius: 14, padding: 14, marginTop: 16,
    borderWidth: 1, borderColor: COLORS.border, gap: 8,
  },
  panelHead:  { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 2 },
  panelTitle: { fontSize: 14, fontWeight: "700", color: COLORS.text },
  panelSub:   { fontSize: 12, color: COLORS.textSecondary, marginTop: 1 },

  gapChips: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  gapChip: {
    paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6,
    backgroundColor: ACCENT.teal.wash, borderWidth: 1, borderColor: ACCENT.teal.base,
  },
  gapChipText: { fontSize: 12, color: ACCENT.teal.deep, fontWeight: "600" },

  loadRow:  { flexDirection: "row", alignItems: "center", gap: 10 },
  loadName: { flex: 1, fontSize: 13, color: COLORS.text },
  loadBadge: {
    minWidth: 30, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10,
    alignItems: "center", backgroundColor: SEMANTIC.info.bg,
  },
  loadBadgeHeavy:     { backgroundColor: SEMANTIC.warning.box },
  loadBadgeText:      { fontSize: 12, fontWeight: "700", color: SEMANTIC.info.text },
  loadBadgeTextHeavy: { color: SEMANTIC.warning.text },
});