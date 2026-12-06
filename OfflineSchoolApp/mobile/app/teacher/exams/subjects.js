// app/teacher/exams/subjects.js
"use strict";

import React, {
  useState, useCallback, useEffect, useRef, useMemo,
} from "react";
import {
  View, Text, StyleSheet, FlatList, SectionList, TouchableOpacity,
  ActivityIndicator, RefreshControl, TextInput, Alert,
  KeyboardAvoidingView, ScrollView,
} from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons }     from "@expo/vector-icons";
import AsyncStorage     from "@react-native-async-storage/async-storage";
import { useAuthStore } from "../../../src/store/auth.store";
import { useTranslation } from "../../../src/i18n/useTranslation";
import api              from "../../../src/services/api";
import { ExamService }  from "../../../src/services/exam.service";
import { DB }           from "../../../src/db/dbService";
import { getDatabase }  from "../../../src/db/database";
import { errorText } from "../../../src/utils/appError";
import { COLORS as THEME, ACCENT, SEMANTIC, TONE_EDGE, levelAccent, accentBadge } from "../../../src/theme/colors";
import { HeaderIcon, IconSquare } from "../../../src/components/Tinted";
import { useMarkDrafts } from "../../../src/hooks/useMarkDrafts";
import { MarkInputRow }  from "../../../src/components/MarkInputRow";
import * as ExamCache    from "../../../src/services/examCache.service";
import { useSyncStatus } from "../../../src/hooks/useSyncStatus";

// ─────────────────────────────────────────────────────────
// COLORS
// ─────────────────────────────────────────────────────────

// Exams are amber; a submission's status is its tone.
const C = {
  primary:   ACCENT.amber.solid,
  primaryBg: ACCENT.amber.wash,
  primaryDeep: ACCENT.amber.deep,
  primaryEdge: ACCENT.amber.base,
  success:   SEMANTIC.success.text,
  successBg: SEMANTIC.success.bg,
  warning:   SEMANTIC.warning.text,
  warningBg: SEMANTIC.warning.bg,
  error:     SEMANTIC.error.text,
  errorBg:   SEMANTIC.error.bg,
  white:     THEME.surface,
  gray50:    THEME.page,
  gray100:   ACCENT.slate.wash,
  gray200:   THEME.border,
  gray400:   THEME.textSecondary,
  gray500:   THEME.textSecondary,
  gray700:   THEME.text,
  gray900:   THEME.text,
};

// Submission status: pending amber, submitted sky, approved green, rejected red.
const STATUS_META = {
  pending:   { color: ACCENT.amber.deep, bg: ACCENT.amber.wash, border: ACCENT.amber.base + "4D", labelKey: "teacherExamSubjects.statusPending",   icon: "time-outline"             },
  submitted: { color: ACCENT.sky.deep,   bg: ACCENT.sky.wash,   border: ACCENT.sky.base + "4D",   labelKey: "teacherExamSubjects.statusSubmitted", icon: "cloud-upload-outline"     },
  approved:  { color: ACCENT.green.deep, bg: ACCENT.green.wash, border: ACCENT.green.base + "4D", labelKey: "teacherExamSubjects.statusApproved",  icon: "checkmark-circle-outline" },
  rejected:  { color: ACCENT.red.deep,   bg: ACCENT.red.wash,   border: ACCENT.red.base + "4D",   labelKey: "teacherExamSubjects.statusRejected",  icon: "close-circle-outline"     },
};

const SUBJECT_FILTERS = [
  { id: "all",       labelKey: "teacherExamSubjects.filterAll",        icon: "apps-outline"             },
  { id: "pending",   labelKey: "teacherExamSubjects.statusPending",    icon: "time-outline"             },
  { id: "rejected",  labelKey: "teacherExamSubjects.statusRejected",   icon: "close-circle-outline"     },
  { id: "submitted", labelKey: "teacherExamSubjects.statusSubmitted",  icon: "cloud-upload-outline"     },
  { id: "approved",  labelKey: "teacherExamSubjects.statusApproved",   icon: "checkmark-circle-outline" },
];

// A class header takes its level's accent (the class name carries the level).
const classAccent = (section) => levelAccent(section?.title);

const ROW_HEIGHT = 62;
const draftKey   = (examId, subjectId) => `exam_draft_${examId}_${subjectId}`;
const rateColor  = (pct) => pct >= 70 ? C.success : pct >= 50 ? C.warning : C.error;

// ─────────────────────────────────────────────────────────
// EXTRACT TEACHER ID — handles object or string
// ─────────────────────────────────────────────────────────

const extractTeacherId = (submission) => {
  if (typeof submission.teacherId === "string" && submission.teacherId) {
    return submission.teacherId;
  }
  if (submission.teacher && typeof submission.teacher === "object") {
    return String(submission.teacher._id || submission.teacher.id || "");
  }
  if (typeof submission.teacher === "string" && submission.teacher) {
    return submission.teacher;
  }
  if (submission.teacherId && typeof submission.teacherId === "object") {
    return String(submission.teacherId._id || submission.teacherId.id || "");
  }
  return "";
};

// ─────────────────────────────────────────────────────────
// CLASS NAME LOOKUP
// ─────────────────────────────────────────────────────────

const fetchClassNameMap = async (schoolId, classIds) => {
  const map = {};
  if (!classIds.length) return map;

  // Strategy 1: SQLite with deleted_at filter
  try {
    const placeholders = classIds.map(() => "?").join(", ");
    const rows = await DB.query(
      `SELECT id, name FROM classes
       WHERE id IN (${placeholders})
         AND (deleted_at IS NULL OR deleted_at = '')`,
      classIds
    );
    for (const r of rows) {
      if (r.id && r.name) map[String(r.id)] = r.name;
    }
    console.log(
      `[fetchClassNameMap] SQLite → ${Object.keys(map).length} / ${classIds.length} resolved`
    );
  } catch (err) {
    console.warn("[fetchClassNameMap] SQLite query failed:", err.message);
    try {
      const placeholders = classIds.map(() => "?").join(", ");
      const rows = await DB.query(
        `SELECT id, name FROM classes WHERE id IN (${placeholders})`,
        classIds
      );
      for (const r of rows) {
        if (r.id && r.name) map[String(r.id)] = r.name;
      }
    } catch (err2) {
      console.warn("[fetchClassNameMap] SQLite retry failed:", err2.message);
    }
  }

  // Strategy 2: API fallback for missing ones
  const missing = classIds.filter((id) => !map[id]);
  if (missing.length) {
    const teacherEndpoints = [
      "/teacher/classes",
      "/teacher/my-classes",
      "/classes",
    ];
    for (const url of teacherEndpoints) {
      if (!classIds.some((id) => !map[id])) break;
      try {
        const res = await api.get(url, { params: { schoolId, limit: 200 } });
        const list =
          res.data?.classes ||
          res.data?.data    ||
          (Array.isArray(res.data) ? res.data : []);
        for (const c of list) {
          const id = String(c._id || c.id || "");
          if (id) map[id] = c.name || c.className || c.title || id;
        }
      } catch {
        // ignore
      }
    }
  }

  // Strategy 3: broader SQLite scan
  const stillMissing = classIds.filter((id) => !map[id]);
  if (stillMissing.length) {
    try {
      const placeholders = stillMissing.map(() => "?").join(", ");
      const rows = await DB.query(
        `SELECT id, name FROM classes WHERE id IN (${placeholders})`,
        stillMissing
      );
      for (const r of rows) {
        if (r.id && r.name) map[String(r.id)] = r.name;
      }
    } catch {
      // ignore
    }
  }

  console.log("[fetchClassNameMap] final map:", map);
  return map;
};

// ─────────────────────────────────────────────────────────
// STUDENT FETCHER
// Strategy 0: SQLite local DB first (offline-capable, fastest)
// Strategy 1+: API fallback attempts
// ─────────────────────────────────────────────────────────

