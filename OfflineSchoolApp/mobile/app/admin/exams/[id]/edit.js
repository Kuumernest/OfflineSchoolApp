// app/admin/exams/[id]/edit.js
"use strict";

import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  ActivityIndicator, Alert, TextInput, StatusBar, Modal, FlatList,
} from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { Ionicons }     from "@expo/vector-icons";
import { useAuthStore } from "../../../../src/store/auth.store";
import { ExamService }  from "../../../../src/services/exam.service";
import { getPickerClasses } from "../../../../src/services/pickerData.service";
import DateField        from "../../../../src/components/DateField";
import { useTranslation } from "../../../../src/i18n/useTranslation";
import { errorText } from "../../../../src/utils/appError";
import { useAcademicTerms } from "../../../../src/hooks/useAcademicTerms";
import { COLORS, ACCENT, SEMANTIC } from "../../../../src/theme/colors";
import { HeaderIcon, IconSquare } from "../../../../src/components/Tinted";

// ─────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────

const EXAM_TYPES = [
  { value: "test",            labelKey: "examEdit.typeTest"            },
  { value: "practical",       labelKey: "examEdit.typePractical"       },
  { value: "promotion_exam",  labelKey: "examEdit.typePromotionExam"   },
];

// Exam.term is a number, 1–3. The values were "first_term"…, which the
// server refuses (400), so no edit could be saved, and a stored 2 matched no
// option. Strings for the picker; sent as a number. The picker offers the
// year's own terms (useAcademicTerms); these name a term the school left
// unnamed, and are the fallback when the year cannot be read.
const TERM_LABEL_KEYS = { 1: "examEdit.termFirst", 2: "examEdit.termSecond", 3: "examEdit.termThird" };

/** Turn a labelKey table into the { value, label } shape OptionPicker renders. */
const translateOptions = (t, options) =>
  options.map((o) => ({ value: o.value, label: t(o.labelKey) }));

// Academic years: last year through two years ahead, "YYYY/YYYY+1" — picked,
// never typed, so records can't end up with mismatched year keys.
const _ay = new Date().getFullYear();
const ACADEMIC_YEARS = [
  `${_ay - 1}/${_ay}`,
  `${_ay}/${_ay + 1}`,
  `${_ay + 1}/${_ay + 2}`,
];

const C = {
  primary:   "#4F46E5",
  primaryBg: "#EEF2FF",
  success:   "#059669",
  error:     "#DC2626",
  white:     "#FFFFFF",
  gray50:    "#F9FAFB",
  gray100:   "#F3F4F6",
  gray200:   "#E5E7EB",
  gray300:   "#D1D5DB",
  gray400:   "#9CA3AF",
  gray500:   "#6B7280",
  gray600:   "#4B5563",
  gray700:   "#374151",
  gray900:   "#111827",
};

// ─────────────────────────────────────────────────────────
// DATE HELPERS
// ─────────────────────────────────────────────────────────

function isValidDate(str) {
  if (!str) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  return !isNaN(new Date(str).getTime());
}

// ─────────────────────────────────────────────────────────
// UI HELPERS
// ─────────────────────────────────────────────────────────

const SectionTitle = ({ children, noMargin, icon, accent = "amber" }) => (
  <View style={[s.sectionTitleRow, noMargin && { marginBottom: 0 }]}>
    <IconSquare icon={icon} accent={accent} size={28} />
    <Text style={s.sectionTitle}>{children}</Text>
  </View>
);

const Field = ({ label, required, children, hint }) => (
  <View style={s.field}>
    <Text style={s.fieldLabel}>
      {label}
      {required && <Text style={s.required}> *</Text>}
    </Text>
    {children}
    {!!hint && <Text style={s.fieldHint}>{hint}</Text>}
  </View>
);

const StyledInput = ({
  value, onChangeText, placeholder,
  keyboardType, multiline, numberOfLines,
  maxLength, editable = true,
}) => (
  <TextInput
    style={[
      s.input,
      multiline && { height: (numberOfLines || 3) * 28, textAlignVertical: "top" },
      !editable && { opacity: 0.5 },
    ]}
    value={value}
    onChangeText={onChangeText}
    placeholder={placeholder}
    placeholderTextColor={C.gray400}
    keyboardType={keyboardType || "default"}
    multiline={multiline}
    numberOfLines={numberOfLines}
    maxLength={maxLength}
    editable={editable}
  />
);

const DateInput = DateField; // shared native calendar picker (YYYY-MM-DD in/out)

