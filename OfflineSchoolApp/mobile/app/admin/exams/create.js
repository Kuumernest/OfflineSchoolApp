// app/admin/exams/create.js
"use strict";

import React, {
  useState, useCallback, useMemo, useEffect,
} from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  TextInput, ActivityIndicator, Alert, StatusBar,
} from "react-native";
import { useRouter }    from "expo-router";
import { Ionicons }     from "@expo/vector-icons";
import { useAuthStore } from "../../../src/store/auth.store";
import { ExamService }  from "../../../src/services/exam.service";
import {
  getPickerClasses,
  getPickerTeachers,
  getPickerSubjects,
} from "../../../src/services/pickerData.service";
import DateField        from "../../../src/components/DateField";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { errorText } from "../../../src/utils/appError";
import { useAcademicTerms } from "../../../src/hooks/useAcademicTerms";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { tileShell } from "../../../src/components/Tiles";
import { HeaderIcon, IconSquare } from "../../../src/components/Tinted";

// ─────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────

/*
 * Continuous assessment is deliberately NOT offered here.
 *
 * A CA belongs to a sequence — that binding is what pairs it with the paper
 * and what makes its marks count for anything. A CA made by hand here, apart
 * from its paper, could be paired with the wrong one.
 *
 * There is no gap for a school: creating a sequence exam creates its CA
 * automatically, server-side, whichever client asked for it. The exam list and
 * the mark-entry screens on this device show and mark CA exams like any other.
 */
const examTypeOptions = (t) => [
  { value: "test",            label: t("examNew.typeTest")            },
  { value: "practical",       label: t("examNew.typePractical")       },
  { value: "promotion_exam",  label: t("examNew.typePromotionExam")   },
];

// The term picker offers the year's own terms (useAcademicTerms): a school of
// two semesters sees two, named as it names them. The fixed three are the
// fallback when the structure cannot be read.

const statusOptions = (t) => [
  { value: "draft",     label: t("examNew.statusDraft")     },
  { value: "scheduled", label: t("examNew.statusScheduled") },
];

const currentYear    = new Date().getFullYear();
const ACADEMIC_YEARS = [
  `${currentYear - 1}/${currentYear}`,
  `${currentYear}/${currentYear + 1}`,
  `${currentYear + 1}/${currentYear + 2}`,
];

const stepList = (t) => [
  { key: "details",  label: t("examNew.stepDetails"),  icon: "document-text-outline"    },
  { key: "subjects", label: t("examNew.stepSubjects"), icon: "book-outline"             },
  { key: "review",   label: t("examNew.stepReview"),   icon: "checkmark-circle-outline" },
];

// ─────────────────────────────────────────────────────────
// DATE HELPER
// ─────────────────────────────────────────────────────────

function isValidDate(str) {
  if (!str) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  return !isNaN(new Date(str).getTime());
}

// ─────────────────────────────────────────────────────────
// REUSABLE FIELD COMPONENTS
// ─────────────────────────────────────────────────────────

/** A form section's title, headed by a solid icon square. */
const SectionTitle = ({ icon, accent = "amber", children, style }) => (
  <View style={[styles.sectionTitleRow, style]}>
    <IconSquare icon={icon} accent={accent} size={28} />
    <Text style={styles.sectionTitle}>{children}</Text>
  </View>
);

const FieldLabel = ({ label, required }) => (
  <Text style={fs.label}>
    {label}
    {required && <Text style={{ color: "#DC2626" }}> *</Text>}
  </Text>
);

const FieldInput = ({ label, required, error, ...props }) => (
  <View style={fs.field}>
    {label && <FieldLabel label={label} required={required} />}
    <TextInput
      style={[
        fs.input,
        props.multiline && fs.inputMulti,
        error && { borderColor: "#DC2626", borderWidth: 1.5 },
      ]}
      placeholderTextColor="#9CA3AF"
      {...props}
    />
    {error && <Text style={fs.errorText}>{error}</Text>}
  </View>
);

const DateInput = DateField; // shared native calendar picker (YYYY-MM-DD in/out)