const fetchStudentsForClass = async (schoolId, classId, role) => {
  if (!classId) {
    console.warn("[fetchStudents] classId is missing");
    return [];
  }

  console.log(
    `[fetchStudents] classId=${classId} schoolId=${schoolId} role=${role}`
  );

  // ── Strategy 0: SQLite local DB ──────────────────────────────────
  try {
    const db       = await getDatabase();
    const colRows  = await db.getAllAsync(
      "PRAGMA table_info(students)"
    ).catch(() => []);
    const colNames = colRows.map((c) => c.name);

    const classCol =
      colNames.includes("classId")  ? "classId"  :
      colNames.includes("class_id") ? "class_id" :
      colNames.includes("class")    ? "class"     :
      null;

    if (classCol) {
      const nameCol =
        colNames.includes("studentName") ? "studentName" :
        colNames.includes("name")        ? "name"        :
        colNames.includes("fullName")    ? "fullName"    :
        null;

      const total = await db.getFirstAsync(
        "SELECT COUNT(*) AS cnt FROM students"
      ).catch(() => null);
      console.log(`[fetchStudents] SQLite total students: ${total?.cnt}`);

      const localStudents = await db.getAllAsync(
        `SELECT * FROM students
         WHERE ${classCol} = ?
           AND (is_active = 1 OR is_active IS NULL)
           ${colNames.includes("deleted_at") ? "AND (deleted_at IS NULL OR deleted_at = '')" : ""}
         ORDER BY ${nameCol || "rowid"} ASC`,
        [classId]
      ).catch(() => []);

      console.log(
        `[fetchStudents] SQLite (${classCol}="${classId}") → ${localStudents.length} students`
      );

      if (localStudents.length > 0) {
        return localStudents.map((s) => ({
          _id:         String(s._id || s.id || ""),
          studentName: s.studentName || s.name || s.fullName || "",
          admissionNo: s.admissionNo || s.admissionNumber || s.regNo || null,
          email:       s.email || null,
        }));
      }
    } else {
      console.warn(
        "[fetchStudents] SQLite students table has no class column.",
        "Columns:", colNames
      );
    }
  } catch (err) {
    console.warn("[fetchStudents] SQLite failed:", err.message);
  }

  // ── Strategy 1+: API attempts ─────────────────────────────────────
  const attempts = [
    { url: "/teacher/students/roster",    params: { schoolId, classId } },
    { url: "/teacher/my-students",        params: { schoolId, classId } },
    { url: "/teacher/my-students",        params: { schoolId, classId, role: "student" } },
    { url: "/teacher/class-students",     params: { schoolId, classId } },
    { url: "/students",                   params: { schoolId, classId } },
    { url: "/admin/students",             params: { schoolId, classId } },
    { url: "/attendance/students/roster", params: { schoolId, classId } },
    { url: "/attendance/students/roster", params: { schoolId, classId, type: "student" } },
  ];

  for (const { url, params } of attempts) {
    try {
      const res = await api.get(url, { params });
      const raw =
        res.data?.students ||
        res.data?.roster   ||
        res.data?.data     ||
        (Array.isArray(res.data) ? res.data : []);

      const students = raw.filter((s) => {
        const r = (s.role || s.userType || "").toLowerCase();
        return !r || r === "student" || r === "pupil";
      });

      console.log(
        `[fetchStudents] ${url} → raw=${raw.length} filtered=${students.length}`
      );

      if (students.length > 0) {
        return students.map((s) => ({
          _id:         String(s._id || s.id),
          studentName: s.studentName || s.name || s.fullName || "",
          admissionNo: s.admissionNo || s.admissionNumber || s.regNo || null,
          email:       s.email || null,
        }));
      }
    } catch (err) {
      if (err?.response?.status && err.response.status >= 500) break;
      console.log(
        `[fetchStudents] ${url} → ${err?.response?.status ?? err.message}`
      );
    }
  }

  console.warn("[fetchStudents] all attempts exhausted — returning []");
  return [];
};

// ─────────────────────────────────────────────────────────
// useStableLoader
// ─────────────────────────────────────────────────────────

