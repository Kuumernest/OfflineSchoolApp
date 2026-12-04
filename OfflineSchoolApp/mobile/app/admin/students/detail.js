// mobile/app/admin/students/detail.js
import { useEffect, useState, useCallback, useRef } from "react";
import {
  View, Text, ScrollView, TouchableOpacity,
  ActivityIndicator, Alert, StyleSheet,
  Clipboard, Platform, Modal,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons }                        from "@expo/vector-icons";
import * as Haptics                        from "expo-haptics";

import { getDatabase }    from "@/db/database";
import { useAuthStore }   from "@/store/auth.store";
import StudentService     from "@/services/student.service";
import api                from "@/services/api";
import { getStudentStatusConfig } from "@/utils/studentStatus";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { errorText } from "../../../src/utils/appError";
import {
  COLORS, ACCENT, SEMANTIC, levelAccent, accentBadge, statusBadge,
} from "../../../src/theme/colors";
import { HeaderIcon, IconSquare } from "../../../src/components/Tinted";
import StudentPhoto       from "../../../src/components/StudentPhoto";
import StudentPhotoCard   from "../../../src/components/students/StudentPhotoCard";
import StudentOverviewCard from "../../../src/components/students/StudentOverviewCard";
import StudentVerificationsCard from "../../../src/components/students/StudentVerificationsCard";
import { hasPermission }  from "../../../src/utils/authHelpers";
import { ADMIN_ROLES }    from "../../../src/services/studentDocuments.service";

// ─────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────

const formatDate = (value) => {
  if (!value) return null;
  const d = new Date(value);
  if (isNaN(d.getTime())) return value;
  return d.toLocaleDateString(undefined, {
    year: "numeric", month: "long", day: "numeric",
  });
};

/**
 * Delegates to the shared mapping. The version that lived here only knew
 * "suspended" and "inactive" and defaulted everything else to "Active", so a
 * pending student was listed as Pending and shown here as Active.
 */
const getStatusConfig = getStudentStatusConfig;

/** A status's badge tone: active is good news, pending waits, the rest are bad news. */
const STATUS_TONE = {
  approved:  "success",
  pending:   "warning",
  suspended: "error",
  rejected:  "error",
  inactive:  "error",
};
const statusTone = (key) => STATUS_TONE[key] ?? "info";

// ─────────────────────────────────────────────────────────
// SUB-COMPONENTS
// ─────────────────────────────────────────────────────────

function InfoRow({ icon, label, value, mono = false }) {
  if (!value) return null;
  return (
    <View style={styles.infoRow}>
      <Ionicons name={icon} size={16} color={ACCENT.blue.solid} style={styles.infoIcon} />
      <View style={styles.infoText}>
        <Text style={styles.infoLabel}>{label}</Text>
        <Text style={[styles.infoValue, mono && styles.mono]}>{value}</Text>
      </View>
    </View>
  );
}

function Section({ title, icon, accent = "blue", children }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <IconSquare icon={icon} accent={accent} size={28} />
        <Text style={styles.sectionHeadTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

function ActionButton({ icon, label, description, onPress, variant = "default", disabled }) {
  const colors = {
    default: { bg: ACCENT.blue.wash,  border: COLORS.contextBorder, text: ACCENT.blue.deep,  box: ACCENT.blue.solid },
    warning: { bg: SEMANTIC.warning.bg, border: statusBadge("warning").border, text: SEMANTIC.warning.text, box: ACCENT.amber.solid },
    danger:  { bg: SEMANTIC.error.bg,   border: statusBadge("error").border,   text: SEMANTIC.error.text,   box: ACCENT.red.solid },
    success: { bg: SEMANTIC.success.bg, border: statusBadge("success").border, text: SEMANTIC.success.text, box: ACCENT.green.solid },
  };
  const c = colors[variant];

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled}
      style={[
        styles.actionBtn,
        { backgroundColor: c.bg, borderColor: c.border },
        disabled && styles.disabled,
      ]}
      activeOpacity={0.75}
    >
      <View style={[styles.actionIcon, { backgroundColor: c.box }]}>
        <Ionicons name={icon} size={18} color={COLORS.onPrimary} />
      </View>
      <View style={styles.actionText}>
        <Text style={[styles.actionLabel, { color: c.text }]}>{label}</Text>
        <Text style={styles.actionDesc}>{description}</Text>
      </View>
    </TouchableOpacity>
  );
}

// ─────────────────────────────────────────────────────────
// ENROLLMENT CARD
// ─────────────────────────────────────────────────────────