const PickerRow = ({ label, required, options, value, onChange, error, hint }) => (
  <View style={fs.field}>
    {label && <FieldLabel label={label} required={required} />}
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={fs.pickerRow}
    >
      {options.map((opt) => {
        const v        = typeof opt === "string" ? opt : opt.value;
        const l        = typeof opt === "string" ? opt : opt.label;
        const isActive = value === v;
        return (
          <TouchableOpacity
            key={v}
            style={[fs.chip, isActive && fs.chipActive]}
            onPress={() => onChange(v)}
            activeOpacity={0.7}
          >
            <Text style={[fs.chipText, isActive && fs.chipTextActive]}>
              {l}
            </Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
    {error ? <Text style={fs.errorText}>{error}</Text>
      : hint ? <Text style={fs.hintText}>{hint}</Text> : null}
  </View>
);

const fs = StyleSheet.create({
  field:      { marginBottom: 20 },
  label:      { fontSize: 13, fontWeight: "600", color: COLORS.text, marginBottom: 8 },
  errorText:  { fontSize: 11, color: "#DC2626", marginTop: 4 },
  hintText:   { fontSize: 11, color: COLORS.textSecondary, marginTop: 4 },
  input: {
    backgroundColor:   COLORS.surface,
    borderRadius:      10,
    borderWidth:       1,
    borderColor:       COLORS.border,
    paddingHorizontal: 14,
    paddingVertical:   12,
    fontSize:          14,
    color:             COLORS.text,
  },
  inputMulti: { height: 90, textAlignVertical: "top" },
  pickerRow:  { gap: 8, paddingBottom: 4 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical:   8,
    borderRadius:      20,
    backgroundColor:   COLORS.surface,
    borderWidth:       1,
    borderColor:       COLORS.border,
  },
  chipActive:     { backgroundColor: ACCENT.amber.wash, borderColor: ACCENT.amber.base },
  chipText:       { fontSize: 13, fontWeight: "600", color: COLORS.textSecondary },
  chipTextActive: { color: ACCENT.amber.deep },
});

// ─────────────────────────────────────────────────────────
// STEP INDICATOR
// ─────────────────────────────────────────────────────────

const StepIndicator = ({ steps, currentStep }) => {
  const stepIndex = steps.findIndex((s) => s.key === currentStep);
  return (
    <View style={si.wrapper}>
      {steps.map((step, index) => {
        const isActive   = step.key === currentStep;
        const isComplete = index < stepIndex;
        return (
          <React.Fragment key={step.key}>
            <View style={si.stepCol}>
              <View style={[
                si.circle,
                isActive   && si.circleActive,
                isComplete && si.circleComplete,
              ]}>
                {isComplete
                  ? <Ionicons name="checkmark" size={14} color="#FFF" />
                  : <Text style={[
                      si.circleText,
                      (isActive || isComplete) && { color: "#FFF" },
                    ]}>
                      {index + 1}
                    </Text>
                }
              </View>
              <Text style={[
                si.stepLabel,
                isActive   && si.stepLabelActive,
                isComplete && si.stepLabelComplete,
              ]}>
                {step.label}
              </Text>
            </View>
            {index < steps.length - 1 && (
              <View style={[si.line, isComplete && si.lineComplete]} />
            )}
          </React.Fragment>
        );
      })}
    </View>
  );
};

const si = StyleSheet.create({
  wrapper: {
    flexDirection:     "row",
    alignItems:        "center",
    paddingHorizontal: 24,
    paddingVertical:   16,
    backgroundColor:   "#FFF",
    borderBottomWidth: 1,
    borderBottomColor: "#F3F4F6",
  },
  stepCol:           { alignItems: "center", gap: 4 },
  circle: {
    width:           28,
    height:          28,
    borderRadius:    14,
    backgroundColor: "#F3F4F6",
    borderWidth:     2,
    borderColor:     "#E5E7EB",
    alignItems:      "center",
    justifyContent:  "center",
  },
  circleActive:      { backgroundColor: "#4F46E5", borderColor: "#4F46E5" },
  circleComplete:    { backgroundColor: "#059669", borderColor: "#059669" },
  circleText:        { fontSize: 12, fontWeight: "700", color: "#9CA3AF" },
  stepLabel:         { fontSize: 10, color: "#9CA3AF", fontWeight: "600" },
  stepLabelActive:   { color: "#4F46E5" },
  stepLabelComplete: { color: "#059669" },
  line: {
    flex:             1,
    height:           2,
    backgroundColor:  "#E5E7EB",
    marginBottom:     16,
    marginHorizontal: 4,
  },
  lineComplete: { backgroundColor: "#059669" },
});

// ─────────────────────────────────────────────────────────
// STEP 1 — EXAM DETAILS
// ─────────────────────────────────────────────────────────

const StepDetails = ({ form, onChange, errors, termOptions, sequenceOptions }) => {
  const { t } = useTranslation();

  return (
  <ScrollView
    showsVerticalScrollIndicator={false}
    contentContainerStyle={styles.scroll}
    keyboardShouldPersistTabs="handled"
  >
    <View style={styles.section}>
      <SectionTitle icon="document-text">{t("examNew.sectionBasic")}</SectionTitle>

      <FieldInput
        label={t("examNew.labelExamName")}
        required
        placeholder={t("examNew.phExamName")}
        value={form.name}
        onChangeText={(v) => onChange("name", v)}
        error={errors.name}
      />

      <PickerRow
        label={t("examNew.labelExamType")}
        required
        options={examTypeOptions(t)}
        value={form.type}
        onChange={(v) => onChange("type", v)}
      />

      <PickerRow
        label={t("examNew.labelAcademicYear")}
        required
        options={ACADEMIC_YEARS}
        value={form.academicYear}
        onChange={(v) => onChange("academicYear", v)}
      />

      <PickerRow
        label={t("examNew.labelTerm")}
        required
        options={termOptions}
        value={form.term}
        onChange={(v) => onChange("term", v)}
      />

      {/* Which sequence this is decides which report card the exam feeds; the
          server stores it (exam.routes.js POST) and web requires it. A
          practical belongs to no sequence, as on web. */}
      {form.type !== "practical" && (
        <PickerRow
          label={t("examNew.labelSequence")}
          required={form.type !== "promotion_exam"}
          options={sequenceOptions}
          value={form.sequenceNumber}
          onChange={(v) => onChange("sequenceNumber", form.sequenceNumber === v ? "" : v)}
          error={errors.sequenceNumber}
          hint={t("examNew.sequenceHint")}
        />
      )}
    </View>

    <View style={styles.section}>
      <SectionTitle icon="calendar">{t("examNew.sectionSchedule")}</SectionTitle>
      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <DateInput
            label={t("examNew.labelStartDate")}
            value={form.startDate}
            onChange={(v) => onChange("startDate", v)}
          />
        </View>
        <View style={{ width: 12 }} />
        <View style={{ flex: 1 }}>
          <DateInput
            label={t("examNew.labelEndDate")}
            value={form.endDate}
            onChange={(v) => onChange("endDate", v)}
          />
        </View>
      </View>
    </View>

    <View style={styles.section}>
      <SectionTitle icon="stats-chart">{t("examNew.sectionScoring")}</SectionTitle>
      <View style={styles.row}>
        <View style={{ flex: 1 }}>
          <FieldInput
            label={t("examNew.labelTotalMarks")}
            required
            placeholder="100"
            value={form.totalMarks}
            onChangeText={(v) => onChange("totalMarks", v)}
            keyboardType="numeric"
            error={errors.totalMarks}
          />
        </View>
        <View style={{ width: 12 }} />
        <View style={{ flex: 1 }}>
          <FieldInput
            label={t("examNew.labelPassMark")}
            required
            placeholder="50"
            value={form.passMark}
            onChangeText={(v) => onChange("passMark", v)}
            keyboardType="numeric"
            error={errors.passMark}
          />
        </View>
      </View>

      {Number(form.totalMarks) > 0 && (
        <View style={styles.passPreview}>
          <Ionicons name="information-circle-outline" size={14} color={SEMANTIC.info.icon} />
          <Text style={styles.passPreviewText}>
            {t("examNew.passRate", {
              rate: ((Number(form.passMark) / Number(form.totalMarks)) * 100).toFixed(1),
            })}
          </Text>
        </View>
      )}
    </View>

    <View style={styles.section}>
      <SectionTitle icon="flag">{t("examNew.sectionInitialStatus")}</SectionTitle>
      <PickerRow
        options={statusOptions(t)}
        value={form.status}
        onChange={(v) => onChange("status", v)}
      />
    </View>

    <View style={styles.section}>
      <SectionTitle icon="information-circle">{t("examNew.sectionAdditional")}</SectionTitle>
      <FieldInput
        label={t("examNew.labelDescription")}
        placeholder={t("examNew.phDescription")}
        value={form.description}
        onChangeText={(v) => onChange("description", v)}
        multiline
      />
      <FieldInput
        label={t("examNew.labelInstructions")}
        placeholder={t("examNew.phInstructions")}
        value={form.instructions}
        onChangeText={(v) => onChange("instructions", v)}
        multiline
      />
    </View>

    <View style={{ height: 40 }} />
  </ScrollView>
  );
};

// ─────────────────────────────────────────────────────────
// STEP 2 — ASSIGN SUBJECTS + CLASSES
// ─────────────────────────────────────────────────────────

const StepSubjects = ({ schoolId, form, assignments, setAssignments }) => {
  const { t } = useTranslation();

  const [classes,          setClasses]          = useState([]);
  const [filteredSubjects, setFilteredSubjects] = useState([]);
  const [teachers,         setTeachers]         = useState([]);
  const [loading,          setLoading]          = useState(true);
  const [subjectsLoading,  setSubjectsLoading]  = useState(false);
  const [selectedClass,    setSelectedClass]    = useState(null);
  const [search,           setSearch]           = useState("");

  useEffect(() => {
    const load = async () => {
      try {
        setLoading(true);
        // Server when it answers, the phone's copy when it does not — so an
        // exam can be drafted offline and ExamService.createExam queues it.
        const [cls, tch] = await Promise.all([
          getPickerClasses(),
          getPickerTeachers(),
        ]);
        setClasses(cls);
        setTeachers(tch);
      } catch (err) {
        console.error("StepSubjects load error:", err.message);
        Alert.alert(
          t("examNew.alertErrorTitle"),
          t("examNew.errLoadSchoolData")
        );
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [schoolId, t]);

  useEffect(() => {
    if (!selectedClass) { setFilteredSubjects([]); return; }
    const loadSubjects = async () => {
      try {
        setSubjectsLoading(true);
        setFilteredSubjects(await getPickerSubjects(selectedClass.id));
      } catch (err) {
        console.warn("loadSubjects error:", err.message);
        setFilteredSubjects([]);
      } finally {
        setSubjectsLoading(false);
      }
    };
    loadSubjects();
  }, [selectedClass, schoolId]);

  const displaySubjects = useMemo(() => {
    const q = search.toLowerCase().trim();
    if (!q) return filteredSubjects;
    return filteredSubjects.filter((s) =>
      (s.name || s.subjectName || "").toLowerCase().includes(q)
    );
  }, [filteredSubjects, search]);

  const handleSelectClass = useCallback((cls) => {
    const classId   = String(cls._id || cls.id);
    const className = cls.name || cls.className || t("academic.class");
    setSelectedClass({ id: classId, name: className });
    setSearch("");
  }, []);

  const toggleSubjectForClass = useCallback((subject) => {
    if (!selectedClass) return;
    const classId   = selectedClass.id;
    const className = selectedClass.name;
    const subjectId = String(subject._id || subject.id);
    const subName   = subject.name || subject.subjectName || t("academic.subject");

    setAssignments((prev) => {
      const clsEntry = prev[classId] || { className, subjects: {} };
      if (clsEntry.subjects[subjectId]) {
        const { [subjectId]: _removed, ...restSubjects } = clsEntry.subjects;
        if (Object.keys(restSubjects).length === 0) {
          const { [classId]: _removedCls, ...restCls } = prev;
          return restCls;
        }
        return { ...prev, [classId]: { ...clsEntry, subjects: restSubjects } };
      }
      return {
        ...prev,
        [classId]: {
          ...clsEntry,
          className,
          subjects: {
            ...clsEntry.subjects,
            [subjectId]: {
              subjectName: subName,
              teacherId:   null,
              maxScore:    String(form.totalMarks || "100"),
              passMark:    String(form.passMark   || "50"),
              // Report-card coefficient — sent to the API as weight = coeff × 100.
              // Starts at the subject's own; a literal "1" was sent as an
              // explicit weight of 100 and overrode it on every exam made here.
              coefficient: String(Number(subject.coefficient) > 0 ? Number(subject.coefficient) : 1),
            },
          },
        },
      };
    });
  }, [selectedClass, form.totalMarks, form.passMark, setAssignments]);

  const updateSubjectField = useCallback((classId, subjectId, field, value) => {
    setAssignments((prev) => ({
      ...prev,
      [classId]: {
        ...prev[classId],
        subjects: {
          ...prev[classId]?.subjects,
          [subjectId]: {
            ...prev[classId]?.subjects?.[subjectId],
            [field]: value,
          },
        },
      },
    }));
  }, [setAssignments]);

  const isSubjectAssigned = useCallback((subjectId) => {
    if (!selectedClass) return false;
    return !!assignments[selectedClass.id]?.subjects?.[subjectId];
  }, [selectedClass, assignments]);

  const totalAssignments = useMemo(
    () => Object.values(assignments).reduce(
      (acc, cls) => acc + Object.keys(cls.subjects).length, 0
    ),
    [assignments]
  );

  if (loading) {
    return (
      <View style={st.centered}>
        <ActivityIndicator size="large" color="#4F46E5" />
        <Text style={st.loadingText}>{t("examNew.loadingSchoolData")}</Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={st.summaryBar}>
        <View style={st.summaryItem}>
          <Text style={st.summaryNum}>{Object.keys(assignments).length}</Text>
          <Text style={st.summaryLabel}>{t("examNew.classes")}</Text>
        </View>
        <View style={st.summaryDivider} />
        <View style={st.summaryItem}>
          <Text style={st.summaryNum}>{totalAssignments}</Text>
          <Text style={st.summaryLabel}>{t("examNew.subjects")}</Text>
        </View>
        <View style={st.summaryDivider} />
        <Text style={st.summaryHint}>
          {t("examNew.summaryHint")}
        </Text>
      </View>

      <View style={{ flex: 1, flexDirection: "row" }}>
        {/* Class list */}
        <View style={st.classList}>
          <Text style={st.sideTitle}>{t("examNew.classes")}</Text>
          {classes.length === 0 ? (
            <View style={st.emptySide}>
              <IconSquare icon="school" accent="indigo" size={40} />
              <Text style={st.emptySmall}>{t("examNew.noClasses")}</Text>
            </View>
          ) : (
            <ScrollView showsVerticalScrollIndicator={false}>
              {classes.map((cls) => {
                const classId      = String(cls._id || cls.id);
                const isSelected   = selectedClass?.id === classId;
                const subjectCount = Object.keys(
                  assignments[classId]?.subjects || {}
                ).length;
                return (
                  <TouchableOpacity
                    key={classId}
                    style={[st.classItem, isSelected && st.classItemActive]}
                    onPress={() => handleSelectClass(cls)}
                    activeOpacity={0.7}
                  >
                    <Text
                      style={[st.classItemText, isSelected && st.classItemTextActive]}
                      numberOfLines={2}
                    >
                      {cls.name}
                    </Text>
                    {subjectCount > 0 && (
                      <View style={[st.badge, isSelected && { backgroundColor: COLORS.surface }]}>
                        <Text style={st.badgeText}>
                          {subjectCount}
                        </Text>
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
        </View>

        {/* Subject list */}
        <View style={st.subjectPanel}>
          {!selectedClass ? (
            <View style={st.centered}>
              <Ionicons name="arrow-back" size={32} color={COLORS.textSecondary} />
              <Text style={st.emptyText}>{t("examNew.selectClassFirst")}</Text>
            </View>
          ) : (
            <>
              <Text style={st.sideTitle} numberOfLines={1}>
                {t("examNew.classSubjects", { name: selectedClass.name })}
              </Text>
              <View style={st.searchBox}>
                <Ionicons name="search-outline" size={14} color="#9CA3AF" />
                <TextInput
                  style={st.searchInput}
                  placeholder={t("examNew.phSearchSubject")}
                  placeholderTextColor="#9CA3AF"
                  value={search}
                  onChangeText={setSearch}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {!!search && (
                  <TouchableOpacity onPress={() => setSearch("")}>
                    <Ionicons name="close-circle" size={14} color="#9CA3AF" />
                  </TouchableOpacity>
                )}
              </View>

              {subjectsLoading ? (
                <View style={st.centered}>
                  <ActivityIndicator size="small" color="#4F46E5" />
                  <Text style={st.loadingText}>{t("examNew.loadingSubjects")}</Text>
                </View>
              ) : displaySubjects.length === 0 ? (
                <View style={st.emptySide}>
                  <IconSquare icon="book" accent="slate" size={40} />
                  <Text style={st.emptySmall}>
                    {search
                      ? t("examNew.noSubjectsMatch")
                      : t("examNew.noSubjectsForClass")}
                  </Text>
                </View>
              ) : (
                <ScrollView showsVerticalScrollIndicator={false}>
                  {displaySubjects.map((subject) => {
                    const subjectId    = String(subject._id || subject.id);
                    const classId      = selectedClass.id;
                    const assigned     = isSubjectAssigned(subjectId);
                    const subjectEntry = assignments[classId]?.subjects?.[subjectId];

                    return (
                      <View key={subjectId} style={st.subjectCard}>
                        <TouchableOpacity
                          style={st.subjectHeader}
                          onPress={() => toggleSubjectForClass(subject)}
                          activeOpacity={0.7}
                        >
                          <View style={[st.checkbox, assigned && st.checkboxActive]}>
                            {assigned && <Ionicons name="checkmark" size={12} color={COLORS.onPrimary} />}
                          </View>
                          <Text style={[
                            st.subjectName,
                            assigned && { color: ACCENT.slate.deep, fontWeight: "700" },
                          ]}>
                            {subject.name || subject.subjectName}
                          </Text>
                        </TouchableOpacity>

                        {assigned && (
                          <View style={st.subjectConfig}>
                            <Text style={st.configLabel}>{t("examNew.labelTeacher")}</Text>
                            {teachers.length === 0 ? (
                              <Text style={st.emptySmall}>{t("examNew.noTeachers")}</Text>
                            ) : (
                              <ScrollView
                                horizontal
                                showsHorizontalScrollIndicator={false}
                                contentContainerStyle={{ gap: 6, paddingBottom: 4 }}
                              >
                                {teachers.map((teacher) => {
                                  const tid      = String(teacher._id || teacher.id);
                                  const isActive = subjectEntry?.teacherId === tid;
                                  return (
                                    <TouchableOpacity
                                      key={tid}
                                      style={[st.teacherChip, isActive && st.teacherChipActive]}
                                      onPress={() =>
                                        updateSubjectField(classId, subjectId, "teacherId", tid)
                                      }
                                      activeOpacity={0.7}
                                    >
                                      <Ionicons
                                        name="person-circle-outline"
                                        size={12}
                                        color={isActive ? ACCENT.violet.deep : COLORS.textSecondary}
                                      />
                                      <Text style={[
                                        st.teacherChipText,
                                        isActive && { color: ACCENT.violet.deep },
                                      ]}>
                                        {teacher.name || teacher.email}
                                      </Text>
                                    </TouchableOpacity>
                                  );
                                })}
                              </ScrollView>
                            )}

                            <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
                              <View style={{ flex: 1 }}>
                                <Text style={st.configLabel}>{t("examNew.labelMaxScore")}</Text>
                                <TextInput
                                  style={st.configInput}
                                  value={subjectEntry?.maxScore}
                                  onChangeText={(v) =>
                                    updateSubjectField(classId, subjectId, "maxScore", v)
                                  }
                                  keyboardType="numeric"
                                  placeholder="100"
                                  placeholderTextColor="#9CA3AF"
                                />
                              </View>
                              <View style={{ flex: 1 }}>
                                <Text style={st.configLabel}>{t("examNew.labelPassScore")}</Text>
                                <TextInput
                                  style={st.configInput}
                                  value={subjectEntry?.passMark}
                                  onChangeText={(v) =>
                                    updateSubjectField(classId, subjectId, "passMark", v)
                                  }
                                  keyboardType="numeric"
                                  placeholder="50"
                                  placeholderTextColor="#9CA3AF"
                                />
                              </View>
                              <View style={{ flex: 1 }}>
                                <Text style={st.configLabel}>{t("examNew.labelCoefficient")}</Text>
                                <TextInput
                                  style={st.configInput}
                                  value={subjectEntry?.coefficient}
                                  onChangeText={(v) =>
                                    updateSubjectField(classId, subjectId, "coefficient", v)
                                  }
                                  keyboardType="numeric"
                                  placeholder="1"
                                  placeholderTextColor="#9CA3AF"
                                />
                              </View>
                            </View>
                          </View>
                        )}
                      </View>
                    );
                  })}
                  <View style={{ height: 40 }} />
                </ScrollView>
              )}
            </>
          )}
        </View>
      </View>
    </View>
  );
};

const st = StyleSheet.create({
  centered:    { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  loadingText: { fontSize: 14, color: COLORS.textSecondary },
  emptyText:   { fontSize: 13, color: COLORS.textSecondary, textAlign: "center" },
  emptySide:   { alignItems: "center", paddingVertical: 24, gap: 8 },
  emptySmall:  { fontSize: 12, color: COLORS.textSecondary, textAlign: "center" },
  summaryBar: {
    flexDirection:     "row",
    alignItems:        "center",
    ...tileShell("exams"),
    paddingHorizontal: 16,
    paddingVertical:   10,
    gap:               12,
  },
  summaryItem:    { alignItems: "center" },
  summaryNum:     { fontSize: 18, fontWeight: "800", color: ACCENT.amber.deep },
  summaryLabel:   { fontSize: 10, color: COLORS.textSecondary, fontWeight: "600" },
  summaryDivider: { width: 1, height: 28, backgroundColor: COLORS.border },
  summaryHint:    { flex: 1, fontSize: 11, color: COLORS.textSecondary, lineHeight: 16 },
  classList: {
    width:            110,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
    backgroundColor:  COLORS.page,
    paddingTop:       8,
  },
  sideTitle: {
    fontSize:          11,
    fontWeight:        "700",
    color:             COLORS.textSecondary,
    textTransform:     "uppercase",
    letterSpacing:     0.5,
    paddingHorizontal: 10,
    marginBottom:      6,
  },
  classItem: {
    paddingHorizontal: 10,
    paddingVertical:   10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    flexDirection:     "row",
    alignItems:        "center",
    justifyContent:    "space-between",
    gap:               4,
  },
  classItemActive:     { backgroundColor: ACCENT.indigo.solid },
  classItemText:       { fontSize: 12, fontWeight: "600", color: COLORS.text, flex: 1 },
  classItemTextActive: { color: COLORS.onPrimary },
  badge: {
    backgroundColor:   ACCENT.indigo.wash,
    borderRadius:      8,
    paddingHorizontal: 5,
    paddingVertical:   2,
  },
  badgeText:    { fontSize: 10, fontWeight: "700", color: ACCENT.indigo.deep },
  subjectPanel: { flex: 1, paddingHorizontal: 12, paddingTop: 8 },
  searchBox: {
    flexDirection:     "row",
    alignItems:        "center",
    backgroundColor:   "#F3F4F6",
    borderRadius:      8,
    paddingHorizontal: 8,
    height:            32,
    gap:               6,
    marginBottom:      8,
  },
  searchInput:  { flex: 1, fontSize: 13, color: "#111827" },
  subjectCard: {
    backgroundColor: ACCENT.slate.wash,
    borderRadius:    10,
    marginBottom:    6,
    borderWidth:     1,
    borderColor:     COLORS.border,
    borderLeftWidth: 3,
    borderLeftColor: ACCENT.slate.base,
    overflow:        "hidden",
  },
  subjectHeader: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               10,
    paddingHorizontal: 12,
    paddingVertical:   10,
  },
  checkbox: {
    width:           20,
    height:          20,
    borderRadius:    5,
    borderWidth:     2,
    borderColor:     COLORS.border,
    alignItems:      "center",
    justifyContent:  "center",
    backgroundColor: COLORS.surface,
  },
  checkboxActive: { backgroundColor: ACCENT.amber.solid, borderColor: ACCENT.amber.solid },
  subjectName:    { fontSize: 13, fontWeight: "600", color: COLORS.text, flex: 1 },
  subjectConfig: {
    backgroundColor:   COLORS.surface,
    borderTopWidth:    1,
    borderTopColor:    COLORS.border,
    paddingHorizontal: 12,
    paddingBottom:     12,
    paddingTop:        8,
  },
  configLabel: {
    fontSize:     11,
    fontWeight:   "600",
    color:        COLORS.textSecondary,
    marginBottom: 6,
  },
  configInput: {
    backgroundColor:   COLORS.surface,
    borderRadius:      8,
    borderWidth:       1,
    borderColor:       COLORS.border,
    paddingHorizontal: 10,
    paddingVertical:   6,
    fontSize:          13,
    color:             COLORS.text,
  },
  teacherChip: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               4,
    paddingHorizontal: 8,
    paddingVertical:   5,
    borderRadius:      16,
    backgroundColor:   COLORS.surface,
    borderWidth:       1,
    borderColor:       COLORS.border,
  },
  teacherChipActive: { backgroundColor: ACCENT.violet.wash, borderColor: ACCENT.violet.base },
  teacherChipText:   { fontSize: 11, fontWeight: "600", color: COLORS.textSecondary },
});

// ─────────────────────────────────────────────────────────
// STEP 3 — REVIEW
// ─────────────────────────────────────────────────────────

const StepReview = ({ form, assignments, termOptions, sequenceOptions }) => {
  const { t } = useTranslation();

  const totalSubjects = useMemo(
    () => Object.values(assignments).reduce(
      (acc, cls) => acc + Object.keys(cls.subjects).length, 0
    ),
    [assignments]
  );

  return (
    <ScrollView
      showsVerticalScrollIndicator={false}
      contentContainerStyle={styles.scroll}
    >
      <View style={styles.section}>
        <SectionTitle icon="document-text">{t("examNew.sectionExamDetails")}</SectionTitle>
        {[
          { label: t("examNew.reviewName"),        value: form.name },
          { label: t("examNew.reviewType"),        value: examTypeOptions(t).find((o) => o.value === form.type)?.label || form.type },
          { label: t("examNew.labelAcademicYear"), value: form.academicYear },
          { label: t("examNew.reviewTerm"),        value: termOptions.find((o) => o.value === form.term)?.label || form.term },
          { label: t("examNew.labelSequence"),     value: sequenceOptions.find((o) => o.value === form.sequenceNumber)?.label || "—" },
          { label: t("examNew.reviewStatus"),      value: statusOptions(t).find((o) => o.value === form.status)?.label || form.status },
          { label: t("examNew.labelStartDate"),    value: form.startDate || "—" },
          { label: t("examNew.labelEndDate"),      value: form.endDate   || "—" },
          { label: t("examNew.labelTotalMarks"),   value: form.totalMarks },
          { label: t("examNew.labelPassMark"),     value: form.passMark  },
        ].map(({ label, value }) => (
          <View key={label} style={rv.row}>
            <Text style={rv.rowLabel}>{label}</Text>
            <Text style={rv.rowValue}>{value}</Text>
          </View>
        ))}
      </View>

      <View style={styles.section}>
        <View style={rv.sectionHeader}>
          <SectionTitle icon="book" accent="slate" style={rv.sectionTitleRow}>{t("examNew.sectionSubjectAssignments")}</SectionTitle>
          <View style={rv.badge}>
            <Text style={rv.badgeText}>
              {t("examNew.classCount", { count: Object.keys(assignments).length })}
              {", "}
              {t("examNew.subjectCount", { count: totalSubjects })}
            </Text>
          </View>
        </View>

        {Object.keys(assignments).length === 0 ? (
          <View style={rv.emptyAssign}>
            <IconSquare icon="alert-circle" accent="amber" size={40} />
            <Text style={rv.emptyAssignText}>
              {t("examNew.noAssignmentsTitle")}{"\n"}
              {t("examNew.noAssignmentsHint")}
            </Text>
          </View>
        ) : (
          Object.entries(assignments).map(([classId, clsData]) => (
            <View key={classId} style={rv.classBlock}>
              <View style={rv.classBlockHeader}>
                <Ionicons name="school-outline" size={14} color={ACCENT.indigo.solid} />
                <Text style={rv.classBlockTitle}>{clsData.className}</Text>
                <Text style={rv.classBlockCount}>
                  {t("examNew.subjectCount", { count: Object.keys(clsData.subjects).length })}
                </Text>
              </View>
              {Object.entries(clsData.subjects).map(([subjectId, sub]) => (
                <View key={subjectId} style={rv.subjectRow}>
                  <Ionicons name="book-outline" size={12} color={ACCENT.slate.solid} />
                  <Text style={rv.subjectRowName}>{sub.subjectName}</Text>
                  <Text style={rv.subjectRowMeta}>
                    {t("examNew.subjectMeta", { max: sub.maxScore, pass: sub.passMark })}
                  </Text>
                  {sub.teacherId ? (
                    <View style={rv.teacherTag}>
                      <Ionicons name="person-outline" size={10} color={SEMANTIC.success.icon} />
                    </View>
                  ) : (
                    <View style={rv.teacherTagWarn}>
                      <Text style={rv.teacherTagWarnText}>{t("examNew.noTeacher")}</Text>
                    </View>
                  )}
                </View>
              ))}
            </View>
          ))
        )}
      </View>

      <View style={{ height: 40 }} />
    </ScrollView>
  );
};

const rv = StyleSheet.create({
  row: {
    flexDirection:     "row",
    justifyContent:    "space-between",
    paddingVertical:   8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  rowLabel: { fontSize: 13, color: COLORS.textSecondary, fontWeight: "600" },
  rowValue: {
    fontSize:   13,
    color:      COLORS.text,
    fontWeight: "700",
    textAlign:  "right",
    flex:       1,
    marginLeft: 8,
  },
  sectionHeader: {
    flexDirection:  "row",
    alignItems:     "center",
    justifyContent: "space-between",
    marginBottom:   12,
  },
  sectionTitleRow: { marginBottom: 0, flexShrink: 1 },
  badge: {
    backgroundColor:   ACCENT.amber.wash,
    borderWidth:       1,
    borderColor:       ACCENT.amber.base + "4D",
    borderRadius:      12,
    paddingHorizontal: 10,
    paddingVertical:   4,
  },
  badgeText:     { fontSize: 11, fontWeight: "700", color: ACCENT.amber.deep },
  emptyAssign:   { alignItems: "center", paddingVertical: 24, gap: 8 },
  emptyAssignText: {
    fontSize:   13,
    color:      SEMANTIC.warning.text,
    textAlign:  "center",
    fontWeight: "600",
    lineHeight: 20,
  },
  classBlock: {
    borderWidth:  1,
    borderColor:  COLORS.border,
    borderLeftWidth: 3,
    borderLeftColor: ACCENT.indigo.base,
    borderRadius: 10,
    marginBottom: 10,
    overflow:     "hidden",
  },
  classBlockHeader: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               6,
    backgroundColor:   ACCENT.indigo.wash,
    paddingHorizontal: 12,
    paddingVertical:   8,
  },
  classBlockTitle: { fontSize: 13, fontWeight: "700", color: ACCENT.indigo.deep, flex: 1 },
  classBlockCount: { fontSize: 11, color: COLORS.textSecondary },
  subjectRow: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               6,
    paddingHorizontal: 12,
    paddingVertical:   8,
    borderTopWidth:    1,
    borderTopColor:    COLORS.border,
  },
  subjectRowName: { fontSize: 12, fontWeight: "600", color: COLORS.text, flex: 1 },
  subjectRowMeta: { fontSize: 11, color: COLORS.textSecondary },
  teacherTag: { backgroundColor: SEMANTIC.success.box, borderRadius: 10, padding: 4 },
  teacherTagWarn: {
    backgroundColor:   SEMANTIC.warning.box,
    borderRadius:      8,
    paddingHorizontal: 6,
    paddingVertical:   2,
  },
  teacherTagWarnText: { fontSize: 10, color: SEMANTIC.warning.text, fontWeight: "600" },
});

// ─────────────────────────────────────────────────────────
// MAIN SCREEN
// ─────────────────────────────────────────────────────────

export default function CreateExamScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const user     = useAuthStore((s) => s.user);
  const schoolId = user?.schoolId;

  const [currentStep, setCurrentStep] = useState("details");
  const [saving,      setSaving]      = useState(false);

  const [form, setForm] = useState({
    name:         "",
    type:         "test",
    academicYear: ACADEMIC_YEARS[1],
    // One of termOptions' values. "Term 1" matched none of them, and was sent
    // as is when the picker was left alone: the server refuses it (400).
    term:         "1",
    // "" until picked; one of sequenceOptions' values ("1".."6").
    sequenceNumber: "",
    status:       "draft",
    startDate:    "",
    endDate:      "",
    description:  "",
    instructions: "",
    totalMarks:   "100",
    passMark:     "50",
  });

  const onChange = useCallback((field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  }, []);

  const termLabel = useCallback((n) => t(`examNew.term${n}`), [t]);
  const { options: termOptions } = useAcademicTerms(schoolId, form.academicYear, termLabel);
  // A year with fewer terms than the one picked before: back to its first.
  useEffect(() => {
    if (!termOptions.some((o) => o.value === form.term)) onChange("term", termOptions[0]?.value ?? "1");
  }, [termOptions, form.term, onChange]);

  // The picked term's sequences: the school's own, or the fixed two.
  const sequenceOptions = useMemo(
    () => (termOptions.find((o) => o.value === form.term)?.sequences ?? []).map((sq) => ({
      value: String(sq.number),
      label: sq.name || t("examNew.sequenceN", { n: sq.number }),
    })),
    [termOptions, form.term, t]
  );
  // A sequence of another term is no longer offered: cleared, not kept.
  useEffect(() => {
    if (form.sequenceNumber && !sequenceOptions.some((o) => o.value === form.sequenceNumber)) {
      onChange("sequenceNumber", "");
    }
  }, [sequenceOptions, form.sequenceNumber, onChange]);

  const [assignments, setAssignments] = useState({});

  const detailErrors = useMemo(() => {
    const e  = {};
    const tm = Number(form.totalMarks);
    const pm = Number(form.passMark);
    if (!form.name.trim())          e.name       = t("examNew.errNameRequired");
    // As on web: required except for a promotion exam (the annual report
    // either way) and a practical (no sequence offered).
    if (form.type === "test" && !form.sequenceNumber)
      e.sequenceNumber = t("examNew.errSequenceRequired");
    if (isNaN(tm) || tm <= 0)       e.totalMarks = t("examNew.errPositiveNumber");
    if (isNaN(pm) || pm < 0 || pm > tm)
      e.passMark = t("examNew.errPassRange", { max: tm });
    if (form.startDate && !isValidDate(form.startDate))
      e.startDate = t("examNew.errInvalidStartDate");
    if (form.endDate && !isValidDate(form.endDate))
      e.endDate = t("examNew.errInvalidEndDate");
    if (
      form.startDate && form.endDate &&
      isValidDate(form.startDate) && isValidDate(form.endDate) &&
      new Date(form.startDate) > new Date(form.endDate)
    )
      e.endDate = t("examNew.errEndBeforeStart");
    return e;
  }, [form, t]);

  const detailsValid = Object.keys(detailErrors).length === 0;

  const goNext = useCallback(() => {
    if (currentStep === "details") {
      if (!detailsValid) {
        Alert.alert(t("examNew.alertFixErrors"), Object.values(detailErrors)[0]);
        return;
      }
      setCurrentStep("subjects");
    } else if (currentStep === "subjects") {
      setCurrentStep("review");
    }
  }, [currentStep, detailsValid, detailErrors, t]);

  const goBack = useCallback(() => {
    if (currentStep === "subjects") setCurrentStep("details");
    else if (currentStep === "review") setCurrentStep("subjects");
    else router.back();
  }, [currentStep, router]);

  const handleSubmit = useCallback(async () => {
    try {
      setSaving(true);

      const examPayload = {
        schoolId,
        name:         form.name.trim(),
        type:         form.type,
        academicYear: form.academicYear,
        term:         Number(form.term),
        sequenceNumber: form.type !== "practical" && form.sequenceNumber
          ? Number(form.sequenceNumber)
          : null,
        // The classes the exam covers, as web sends them. The server reads
        // them only from this body (exam.routes.js resolveClassIdsFromBody);
        // assigning subjects afterwards does not add them, so without this an
        // exam from a phone had no class: class filters, teacher access and
        // report-card class lists all missed it.
        classIds:     Object.keys(assignments),
        status:       form.status,
        startDate:    form.startDate.trim()    || null,
        endDate:      form.endDate.trim()      || null,
        description:  form.description.trim()  || null,
        instructions: form.instructions.trim() || null,
        totalMarks:   Number(form.totalMarks),
        passMark:     Number(form.passMark),
        createdBy:    user?._id || user?.id    || null,
      };

      const examResult = await ExamService.createExam(examPayload);

      const examId =
        examResult?.exam?._id ||
        examResult?.exam?.id  ||
        examResult?.serverId  ||
        examResult?._id       ||
        examResult?.id;

      if (!examId) throw new Error(t("examNew.errNoExamId"));

      let totalAssigned = 0;
      let totalQueued   = 0;
      for (const [classId, clsData] of Object.entries(assignments)) {
        for (const [subjectId, subData] of Object.entries(clsData.subjects)) {
          try {
            // Goes through ExamService so an assignment made offline is
            // stored locally and queued, instead of being silently lost.
            const coeff = Number(subData.coefficient);
            const res = await ExamService.assignExamSubject({
              examId,
              subjectId,
              classId,
              teacherId:   subData.teacherId || null,
              subjectName: subData.subjectName || null,
              maxScore:    Number(subData.maxScore) || Number(form.totalMarks),
              passMark:    Number(subData.passMark) || Number(form.passMark),
              // The API stores percentage-style weight: coefficient 2 → 200.
              weight:      Number.isFinite(coeff) && coeff > 0 ? Math.round(coeff * 100) : 100,
              schoolId,
            });
            totalAssigned++;
            if (res?.queued) totalQueued++;
          } catch (subErr) {
            console.warn(
              `Subject assign failed: ${subData.subjectName}`,
              subErr.message
            );
          }
        }
      }

      Alert.alert(
        examResult?.queued || totalQueued > 0
          ? t("examNew.alertSavedOffline")
          : t("examNew.alertCreated"),
        (totalAssigned > 0
          ? t("examNew.createdMsgWithSubjects", {
              name:  form.name,
              count: totalAssigned,
            })
          : t("examNew.createdMsg", { name: form.name })) +
        (examResult?.queued || totalQueued > 0
          ? "\n\n" + t("examNew.offlineNote")
          : ""),
        [
          {
            text:    t("examNew.btnEnterMarks"),
            onPress: () =>
              router.replace({
                pathname: "/admin/exams/marks",
                params:   { examId, examName: form.name },
              }),
          },
          {
            text:    t("examNew.btnViewExam"),
            onPress: () =>
              router.replace({
                pathname: "/admin/exams/[id]",
                params:   { id: examId },
              }),
          },
          {
            text:    t("examNew.btnDone"),
            style:   "cancel",
            onPress: () => router.back(),
          },
        ]
      );
    } catch (err) {
      console.error("Create exam failed:", err.message);
      Alert.alert(
        t("examNew.alertErrorTitle"),
        errorText(t, err, "examNew.errCreateFailed")
      );
    } finally {
      setSaving(false);
    }
  }, [form, assignments, schoolId, user, router, t]);

  const isLastStep = currentStep === "review";

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor="#F9FAFB" />

      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={goBack} activeOpacity={0.7}>
          <Ionicons name="arrow-back" size={24} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon style={styles.headerIcon} />
        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle}>{t("examNew.createExam")}</Text>
          <Text style={styles.headerSub}>
            {currentStep === "details"
              ? t("examNew.subDetails")
              : currentStep === "subjects"
              ? t("examNew.subSubjects")
              : t("examNew.subReview")}
          </Text>
        </View>
        <TouchableOpacity
          style={[
            styles.saveBtn,
            (saving || (currentStep === "details" && !detailsValid)) && { opacity: 0.5 },
            isLastStep && { backgroundColor: "#059669" },
          ]}
          onPress={isLastStep ? handleSubmit : goNext}
          disabled={saving || (currentStep === "details" && !detailsValid)}
          activeOpacity={0.8}
        >
          {saving
            ? <ActivityIndicator size="small" color="#FFF" />
            : <Text style={styles.saveBtnText}>
                {isLastStep ? t("examNew.btnCreate") : t("examNew.btnNext")}
              </Text>
          }
        </TouchableOpacity>
      </View>

      <StepIndicator steps={stepList(t)} currentStep={currentStep} />

      <View style={{ flex: 1 }}>
        {currentStep === "details"  && <StepDetails  form={form} onChange={onChange} errors={detailErrors} termOptions={termOptions} sequenceOptions={sequenceOptions} />}
        {currentStep === "subjects" && <StepSubjects schoolId={schoolId} form={form} assignments={assignments} setAssignments={setAssignments} />}
        {currentStep === "review"   && <StepReview   form={form} assignments={assignments} termOptions={termOptions} sequenceOptions={sequenceOptions} />}
      </View>

      <View style={styles.bottomNav}>
        <TouchableOpacity
          style={styles.bottomNavBack}
          onPress={goBack}
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-back" size={16} color="#4F46E5" />
          <Text style={styles.bottomNavBackText}>
            {currentStep === "details" ? t("examNew.btnCancel") : t("examNew.btnBack")}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.bottomNavNext,
            (saving || (currentStep === "details" && !detailsValid)) && { opacity: 0.5 },
            isLastStep && { backgroundColor: "#059669" },
          ]}
          onPress={isLastStep ? handleSubmit : goNext}
          disabled={saving || (currentStep === "details" && !detailsValid)}
          activeOpacity={0.8}
        >
          {saving ? (
            <ActivityIndicator size="small" color="#FFF" />
          ) : (
            <>
              <Text style={styles.bottomNavNextText}>
                {isLastStep ? t("examNew.createExam") : t("examNew.btnNextStep")}
              </Text>
              <Ionicons
                name={isLastStep ? "checkmark-circle" : "arrow-forward"}
                size={16}
                color="#FFF"
              />
            </>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F9FAFB" },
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
  headerIcon:   { marginLeft: 12, marginRight: 0 },
  headerCenter: { flex: 1, marginLeft: 12 },
  headerTitle:  { fontSize: 18, fontWeight: "700", color: COLORS.text },
  headerSub:    { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  saveBtn: {
    backgroundColor:   "#4F46E5",
    borderRadius:      10,
    paddingVertical:   10,
    paddingHorizontal: 18,
  },
  saveBtnText: { color: "#FFF", fontWeight: "700", fontSize: 14 },
  scroll:      { padding: 16 },
  section: {
    backgroundColor: COLORS.surface,
    borderRadius:    16,
    padding:         16,
    marginBottom:    16,
    shadowColor:     COLORS.shadow,
    shadowOpacity:   0.04,
    shadowRadius:    6,
    elevation:       2,
  },
  sectionTitleRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 16 },
  sectionTitle: {
    fontSize:     15,
    fontWeight:   "700",
    color:        COLORS.text,
    flexShrink:   1,
  },
  row:         { flexDirection: "row" },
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
  bottomNav: {
    flexDirection:     "row",
    alignItems:        "center",
    justifyContent:    "space-between",
    paddingHorizontal: 16,
    paddingVertical:   12,
    backgroundColor:   "#FFF",
    borderTopWidth:    1,
    borderTopColor:    "#F3F4F6",
    gap:               12,
  },
  bottomNavBack: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               6,
    paddingVertical:   12,
    paddingHorizontal: 16,
    borderRadius:      12,
    borderWidth:       1.5,
    borderColor:       "#E5E7EB",
  },
  bottomNavBackText: { fontSize: 14, fontWeight: "600", color: "#4F46E5" },
  bottomNavNext: {
    flex:            1,
    flexDirection:   "row",
    alignItems:      "center",
    justifyContent:  "center",
    gap:             8,
    backgroundColor: "#4F46E5",
    borderRadius:    12,
    paddingVertical: 14,
  },
  bottomNavNextText: { color: "#FFF", fontWeight: "700", fontSize: 14 },
});