function useStableLoader(asyncFn, deps) {
  const { t } = useTranslation();
  const [state, setState] = useState({
    data:       [],
    loading:    true,
    error:      null,
    refreshing: false,
  });

  const fnRef     = useRef(asyncFn);
  const activeRef = useRef(false);

  useEffect(() => { fnRef.current = asyncFn; }, [asyncFn]);

  const run = useCallback((isRefresh = false) => {
    if (activeRef.current && !isRefresh) return () => {};

    let cancelled = false;
    activeRef.current = true;

    setState((prev) => ({
      ...prev,
      loading:    !isRefresh,
      refreshing: isRefresh,
      error:      null,
    }));

    fnRef.current()
      .then((data) => {
        if (!cancelled) {
          setState({
            data:       data ?? [],
            loading:    false,
            refreshing: false,
            error:      null,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            data:       [],
            loading:    false,
            refreshing: false,
            error:      errorText(t, err, "teacherExamSubjects.genericError"),
          });
        }
      })
      .finally(() => { activeRef.current = false; });

    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const cancel = run(false);
    return cancel;
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(() => run(true), [run]);
  return { ...state, refresh };
}

// ─────────────────────────────────────────────────────────
// SCORE ENTRY
// ─────────────────────────────────────────────────────────

function ScoreEntry({
  examId, examSubjectId, subjectId,
  classId, schoolId, role,
  maxScore, passMark,
  subjectName, onSaved,
  saveRef, saving, setSaving, dirtyRef,
}) {
  const { t } = useTranslation();
  // Who entered the marks, recorded on the device copy (enteredBy).
  const userId = useAuthStore((s) => String(s.user?._id || s.user?.id || ""));

  // Where each saved mark on this sheet stands in the unsent-changes queue —
  // the same queue and the same join (ExamCache.sheetSyncState) as the
  // pending count. Re-read whenever that count moves, so a row turns from
  // "pending" to plain when the sync uploads it, or to "needs attention" when
  // the server refuses it.
  const { stats: queueStats } = useSyncStatus();
  const queueKey = `${queueStats?.pending}|${queueStats?.retrying}|${queueStats?.failed}|${queueStats?.conflict}`;
  const [sheetSync, setSheetSync] = useState({ byStudent: {}, pending: 0, attention: 0, reasons: [] });
  const refreshSheetSync = useCallback(() => {
    ExamCache.sheetSyncState({ examId, subjectId, classId })
      .then(setSheetSync)
      .catch(() => {});
  }, [examId, subjectId, classId]);
  useEffect(() => { refreshSheetSync(); }, [refreshSheetSync, queueKey]);
  const syncLabels = useMemo(() => ({
    pending:   t("teacherExamSubjects.rowPending"),
    attention: t("teacherExamSubjects.rowAttention"),
  }), [t]);

  const [isDirty,      setIsDirty]      = useState(false);
  const [search,       setSearch]       = useState("");
  const [draftHandled, setDraftHandled] = useState(false);

  // The marks. Typing lives in each row; this holds what has been committed —
  // see useMarkDrafts for why those are two different things, and why a
  // keystroke no longer re-renders this component.
  // Guarded by a ref rather than by React noticing the same value twice, so a
  // keystroke while already dirty schedules nothing on this component at all.
  const isDirtyRef = useRef(isDirty);
  useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);
  const markDirty = useCallback(() => { if (!isDirtyRef.current) setIsDirty(true); }, []);
  const drafts    = useMarkDrafts({ onDirty: markDirty });
  const {
    scores, generation, draftChanged, flush, readPending,
    replaceScores, toggleAbsent, markAllPresent: markAll,
  } = drafts;

  const inputRefs = useRef({});

  useEffect(() => {
    if (dirtyRef) dirtyRef.current = isDirty;
  }, [isDirty, dirtyRef]);

  const loadStudents = useCallback(
    () => fetchStudentsForClass(schoolId, classId, role),
    [schoolId, classId, role]
  );

  const {
    data:       students,
    loading:    studentsLoading,
    refreshing: studentsRefreshing,
    error:      studentsError,
    refresh:    refreshStudents,
  } = useStableLoader(loadStudents, [schoolId, classId, role]);

  const safeStudents = Array.isArray(students) ? students : [];

  // Through the exam service, which caches the sheet on the device and reads
  // it back from there: offline the marks already saved — including ones still
  // waiting to upload — come back, where this used to show an empty sheet.
  // Per pupil, the fields this screen shows no control for but must send
  // back unchanged on save. Filled by loadScores.
  const keptFieldsRef = useRef({});

  const loadScores = useCallback(async () => {
    if (!examId) return {};
    const res = await ExamService
      .getScores({ examId, subjectId, classId, schoolId })
      .catch(() => ({ scores: [] }));

    const existing = res?.scores || [];
    const map  = {};
    const kept = {};
    for (const s of existing) {
      map[String(s.studentId)] = {
        score:    s.score ?? "",
        isAbsent: s.isAbsent ?? false,
      };
      // Not edited on this screen, but the server overwrites both on every
      // save (exam.routes.js bulk scores: `teacherRemark || null`,
      // `isExempt ?? false`). Sending them back unchanged is what keeps a
      // remark or an exemption set elsewhere from being wiped.
      kept[String(s.studentId)] = {
        teacherRemark: s.teacherRemark ?? null,
        isExempt:      Boolean(s.isExempt),
      };
    }
    keptFieldsRef.current = kept;
    return map;
  }, [examId, subjectId, classId, schoolId]);

  const {
    data:    serverScores,
    loading: scoresLoading,
  } = useStableLoader(loadScores, [examId, subjectId, classId, schoolId]);

  useEffect(() => {
    if (scoresLoading || draftHandled || serverScores == null) return;

    const applyScores = async () => {
      setDraftHandled(true);
      try {
        const rawDraft = await AsyncStorage.getItem(
          draftKey(examId, subjectId)
        );
        if (rawDraft) {
          const draft = JSON.parse(rawDraft);
          if (draft && typeof draft === "object" && Object.keys(draft).length) {
            Alert.alert(
              t("teacherExamSubjects.draftFoundTitle"),
              t("teacherExamSubjects.draftFoundBody"),
              [
                {
                  text:  t("teacherExamSubjects.discard"),
                  style: "destructive",
                  onPress: async () => {
                    await AsyncStorage.removeItem(
                      draftKey(examId, subjectId)
                    ).catch(() => {});
                    replaceScores(serverScores ?? {});
                  },
                },
                {
                  text: t("teacherExamSubjects.restore"),
                  onPress: () => {
                    replaceScores({ ...(serverScores ?? {}), ...draft });
                    setIsDirty(true);
                  },
                },
              ]
            );
            return;
          }
        }
      } catch (_) {}
      replaceScores(serverScores ?? {});
    };

    applyScores();
  }, [scoresLoading, serverScores, draftHandled, examId, subjectId, t, replaceScores]);

  const markAllPresent = useCallback(() => markAll(safeStudents), [markAll, safeStudents]);

  useEffect(() => {
    if (!isDirty || !examId || !subjectId) return;
    const timer = setTimeout(() => {
      AsyncStorage.setItem(
        draftKey(examId, subjectId),
        JSON.stringify(scores)
      ).catch(() => {});
    }, 30_000);
    return () => clearTimeout(timer);
  }, [scores, isDirty, examId, subjectId]);

  // `draft`: "Save draft" — keeps blanks and does not submit, as web's
  // (web/src/pages/exams/[id]/index.tsx handleSave(changeReason, draft)).
  // The header's Submit passes nothing and behaves exactly as before.
  const handleSave = useCallback(async (draft = false) => {
    const isDraft = draft === true;
    if (!safeStudents.length) {
      Alert.alert(
        t("teacherExamSubjects.noStudentsAlertTitle"),
        t("teacherExamSubjects.noStudentsAlertBody")
      );
      return;
    }
    if (!examId) {
      Alert.alert(
        t("teacherExamSubjects.errorTitle"),
        t("teacherExamSubjects.examIdMissing")
      );
      return;
    }

    // Whatever is still inside the 200 ms commit window is saved too.
    const current = flush();
    const records = safeStudents.map((s) => {
      const entry = current[s._id] || {};
      const kept  = keptFieldsRef.current[String(s._id)] || {};
      const raw   = String(entry.score ?? "").trim();
      return {
        studentId:     s._id,
        score:         raw === "" ? null : Number(raw),
        maxScore,
        isAbsent:      entry.isAbsent ?? false,
        isExempt:      kept.isExempt ?? false,
        teacherRemark: kept.teacherRemark ?? null,
      };
    });

    const invalid = records.filter(
      (r) =>
        !r.isAbsent &&
        r.score !== null &&
        (r.score < 0 || r.score > maxScore)
    );
    if (invalid.length) {
      Alert.alert(
        t("teacherExamSubjects.invalidScoresTitle"),
        t("teacherExamSubjects.invalidScoresBody", {
          count: invalid.length,
          max:   maxScore,
        })
      );
      return;
    }

    // Submitting wants every present pupil marked; a draft may be unfinished
    // (web: `draft ? [] : records.filter(...)`).
    const unentered = isDraft ? [] : records.filter(
      (r) => !r.isAbsent && !r.isExempt && r.score === null
    );

    const doSave = async () => {
      try {
        setSaving(true);
        // The offline queue, like attendance: written to the device first,
        // sent now when there is a connection, and otherwise queued on the
        // outbox and sent by the next sync. This posted straight to the
        // server, so offline the save failed and the marks lived only in an
        // unsent draft. A refusal from the server still throws, and the
        // service undoes the local write.
        const res = await ExamService.saveBulkScores({
          examId, classId, subjectId, examSubjectId, schoolId,
          scores:    records,
          enteredBy: userId || null,
          ...(isDraft ? { draft: true } : {}),
        });
        await AsyncStorage.removeItem(
          draftKey(examId, subjectId)
        ).catch(() => {});
        setIsDirty(false);
        refreshSheetSync();
        if (isDraft) {
          // Web stays on the sheet after a draft; so does this.
          Alert.alert(
            res?.queued ? t("examMore.draftSavedOfflineTitle") : t("examMore.draftSavedTitle"),
            t(res?.queued ? "examMore.draftSavedOfflineBody" : "examMore.draftSavedBody",
              { count: Number(res?.saved) || 0 }),
          );
          return;
        }
        Alert.alert(
          res?.queued
            ? t("teacherExamSubjects.savedOfflineTitle")
            : t("teacherExamSubjects.savedTitle"),
          res?.queued
            ? t("teacherExamSubjects.savedOfflineBody", { count: records.length })
            : t("teacherExamSubjects.savedBody", { count: records.length }),
          [
            {
              text:    t("teacherExamSubjects.enterAnotherSubject"),
              onPress: () => onSaved("back"),
            },
            {
              text:    t("teacherExamSubjects.done"),
              style:   "cancel",
              onPress: () => onSaved("exit"),
            },
          ]
        );
      } catch (err) {
        Alert.alert(
          t("teacherExamSubjects.saveFailedTitle"),
          errorText(t, err, "teacherExamSubjects.tryAgain")
        );
      } finally {
        setSaving(false);
      }
    };

    if (unentered.length) {
      const names = unentered
        .map((r) => safeStudents.find((s) => s._id === r.studentId)?.studentName)
        .filter(Boolean)
        .slice(0, 3)
        .join(", ");
      Alert.alert(
        t("teacherExamSubjects.unenteredTitle"),
        t("teacherExamSubjects.unenteredBody", { count: unentered.length }) +
          (names ? `\n\n${names}${unentered.length > 3 ? " …" : ""}` : ""),
        [{ text: t("teacherExamSubjects.done") }]
      );
      return;
    }

    await doSave();
  }, [
    safeStudents, flush, maxScore,
    examId, classId, subjectId, examSubjectId,
    schoolId, onSaved, setSaving, t, userId, refreshSheetSync,
  ]);

  useEffect(() => {
    if (saveRef) saveRef.current = handleSave;
  }, [handleSave, saveRef]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    if (!q) return safeStudents;
    return safeStudents.filter(
      (s) =>
        s.studentName?.toLowerCase().includes(q) ||
        s.admissionNo?.toLowerCase().includes(q)
    );
  }, [safeStudents, search]);

  const focusNext = useCallback((currentId) => {
    const idx = filtered.findIndex((s) => s._id === currentId);
    for (let i = idx + 1; i < filtered.length; i++) {
      const next = filtered[i];
      if (!(scores[next._id]?.isAbsent) && inputRefs.current[next._id]) {
        inputRefs.current[next._id].focus();
        return;
      }
    }
  }, [filtered, scores]);

  const enteredCount = useMemo(
    () =>
      Object.values(scores).filter(
        (s) =>
          s.isAbsent ||
          (s.score !== "" && s.score !== null && s.score !== undefined)
      ).length,
    [scores]
  );

  // Reached through a ref so the row's callbacks stay stable: a memoised row
  // handed a fresh closure per render would re-render on every commit.
  const focusNextRef = useRef(focusNext);
  useEffect(() => { focusNextRef.current = focusNext; }, [focusNext]);
  const onSubmitRow   = useCallback((sid) => { flush(); focusNextRef.current(sid); }, [flush]);
  const registerInput = useCallback((sid, el) => { inputRefs.current[sid] = el; }, []);

  const renderRow = useCallback(({ item }) => {
    const entry = scores[item._id] || {};
    return (
      <MarkInputRow
        student={item}
        score={String(entry.score ?? "")}
        isAbsent={Boolean(entry.isAbsent)}
        generation={generation}
        maxScore={maxScore}
        styles={ROW_STYLES}
        rateColor={rateColor}
        neutralColor={C.gray400}
        placeholderTextColor={C.gray200}
        absLabel={t("teacherExamSubjects.absShort")}
        unknownName={t("teacherExamSubjects.unknownStudent")}
        onDraft={draftChanged}
        onToggleAbsent={toggleAbsent}
        onBlur={flush}
        onSubmit={onSubmitRow}
        registerInput={registerInput}
        readPending={readPending}
        syncState={sheetSync.byStudent[item._id] ?? null}
        syncLabels={syncLabels}
      />
    );
  }, [
    scores, generation, maxScore, t, sheetSync, syncLabels,
    draftChanged, toggleAbsent, flush, onSubmitRow, registerInput, readPending,
  ]);

  const pct =
    safeStudents.length > 0
      ? Math.round((enteredCount / safeStudents.length) * 100)
      : 0;

  const isLoading = studentsLoading || scoresLoading;

  if (isLoading) {
    return (
      <View style={se.centered}>
        <ActivityIndicator size="large" color={C.primary} />
        <Text style={se.hint}>
          {t("teacherExamSubjects.loadingStudents")}
        </Text>
      </View>
    );
  }

  if (studentsError) {
    return (
      <View style={se.centered}>
        <IconSquare icon="alert-circle-outline" accent="red" size={56} radius={16} />
        <Text style={[se.hint, { color: C.error }]}>{studentsError}</Text>
        <TouchableOpacity style={se.retryBtn} onPress={refreshStudents}>
          <Text style={se.retryText}>
            {t("teacherExamSubjects.retry")}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (!safeStudents.length) {
    return (
      <View style={se.centered}>
        <IconSquare icon="people-outline" accent="amber" size={56} radius={16} />
        <Text style={[se.hint, { fontWeight: "700", color: C.gray700 }]}>
          {t("teacherExamSubjects.noStudentsTitle")}
        </Text>
        <Text style={[se.hint, { textAlign: "center" }]}>
          {t("teacherExamSubjects.noStudentsBody", { classId })}
        </Text>
        <TouchableOpacity style={se.retryBtn} onPress={refreshStudents}>
          <Text style={se.retryText}>
            {t("teacherExamSubjects.retry")}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior="padding"
    >
      <View style={se.container}>

        {/* Progress bar */}
        <View style={se.progress}>
          <View style={se.progressTop}>
            <Text style={se.progressText}>
              {t("teacherExamSubjects.enteredCount", {
                entered: enteredCount,
                total:   safeStudents.length,
              })}
            </Text>
            <View style={se.progressRight}>
              {isDirty && (
                <View style={se.dirtyDot}>
                  <Text style={se.dirtyText}>
                    {t("teacherExamSubjects.unsavedBadge")}
                  </Text>
                </View>
              )}
              <Text style={se.progressPct}>{pct}%</Text>
            </View>
          </View>
          <View style={se.barBg}>
            <View style={[se.barFill, { width: `${pct}%` }]} />
          </View>
          <View style={se.progressBottom}>
            <Text style={se.subLabel}>
              {t("teacherExamSubjects.scoreMeta", {
                subject: subjectName,
                max:     maxScore,
                pass:    passMark,
              })}
            </Text>
            <TouchableOpacity onPress={markAllPresent}>
              <Text style={se.markAll}>
                {t("teacherExamSubjects.markAllPresent")}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* The sheet's place in the unsent-changes queue. "Needs attention"
            wins: a refused or conflicting upload stays here, and on the
            pending-changes screen, until somebody retries or discards it. */}
        {sheetSync.attention > 0 ? (
          <View style={se.syncAttention}>
            <Ionicons name="alert-circle" size={16} color={ACCENT.red.solid} />
            <View style={{ flex: 1 }}>
              <Text style={se.syncAttentionText}>
                {t("teacherExamSubjects.attentionBanner", { count: sheetSync.attention })}
              </Text>
              {sheetSync.reasons.length > 0 && (
                <Text style={se.syncReason} numberOfLines={3}>
                  {sheetSync.reasons.join(" · ")}
                </Text>
              )}
            </View>
            <TouchableOpacity onPress={() => router.push("/sync/pending")} style={se.syncReview}>
              <Text style={se.syncReviewText}>{t("teacherExamSubjects.reviewPending")}</Text>
            </TouchableOpacity>
          </View>
        ) : sheetSync.pending > 0 ? (
          <View style={se.syncPending}>
            <Ionicons name="cloud-upload-outline" size={16} color={ACCENT.amber.solid} />
            <Text style={se.syncPendingText}>
              {t("teacherExamSubjects.pendingBanner", { count: sheetSync.pending })}
            </Text>
          </View>
        ) : null}

        {/* Search */}
        <View style={se.searchWrap}>
          <Ionicons name="search-outline" size={16} color={THEME.textMuted} />
          <TextInput
            style={se.searchInput}
            placeholder={t("teacherExamSubjects.searchPlaceholder")}
            placeholderTextColor={THEME.textMuted}
            value={search}
            onChangeText={setSearch}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {!!search && (
            <TouchableOpacity onPress={() => setSearch("")}>
              <Ionicons name="close-circle" size={16} color={THEME.textMuted} />
            </TouchableOpacity>
          )}
        </View>

        {/* Student list */}
        <FlatList
          data={filtered}
          keyExtractor={(item) => item._id}
          contentContainerStyle={se.list}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          removeClippedSubviews
          maxToRenderPerBatch={20}
          windowSize={10}
          initialNumToRender={15}
          getItemLayout={(_, index) => ({
            length: ROW_HEIGHT,
            offset: ROW_HEIGHT * index,
            index,
          })}
          refreshControl={
            <RefreshControl
              refreshing={studentsRefreshing}
              onRefresh={refreshStudents}
              tintColor={C.primary}
              colors={[C.primary]}
            />
          }
          ListEmptyComponent={
            <View style={se.empty}>
              <IconSquare icon="people-outline" accent="amber" size={48} radius={14} />
              <Text style={se.emptyText}>
                {search
                  ? t("teacherExamSubjects.emptySearch")
                  : t("teacherExamSubjects.emptyStudents")}
              </Text>
            </View>
          }
          renderItem={renderRow}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

// ─────────────────────────────────────────────────────────
// SCORE ENTRY STYLES
// ─────────────────────────────────────────────────────────

const se = StyleSheet.create({
  container: { flex: 1 },
  centered: {
    flex: 1, alignItems: "center", justifyContent: "center",
    gap: 12, padding: 32,
  },
  hint:     { fontSize: 14, color: C.gray500, textAlign: "center" },
  retryBtn: {
    marginTop: 8, backgroundColor: C.primary, borderRadius: 10,
    paddingVertical: 10, paddingHorizontal: 24,
  },
  retryText: { color: THEME.onPrimary, fontWeight: "700", fontSize: 14 },
  progress: {
    backgroundColor: C.white, paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: THEME.border,
  },
  progressTop: {
    flexDirection: "row", justifyContent: "space-between",
    alignItems: "center", marginBottom: 6,
  },
  progressText:  { fontSize: 13, fontWeight: "600", color: C.gray700 },
  progressRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  progressPct:   { fontSize: 13, fontWeight: "700", color: C.primaryDeep },
  dirtyDot: {
    backgroundColor: SEMANTIC.warning.bg, borderRadius: 6,
    borderWidth: 1, borderColor: SEMANTIC.warning.icon + "4D",
    paddingHorizontal: 6, paddingVertical: 2,
  },
  dirtyText: {
    fontSize: 9, fontWeight: "800", color: SEMANTIC.warning.text, letterSpacing: 0.5,
  },
  barBg: {
    height: 5, backgroundColor: THEME.border, borderRadius: 3,
    overflow: "hidden", marginBottom: 8,
  },
  barFill:        { height: 5, backgroundColor: C.primaryEdge, borderRadius: 3 },
  progressBottom: {
    flexDirection: "row", justifyContent: "space-between",
    alignItems: "center",
  },
  subLabel: { fontSize: 11, color: C.gray500 },
  markAll:  { fontSize: 11, color: C.primaryDeep, fontWeight: "700" },
  searchWrap: {
    flexDirection: "row", alignItems: "center", backgroundColor: C.white,
    borderRadius: 10, paddingHorizontal: 12, height: 40,
    borderWidth: 1, borderColor: C.gray200, gap: 8, margin: 12, marginBottom: 4,
  },
  searchInput:  { flex: 1, fontSize: 14, color: C.gray900 },
  list:         { padding: 12, paddingTop: 8, gap: 6, paddingBottom: 40 },
  empty:        { alignItems: "center", paddingVertical: 60, gap: 8 },
  emptyText:    { fontSize: 14, color: C.gray400, fontWeight: "600" },
  row: {
    flexDirection: "row", alignItems: "center", backgroundColor: C.white,
    borderRadius: 12, padding: 10, borderWidth: 1, borderColor: THEME.border,
    gap: 8, height: ROW_HEIGHT - 6,
  },
  rowAbsent:        { backgroundColor: SEMANTIC.error.bg, borderColor: SEMANTIC.error.box },
  avatar: {
    width: 36, height: 36, borderRadius: 18,
    alignItems: "center", justifyContent: "center",
  },
  avatarLetter:     { fontSize: 14, fontWeight: "800" },
  info:             { flex: 1 },
  name:             { fontSize: 13, fontWeight: "700", color: C.gray900 },
  sub:              { fontSize: 11, color: C.gray400 },
  syncPending:      { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 16, marginTop: 8,
                      paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10,
                      backgroundColor: SEMANTIC.warning.bg, borderWidth: 1, borderColor: SEMANTIC.warning.box },
  syncPendingText:  { flex: 1, fontSize: 12, color: SEMANTIC.warning.text, fontWeight: "600" },
  syncAttention:    { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 16, marginTop: 8,
                      paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10,
                      backgroundColor: SEMANTIC.error.bg, borderWidth: 1, borderColor: SEMANTIC.error.box },
  syncAttentionText:{ fontSize: 12, color: SEMANTIC.error.text, fontWeight: "700" },
  syncReason:       { fontSize: 11, color: SEMANTIC.error.text, marginTop: 2 },
  syncReview:       { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: ACCENT.red.solid },
  syncReviewText:   { fontSize: 12, color: THEME.onPrimary, fontWeight: "700" },
  absBtn: {
    paddingHorizontal: 8, paddingVertical: 5,
    borderRadius: 8, borderWidth: 1.5, borderColor: C.gray200,
  },
  absBtnActive:     { backgroundColor: ACCENT.red.solid, borderColor: ACCENT.red.solid },
  absBtnText:       { fontSize: 10, fontWeight: "700", color: C.gray400 },
  absBtnTextActive: { color: THEME.onPrimary },
  scoreWrap:        { alignItems: "center", minWidth: 64 },
  scoreInput: {
    backgroundColor: C.white, borderRadius: 8, borderWidth: 1,
    borderColor: C.gray200, paddingHorizontal: 8, paddingVertical: 6,
    fontSize: 15, fontWeight: "700", color: C.gray900,
    textAlign: "center", width: 60,
  },
  scoreInputAbsent: {
    backgroundColor: C.gray100, color: C.gray400, borderColor: C.gray200,
  },
  scorePct: { fontSize: 10, fontWeight: "600", marginTop: 2 },
});

// ─────────────────────────────────────────────────────────
// SUBJECT LIST — grouped by class
// ─────────────────────────────────────────────────────────

function SubjectListView({ examId, schoolId, teacherId, onSelect }) {
  const { t } = useTranslation();
  const [subjectFilter, setSubjectFilter] = useState("all");

  const loadSubjects = useCallback(async () => {
    if (!examId) return [];

    const res = await api.get(`/exams/${examId}/submissions`, {
      params: { schoolId },
    });
    const all = res.data?.submissions || [];

    console.log(`[SubjectListView] ${all.length} total submissions`);

    // ── Step 1: filter to this teacher ────────────────────
    const mine = all.filter((s) => extractTeacherId(s) === teacherId);

    console.log(
      `[SubjectListView] ${all.length} total → ${mine.length} mine`,
      `(teacherId: ${teacherId})`
    );

    if (mine.length === 0 && all.length > 0) {
      console.warn(
        "[SubjectListView] No matches! Sample teacher IDs from server:",
        all.slice(0, 5).map((s) => ({
          raw_teacherId: s.teacherId,
          raw_teacher:   s.teacher,
          extracted:     extractTeacherId(s),
        }))
      );
      return [];
    }

    if (!mine.length) return [];

    // ── Step 2: cross-check against teacher's assigned subjects ──
    let assignedSubjectIds = null;
    try {
      const db   = await getDatabase();
      const rows = await db.getAllAsync(
        `SELECT DISTINCT subjectId
         FROM teacher_assignments
         WHERE teacherId = ?
           AND (deleted_at IS NULL OR deleted_at = '')
           AND (id NOT LIKE 'server_%'
                AND id NOT LIKE 'local_%'
                AND id NOT LIKE 'legacy_%')`,
        [teacherId]
      ).catch(() => []);

      assignedSubjectIds = new Set(
        rows.map((r) => String(r.subjectId)).filter(Boolean)
      );
      console.log(
        `[SubjectListView] teacher has ${assignedSubjectIds.size}` +
        ` assigned subjects in SQLite`
      );
    } catch (err) {
      console.warn(
        "[SubjectListView] could not load assigned subjects:", err.message
      );
    }

    const verified = assignedSubjectIds
      ? mine.filter((s) => {
          const sId        = String(s.subjectId || "");
          const isAssigned = assignedSubjectIds.has(sId);
          if (!isAssigned) {
            console.warn(
              `[SubjectListView] skipping unassigned subject:` +
              ` ${sId} (${s.subjectName})`
            );
          }
          return isAssigned;
        })
      : mine;

    console.log(
      `[SubjectListView] after assignment check: ${verified.length} valid` +
      ` (removed ${mine.length - verified.length} unassigned)`
    );

    if (!verified.length) return [];

    // ── Step 3: deduplicate by subjectId + classId ─────────
    const seen    = new Set();
    const deduped = [];

    for (const s of verified) {
      const key = `${String(s.subjectId || "")}::${String(s.classId || "")}`;
      if (seen.has(key)) {
        console.warn(
          `[SubjectListView] duplicate skipped —` +
          ` subjectId: ${s.subjectId}, classId: ${s.classId}`
        );
        continue;
      }
      seen.add(key);
      deduped.push(s);
    }

    console.log(
      `[SubjectListView] after dedup: ${deduped.length} unique subject+class` +
      ` (removed ${verified.length - deduped.length} duplicates)`
    );

    if (!deduped.length) return [];

    // ── Step 4: resolve class names ────────────────────────
    const uniqueClassIds = [
      ...new Set(deduped.map((s) => s.classId).filter(Boolean)),
    ];

    const classNameMap = await fetchClassNameMap(schoolId, uniqueClassIds);

    return deduped.map((s) => ({
      ...s,
      className:
        classNameMap[s.classId] ||
        (s.classId
          ? t("teacherExamSubjects.classShort", {
              suffix: String(s.classId).slice(-6),
            })
          : t("teacherExamSubjects.unknownClass")),
    }));
  }, [examId, schoolId, teacherId, t]);

  const {
    data:       subjects,
    loading,
    refreshing,
    error,
    refresh,
  } = useStableLoader(loadSubjects, [examId, schoolId, teacherId]);

  const safeSubjects = Array.isArray(subjects) ? subjects : [];

  const filteredSubjects = useMemo(() => {
    if (!safeSubjects.length) return [];
    if (subjectFilter === "all") return safeSubjects;
    return safeSubjects.filter(
      (s) => (s.submissionStatus || "pending") === subjectFilter
    );
  }, [safeSubjects, subjectFilter]);

  const sections = useMemo(() => {
    const classMap = {};
    for (const sub of filteredSubjects) {
      const key = sub.className || t("teacherExamSubjects.unknownClass");
      if (!classMap[key]) classMap[key] = { title: key, data: [] };
      classMap[key].data.push(sub);
    }
    return Object.values(classMap).sort((a, b) =>
      a.title.localeCompare(b.title)
    );
  }, [filteredSubjects, t]);

  const filterCounts = useMemo(() => ({
    all:       safeSubjects.length,
    pending:   safeSubjects.filter(
      (s) => (s.submissionStatus || "pending") === "pending"
    ).length,
    rejected:  safeSubjects.filter(
      (s) => s.submissionStatus === "rejected"
    ).length,
    submitted: safeSubjects.filter(
      (s) => s.submissionStatus === "submitted"
    ).length,
    approved:  safeSubjects.filter(
      (s) => s.submissionStatus === "approved"
    ).length,
  }), [safeSubjects]);

  if (loading) {
    return (
      <View style={sv.centered}>
        <ActivityIndicator size="large" color={C.primary} />
        <Text style={sv.loadingText}>
          {t("teacherExamSubjects.loadingSubjects")}
        </Text>
      </View>
    );
  }

  if (error) {
    return (
      <View style={sv.centered}>
        <IconSquare icon="alert-circle-outline" accent="red" size={56} radius={16} />
        <Text style={sv.errorText}>{error}</Text>
        <TouchableOpacity style={sv.retryBtn} onPress={refresh}>
          <Text style={sv.retryText}>
            {t("teacherExamSubjects.retry")}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (!safeSubjects.length) {
    return (
      <View style={sv.centered}>
        <IconSquare icon="book-outline" accent="amber" size={56} radius={16} />
        <Text style={sv.emptyTitle}>
          {t("teacherExamSubjects.noSubjectsTitle")}
        </Text>
        <Text style={sv.emptyText}>
          {t("teacherExamSubjects.noSubjectsBody")}
        </Text>
        <TouchableOpacity style={sv.retryBtn} onPress={refresh}>
          <Text style={sv.retryText}>
            {t("teacherExamSubjects.refresh")}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>

      {/* Filter chips */}
      <View style={sv.filterBar}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={sv.filterScrollContent}
        >
          {SUBJECT_FILTERS.map((f) => {
            const isActive = subjectFilter === f.id;
            const count    = filterCounts[f.id] ?? 0;
            return (
              <TouchableOpacity
                key={f.id}
                style={[sv.filterChip, isActive && sv.filterChipActive]}
                onPress={() => setSubjectFilter(f.id)}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={f.icon}
                  size={13}
                  color={isActive ? C.primaryDeep : C.gray500}
                />
                <Text
                  style={[
                    sv.filterChipText,
                    isActive && sv.filterChipTextActive,
                  ]}
                >
                  {t(f.labelKey)}
                </Text>
                {count > 0 && (
                  <View
                    style={[
                      sv.filterChipBadge,
                      isActive && sv.filterChipBadgeActive,
                    ]}
                  >
                    <Text
                      style={[
                        sv.filterChipBadgeText,
                        isActive && sv.filterChipBadgeTextActive,
                      ]}
                    >
                      {count}
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {sections.length === 0 ? (
        <View style={sv.filterEmpty}>
          <IconSquare icon="funnel-outline" accent="amber" size={48} radius={14} />
          <Text style={sv.filterEmptyText}>
            {t("teacherExamSubjects.noFilterMatch")}
          </Text>
          <TouchableOpacity
            style={sv.filterEmptyBtn}
            onPress={() => setSubjectFilter("all")}
          >
            <Text style={sv.filterEmptyBtnText}>
              {t("teacherExamSubjects.showAll")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(item) => String(item._id || item.id)}
          contentContainerStyle={sv.list}
          stickySectionHeadersEnabled={false}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={refresh}
              tintColor={C.primary}
              colors={[C.primary]}
            />
          }

          renderSectionHeader={({ section }) => {
            const accent = classAccent(section);
            const cls    = ACCENT[accent];
            const pill   = accentBadge(accent);
            return (
              <View style={[sv.sectionHeader, { backgroundColor: cls.wash, borderTopColor: cls.base }]}>
                <IconSquare icon="school-outline" accent={accent} size={34} radius={10} />
                <View style={sv.sectionHeaderText}>
                  <Text style={sv.sectionTitle}>{section.title}</Text>
                  <Text style={sv.sectionMeta}>
                    {t("teacherExamSubjects.subjectCount", {
                      count: section.data.length,
                    })}
                  </Text>
                </View>
                <View
                  style={[sv.sectionBadge, { backgroundColor: THEME.surface, borderColor: pill.border }]}
                >
                  <Text
                    style={[sv.sectionBadgeText, { color: pill.text }]}
                  >
                    {section.data.length}
                  </Text>
                </View>
              </View>
            );
          }}

          renderItem={({ item: sub, index, section }) => {
            const isLast     = index === section.data.length - 1;
            const status     = sub.submissionStatus || "pending";
            const meta       = STATUS_META[status] || STATUS_META.pending;
            const isRejected = status === "rejected";
            const isApproved = status === "approved";
            const cls        = ACCENT[classAccent(section)];

            return (
              <TouchableOpacity
                style={[
                  sv.card,
                  isRejected && sv.cardRejected,
                  isApproved && sv.cardApproved,
                  isLast     && sv.cardLast,
                ]}
                onPress={() => onSelect(sub)}
                activeOpacity={0.7}
                disabled={isApproved}
              >
                <View
                  style={[sv.cardAccent, { backgroundColor: cls.base }]}
                />
                <View
                  style={[
                    sv.iconWrap,
                    { backgroundColor: isRejected ? ACCENT.red.solid : ACCENT.amber.solid },
                  ]}
                >
                  <Ionicons
                    name="book"
                    size={20}
                    color={THEME.onPrimary}
                  />
                </View>
                <View style={sv.cardInfo}>
                  <Text style={sv.cardName}>
                    {sub.subjectName ||
                      t("teacherExamSubjects.unknownSubject")}
                  </Text>
                  <Text style={sv.cardSub}>
                    {[
                      t("teacherExamSubjects.maxLabel", { max: sub.maxScore }),
                      t("teacherExamSubjects.passLabel", { pass: sub.passMark }),
                    ]
                      .filter(Boolean)
                      .join("  ·  ")}
                  </Text>
                  <Text style={sv.scoresText}>
                    {t("teacherExamSubjects.scoresEntered", {
                      count: sub.totalScoresEntered ?? 0,
                    })}
                  </Text>
                  {/* rejectReason, as the API and ExamSubject name it; this
                      read rejectionReason, so the reason never showed. */}
                  {isRejected && sub.rejectReason && (
                    <View style={sv.rejectionBox}>
                      <Ionicons
                        name="alert-circle"
                        size={12}
                        color={SEMANTIC.error.icon}
                      />
                      <Text style={sv.rejectionText} numberOfLines={2}>
                        {sub.rejectReason}
                      </Text>
                    </View>
                  )}
                  {isApproved && (
                    <Text style={sv.approvedText}>
                      {t("teacherExamSubjects.approvedLocked")}
                    </Text>
                  )}
                </View>
                <View style={sv.cardRight}>
                  <View
                    style={[sv.statusBadge, { backgroundColor: meta.bg, borderColor: meta.border }]}
                  >
                    <Text style={[sv.statusText, { color: meta.color }]}>
                      {t(meta.labelKey)}
                    </Text>
                  </View>
                  {!isApproved && (
                    <Ionicons
                      name="chevron-forward"
                      size={18}
                      color={C.gray400}
                      style={{ marginTop: 4 }}
                    />
                  )}
                </View>
              </TouchableOpacity>
            );
          }}

          renderSectionFooter={() => <View style={{ height: 16 }} />}
        />
      )}
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// SUBJECT LIST STYLES
// ─────────────────────────────────────────────────────────

const sv = StyleSheet.create({
  centered: {
    flex: 1, alignItems: "center", justifyContent: "center",
    gap: 12, padding: 32,
  },
  loadingText: { fontSize: 14, color: C.gray500 },
  errorText:   { fontSize: 14, color: C.error, textAlign: "center" },
  emptyTitle:  { fontSize: 16, fontWeight: "700", color: C.gray700 },
  emptyText: {
    fontSize: 13, color: C.gray500, textAlign: "center", lineHeight: 20,
  },
  retryBtn: {
    backgroundColor: C.primary, borderRadius: 10,
    paddingVertical: 10, paddingHorizontal: 24,
  },
  retryText: { color: THEME.onPrimary, fontWeight: "700", fontSize: 14 },

  filterBar: {
    backgroundColor:   C.white,
    borderBottomWidth: 1,
    borderBottomColor: THEME.border,
  },
  filterScrollContent: {
    paddingHorizontal: 12, paddingVertical: 10, gap: 8,
  },
  filterChip: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20,
    backgroundColor: C.white, borderWidth: 1, borderColor: C.gray200,
  },
  filterChipActive:          { backgroundColor: C.primaryBg, borderColor: C.primaryEdge },
  filterChipText:            { fontSize: 12, fontWeight: "600", color: C.gray700 },
  filterChipTextActive:      { color: C.primaryDeep },
  filterChipBadge: {
    backgroundColor: C.primaryBg, borderRadius: 10,
    borderWidth: 1, borderColor: C.primaryEdge + "4D",
    minWidth: 20, paddingHorizontal: 6, paddingVertical: 1,
    alignItems: "center",
  },
  filterChipBadgeActive:     { backgroundColor: C.primary, borderColor: C.primary },
  filterChipBadgeText:       { fontSize: 10, fontWeight: "700", color: C.primaryDeep },
  filterChipBadgeTextActive: { color: THEME.onPrimary },

  filterEmpty: {
    flex: 1, alignItems: "center", justifyContent: "center",
    gap: 12, padding: 40,
  },
  filterEmptyText: { fontSize: 13, color: C.gray500, fontWeight: "500" },
  filterEmptyBtn: {
    backgroundColor: C.primary, borderRadius: 8,
    paddingVertical: 8, paddingHorizontal: 20,
  },
  filterEmptyBtnText: { color: THEME.onPrimary, fontSize: 12, fontWeight: "700" },

  list: { padding: 16, paddingBottom: 40 },

  sectionHeader: {
    flexDirection: "row", alignItems: "center", gap: 10,
    backgroundColor: C.white, borderRadius: 14,
    borderBottomLeftRadius: 0, borderBottomRightRadius: 0,
    padding: 14, borderWidth: 1, borderBottomWidth: 0, borderTopWidth: 3,
    borderColor: C.gray200, shadowColor: THEME.shadow,
    shadowOpacity: 0.03, shadowRadius: 4, elevation: 1, marginTop: 4,
  },
  sectionHeaderText: { flex: 1 },
  sectionTitle:      { fontSize: 15, fontWeight: "700", color: C.gray900 },
  sectionMeta:       { fontSize: 11, color: C.gray500, marginTop: 2 },
  sectionBadge: {
    width: 26, height: 26, borderRadius: 8, borderWidth: 1,
    alignItems: "center", justifyContent: "center",
  },
  sectionBadgeText: { fontSize: 12, fontWeight: "800" },

  card: {
    flexDirection: "row", alignItems: "center",
    backgroundColor: C.primaryBg, borderLeftWidth: 1,
    borderRightWidth: 1, borderBottomWidth: 1,
    borderColor: C.gray200, overflow: "hidden", gap: 10,
  },
  cardLast: {
    borderBottomLeftRadius: 14, borderBottomRightRadius: 14,
    shadowColor: THEME.shadow, shadowOpacity: 0.03, shadowRadius: 4, elevation: 1,
  },
  cardRejected: { borderColor: TONE_EDGE.error },
  cardApproved: { borderColor: TONE_EDGE.success, opacity: 0.85 },
  cardAccent:   { width: 4, alignSelf: "stretch" },
  iconWrap: {
    width: 40, height: 40, borderRadius: 10,
    alignItems: "center", justifyContent: "center",
  },
  cardInfo:   { flex: 1, paddingVertical: 12 },
  cardName:   { fontSize: 14, fontWeight: "700", color: C.gray900 },
  cardSub:    { fontSize: 11, color: C.gray500, marginTop: 2 },
  scoresText: {
    fontSize: 11, color: C.success, fontWeight: "600", marginTop: 3,
  },
  rejectionBox: {
    flexDirection: "row", alignItems: "flex-start", gap: 4,
    marginTop: 6, backgroundColor: C.errorBg, borderWidth: 1, borderColor: SEMANTIC.error.box, borderRadius: 6, padding: 6,
  },
  rejectionText: { fontSize: 11, color: C.error, flex: 1 },
  approvedText:  {
    fontSize: 11, color: C.success, fontWeight: "600", marginTop: 4,
  },
  cardRight:   { alignItems: "flex-end", gap: 4, paddingRight: 12 },
  statusBadge: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1 },
  statusText:  { fontSize: 11, fontWeight: "700" },
});

// ─────────────────────────────────────────────────────────
// MAIN SCREEN
// ─────────────────────────────────────────────────────────

export default function TeacherExamSubjectsScreen() {
  const { examId, examName } = useLocalSearchParams();
  const { t }     = useTranslation();
  const user      = useAuthStore((s) => s.user);
  const schoolId  = user?.schoolId;
  const teacherId = String(user?._id || user?.id || "");
  const role      = user?.role || "";

  const [selectedSubject, setSelectedSubject] = useState(null);
  const [saving,          setSaving]          = useState(false);
  // Which header button started the save in flight, for its spinner.
  const [savingDraft,     setSavingDraft]     = useState(false);

  const saveRef  = useRef(null);
  const dirtyRef = useRef(false);

  const step = selectedSubject ? 1 : 0;

  const handleBack = useCallback(() => {
    const goBack = () => {
      dirtyRef.current = false;
      if (step === 1) setSelectedSubject(null);
      else            router.back();
    };

    if (step === 1 && dirtyRef.current) {
      Alert.alert(
        t("teacherExamSubjects.unsavedTitle"),
        t("teacherExamSubjects.unsavedBody"),
        [
          {
            text:  t("teacherExamSubjects.keepEditing"),
            style: "cancel",
          },
          {
            text:    t("teacherExamSubjects.discard"),
            style:   "destructive",
            onPress: goBack,
          },
        ]
      );
    } else {
      goBack();
    }
  }, [step, t]);

  const handleSaved = useCallback((action) => {
    dirtyRef.current = false;
    if (action === "back") setSelectedSubject(null);
    else                   router.back();
  }, []);

  const confirmDiscard = useCallback((onConfirm) => {
    if (step === 1 && dirtyRef.current) {
      Alert.alert(
        t("teacherExamSubjects.unsavedTitle"),
        t("teacherExamSubjects.unsavedBody"),
        [
          {
            text:  t("teacherExamSubjects.keepEditing"),
            style: "cancel",
          },
          {
            text:    t("teacherExamSubjects.discard"),
            style:   "destructive",
            onPress: () => {
              dirtyRef.current = false;
              onConfirm();
            },
          },
        ]
      );
    } else {
      onConfirm();
    }
  }, [step, t]);

  const headerTitle =
    step === 1
      ? selectedSubject?.subjectName
      : examName || t("teacherExamSubjects.screenTitle");

  const headerSub =
    step === 1
      ? t("teacherExamSubjects.headerSubEntry", {
          exam:  examName || t("teacherExamSubjects.examFallback"),
          class: selectedSubject?.className || "",
        })
      : t("teacherExamSubjects.headerSubList", {
          exam: examName || t("teacherExamSubjects.examFallback"),
        });

  return (
    <View style={ms.container}>

      {/* Header */}
      <View style={ms.header}>
        <TouchableOpacity
          style={ms.backBtn}
          onPress={handleBack}
          activeOpacity={0.7}
          disabled={saving}
        >
          <Ionicons name="arrow-back" size={24} color={C.gray900} />
        </TouchableOpacity>
        <HeaderIcon style={ms.headerIcon} />
        <View style={ms.headerCenter}>
          <Text style={ms.headerTitle} numberOfLines={1}>
            {headerTitle}
          </Text>
          <Text style={ms.headerSub} numberOfLines={1}>
            {headerSub}
          </Text>
        </View>
        {step === 1 && (
          <TouchableOpacity
            style={[ms.draftBtn, saving && ms.saveBtnDisabled]}
            onPress={() => { setSavingDraft(true); saveRef.current?.(true); }}
            activeOpacity={0.8}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel={t("examMore.saveDraft")}
          >
            {saving && savingDraft
              ? <ActivityIndicator size="small" color={C.primary} />
              : <Text style={ms.draftBtnText} numberOfLines={1}>
                  {t("examMore.saveDraft")}
                </Text>
            }
          </TouchableOpacity>
        )}
        {step === 1 && (
          <TouchableOpacity
            style={[ms.saveBtn, saving && ms.saveBtnDisabled]}
            onPress={() => { setSavingDraft(false); saveRef.current?.(false); }}
            activeOpacity={0.8}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel={t("examMore.submit")}
          >
            {saving && !savingDraft
              ? <ActivityIndicator size="small" color={THEME.onPrimary} />
              : <Text style={ms.saveBtnText} numberOfLines={1}>
                  {t("examMore.submit")}
                </Text>
            }
          </TouchableOpacity>
        )}
      </View>

      {/* Breadcrumb */}
      <View style={ms.breadcrumb}>
        <TouchableOpacity
          onPress={() => confirmDiscard(() => router.back())}
          activeOpacity={0.7}
        >
          <Text style={ms.crumbLink}>
            {t("teacherExamSubjects.myExams")}
          </Text>
        </TouchableOpacity>
        <Ionicons name="chevron-forward" size={13} color={THEME.textSecondary} />
        <TouchableOpacity
          onPress={() => confirmDiscard(() => setSelectedSubject(null))}
          disabled={step === 0}
          activeOpacity={0.7}
        >
          <Text
            style={[
              ms.crumb,
              step === 0 && ms.crumbActive,
              step === 1 && ms.crumbLink,
            ]}
            numberOfLines={1}
          >
            {examName || t("teacherExamSubjects.examFallback")}
          </Text>
        </TouchableOpacity>
        {step === 1 && (
          <>
            <Ionicons name="chevron-forward" size={13} color={THEME.textSecondary} />
            <Text style={[ms.crumb, ms.crumbActive]} numberOfLines={1}>
              {selectedSubject?.subjectName}
            </Text>
          </>
        )}
      </View>

      {/* Content */}
      {step === 0 && (
        <SubjectListView
          examId={examId}
          schoolId={schoolId}
          teacherId={teacherId}
          onSelect={(sub) =>
            setSelectedSubject({
              subjectId:     String(sub.subjectId || sub._id),
              subjectName:   sub.subjectName  ||
                             t("teacherExamSubjects.subjectFallback"),
              examSubjectId: String(sub._id   || sub.id),
              classId:       String(sub.classId || ""),
              className:     sub.className    || "",
              maxScore:      sub.maxScore     ?? 100,
              passMark:      sub.passMark     ?? 50,
            })
          }
        />
      )}

      {step === 1 && (
        <ScoreEntry
          examId={examId}
          examSubjectId={selectedSubject.examSubjectId}
          subjectId={selectedSubject.subjectId}
          classId={selectedSubject.classId}
          schoolId={schoolId}
          role={role}
          maxScore={selectedSubject.maxScore}
          passMark={selectedSubject.passMark}
          subjectName={selectedSubject.subjectName}
          onSaved={handleSaved}
          saveRef={saveRef}
          saving={saving}
          setSaving={setSaving}
          dirtyRef={dirtyRef}
        />
      )}
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// MAIN SCREEN STYLES
// ─────────────────────────────────────────────────────────

const ms = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.gray50 },
  header: {
    flexDirection: "row", alignItems: "center",
    paddingHorizontal: 16, paddingTop: 56, paddingBottom: 14,
    backgroundColor: C.white, borderBottomWidth: 1,
    borderBottomColor: THEME.border, gap: 10,
  },
  backBtn: {
    width: 40, height: 40, borderRadius: 12,
    backgroundColor: C.gray100,
    alignItems: "center", justifyContent: "center",
  },
  headerIcon:      { marginRight: 0 },
  headerCenter:    { flex: 1 },
  headerTitle:     { fontSize: 18, fontWeight: "700", color: C.gray900 },
  headerSub:       { fontSize: 12, color: C.gray500, marginTop: 2 },
  saveBtn: {
    backgroundColor: C.primary, borderRadius: 10,
    paddingVertical: 10, paddingHorizontal: 18,
    minWidth: 70, alignItems: "center",
  },
  saveBtnDisabled: { opacity: 0.6 },
  saveBtnText:     { color: THEME.onPrimary, fontWeight: "700", fontSize: 14 },
  draftBtn: {
    borderWidth: 1, borderColor: C.primary, backgroundColor: THEME.surface,
    borderRadius: 10, paddingVertical: 9, paddingHorizontal: 10,
    marginRight: 8, alignItems: "center",
  },
  draftBtnText:    { color: C.primary, fontWeight: "700", fontSize: 13 },
  breadcrumb: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingHorizontal: 16, paddingVertical: 10,
    backgroundColor: C.white, borderBottomWidth: 1,
    borderBottomColor: THEME.border, flexWrap: "wrap",
  },
  crumb:       { fontSize: 13, color: THEME.textSecondary, fontWeight: "600" },
  crumbLink:   { fontSize: 13, color: C.primaryDeep, fontWeight: "600" },
  crumbActive: { color: C.gray900, fontWeight: "700" },
});
// MarkInputRow's style contract, in this screen's colours. Module-level, so
// the memoised rows see one object and never re-render because of it.
const ROW_STYLES = {
  row:              se.row,
  rowAbsent:        se.rowAbsent,
  avatar:           se.avatar,
  avatarText:       se.avatarLetter,
  info:             se.info,
  name:             se.name,
  sub:              se.sub,
  absBtn:           se.absBtn,
  absBtnActive:     se.absBtnActive,
  absBtnText:       se.absBtnText,
  absBtnTextActive: se.absBtnTextActive,
  scoreWrap:        se.scoreWrap,
  scoreInput:       se.scoreInput,
  scoreInputAbsent: se.scoreInputAbsent,
  scorePct:         se.scorePct,
};
