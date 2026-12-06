// app/admin/students/edit.js
//
// Correcting a pupil's record — the screen that did not exist.
//
// The office could admit a pupil, approve, suspend, restore, move and delete
// them, and could not fix a mistyped surname. That name prints on report cards,
// identity cards and receipts, and deleting the pupil to re-enter them detaches
// their marks, register and fees, because twenty server collections carry a
// studentId.
//
// Narrower than the record on purpose. Class and status are not here: each has
// its own route and its own consequences — moving a pupil re-bills them for the
// destination class — and a correction form that quietly did either would be
// the more dangerous kind of convenience.

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  TextInput,
  Alert,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import StudentService from "@/services/student.service";
import DateField          from "../../../src/components/DateField";
import StudentHistoryPanel from "../../../src/components/students/StudentHistoryPanel";
import { useAuthStore }   from "../../../src/store/auth.store";
import {
  dobError, normalisePhone, ageWarning, fetchStudentAgeRanges, PHONE_FIELDS, EMAIL_RE,
} from "../../../src/utils/studentValidation";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { errorText }      from "../../../src/utils/appError";
import { COLORS as THEME, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, IconSquare } from "../../../src/components/Tinted";

const COLORS = {
  bg:      THEME.page,
  surface: THEME.surface,
  border:  THEME.border,
  text:    THEME.text,
  muted:   THEME.textSecondary,
  faint:   THEME.textMuted,
  primary: THEME.primary,
  error:   THEME.danger,
  warnBg:  SEMANTIC.warning.box,
  warnText:SEMANTIC.warning.text,
};

/*
 * The editable fields, grouped as the form shows them — all eighteen of the
 * server's EDITABLE_FIELDS (backend/src/routes/students.routes.js:2493), in
 * the web form's order and groups (web/src/pages/students/EditStudentPage.tsx
 * 51-61). The server ignores a field it does not know and the web form offers
 * every one, so the phone does too: a guardian's relationship or a pupil's
 * medical note is corrected at the desk as often as a phone number.
 *
 * Every field goes through the same offline path (StudentService.updateStudent
 * → outbox → PATCH /students/:id); the six the pull does not carry (state,
 * nationalId, guardianRelation, bloodGroup, medicalConditions, notes) are
 * kept in their own local columns (student.service.js EDIT_COLUMNS).
 */
const IDENTITY = [
  { key: "firstName",   labelKey: "common.firstName" },
  { key: "lastName",    labelKey: "common.lastName"  },
  { key: "dateOfBirth", labelKey: "common.dateOfBirth", kind: "date" },
  { key: "gender",      labelKey: "common.gender",      kind: "gender" },
];

const CONTACT = [
  { key: "email",          labelKey: "common.email",               kind: "email" },
  { key: "phone",          labelKey: "common.phone",               kind: "phone" },
  { key: "alternatePhone", labelKey: "studentEdit.alternatePhone", kind: "phone" },
  { key: "address",        labelKey: "common.address",             kind: "multiline" },
  { key: "city",           labelKey: "studentEdit.city" },
  { key: "state",          labelKey: "studentMore.state" },
  { key: "nationalId",     labelKey: "studentMore.nationalId",     kind: "code" },
];

const GUARDIAN = [
  { key: "guardianName",     labelKey: "academic.guardian" },
  { key: "guardianPhone",    labelKey: "studentEdit.guardianPhone", kind: "phone" },
  { key: "guardianEmail",    labelKey: "studentMore.guardianEmail", kind: "email" },
  { key: "guardianRelation", labelKey: "studentMore.guardianRelation" },
];

const WELFARE = [
  { key: "bloodGroup",        labelKey: "studentMore.bloodGroup",        kind: "code" },
  { key: "medicalConditions", labelKey: "studentMore.medicalConditions", kind: "multiline" },
  { key: "notes",             labelKey: "common.notes",                  kind: "multiline" },
];