const OptionPicker = ({ options, value, onChange }) => (
  <View style={s.optionGrid}>
    {options.map((opt) => {
      const selected = value === opt.value;
      return (
        <TouchableOpacity
          key={opt.value}
          style={[s.optionBtn, selected && s.optionBtnSelected]}
          onPress={() => onChange(opt.value)}
          activeOpacity={0.7}
        >
          <Text style={[s.optionText, selected && s.optionTextSelected]}>
            {opt.label}
          </Text>
        </TouchableOpacity>
      );
    })}
  </View>
);

// ─────────────────────────────────────────────────────────
// CLASS PICKER MODAL
// ─────────────────────────────────────────────────────────

const ClassPickerModal = ({
  visible, availableClasses, selectedIds,
  onToggle, onClose, loading, t,
}) => (
  <Modal
    visible={visible}
    transparent
    animationType="slide"
    onRequestClose={onClose}
  >
    <TouchableOpacity style={cm.overlay} activeOpacity={1} onPress={onClose}>
      <TouchableOpacity style={cm.sheet} activeOpacity={1} onPress={() => {}}>
        <View style={cm.handle} />
        <View style={cm.header}>
          <Text style={cm.title}>{t("examEdit.pickClassesTitle")}</Text>
          <TouchableOpacity
            onPress={onClose}
            style={cm.closeBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="checkmark" size={22} color={C.primary} />
          </TouchableOpacity>
        </View>
        <Text style={cm.sub}>{t("examEdit.pickClassesSub")}</Text>

        {loading ? (
          <View style={cm.loadingBox}>
            <ActivityIndicator size="large" color={C.primary} />
            <Text style={cm.loadingText}>{t("examEdit.loadingClasses")}</Text>
          </View>
        ) : availableClasses.length === 0 ? (
          <View style={cm.empty}>
            <IconSquare icon="school" accent="indigo" size={56} radius={16} />
            <Text style={cm.emptyText}>{t("examEdit.noClassesFound")}</Text>
            <Text style={cm.emptySubText}>{t("examEdit.noClassesSub")}</Text>
          </View>
        ) : (
          <FlatList
            data={availableClasses}
            keyExtractor={(item) => String(item._id || item.id)}
            contentContainerStyle={{ gap: 8, paddingBottom: 24 }}
            showsVerticalScrollIndicator={false}
            renderItem={({ item }) => {
              const cid      = String(item._id || item.id);
              const selected = selectedIds.includes(cid);
              const name     = item.name || item.className || t("examEdit.unknownClass");
              return (
                <TouchableOpacity
                  style={[cm.classRow, selected && cm.classRowSelected]}
                  onPress={() => onToggle(cid, name)}
                  activeOpacity={0.7}
                >
                  <View style={cm.classIcon}>
                    <Ionicons
                      name="school-outline"
                      size={18}
                      color={COLORS.onPrimary}
                    />
                  </View>
                  <View style={cm.classInfo}>
                    <Text style={[cm.className, selected && { color: ACCENT.indigo.deep }]}>{name}</Text>
                    {(item.level || item.section) && (
                      <Text style={cm.classGrade}>
                        {[item.level, item.section].filter(Boolean).join(" · ")}
                      </Text>
                    )}
                    {item.studentCount != null && (
                      <Text style={cm.classStudents}>
                        {item.studentCount === 1
                          ? t("examEdit.studentOne")
                          : t("examEdit.studentsMany", {
                              count: item.studentCount,
                            })}
                      </Text>
                    )}
                  </View>
                  <View style={[
                    cm.checkbox,
                    selected && { backgroundColor: ACCENT.indigo.solid, borderColor: ACCENT.indigo.solid },
                  ]}>
                    {selected && <Ionicons name="checkmark" size={14} color={C.white} />}
                  </View>
                </TouchableOpacity>
              );
            }}
          />
        )}
      </TouchableOpacity>
    </TouchableOpacity>
  </Modal>
);

const cm = StyleSheet.create({
  overlay: {
    flex:            1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent:  "flex-end",
  },
  sheet: {
    backgroundColor:      C.white,
    borderTopLeftRadius:  24,
    borderTopRightRadius: 24,
    padding:              20,
    paddingTop:           12,
    maxHeight:            "78%",
  },
  handle: {
    width:           40,
    height:          4,
    backgroundColor: C.gray200,
    borderRadius:    2,
    alignSelf:       "center",
    marginBottom:    14,
  },
  header: {
    flexDirection:  "row",
    alignItems:     "center",
    justifyContent: "space-between",
    marginBottom:   4,
  },
  title:        { fontSize: 17, fontWeight: "700", color: C.gray900 },
  closeBtn:     { padding: 4 },
  sub:          { fontSize: 13, color: C.gray500, marginBottom: 16, lineHeight: 18 },
  loadingBox:   { alignItems: "center", paddingVertical: 48, gap: 12 },
  loadingText:  { fontSize: 14, color: C.gray500 },
  empty:        { alignItems: "center", paddingVertical: 40, gap: 8 },
  emptyText:    { fontSize: 14, fontWeight: "600", color: COLORS.text },
  emptySubText: { fontSize: 12, color: COLORS.textSecondary, textAlign: "center" },
  classRow: {
    flexDirection:   "row",
    alignItems:      "center",
    gap:             12,
    backgroundColor: COLORS.surface,
    borderRadius:    12,
    padding:         14,
    borderWidth:     1,
    borderColor:     COLORS.border,
  },
  classRowSelected: { borderColor: ACCENT.indigo.base, backgroundColor: ACCENT.indigo.wash },
  classIcon: {
    width:           36,
    height:          36,
    borderRadius:    10,
    backgroundColor: ACCENT.indigo.solid,
    alignItems:      "center",
    justifyContent:  "center",
  },
  classInfo:     { flex: 1 },
  className:     { fontSize: 14, fontWeight: "600", color: C.gray900 },
  classGrade:    { fontSize: 11, color: COLORS.textSecondary, marginTop: 2 },
  classStudents: { fontSize: 11, color: COLORS.textSecondary, marginTop: 1 },
  checkbox: {
    width:          22,
    height:         22,
    borderRadius:   6,
    borderWidth:    2,
    borderColor:    C.gray300,
    alignItems:     "center",
    justifyContent: "center",
  },
});

// ─────────────────────────────────────────────────────────
// MAIN SCREEN
// ─────────────────────────────────────────────────────────

export default function EditExamScreen() {
  const router   = useRouter();
  const { id }   = useLocalSearchParams();
  const user     = useAuthStore((s) => s.user);
  const schoolId = user?.schoolId;
  const { t }    = useTranslation();

  const classesLoadedRef  = useRef(false);
  const classesLoadingRef = useRef(false);

  const [loading,          setLoading]          = useState(true);
  const [saving,           setSaving]           = useState(false);
  const [exam,             setExam]             = useState(null);
  const [classPickerOpen,  setClassPickerOpen]  = useState(false);
  const [availableClasses, setAvailableClasses] = useState([]);
  const [classesLoading,   setClassesLoading]   = useState(false);

  const [name,            setName]            = useState("");
  const [type,            setType]            = useState("test");
  const [term,            setTerm]            = useState("1");
  const [sequenceNumber,  setSequenceNumber]  = useState("");
  const [academicYear,    setAcademicYear]    = useState("");
  const [startDate,       setStartDate]       = useState("");
  const [endDate,         setEndDate]         = useState("");
  const [totalMarks,      setTotalMarks]      = useState("100");
  const [passMark,        setPassMark]        = useState("50");
  const [description,     setDescription]     = useState("");
  const [instructions,    setInstructions]    = useState("");
  const [selectedClasses, setSelectedClasses] = useState([]);

  // ── Load exam ──────────────────────────────────────────
  const termLabel = useCallback((n) => (TERM_LABEL_KEYS[n] ? t(TERM_LABEL_KEYS[n]) : String(n)), [t]);
  const { options: yearTerms } = useAcademicTerms(schoolId, academicYear, termLabel);

  const loadExam = useCallback(async () => {
    try {
      setLoading(true);
      const res = await ExamService.getExamById(id, schoolId);
      const e   = res?.exam;
      if (!e) throw new Error(t("examEdit.notFound"));

      setExam(e);
      setName(e.name              || "");
      setType(e.type              || "test");
      setTerm(e.term != null && e.term !== "" ? String(e.term) : "1");
      setSequenceNumber(e.sequenceNumber != null ? String(e.sequenceNumber) : "");
      setAcademicYear(e.academicYear || "");
      setStartDate(e.startDate    || "");
      setEndDate(e.endDate        || "");
      setTotalMarks(String(e.totalMarks ?? 100));
      setPassMark(String(e.passMark     ?? 50));
      setDescription(e.description    || "");
      setInstructions(e.instructions  || "");

      if (Array.isArray(e.classes) && e.classes.length > 0) {
        setSelectedClasses(
          e.classes.map((c) => ({
            classId:   String(c._id || c.id || c.classId),
            className: c.name || c.className || t("examEdit.unknownClass"),
          }))
        );
      } else if (Array.isArray(e.classIds) && e.classIds.length > 0) {
        setSelectedClasses(
          e.classIds.map((cid) => ({ classId: String(cid), className: "Class" }))
        );
      } else if (e.classId) {
        setSelectedClasses([{ classId: String(e.classId), className: e.className || t("academic.class") }]);
      } else {
        setSelectedClasses([]);
      }
    } catch (err) {
      Alert.alert(t("examEdit.errorTitle"), errorText(t, err, "examEdit.loadFailed"));
      router.back();
    } finally {
      setLoading(false);
    }
  }, [id, schoolId]);

  useEffect(() => { loadExam(); }, [loadExam]);

  // ── Load classes ───────────────────────────────────────
  const loadAvailableClasses = useCallback(async () => {
    if (classesLoadingRef.current || classesLoadedRef.current) return;
    classesLoadingRef.current = true;
    setClassesLoading(true);

    try {
      // Local-first (refreshed from the server when it answers), so the
      // picker is not silently empty offline.
      const list = schoolId ? await getPickerClasses() : [];

      setAvailableClasses(list);
      classesLoadedRef.current = true;

      if (list.length > 0) {
        setSelectedClasses((prev) =>
          prev.map((sel) => {
            if (sel.className !== "Class") return sel;
            const found = list.find((c) => String(c._id || c.id) === sel.classId);
            return found
              ? { ...sel, className: found.name || found.className || sel.className }
              : sel;
          })
        );
      }
    } catch (err) {
      console.warn("Failed to load classes:", err.message);
      setSelectedClasses((prev) => {
        setAvailableClasses(prev.map((c) => ({ _id: c.classId, name: c.className })));
        return prev;
      });
      classesLoadedRef.current = true;
    } finally {
      classesLoadingRef.current = false;
      setClassesLoading(false);
    }
  }, [schoolId]);

  const handleOpenClassPicker = () => {
    if (!classesLoadedRef.current) loadAvailableClasses();
    setClassPickerOpen(true);
  };

  const toggleClass = useCallback((classId, className) => {
    setSelectedClasses((prev) => {
      const exists = prev.some((c) => c.classId === classId);
      return exists
        ? prev.filter((c) => c.classId !== classId)
        : [...prev, { classId, className }];
    });
  }, []);

  // ── Validate ───────────────────────────────────────────
  const validate = useCallback(() => {
    if (!name.trim()) {
      Alert.alert(t("examEdit.validationTitle"), t("examEdit.nameRequired"));
      return false;
    }
    if (!academicYear.trim()) {
      Alert.alert(t("examEdit.validationTitle"), t("examEdit.yearRequired"));
      return false;
    }
    if (startDate && !isValidDate(startDate)) {
      Alert.alert(t("examEdit.validationTitle"), t("examEdit.startDateFormat"));
      return false;
    }
    if (endDate && !isValidDate(endDate)) {
      Alert.alert(t("examEdit.validationTitle"), t("examEdit.endDateFormat"));
      return false;
    }
    if (startDate && endDate && new Date(startDate) > new Date(endDate)) {
      Alert.alert(t("examEdit.validationTitle"), t("examEdit.endAfterStart"));
      return false;
    }
    // As on web and on create: a test belongs to a sequence.
    if (type === "test" && !sequenceNumber) {
      Alert.alert(t("examEdit.validationTitle"), t("examNew.errSequenceRequired"));
      return false;
    }
    const tm = Number(totalMarks);
    const pm = Number(passMark);
    if (isNaN(tm) || tm <= 0) {
      Alert.alert(t("examEdit.validationTitle"), t("examEdit.totalMarksPositive"));
      return false;
    }
    if (isNaN(pm) || pm < 0 || pm > tm) {
      Alert.alert(t("examEdit.validationTitle"), t("examEdit.passMarkRange"));
      return false;
    }
    return true;
  }, [name, academicYear, startDate, endDate, totalMarks, passMark, type, sequenceNumber, t]);

  // ── Save ───────────────────────────────────────────────
  const handleSave = useCallback(async () => {
    if (!validate()) return;
    try {
      setSaving(true);
      await ExamService.updateExam(id, {
        name:         name.trim(),
        type,
        term:         Number(term),
        // null clears it (a practical), which PUT accepts (exam.routes.js).
        sequenceNumber: type !== "practical" && sequenceNumber ? Number(sequenceNumber) : null,
        academicYear: academicYear.trim(),
        startDate:    startDate.trim()    || undefined,
        endDate:      endDate.trim()      || undefined,
        totalMarks:   Number(totalMarks),
        passMark:     Number(passMark),
        description:  description.trim()  || undefined,
        instructions: instructions.trim() || undefined,
        classes:      selectedClasses.map((c) => c.classId),
        classIds:     selectedClasses.map((c) => c.classId),
        classId:      selectedClasses[0]?.classId || undefined,
        className:    selectedClasses.length
          ? selectedClasses.map((c) => c.className).join(", ")
          : undefined,
      }, schoolId);
      Alert.alert(t("examEdit.savedTitle"), t("examEdit.savedBody"), [
        { text: t("examEdit.ok"), onPress: () => router.back() },
      ]);
    } catch (err) {
      Alert.alert(
        t("examEdit.saveFailedTitle"),
        errorText(t, err, "examEdit.saveFailedBody")
      );
    } finally {
      setSaving(false);
    }
  }, [
    validate, name, type, term, sequenceNumber, academicYear,
    startDate, endDate, totalMarks, passMark,
    description, instructions, selectedClasses, id, schoolId,
  ]);

  // ── Delete ─────────────────────────────────────────────
  const handleDelete = useCallback(() => {
    Alert.alert(
      t("examEdit.deleteTitle"),
      t("examEdit.deleteBody", { name: exam?.name }),
      [
        { text: t("examEdit.cancel"), style: "cancel" },
        {
          text:    t("examEdit.delete"),
          style:   "destructive",
          onPress: async () => {
            try {
              await ExamService.deleteExam(id, schoolId);
              router.replace("/admin/exams");
            } catch (err) {
              Alert.alert(
                t("examEdit.errorTitle"),
                errorText(t, err, "examEdit.deleteFailed")
              );
            }
          },
        },
      ]
    );
  }, [exam, id, schoolId]);

  if (loading) {
    return (
      <View style={s.centered}>
        <ActivityIndicator size="large" color={C.primary} />
        <Text style={s.loadingText}>{t("examEdit.loadingExam")}</Text>
      </View>
    );
  }

  const selectedIds    = selectedClasses.map((c) => c.classId);
  const typeOptions    = translateOptions(t, EXAM_TYPES);
  // The exam's own term stays on offer even if the year no longer lists it:
  // an edit never moves an exam to another term unless somebody picks one.
  const termOptions    = yearTerms.some((o) => o.value === term)
    ? yearTerms : [...yearTerms, { value: term, label: termLabel(Number(term)) }];
  // The picked term's sequences; the exam's own stays on offer, like its term.
  const termSequences  = (yearTerms.find((o) => o.value === term)?.sequences ?? [])
    .map((sq) => ({ value: String(sq.number), label: sq.name || t("examNew.sequenceN", { n: sq.number }) }));
  const sequenceOptions = !sequenceNumber || termSequences.some((o) => o.value === sequenceNumber)
    ? termSequences
    : [...termSequences, { value: sequenceNumber, label: t("examNew.sequenceN", { n: sequenceNumber }) }];
  const tm             = Number(totalMarks);
  const pm             = Number(passMark);
  const passRatePct    = tm > 0 ? ((pm / tm) * 100).toFixed(1) : null;

  return (
    <View style={s.container}>
      <StatusBar barStyle="dark-content" backgroundColor={C.white} />

      <ClassPickerModal
        visible={classPickerOpen}
        availableClasses={availableClasses}
        selectedIds={selectedIds}
        onToggle={toggleClass}
        onClose={() => setClassPickerOpen(false)}
        loading={classesLoading}
        t={t}
      />

      {/* Header */}
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => router.back()} activeOpacity={0.7}>
          <Ionicons name="arrow-back" size={24} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon style={s.headerIcon} />
        <View style={s.headerCenter}>
          <Text style={s.headerTitle} numberOfLines={1}>
            {t("examEdit.title")}
          </Text>
          <Text style={s.headerSub} numberOfLines={1}>{exam?.name || ""}</Text>
        </View>
        <TouchableOpacity
          style={[s.saveHeaderBtn, saving && { opacity: 0.6 }]}
          onPress={handleSave}
          disabled={saving}
          activeOpacity={0.8}
        >
          {saving
            ? <ActivityIndicator size="small" color={C.white} />
            : <Text style={s.saveHeaderBtnText}>{t("examEdit.save")}</Text>
          }
        </TouchableOpacity>
      </View>

      {/* Form */}
      <ScrollView
        style={s.scroll}
        contentContainerStyle={s.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* Basic Info */}
        <View style={s.card}>
          <SectionTitle icon="document-text">{t("examEdit.basicInfo")}</SectionTitle>
          <Field label={t("examEdit.labelName")} required>
            <StyledInput value={name} onChangeText={setName} placeholder={t("examEdit.namePlaceholder")} maxLength={120} />
          </Field>
          <Field label={t("examEdit.labelType")} required>
            <OptionPicker options={typeOptions} value={type} onChange={setType} />
          </Field>
          <Field label={t("examEdit.labelYear")} required>
            <OptionPicker
              options={
                !academicYear || ACADEMIC_YEARS.includes(academicYear)
                  ? ACADEMIC_YEARS
                  : [academicYear, ...ACADEMIC_YEARS]
              }
              value={academicYear}
              onChange={setAcademicYear}
            />
          </Field>
          <Field label={t("examEdit.labelTerm")} required>
            <OptionPicker options={termOptions} value={term} onChange={setTerm} />
          </Field>
          {type !== "practical" && (
            <Field
              label={t("examNew.labelSequence")}
              required={type === "test"}
              hint={t("examNew.sequenceHint")}
            >
              <OptionPicker options={sequenceOptions} value={sequenceNumber} onChange={setSequenceNumber} />
            </Field>
          )}
        </View>

        {/* Classes */}
        <View style={s.card}>
          <View style={s.classSectionHeader}>
            <SectionTitle noMargin icon="school" accent="indigo">{t("examEdit.classesTitle")}</SectionTitle>
            <TouchableOpacity style={s.addClassBtn} onPress={handleOpenClassPicker} activeOpacity={0.7}>
              <Ionicons name="add" size={18} color={C.primary} />
              <Text style={s.addClassBtnText}>{t("examEdit.addEdit")}</Text>
            </TouchableOpacity>
          </View>

          {selectedClasses.length === 0 ? (
            <TouchableOpacity style={s.noClassBox} onPress={handleOpenClassPicker} activeOpacity={0.7}>
              <IconSquare icon="school" accent="indigo" size={40} />
              <Text style={s.noClassText}>{t("examEdit.noClassesSelected")}</Text>
              <Text style={s.noClassSub}>{t("examEdit.noClassesHint")}</Text>
            </TouchableOpacity>
          ) : (
            <View style={s.classChipWrap}>
              {selectedClasses.map((c) => (
                <View key={c.classId} style={s.classChip}>
                  <Ionicons name="school-outline" size={12} color={ACCENT.indigo.deep} />
                  <Text style={s.classChipText} numberOfLines={1}>{c.className}</Text>
                  <TouchableOpacity
                    onPress={() => toggleClass(c.classId, c.className)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons name="close" size={14} color={ACCENT.indigo.deep} />
                  </TouchableOpacity>
                </View>
              ))}
              <TouchableOpacity style={s.editClassChip} onPress={handleOpenClassPicker} activeOpacity={0.7}>
                <Ionicons name="pencil-outline" size={12} color={COLORS.textSecondary} />
                <Text style={s.editClassChipText}>{t("examEdit.edit")}</Text>
              </TouchableOpacity>
            </View>
          )}
          {selectedClasses.length > 0 && (
            <Text style={s.classCount}>
              {selectedClasses.length === 1
                ? t("examEdit.classesSelectedOne")
                : t("examEdit.classesSelectedMany", {
                    count: selectedClasses.length,
                  })}
            </Text>
          )}
        </View>

        {/* Dates */}
        <View style={s.card}>
          <SectionTitle icon="calendar">{t("examEdit.datesTitle")}</SectionTitle>
          <View style={s.dateRow}>
            <View style={s.dateField}>
              <DateInput label={t("examEdit.labelStartDate")} value={startDate} onChange={setStartDate} />
            </View>
            <View style={s.dateField}>
              <DateInput label={t("examEdit.labelEndDate")} value={endDate} onChange={setEndDate} />
            </View>
          </View>
        </View>

        {/* Marks */}
        <View style={s.card}>
          <SectionTitle icon="stats-chart">{t("examEdit.marksTitle")}</SectionTitle>
          <View style={s.dateRow}>
            <View style={s.dateField}>
              <Field label={t("examEdit.labelTotalMarks")} required>
                <StyledInput value={totalMarks} onChangeText={setTotalMarks} placeholder="100" keyboardType="numeric" maxLength={6} />
              </Field>
            </View>
            <View style={s.dateField}>
              <Field label={t("examEdit.labelPassMark")} required>
                <StyledInput value={passMark} onChangeText={setPassMark} placeholder="50" keyboardType="numeric" maxLength={6} />
              </Field>
            </View>
          </View>
          {passRatePct !== null && (
            <View style={s.passPreview}>
              <Ionicons name="information-circle-outline" size={14} color={SEMANTIC.info.icon} />
              <Text style={s.passPreviewText}>
                {t("examEdit.passRate", { value: passRatePct })}
              </Text>
            </View>
          )}
        </View>

        {/* Additional */}
        <View style={s.card}>
          <SectionTitle icon="information-circle">{t("examEdit.additionalInfo")}</SectionTitle>
          <Field
            label={t("examEdit.labelDescription")}
            hint={t("examEdit.descriptionHint")}
          >
            <StyledInput value={description} onChangeText={setDescription} placeholder={t("examEdit.descriptionPlaceholder")} multiline numberOfLines={3} maxLength={500} />
          </Field>
          <Field
            label={t("examEdit.labelInstructions")}
            hint={t("examEdit.instructionsHint")}
          >
            <StyledInput value={instructions} onChangeText={setInstructions} placeholder={t("examEdit.instructionsPlaceholder")} multiline numberOfLines={4} maxLength={1000} />
          </Field>
        </View>

        {/* Save */}
        <TouchableOpacity
          style={[s.saveBtn, saving && { opacity: 0.6 }]}
          onPress={handleSave}
          disabled={saving}
          activeOpacity={0.8}
        >
          {saving ? (
            <>
              <ActivityIndicator size="small" color={C.white} />
              <Text style={s.saveBtnText}>{t("examEdit.saving")}</Text>
            </>
          ) : (
            <>
              <Ionicons name="checkmark-circle" size={20} color={C.white} />
              <Text style={s.saveBtnText}>{t("examEdit.saveChanges")}</Text>
            </>
          )}
        </TouchableOpacity>

        {/* Danger zone */}
        <View style={s.dangerCard}>
          <Text style={s.dangerTitle}>{t("examEdit.dangerTitle")}</Text>
          <Text style={s.dangerSub}>
            {t("examEdit.dangerSub")}
          </Text>
          <TouchableOpacity style={s.deleteBtn} onPress={handleDelete} activeOpacity={0.8}>
            <Ionicons name="trash-outline" size={16} color={C.error} />
            <Text style={s.deleteBtnText}>{t("examEdit.deleteBtn")}</Text>
          </TouchableOpacity>
        </View>

        <View style={{ height: 40 }} />
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  container:    { flex: 1, backgroundColor: C.gray50 },
  centered:     { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: C.gray50, gap: 12 },
  loadingText:  { color: C.gray500, fontSize: 14 },
  header: {
    flexDirection:     "row",
    alignItems:        "center",
    paddingHorizontal: 16,
    paddingTop:        60,
    paddingBottom:     14,
    backgroundColor:   COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap:               10,
  },
  backBtn: {
    width:           40,
    height:          40,
    borderRadius:    12,
    backgroundColor: COLORS.border,
    alignItems:      "center",
    justifyContent:  "center",
  },
  headerIcon:        { marginRight: 0 },
  headerCenter:      { flex: 1 },
  headerTitle:       { fontSize: 16, fontWeight: "700", color: COLORS.text },
  headerSub:         { fontSize: 11, color: COLORS.textSecondary, marginTop: 2 },
  saveHeaderBtn: {
    backgroundColor:   C.primary,
    borderRadius:      10,
    paddingVertical:   8,
    paddingHorizontal: 16,
    minWidth:          60,
    alignItems:        "center",
    justifyContent:    "center",
  },
  saveHeaderBtnText: { color: C.white, fontWeight: "700", fontSize: 14 },
  scroll:            { flex: 1 },
  scrollContent:     { padding: 16 },
  card: {
    backgroundColor: C.white,
    borderRadius:    16,
    padding:         16,
    marginBottom:    16,
    shadowColor:     COLORS.shadow,
    shadowOpacity:   0.04,
    shadowRadius:    6,
    elevation:       2,
  },
  sectionTitleRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 14, flexShrink: 1 },
  sectionTitle: { fontSize: 14, fontWeight: "700", color: COLORS.text, flexShrink: 1 },
  field:        { marginBottom: 16 },
  fieldLabel: {
    fontSize:      12,
    fontWeight:    "600",
    color:         COLORS.text,
    marginBottom:  6,
    textTransform: "uppercase",
  },
  required:  { color: C.error },
  fieldHint: { fontSize: 11, color: COLORS.textSecondary, marginTop: 4 },
  input: {
    backgroundColor:   COLORS.surface,
    borderWidth:       1,
    borderColor:       COLORS.border,
    borderRadius:      10,
    paddingHorizontal: 14,
    paddingVertical:   12,
    fontSize:          14,
    color:             COLORS.text,
    minHeight:         46,
  },
  optionGrid:         { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  optionBtn: {
    paddingHorizontal: 12,
    paddingVertical:   8,
    borderRadius:      8,
    borderWidth:       1,
    borderColor:       COLORS.border,
    backgroundColor:   COLORS.surface,
  },
  optionBtnSelected:  { borderColor: ACCENT.amber.base, backgroundColor: ACCENT.amber.wash },
  optionText:         { fontSize: 13, fontWeight: "500", color: COLORS.textSecondary },
  optionTextSelected: { color: ACCENT.amber.deep, fontWeight: "700" },
  classSectionHeader: {
    flexDirection:  "row",
    alignItems:     "center",
    justifyContent: "space-between",
    marginBottom:   12,
  },
  addClassBtn: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               4,
    backgroundColor:   C.primaryBg,
    borderRadius:      8,
    paddingHorizontal: 10,
    paddingVertical:   6,
  },
  addClassBtnText: { fontSize: 13, fontWeight: "600", color: C.primary },
  noClassBox: {
    alignItems:        "center",
    paddingVertical:   28,
    gap:               6,
    borderWidth:       1,
    borderColor:       ACCENT.indigo.base,
    borderRadius:      12,
    borderStyle:       "dashed",
    backgroundColor:   ACCENT.indigo.wash,
  },
  noClassText:   { fontSize: 14, fontWeight: "600", color: COLORS.text },
  noClassSub:    { fontSize: 12, color: COLORS.textSecondary, textAlign: "center", paddingHorizontal: 20 },
  classChipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  classChip: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               5,
    backgroundColor:   ACCENT.indigo.wash,
    borderRadius:      8,
    paddingHorizontal: 10,
    paddingVertical:   6,
    borderWidth:       1,
    borderColor:       ACCENT.indigo.base + "4D",
    maxWidth:          160,
  },
  classChipText: { fontSize: 13, fontWeight: "600", color: ACCENT.indigo.deep, flexShrink: 1 },
  editClassChip: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               4,
    backgroundColor:   COLORS.surface,
    borderRadius:      8,
    paddingHorizontal: 10,
    paddingVertical:   6,
    borderWidth:       1,
    borderColor:       COLORS.border,
  },
  editClassChipText: { fontSize: 13, fontWeight: "500", color: COLORS.textSecondary },
  classCount:        { fontSize: 12, color: COLORS.textSecondary, marginTop: 10 },
  dateRow:           { flexDirection: "row", gap: 12 },
  dateField:         { flex: 1 },
  passPreview: {
    flexDirection:   "row",
    alignItems:      "center",
    gap:             6,
    backgroundColor: SEMANTIC.info.bg,
    borderRadius:    8,
    padding:         10,
    marginTop:       4,
  },
  passPreviewText: { fontSize: 13, color: SEMANTIC.info.text, fontWeight: "600" },
  saveBtn: {
    flexDirection:   "row",
    alignItems:      "center",
    justifyContent:  "center",
    gap:             8,
    backgroundColor: C.primary,
    borderRadius:    14,
    paddingVertical: 16,
    marginBottom:    16,
    shadowColor:     C.primary,
    shadowOpacity:   0.3,
    shadowRadius:    8,
    elevation:       4,
  },
  saveBtnText: { color: C.white, fontWeight: "700", fontSize: 16 },
  dangerCard: {
    backgroundColor: SEMANTIC.error.bg,
    borderRadius:    16,
    padding:         16,
    marginBottom:    16,
    borderWidth:     1,
    borderColor:     SEMANTIC.error.box,
  },
  dangerTitle: { fontSize: 14, fontWeight: "700", color: SEMANTIC.error.text, marginBottom: 6 },
  dangerSub:   { fontSize: 13, color: COLORS.textSecondary, lineHeight: 20, marginBottom: 14 },
  deleteBtn: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               8,
    borderWidth:       1,
    borderColor:       C.error,
    borderRadius:      10,
    paddingVertical:   12,
    paddingHorizontal: 16,
    alignSelf:         "flex-start",
  },
  deleteBtnText: { fontSize: 14, fontWeight: "600", color: C.error },
});