function EnrollmentCard({ enrollmentNo, mustResetPassword, studentId }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [resetting, setResetting]     = useState(false);
  const [newCreds, setNewCreds]       = useState(null); // { tempPassword }
  const [resetNote, setResetNote]     = useState(null); // non-secret outcome
  const [newCopied, setNewCopied]     = useState(false);

  const handleCopy = useCallback(() => {
    if (!enrollmentNo) return;
    Clipboard.setString(enrollmentNo);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [enrollmentNo]);

  // ── Re-issue credentials ─────────────────────────────────
  //
  // Mirrors the teacher reset flow: confirm first, then POST /students/:id/
  // reset-password. When no email went out the new password comes back in
  // the response and is shown ONCE here — same contract as enrollment.
  const handleReset = useCallback(() => {
    if (!studentId || resetting) return;
    Alert.alert(
      t("studentRecord.resetConfirmTitle"),
      t("studentRecord.resetConfirmMessage"),
      [
        { text: t("studentRecord.cancel"), style: "cancel" },
        {
          text: t("studentRecord.reset"),
          style: "destructive",
          onPress: async () => {
            setResetting(true);
            setNewCreds(null);
            setResetNote(null);
            try {
              const { data } = await api.post(
                `/students/${studentId}/reset-password`
              );
              if (!data?.success) {
                throw new Error(data?.message || t("studentRecord.resetFailed"));
              }
              if (data.tempPassword) {
                setNewCreds({ tempPassword: data.tempPassword });
              } else {
                setResetNote(
                  data.message ||
                    t("studentRecord.resetEmailed")
                );
              }
            } catch (err) {
              Alert.alert(
                t("studentRecord.resetErrorTitle"),
                err?.response?.data?.message ||
                  errorText(t, err, "studentRecord.tryAgain")
              );
            } finally {
              setResetting(false);
            }
          },
        },
      ]
    );
  }, [studentId, resetting, t]);

  const handleCopyNew = useCallback(() => {
    if (!newCreds) return;
    Clipboard.setString(newCreds.tempPassword);
    setNewCopied(true);
    setTimeout(() => setNewCopied(false), 2000);
  }, [newCreds]);

  if (!enrollmentNo) return null;

  return (
    <View style={styles.enrollCard}>
      <View style={styles.enrollHeader}>
        <IconSquare icon="key" accent="indigo" size={28} />
        <Text style={styles.enrollTitle}>{t("studentRecord.loginCredentials")}</Text>
      </View>

      <Text style={styles.enrollHint}>
        {t("studentRecord.enrollHint")}
      </Text>

      <View style={styles.enrollRow}>
        <Text style={styles.enrollNo} selectable>{enrollmentNo}</Text>
        <TouchableOpacity onPress={handleCopy} style={[
          styles.copyBtn,
          copied && styles.copyBtnCopied,
        ]}>
          <Text style={[styles.copyBtnText, copied && styles.copyBtnTextCopied]}>
            {copied ? t("studentRecord.copied") : t("studentRecord.copy")}
          </Text>
        </TouchableOpacity>
      </View>

      {mustResetPassword && (
        <View style={styles.resetWarning}>
          <Ionicons name="shield-outline" size={14} color={SEMANTIC.warning.text} />
          <Text style={styles.resetWarningText}>
            <Text style={{ fontWeight: "700" }}>
              {t("studentRecord.passwordNotChanged")}
            </Text>
            {" "}{t("studentRecord.passwordNotChangedNote")}
          </Text>
        </View>
      )}

      {/* ── Reset action + one-time result ── */}
      {!newCreds && !resetNote && (
        <TouchableOpacity
          onPress={handleReset}
          disabled={resetting || !studentId}
          style={[styles.resetBtn, (resetting || !studentId) && styles.disabled]}
          activeOpacity={0.75}
        >
          <Ionicons name="key-outline" size={14} color={SEMANTIC.warning.text} />
          <Text style={styles.resetBtnText}>
            {resetting
              ? t("studentRecord.resetting")
              : t("studentRecord.forgotPassword")}
          </Text>
        </TouchableOpacity>
      )}

      {newCreds && (
        <View style={styles.newCredsBox}>
          <Text style={styles.newCredsTitle}>{t("studentRecord.newTempPassword")}</Text>
          <View style={styles.enrollRow}>
            <Text style={styles.enrollNo} selectable>{newCreds.tempPassword}</Text>
            <TouchableOpacity onPress={handleCopyNew} style={[
              styles.copyBtn,
              newCopied && styles.copyBtnCopied,
            ]}>
              <Text style={[styles.copyBtnText, newCopied && styles.copyBtnTextCopied]}>
                {newCopied ? t("studentRecord.copied") : t("studentRecord.copy")}
              </Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.newCredsHint}>
            {t("studentRecord.newCredsHint")}
          </Text>
        </View>
      )}

      {!!resetNote && (
        <View style={styles.resetWarning}>
          <Ionicons name="checkmark-circle-outline" size={14} color={SEMANTIC.success.text} />
          <Text style={[styles.resetWarningText, { color: SEMANTIC.success.text }]}>
            {resetNote}
          </Text>
        </View>
      )}
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// MOVE CLASS PICKER MODAL
// ─────────────────────────────────────────────────────────

function MoveClassPicker({ visible, classes, currentClassId, onSelect, onCancel }) {
  const { t } = useTranslation();
  const others = (classes || []).filter(
    (c) => String(c._id ?? c.id) !== String(currentClassId ?? "")
  );

  return (
    <Modal visible={visible} transparent animationType="fade">
      <View style={styles.modalOverlay}>
        <View style={styles.modalSheet}>
          <View style={styles.modalHeader}>
            <IconSquare icon="swap-horizontal" accent="indigo" size={28} />
            <Text style={styles.modalTitle}>{t("studentRecord.moveToClass")}</Text>
          </View>

          {others.length === 0 ? (
            <View style={styles.modalEmpty}>
              <Ionicons name="alert-circle-outline" size={16} color={SEMANTIC.warning.text} />
              <Text style={styles.modalEmptyText}>
                {t("studentRecord.noOtherClasses")}
              </Text>
            </View>
          ) : (
            <ScrollView style={styles.modalList}>
              {others.map((cls, i) => (
                <TouchableOpacity
                  key={cls._id ?? cls.id}
                  onPress={() => onSelect(cls)}
                  style={[
                    styles.modalItem,
                    i < others.length - 1 && styles.modalItemBorder,
                  ]}
                  activeOpacity={0.7}
                >
                  <Ionicons name="school-outline" size={16} color={ACCENT[levelAccent(cls.level)].solid} />
                  <View style={{ marginLeft: 10 }}>
                    <Text style={styles.modalItemName}>{cls.name}</Text>
                    {cls.level && (
                      <Text style={styles.modalItemLevel}>
                        {t("studentRecord.level", { level: cls.level })}
                      </Text>
                    )}
                  </View>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}

          <TouchableOpacity onPress={onCancel} style={styles.modalCancel}>
            <Text style={styles.modalCancelText}>{t("studentRecord.cancel")}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────
// MAIN PAGE
// ─────────────────────────────────────────────────────────

export default function StudentDetailScreen() {
  const { studentId }    = useLocalSearchParams();
  const router           = useRouter();
  const { t }            = useTranslation();
  // Move, suspend, restore and remove work offline: the phone's copy changes
  // at once and the request is queued (outbox), sent once when there is a
  // connection. `pending` says a change of this pupil's is still on its way
  // (or was refused), as other queued features do.
  const { user }         = useAuthStore();
  const schoolId         = user?.schoolId ?? "";

  const [student,        setStudent]        = useState(null);
  const [classes,        setClasses]        = useState([]);
  const [loading,        setLoading]        = useState(true);
  const [error,          setError]          = useState(null);
  const [isBusy,         setIsBusy]         = useState(false);
  const [showMovePicker, setShowMovePicker] = useState(false);
  const baseUpdatedAtRef = useRef(null);
  const [pending,        setPending]        = useState(null);

  // ── Load student ────────────────────────────────────────

  const loadStudent = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const db = await getDatabase();

      const rows = await db.getAllAsync(
        "SELECT * FROM students WHERE id = ? LIMIT 1",
        [studentId]
      );

      if (rows.length > 0) {
        const loaded = rows[0];
        setStudent(loaded);
        // Capture the version we started editing from — for LWW conflict detection
        baseUpdatedAtRef.current = loaded.updatedAt || loaded.updated_at || null;
        console.log("[detail] 📌 base_updated_at captured:", baseUpdatedAtRef.current);
      } else {
        setError(t("studentRecord.notFound"));
      }

      const cls = await db.getAllAsync(
        "SELECT * FROM classes WHERE schoolId = ? AND (deleted_at IS NULL OR deleted_at = '') ORDER BY name ASC",
        [schoolId]
      );
      setClasses(cls);
      setPending(await StudentService.getPendingState(studentId).catch(() => null));
    } catch (err) {
      setError(errorText(t, err, "studentRecord.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [studentId, schoolId, t]);

  useEffect(() => { loadStudent(); }, [loadStudent]);

  // ── Mutations ───────────────────────────────────────────

  const withConfirm = useCallback(async (title, message, action) => {
    return new Promise((resolve) => {
      Alert.alert(title, message, [
        { text: t("studentRecord.cancel"), style: "cancel", onPress: () => resolve(false) },
        { text: action,   style: action === t("studentRecord.delete") ? "destructive" : "default",
          onPress: () => resolve(true) },
      ]);
    });
  }, [t]);

  const handleSuspend = useCallback(async () => {
    const yes = await withConfirm(
      t("studentRecord.suspendStudent"),
      t("studentRecord.suspendConfirm", { name: student?.name }),
      t("studentRecord.suspend")
    );
    if (!yes) return;
    setIsBusy(true);
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      const result = await StudentService.suspend(studentId, {
        baseUpdatedAt: baseUpdatedAtRef.current,
      });
      if (result?.overwrote) {
        console.log("[detail] ⚠️ Overwrite detected:", result.overwrote);
      }
      const now = new Date().toISOString();
      setStudent((s) => ({ ...s, status: "suspended", updatedAt: now }));
      baseUpdatedAtRef.current = now;
      setPending(await StudentService.getPendingState(studentId).catch(() => null));
      Alert.alert(
        t("studentRecord.suspendedTitle"),
        t("studentRecord.suspendedMessage", { name: student?.name })
      );
    } catch (err) {
      Alert.alert(
        t("studentRecord.error"),
        errorText(t, err, "studentRecord.suspendFailed")
      );
    } finally {
      setIsBusy(false);
    }
  }, [student, studentId, withConfirm, t]);

  const handleRestore = useCallback(async () => {
    const yes = await withConfirm(
      t("studentRecord.restoreStudent"),
      t("studentRecord.restoreConfirm", { name: student?.name }),
      t("studentRecord.restore")
    );
    if (!yes) return;
    setIsBusy(true);
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      const result = await StudentService.restore(studentId, {
        baseUpdatedAt: baseUpdatedAtRef.current,
      });
      if (result?.overwrote) {
        console.log("[detail] ⚠️ Overwrite detected:", result.overwrote);
      }
      const now = new Date().toISOString();
      setStudent((s) => ({ ...s, status: "approved", updatedAt: now }));
      baseUpdatedAtRef.current = now;
      setPending(await StudentService.getPendingState(studentId).catch(() => null));
      Alert.alert(
        t("studentRecord.restoredTitle"),
        t("studentRecord.restoredMessage", { name: student?.name })
      );
    } catch (err) {
      Alert.alert(
        t("studentRecord.error"),
        errorText(t, err, "studentRecord.restoreFailed")
      );
    } finally {
      setIsBusy(false);
    }
  }, [student, studentId, withConfirm, t]);

  const handleDelete = useCallback(async () => {
    const yes = await withConfirm(
      t("studentRecord.deleteStudent"),
      t("studentRecord.deleteConfirm", { name: student?.name }),
      t("studentRecord.delete")
    );
    if (!yes) return;
    setIsBusy(true);
    try {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      const result = await StudentService.delete(studentId, {
        baseUpdatedAt: baseUpdatedAtRef.current,
      });
      if (result?.overwrote) {
        console.log("[detail] ⚠️ Overwrite detected:", result.overwrote);
      }
      Alert.alert(
        t("studentRecord.deletedTitle"),
        t("studentRecord.deletedMessage", { name: student?.name }),
        [{ text: t("studentRecord.ok"), onPress: () => router.back() }]
      );
    } catch (err) {
      setIsBusy(false);
      Alert.alert(
        t("studentRecord.error"),
        errorText(t, err, "studentRecord.deleteFailed")
      );
    }
  }, [student, studentId, router, withConfirm, t]);

  const handleMoveSelect = useCallback(async (cls) => {
    const classId = String(cls._id ?? cls.id);
    const yes = await withConfirm(
      t("studentRecord.moveStudentTitle"),
      t("studentRecord.moveConfirm", { name: student?.name, className: cls.name }),
      t("studentRecord.move")
    );
    if (!yes) { setShowMovePicker(false); return; }
    setIsBusy(true);
    setShowMovePicker(false);
    try {
      const result = await StudentService.moveToClass(studentId, classId, {
        baseUpdatedAt: baseUpdatedAtRef.current,
      });
      if (result?.overwrote) {
        console.log("[detail] ⚠️ Overwrite detected:", result.overwrote);
      }
      const now = new Date().toISOString();
      setStudent((s) => ({ ...s, className: cls.name, classId, updatedAt: now }));
      baseUpdatedAtRef.current = now;
      setPending(await StudentService.getPendingState(studentId).catch(() => null));
      Alert.alert(
        t("studentRecord.movedTitle"),
        t("studentRecord.movedMessage", { name: student?.name, className: cls.name })
      );
    } catch (err) {
      Alert.alert(
        t("studentRecord.error"),
        errorText(t, err, "studentRecord.moveFailed")
      );
    } finally {
      setIsBusy(false);
    }
  }, [student, studentId, withConfirm, t]);

  // ── Derived ─────────────────────────────────────────────

  const isSuspended      = student?.status?.toLowerCase() === "suspended";
  const statusConfig     = getStatusConfig(student?.status);
  const classNameDisplay = student?.className || student?.class_name || student?.class?.name;
  const classIdForMove   = student?.classId   || student?.class_id   || student?.class?._id;
  const enrollmentNo     = student?.enrollmentNo ?? student?.enrollment_no ?? null;
  const mustReset        = student?.mustResetPassword ?? student?.must_reset_password ?? false;
  const firstLetter      = (student?.name || "?").charAt(0).toUpperCase();
  const photoUrl         = student?.photo_url ?? student?.photoUrl ?? null;
  // The office-side photo and verification codes are documents.manage on the
  // server (backend/src/routes/documents.routes.js:132, config/permissions.js:250).
  const canDocuments     = hasPermission("documents.manage", ADMIN_ROLES);
  // GET /admin/students/:id/overview is students.viewFull (admin.routes.js:2973).
  const canViewFull      = hasPermission("students.viewFull", ADMIN_ROLES);
  const statusColors     = statusBadge(statusTone(statusConfig.key));
  const classBadge       = accentBadge(levelAccent(
    (classes || []).find((c) => String(c._id ?? c.id) === String(classIdForMove ?? ""))?.level
  ));

  // ── Loading ─────────────────────────────────────────────

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <Text style={styles.loadingText}>{t("studentRecord.loading")}</Text>
      </View>
    );
  }

  if (error || !student) {
    return (
      <View style={styles.center}>
        <Ionicons name="alert-circle-outline" size={48} color={COLORS.danger} />
        <Text style={styles.errorTitle}>{t("studentRecord.notFoundTitle")}</Text>
        <Text style={styles.errorSub}>
          {error || t("studentRecord.notFoundHint")}
        </Text>
        <TouchableOpacity onPress={() => router.back()} style={styles.errorBtn}>
          <Text style={styles.errorBtnText}>{t("studentRecord.goBack")}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ── Render ──────────────────────────────────────────────

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.page }}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity
            onPress={() => router.back()}
            style={styles.backBtn}
          >
            <Ionicons name="chevron-back" size={20} color={COLORS.text} />
          </TouchableOpacity>
          <HeaderIcon style={styles.headerIcon} />
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {student.name}
            </Text>
            <Text style={styles.headerSub}>{t("studentRecord.headerSub")}</Text>
          </View>
          <TouchableOpacity onPress={loadStudent} style={styles.refreshBtn}>
            <Ionicons name="refresh-outline" size={18} color={COLORS.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Profile card */}
        <View style={styles.profileCard}>
          {/* The passport photo when there is one, else the initial (web:
              StudentDetailPage.tsx:1074 StudentPhoto). */}
          {photoUrl ? (
            <StudentPhoto photoUrl={photoUrl} name={student.name} size="md" shape="card" />
          ) : (
            <View style={[
              styles.avatar,
              { backgroundColor: isSuspended ? ACCENT.red.solid : ACCENT.blue.solid },
            ]}>
              <Text style={[
                styles.avatarText,
                { color: COLORS.onPrimary },
              ]}>
                {firstLetter}
              </Text>
            </View>
          )}

          <View style={{ flex: 1 }}>
            <Text style={styles.profileName} numberOfLines={1}>
              {student.name}
            </Text>

            {enrollmentNo && (
              <Text style={styles.profileEnroll}>{enrollmentNo}</Text>
            )}
            {!enrollmentNo && student.admissionNumber && (
              <Text style={styles.profileAdm}>#{student.admissionNumber}</Text>
            )}

            {/* Badges */}
            <View style={styles.badges}>
              <View style={[
                styles.badge,
                { backgroundColor: statusColors.bg, borderColor: statusColors.border },
              ]}>
                <View style={[styles.badgeDot, { backgroundColor: statusColors.text }]} />
                <Text style={[styles.badgeText, { color: statusColors.text }]}>
                  {statusConfig.labelKey ? t(statusConfig.labelKey) : statusConfig.label}
                </Text>
              </View>

              {classNameDisplay && classNameDisplay !== "Unassigned" && (
                <View style={[styles.badgeIndigo, { backgroundColor: classBadge.bg, borderColor: classBadge.border }]}>
                  <Ionicons name="school-outline" size={11} color={classBadge.text} />
                  <Text style={[styles.badgeIndigoText, { color: classBadge.text }]}>{classNameDisplay}</Text>
                </View>
              )}

              {mustReset && (
                <View style={styles.badgeAmber}>
                  <Ionicons name="key-outline" size={11} color={SEMANTIC.warning.text} />
                  <Text style={styles.badgeAmberText}>
                    {t("studentRecord.badgePasswordNotChanged")}
                  </Text>
                </View>
              )}
            </View>
          </View>
        </View>

        {/* Enrollment card */}
        <EnrollmentCard
          enrollmentNo={enrollmentNo}
          mustResetPassword={mustReset}
          studentId={student.id || student._id || null}
        />

        {/* Personal info */}
        <Section title={t("studentRecord.sectionPersonal")} icon="person" accent="blue">
          <InfoRow icon="person-outline"   label={t("studentRecord.fullName")}     value={student.name || student.studentName} />
          <InfoRow icon="mail-outline"     label={t("studentRecord.email")}         value={student.email} />
          <InfoRow icon="call-outline"     label={t("studentRecord.phone")}         value={student.phone} />
          <InfoRow icon="calendar-outline" label={t("studentRecord.dateOfBirth")} value={formatDate(student.dateOfBirth || student.date_of_birth)} />
          <InfoRow icon="card-outline"     label={t("studentRecord.enrollmentNo")} value={enrollmentNo} mono />
          <InfoRow icon="pricetag-outline" label={t("studentRecord.admissionNo")}  value={student.admissionNumber || student.admissionNo} />
          <InfoRow icon="person-outline"   label={t("studentRecord.gender")}        value={student.gender} />
          <InfoRow icon="location-outline" label={t("studentRecord.address")}       value={student.address} />
        </Section>

        {/* School info */}
        <Section title={t("studentRecord.sectionSchool")} icon="school" accent="blue">
          <InfoRow icon="school-outline"   label={t("studentRecord.className")}          value={classNameDisplay} />
          <InfoRow icon="people-outline"   label={t("studentRecord.guardianName")}  value={student.guardianName || student.guardian_name} />
          <InfoRow icon="call-outline"     label={t("studentRecord.guardianPhone")} value={student.guardianPhone || student.guardian_phone} />
          <InfoRow icon="calendar-outline" label={t("studentRecord.enrolledOn")}    value={formatDate(student.enrolledAt || student.enrolled_at || student.approved_at)} />
          <InfoRow icon="calendar-outline" label={t("studentRecord.created")}        value={formatDate(student.createdAt || student.created_at)} />
          <InfoRow icon="calendar-outline" label={t("studentRecord.lastUpdated")}   value={formatDate(student.updatedAt || student.updated_at)} />
        </Section>

        {/* Results, attendance, fees, guardian (C10) — the web's
            StudentOverviewCard (StudentDetailPage.tsx:1317), same endpoint. */}
        {canViewFull && (
          <StudentOverviewCard studentId={student.id || student._id || studentId} />
        )}

        {/* ID card photo — online only, as on the web (StudentDetailPage.tsx:1322) */}
        {canDocuments && (
          <StudentPhotoCard
            studentId={student.id || student._id || studentId}
            schoolId={schoolId}
            name={student.name}
            photoUrl={photoUrl}
            onChanged={(url) => setStudent((s) => ({ ...s, photo_url: url }))}
          />
        )}

        {/* Verifiable documents — revoke / restore (StudentDetailPage.tsx:1332) */}
        {canDocuments && (
          <StudentVerificationsCard
            studentId={student.id || student._id || studentId}
            schoolId={schoolId}
          />
        )}

        {/* Actions */}
        <View style={styles.actionsSection}>
          <Text style={styles.sectionTitle}>{t("studentRecord.sectionActions")}</Text>

          {/*
            Correct details. First, because it is what the office reaches for
            most and the one action this screen did not have: it offered Move,
            Suspend, Restore and Delete, so a mistyped surname left deleting
            the pupil as the only apparent option.
          */}
          <ActionButton
            icon="create-outline"
            label={t("studentEdit.edit")}
            description={t("studentEdit.blurb")}
            variant="default"
            disabled={isBusy}
            onPress={() => router.push({
              pathname: "/admin/students/edit",
              params:   { id: studentId },
            })}
          />

          {pending && (
            <View style={[styles.pendingNote, pending.state === "failed" && styles.pendingNoteFailed]}>
              <Ionicons
                name={pending.state === "failed" ? "alert-circle-outline" : "cloud-upload-outline"}
                size={15}
                color={pending.state === "failed" ? SEMANTIC.error.text : SEMANTIC.warning.text}
              />
              <Text style={[styles.pendingNoteText, pending.state === "failed" && styles.pendingNoteTextFailed]}>
                {pending.state === "failed" ? t("studentRecord.changeRefused") : t("studentRecord.changePending")}
              </Text>
            </View>
          )}

          <ActionButton
            icon="swap-horizontal-outline"
            label={t("studentRecord.moveToClass")}
            description={t("studentRecord.moveDesc")}
            variant="default"
            disabled={isBusy}
            onPress={() => setShowMovePicker(true)}
          />

          {isSuspended ? (
            <ActionButton
              icon="checkmark-circle-outline"
              label={t("studentRecord.restoreStudent")}
              description={t("studentRecord.restoreDesc")}
              variant="success"
              disabled={isBusy}
              onPress={handleRestore}
            />
          ) : (
            <ActionButton
              icon="ban-outline"
              label={t("studentRecord.suspendStudent")}
              description={t("studentRecord.suspendDesc")}
              variant="warning"
              disabled={isBusy}
              onPress={handleSuspend}
            />
          )}

          <ActionButton
            icon="trash-outline"
            label={t("studentRecord.deleteStudent")}
            description={t("studentRecord.deleteDesc")}
            variant="danger"
            disabled={isBusy}
            onPress={handleDelete}
          />
        </View>

        <View style={{ height: 40 }} />
      </ScrollView>

      {/* Move picker modal */}
      <MoveClassPicker
        visible={showMovePicker}
        classes={classes}
        currentClassId={classIdForMove}
        onSelect={handleMoveSelect}
        onCancel={() => setShowMovePicker(false)}
      />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// STYLES
// ─────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  pendingNote: {
    flexDirection: "row", alignItems: "center", gap: 8,
    backgroundColor: SEMANTIC.warning.bg, borderColor: statusBadge("warning").border, borderWidth: 1, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 9, marginVertical: 8,
  },
  pendingNoteFailed:     { backgroundColor: SEMANTIC.error.bg, borderColor: statusBadge("error").border },
  pendingNoteText:       { flex: 1, color: SEMANTIC.warning.text, fontSize: 13, fontWeight: "600" },
  pendingNoteTextFailed: { color: SEMANTIC.error.text },
  scroll:          { padding: 16, gap: 12 },
  center:          { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  loadingText:     { marginTop: 12, fontSize: 14, color: COLORS.textSecondary },
  errorTitle:      { fontSize: 18, fontWeight: "700", color: COLORS.text, marginTop: 12 },
  errorSub:        { fontSize: 14, color: COLORS.textSecondary, textAlign: "center", marginTop: 4 },
  errorBtn:        { marginTop: 16, backgroundColor: COLORS.primary, borderRadius: 12,
                     paddingHorizontal: 20, paddingVertical: 10 },
  errorBtnText:    { color: COLORS.onPrimary, fontWeight: "700", fontSize: 14 },

  header:          { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 4 },
  backBtn:         { width: 40, height: 40, borderRadius: 12, backgroundColor: COLORS.surface,
                     borderWidth: 1, borderColor: COLORS.border,
                     alignItems: "center", justifyContent: "center" },
  refreshBtn:      { width: 36, height: 36, borderRadius: 10, backgroundColor: COLORS.surface,
                     borderWidth: 1, borderColor: COLORS.border,
                     alignItems: "center", justifyContent: "center" },
  headerIcon:      { marginRight: 0 },
  headerTitle:     { fontSize: 20, fontWeight: "800", color: COLORS.text },
  headerSub:       { fontSize: 13, color: COLORS.textSecondary, marginTop: 1 },

  profileCard:     { backgroundColor: ACCENT.blue.wash, borderRadius: 16, borderWidth: 1,
                     borderColor: COLORS.border, borderTopWidth: 3, borderTopColor: ACCENT.blue.base,
                     padding: 16, flexDirection: "row",
                     alignItems: "flex-start", gap: 12, shadowColor: COLORS.shadow,
                     shadowOpacity: 0.04, shadowRadius: 6, shadowOffset: { width: 0, height: 2 },
                     elevation: 2 },
  avatar:          { width: 56, height: 56, borderRadius: 16,
                     alignItems: "center", justifyContent: "center" },
  avatarText:      { fontSize: 24, fontWeight: "800" },
  profileName:     { fontSize: 17, fontWeight: "800", color: COLORS.text },
  profileEnroll:   { fontFamily: Platform.OS === "ios" ? "Courier" : "monospace",
                     fontSize: 13, fontWeight: "700", color: ACCENT.blue.deep, marginTop: 2,
                     letterSpacing: 2 },
  profileAdm:      { fontSize: 13, color: COLORS.textSecondary, marginTop: 2 },
  badges:          { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  badge:           { flexDirection: "row", alignItems: "center", gap: 5,
                     borderRadius: 20, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4 },
  badgeDot:        { width: 6, height: 6, borderRadius: 3 },
  badgeText:       { fontSize: 11, fontWeight: "700" },
  badgeIndigo:     { flexDirection: "row", alignItems: "center", gap: 4,
                     backgroundColor: ACCENT.indigo.wash, borderRadius: 20, borderWidth: 1,
                     borderColor: COLORS.border, paddingHorizontal: 10, paddingVertical: 4 },
  badgeIndigoText: { fontSize: 11, fontWeight: "700", color: ACCENT.indigo.deep },
  badgeAmber:      { flexDirection: "row", alignItems: "center", gap: 4,
                     backgroundColor: SEMANTIC.warning.bg, borderRadius: 20, borderWidth: 1,
                     borderColor: statusBadge("warning").border, paddingHorizontal: 10, paddingVertical: 4 },
  badgeAmberText:  { fontSize: 11, fontWeight: "700", color: SEMANTIC.warning.text },

  enrollCard:      { backgroundColor: ACCENT.indigo.wash, borderRadius: 16, borderWidth: 1,
                     borderColor: COLORS.border, borderTopWidth: 3, borderTopColor: ACCENT.indigo.base,
                     padding: 16 },
  enrollHeader:    { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  enrollTitle:     { fontSize: 14, fontWeight: "800", color: COLORS.text },
  enrollHint:      { fontSize: 12, color: ACCENT.indigo.deep, lineHeight: 18, marginBottom: 12 },
  enrollRow:       { flexDirection: "row", alignItems: "center", backgroundColor: COLORS.surface,
                     borderRadius: 12, borderWidth: 1, borderColor: COLORS.border,
                     paddingHorizontal: 14, paddingVertical: 12 },
  enrollNo:        { flex: 1, fontFamily: Platform.OS === "ios" ? "Courier" : "monospace",
                     fontSize: 16, fontWeight: "800", color: ACCENT.indigo.deep, letterSpacing: 3 },
  copyBtn:         { backgroundColor: ACCENT.indigo.wash, borderRadius: 8,
                     paddingHorizontal: 12, paddingVertical: 6 },
  copyBtnCopied:   { backgroundColor: SEMANTIC.success.box },
  copyBtnText:     { fontSize: 12, fontWeight: "700", color: ACCENT.indigo.deep },
  copyBtnTextCopied: { color: SEMANTIC.success.text },
  resetWarning:    { flexDirection: "row", alignItems: "flex-start", gap: 8,
                     backgroundColor: SEMANTIC.warning.bg, borderRadius: 10, borderWidth: 1,
                     borderColor: statusBadge("warning").border, padding: 10, marginTop: 10 },
  resetWarningText:{ fontSize: 12, color: SEMANTIC.warning.text, flex: 1, lineHeight: 17 },
  resetBtn:        { flexDirection: "row", alignItems: "center", justifyContent: "center",
                     gap: 6, backgroundColor: SEMANTIC.warning.bg, borderRadius: 10,
                     borderWidth: 1, borderColor: statusBadge("warning").border,
                     paddingVertical: 8, marginTop: 10 },
  resetBtnText:    { fontSize: 12, fontWeight: "700", color: SEMANTIC.warning.text },
  newCredsBox:     { backgroundColor: SEMANTIC.success.bg, borderRadius: 10, borderWidth: 1,
                     borderColor: statusBadge("success").border, padding: 10, marginTop: 10 },
  newCredsTitle:   { fontSize: 12, fontWeight: "800", color: SEMANTIC.success.text, marginBottom: 6 },
  newCredsHint:    { fontSize: 11, color: SEMANTIC.success.text, lineHeight: 15, marginTop: 4 },

  section:         { backgroundColor: ACCENT.blue.wash, borderRadius: 16, borderWidth: 1,
                     borderColor: COLORS.border, borderTopWidth: 3, borderTopColor: ACCENT.blue.base,
                     padding: 16, shadowColor: COLORS.shadow,
                     shadowOpacity: 0.03, shadowRadius: 4, elevation: 1 },
  sectionHead:     { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 14 },
  sectionHeadTitle:{ flex: 1, fontSize: 13, fontWeight: "800", color: COLORS.text },
  sectionTitle:    { fontSize: 13, fontWeight: "800", color: COLORS.text, marginBottom: 14 },

  infoRow:         { flexDirection: "row", alignItems: "flex-start", gap: 10, marginBottom: 12 },
  infoIcon:        { marginTop: 2 },
  infoText:        { flex: 1 },
  infoLabel:       { fontSize: 10, fontWeight: "700", color: COLORS.textSecondary,
                     textTransform: "uppercase", letterSpacing: 0.8 },
  infoValue:       { fontSize: 14, fontWeight: "600", color: COLORS.text, marginTop: 2 },
  mono:            { fontFamily: Platform.OS === "ios" ? "Courier" : "monospace",
                     letterSpacing: 2 },

  actionsSection:  { gap: 10 },
  actionBtn:       { flexDirection: "row", alignItems: "center", gap: 12,
                     borderRadius: 14, borderWidth: 1, padding: 14 },
  actionIcon:      { width: 36, height: 36, borderRadius: 10,
                     alignItems: "center", justifyContent: "center",
                     shadowColor: COLORS.shadow, shadowOpacity: 0.06,
                     shadowRadius: 3, elevation: 1 },
  actionText:      { flex: 1 },
  actionLabel:     { fontSize: 14, fontWeight: "800" },
  actionDesc:      { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  disabled:        { opacity: 0.5 },

  modalOverlay:    { flex: 1, backgroundColor: "rgba(0,0,0,0.45)",
                     justifyContent: "center", alignItems: "center", padding: 24 },
  modalSheet:      { backgroundColor: COLORS.surface, borderRadius: 20, padding: 20,
                     width: "100%", maxWidth: 380 },
  modalHeader:     { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 14 },
  modalTitle:      { fontSize: 17, fontWeight: "800", color: COLORS.text },
  modalList:       { maxHeight: 280, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border },
  modalItem:       { flexDirection: "row", alignItems: "center", padding: 14 },
  modalItemBorder: { borderBottomWidth: 1, borderBottomColor: COLORS.border },
  modalItemName:   { fontSize: 14, fontWeight: "700", color: COLORS.text },
  modalItemLevel:  { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  modalEmpty:      { flexDirection: "row", alignItems: "center", gap: 8,
                     backgroundColor: SEMANTIC.warning.bg, borderRadius: 12, padding: 14 },
  modalEmptyText:  { fontSize: 13, color: SEMANTIC.warning.text, flex: 1 },
  modalCancel:     { marginTop: 14, borderRadius: 12, borderWidth: 1,
                     borderColor: COLORS.border, paddingVertical: 12, alignItems: "center" },
  modalCancelText: { fontSize: 14, fontWeight: "700", color: COLORS.textSecondary },
});