const ALL = [...IDENTITY, ...CONTACT, ...GUARDIAN, ...WELFARE];
const LABEL_KEY = Object.fromEntries(ALL.map((f) => [f.key, f.labelKey]));

/** The web form's example number (AddStudentPage.tsx:371). */
const PHONE_EXAMPLE = "677 12 34 56";

const blank = () => Object.fromEntries(ALL.map((f) => [f.key, ""]));

export default function EditStudentScreen() {
  const { t }    = useTranslation();
  const router   = useRouter();
  const { id }   = useLocalSearchParams();
  const studentId = Array.isArray(id) ? id[0] : id;

  const [loading, setLoading] = useState(true);
  const [saving,  setSaving]  = useState(false);
  const [loadErr, setLoadErr] = useState(null);
  const [form,    setForm]    = useState(blank);
  const [initial, setInitial] = useState(blank);
  const [reason,  setReason]  = useState("");
  /*
   * The updatedAt the form was loaded with.
   *
   * Sent back as baseUpdatedAt so the server can tell somebody else edited this
   * record between the load and the save. The write still goes through —
   * last-write-wins is the rule throughout this app — but the version it
   * replaced is snapshotted, and the person whose edit lost can be shown what
   * happened on the sync-overwrites screen.
   */
  const [baseUpdatedAt, setBase] = useState(null);
  const [who, setWho] = useState({ name: null, enrollmentNo: null, className: null });
  const [showHistory, setShowHistory] = useState(false);
  const schoolId = useAuthStore((st) => st.user?.schoolId ?? "");
  // The school's own age range per class level; null (the defaults) offline.
  const [ageRanges, setAgeRanges] = useState(null);
  useEffect(() => {
    let alive = true;
    if (schoolId) fetchStudentAgeRanges(schoolId).then((r) => { if (alive) setAgeRanges(r); });
    return () => { alive = false; };
  }, [schoolId]);

  const load = useCallback(async () => {
    if (!studentId) { setLoadErr(t("studentDetail.notFound")); setLoading(false); return; }
    setLoading(true);
    setLoadErr(null);
    try {
      const s = await StudentService.getStudentForEdit(studentId);
      if (!s) { setLoadErr(t("studentDetail.notFound")); return; }
      const next = blank();
      for (const f of ALL) next[f.key] = s[f.key] == null ? "" : String(s[f.key]);
      setForm(next);
      setInitial(next);
      setBase(s.updatedAt ?? null);
      // Read-only context for the header: you are correcting one child's
      // record, and the first question when a correction goes wrong is
      // "whose?". Held separately from the form so it stays correct while
      // the name fields are being edited.
      setWho({
        name:         s.studentName  ?? null,
        enrollmentNo: s.enrollmentNo ?? null,
        className:    s.className    ?? null,
      });
    } catch (err) {
      setLoadErr(errorText(t, err, "studentEdit.errSave"));
    } finally {
      setLoading(false);
    }
  }, [studentId, t]);

  useEffect(() => { load(); }, [load]);

  const dirty = useMemo(
    () => ALL.map((f) => f.key).filter((k) => form[k] !== initial[k]),
    [form, initial]
  );

  const set = useCallback(
    (key) => (value) => setForm((prev) => ({ ...prev, [key]: value })),
    []
  );

  /*
   * B3: the same checks as the web form, before the save (EditStudentPage.tsx
   * 219-229) — a birth date in the future, a phone that is neither +237 and
   * nine digits nor a foreign +code. Plus the server's email shape
   * (students.routes.js coerceEditable): a save made offline is only refused
   * when it is sent, so the phone says so now rather than later. No
   * uniqueness check on any of them — siblings share a guardian's contact.
   */
  const fieldError = useCallback((key) => {
    const v = String(form[key] ?? "").trim();
    if (key === "dateOfBirth" && dobError(v)) return t("studentMore.dobFuture");
    if (PHONE_FIELDS.includes(key) && normalisePhone(v).error) return t("studentMore.phoneInvalid");
    if ((key === "email" || key === "guardianEmail") && v && !EMAIL_RE.test(v.toLowerCase())) {
      return t("studentMore.emailInvalid");
    }
    return null;
  }, [form, t]);
  // Only the fields being changed block the save, as on the web: a value the
  // school already holds is not the editor's to fix before saving another.
  const hasFieldErrors = dirty.some((k) => fieldError(k));
  const age = ageWarning(form.dateOfBirth, who.className, ageRanges);

  const save = useCallback(async () => {
    if (hasFieldErrors) return;
    if (dirty.length === 0) {
      Alert.alert(t("studentEdit.noChanges"), t("studentEdit.noChangesBody"));
      return;
    }

    // Works offline: the phone's copy is corrected at once and the change is
    // queued (outbox), sent once when there is a connection, with the version
    // this form was loaded from as baseUpdatedAt.
    setSaving(true);
    try {
      // Only what moved. An empty string goes as null so the server clears the
      // field rather than storing "" — "we do not have one" is an answer, and a
      // blank string reads as data.
      const patch = {};
      for (const k of dirty) {
        const v = String(form[k] ?? "").trim();
        // A phone goes in the form the server stores (+237 and nine digits,
        // shared/studentValidation.js), so the phone's own copy reads the same
        // before and after the sync. The server normalises it again either way.
        patch[k] = v === "" ? null : PHONE_FIELDS.includes(k) ? (normalisePhone(v).value ?? v) : v;
      }

      const res = await StudentService.updateStudent(studentId, patch, {
        baseUpdatedAt,
        changeReason: reason.trim() || undefined,
      });

      const changed = res?.changed ?? [];
      if (changed.length === 0) {
        Alert.alert(t("studentEdit.noChanges"), t("studentEdit.noChangesBody"));
        return;
      }
      Alert.alert(
        t("studentEdit.saved"),
        `${t("studentEdit.savedCount", { count: changed.length })} ${t("studentEdit.queuedNote")}`
      );
      router.back();
    } catch (err) {
      Alert.alert(t("studentEdit.errSave"), errorText(t, err, "studentEdit.errSave"));
    } finally {
      setSaving(false);
    }
  }, [dirty, form, reason, baseUpdatedAt, studentId, router, t, hasFieldErrors]);

  // ── Field rendering ────────────────────────────────────────────────────────

  const renderField = (f) => {
    const label = t(f.labelKey);

    const error = fieldError(f.key);

    if (f.kind === "date") {
      return (
        <View key={f.key} style={s.field}>
          <DateField
            label={label}
            value={form[f.key]}
            onChange={set(f.key)}
            maximumDate={new Date()}
            error={error || undefined}
            hint={age
              ? t("studentMore.ageUnusual", { age: age.age, min: age.min, max: age.max, className: who.className ?? "" })
              : undefined}
          />
        </View>
      );
    }

    if (f.kind === "gender") {
      const options = [
        { value: "male",   label: t("common.male")    },
        { value: "female", label: t("common.female")  },
        { value: "other",  label: t("common.unknown") },
      ];
      return (
        <View key={f.key} style={s.field}>
          <Text style={s.label}>{label}</Text>
          <View style={s.chips}>
            {options.map((o) => {
              const active = form[f.key] === o.value;
              return (
                <TouchableOpacity
                  key={o.value}
                  onPress={() => set(f.key)(active ? "" : o.value)}
                  style={[s.chip, active && s.chipOn]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[s.chipText, active && s.chipTextOn]}>{o.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      );
    }

    return (
      <View key={f.key} style={s.field}>
        <Text style={s.label}>{label}</Text>
        <TextInput
          style={[s.input, f.kind === "multiline" && s.inputMultiline, !!error && s.inputError]}
          value={form[f.key]}
          onChangeText={set(f.key)}
          multiline={f.kind === "multiline"}
          keyboardType={
            f.kind === "email" ? "email-address"
            : f.kind === "phone" ? "phone-pad"
            : "default"
          }
          autoCapitalize={
            f.kind === "email" ? "none"
            : f.kind === "code" ? "characters"
            : f.kind === "multiline" ? "sentences"
            : "words"
          }
          autoCorrect={false}
          placeholder={f.kind === "phone" ? PHONE_EXAMPLE : undefined}
          placeholderTextColor={COLORS.faint}
        />
        {error ? <Text style={s.errorText}>{error}</Text>
          : f.kind === "phone" ? <Text style={s.hintText}>{t("studentMore.phoneHint")}</Text>
          : null}
      </View>
    );
  };

  const section = (titleKey, fields, hintKey, icon, accent) => (
    <View style={s.card}>
      <View style={s.cardHead}>
        <IconSquare icon={icon} accent={accent} size={28} />
        <Text style={s.cardTitle}>{t(titleKey)}</Text>
      </View>
      {hintKey ? <Text style={s.cardHint}>{t(hintKey)}</Text> : null}
      {fields.map(renderField)}
    </View>
  );

  // ── Screen ─────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <SafeAreaView style={s.safe} edges={["top", "bottom"]}>
        <View style={s.center}><ActivityIndicator size="large" color={COLORS.primary} /></View>
      </SafeAreaView>
    );
  }

  if (loadErr) {
    return (
      <SafeAreaView style={s.safe} edges={["top", "bottom"]}>
        <View style={s.center}>
          <Ionicons name="alert-circle-outline" size={32} color={COLORS.error} />
          <Text style={s.errText}>{loadErr}</Text>
          <TouchableOpacity onPress={() => router.back()} style={s.secondaryBtn}>
            <Text style={s.secondaryBtnText}>{t("common.cancel")}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.safe} edges={["top", "bottom"]}>
      <View style={s.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={s.backBtn}
          accessibilityRole="button"
          accessibilityLabel={t("common.cancel")}
        >
          <Ionicons name="arrow-back" size={22} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon icon="create" accent="blue" style={s.headerIcon} />
        <View style={s.headerText}>
          <Text style={s.title} numberOfLines={1}>
            {who.name || t("studentEdit.title")}
          </Text>
          <Text style={s.subtitle} numberOfLines={1}>
            {[who.enrollmentNo, who.className].filter(Boolean).join(" · ")
              || t("studentEdit.blurb")}
          </Text>
        </View>
      </View>

      {/*
        "height" on Android, not undefined. An undefined behavior makes
        KeyboardAvoidingView inert there, so the keyboard covers the field being
        typed into — which is the whole reason the wrapper is here. scripts/check.js
        asserts no screen ships that way.
      */}
      <KeyboardAvoidingView
        style={s.flex}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        keyboardVerticalOffset={Platform.OS === "ios" ? 0 : 20}
      >
        <ScrollView
          style={s.flex}
          contentContainerStyle={s.scroll}
          keyboardShouldPersistTaps="handled"
        >
          {section("studentEdit.identity", IDENTITY, "studentEdit.identityHint", "person", "blue")}
          {section("studentEdit.contact",  CONTACT, null, "call", "blue")}
          {section("studentEdit.guardian", GUARDIAN, null, "people", "sky")}
          {section("studentMore.welfare",  WELFARE, null, "medkit", "teal")}

          <View style={s.card}>
            <View style={s.cardHead}>
              <IconSquare icon="create" accent="slate" size={28} />
              <Text style={s.cardTitle}>{t("studentEdit.reason")}</Text>
            </View>
            <TextInput
              style={s.input}
              value={reason}
              onChangeText={setReason}
              placeholder={t("studentEdit.reasonPh")}
              placeholderTextColor={COLORS.faint}
            />
            <Text style={s.hintText}>{t("studentMore.reasonHint")}</Text>
            <Text style={s.hintText}>{t("studentMore.lockedElsewhere")}</Text>
          </View>

          {/* Correction history, as the web's History button opens it
              (EditStudentPage.tsx:349-352, 381-425). */}
          <TouchableOpacity
            onPress={() => setShowHistory((v) => !v)}
            style={s.secondaryBtn}
            accessibilityRole="button"
            accessibilityState={{ expanded: showHistory }}
          >
            <View style={s.historyBtnRow}>
              <Ionicons name="time-outline" size={16} color={COLORS.text} />
              <Text style={s.secondaryBtnText}>{t("studentMore.history")}</Text>
              <Ionicons name={showHistory ? "chevron-up" : "chevron-down"} size={16} color={COLORS.muted} />
            </View>
          </TouchableOpacity>
          {showHistory ? (
            <StudentHistoryPanel
              studentId={studentId}
              labelFor={(field) => (LABEL_KEY[field] ? t(LABEL_KEY[field]) : field)}
            />
          ) : null}
        </ScrollView>

        <View style={s.footer}>
          <TouchableOpacity
            onPress={save}
            disabled={saving || dirty.length === 0 || hasFieldErrors}
            style={[s.primaryBtn, (saving || dirty.length === 0 || hasFieldErrors) && s.primaryBtnOff]}
            accessibilityRole="button"
          >
            {saving
              ? <ActivityIndicator color={THEME.onPrimary} />
              : <Text style={s.primaryBtnText}>{t("studentEdit.save")}</Text>}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: COLORS.bg },
  flex:   { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },

  header: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 16, paddingVertical: 12,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  backBtn:    { padding: 6, borderRadius: 10 },
  headerIcon: { marginRight: 0 },
  headerText: { flex: 1, minWidth: 0 },
  title:      { fontSize: 17, fontWeight: "700", color: COLORS.text },
  subtitle:   { fontSize: 12, color: COLORS.muted, marginTop: 2 },

  scroll: { padding: 16, gap: 14, paddingBottom: 24 },

  card: {
    backgroundColor: COLORS.surface, borderRadius: 14, padding: 14,
    borderWidth: 1, borderColor: COLORS.border, gap: 12,
  },
  cardHead:  { flexDirection: "row", alignItems: "center", gap: 8 },
  cardTitle: { flex: 1, fontSize: 13, fontWeight: "700", color: COLORS.text },
  cardHint:  { fontSize: 11, color: COLORS.muted, marginTop: -6 },

  field: { gap: 6 },
  label: { fontSize: 12, fontWeight: "600", color: COLORS.muted },
  input: {
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10,
    fontSize: 14, color: COLORS.text, backgroundColor: COLORS.surface,
  },
  inputMultiline: { minHeight: 72, textAlignVertical: "top" },
  inputError:     { borderColor: COLORS.error },
  errorText:      { fontSize: 11, color: COLORS.error },
  hintText:       { fontSize: 11, color: COLORS.muted },
  historyBtnRow:  { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },

  chips:      { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  chipOn:      { borderColor: ACCENT.blue.base, backgroundColor: ACCENT.blue.wash },
  chipText:    { fontSize: 12, fontWeight: "600", color: COLORS.muted },
  chipTextOn:  { color: ACCENT.blue.deep },

  footer: {
    padding: 16, backgroundColor: COLORS.surface,
    borderTopWidth: 1, borderTopColor: COLORS.border,
  },
  primaryBtn: {
    backgroundColor: COLORS.primary, borderRadius: 12,
    paddingVertical: 13, alignItems: "center", justifyContent: "center",
  },
  primaryBtnOff:  { opacity: 0.5 },
  primaryBtnText: { color: THEME.onPrimary, fontSize: 15, fontWeight: "700" },

  secondaryBtn: {
    paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  secondaryBtnText: { fontSize: 13, fontWeight: "600", color: COLORS.text },

  errText: { fontSize: 13, color: COLORS.muted, textAlign: "center" },
});
