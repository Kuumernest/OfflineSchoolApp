// mobile/app/admin/teachers/detail.js
//
// One teacher, for the school office: the account, the profile the teacher
// filled in on their own phone, and the subjects they take, class by class.
// The phone's counterpart of the web console's /teachers/:id.
//
// The account and the subjects come from this phone's database, so they show
// offline. The profile is read from the server each time and never stored
// here (TeacherService.fetchServerProfile says why); offline, the screen says
// it needs a connection.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator,
  RefreshControl, StyleSheet, Linking,
} from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { TeacherService } from "../../../src/services/teacher.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { formatDate } from "../../../src/i18n/format";
import { isOfflineError } from "../../../src/hooks/useNeedsInternet";
import { staffNoStatus, staffNoText } from "../../../src/utils/staffNumber";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { ScreenHeader, IconSquare, Badge, TintCard } from "../../../src/components/Tinted";

// ─────────────────────────────────────────────────────────────────────────────
// CODES → WORDS
// ─────────────────────────────────────────────────────────────────────────────

// The codes the profile form stores (app/teacher/profile/setup.js). A value
// not listed — typed on an older build — is shown as it was saved.
const GENDER_KEYS = {
  male:   "profileTeacher.genderMale",
  female: "profileTeacher.genderFemale",
  other:  "profileTeacher.genderOther",
};
const EMPLOYMENT_KEYS = {
  full_time:  "profileTeacher.empFullTime",
  part_time:  "profileTeacher.empPartTime",
  contract:   "profileTeacher.empContract",
  substitute: "profileTeacher.empSubstitute",
  volunteer:  "profileTeacher.empVolunteer",
};
const QUALIFICATION_KEYS = {
  diploma:   "profileTeacher.qualDiploma",
  bachelors: "profileTeacher.qualBachelors",
  pgde:      "profileTeacher.qualPgde",
  masters:   "profileTeacher.qualMasters",
  phd:       "profileTeacher.qualPhd",
  other:     "profileTeacher.qualOther",
};

const clean = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());

/**
 * Every field the teacher can fill in, in the four steps of their form. Each
 * row is { labelKey, value, kind } — kind "tel" makes it tappable. A blank
 * value stays on the list and reads "Not filled in".
 */
function profileSections(p, t) {
  const text  = (v) => clean(v) || null;
  const coded = (v, keys) => {
    const c = clean(v);
    if (!c) return null;
    return keys[c] ? t(keys[c]) : c;
  };
  const day = (v) => {
    const c = clean(v);
    if (!c) return null;
    const f = formatDate(c);
    return f && f !== "—" ? f : c;
  };

  return [
    {
      key: "personal", titleKey: "profileTeacher.stepPersonal", icon: "person", accent: "violet",
      rows: [
        { labelKey: "profileTeacher.labelFirstName",  value: text(p?.firstName) },
        { labelKey: "profileTeacher.labelLastName",   value: text(p?.lastName) },
        { labelKey: "profileTeacher.labelGender",     value: coded(p?.gender, GENDER_KEYS) },
        { labelKey: "profileTeacher.labelDob",        value: day(p?.dateOfBirth) },
        { labelKey: "profileTeacher.labelNationalId", value: text(p?.nationalId) },
        { labelKey: "profileTeacher.labelBloodGroup", value: text(p?.bloodGroup) },
        { labelKey: "profileTeacher.labelBio",        value: text(p?.bio) },
      ],
    },
    {
      key: "professional", titleKey: "profileTeacher.stepProfessional", icon: "school", accent: "indigo",
      rows: [
        { labelKey: "profileTeacher.labelQualification",   value: coded(p?.qualification, QUALIFICATION_KEYS) },
        { labelKey: "profileTeacher.labelEmploymentType",  value: coded(p?.employmentType, EMPLOYMENT_KEYS) },
        { labelKey: "profileTeacher.labelJoinDate",        value: day(p?.joinDate) },
        { labelKey: "profileTeacher.labelYearsExperience", value: text(p?.yearsOfExperience) },
        { labelKey: "profileTeacher.labelPreviousSchool",  value: text(p?.previousSchool) },
      ],
    },
    {
      key: "contact", titleKey: "profileTeacher.stepContact", icon: "location", accent: "sky",
      rows: [
        { labelKey: "profileTeacher.labelPhone",    value: text(p?.phone),          kind: "tel" },
        { labelKey: "profileTeacher.labelAltPhone", value: text(p?.alternatePhone), kind: "tel" },
        { labelKey: "profileTeacher.labelAddress",  value: text(p?.address) },
        { labelKey: "profileTeacher.labelCity",     value: text(p?.city) },
        { labelKey: "profileTeacher.labelState",    value: text(p?.state) },
      ],
    },
    {
      key: "emergency", titleKey: "profileTeacher.stepEmergency", icon: "medkit", accent: "red",
      rows: [
        { labelKey: "profileTeacher.labelEmergencyName",  value: text(p?.emergencyName) },
        { labelKey: "teachers.labelRelation",             value: text(p?.emergencyRelation) },
        { labelKey: "profileTeacher.labelEmergencyPhone", value: text(p?.emergencyPhone), kind: "tel" },
        { labelKey: "teachers.labelMedical",              value: text(p?.medicalConditions) },
      ],
    },
  ];
}

const callNumber = (n) => {
  Linking.openURL(`tel:${String(n).replace(/[^\d+]/g, "")}`).catch(() => {});
};

// ─────────────────────────────────────────────────────────────────────────────
// SUB-COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────

function InfoRow({ icon, label, value, muted, onPress }) {
  const Box = onPress ? TouchableOpacity : View;
  return (
    <Box
      style={styles.infoRow}
      {...(onPress ? { onPress, activeOpacity: 0.7, accessibilityRole: "link" } : {})}
    >
      <Ionicons name={icon} size={16} color={ACCENT.violet.solid} style={styles.infoIcon} />
      <View style={styles.infoText}>
        <Text style={styles.infoLabel}>{label}</Text>
        <Text style={[styles.infoValue, muted && styles.muted, onPress && styles.link]}>{value}</Text>
      </View>
    </Box>
  );
}

function SectionTitle({ icon, accent, title, right }) {
  return (
    <View style={styles.sectionTitleRow}>
      <IconSquare icon={icon} accent={accent} size={28} />
      <Text style={styles.sectionTitle}>{title}</Text>
      {right ?? null}
    </View>
  );
}

function ProfileCard({ section }) {
  const { t } = useTranslation();
  return (
    <TintCard accent={section.accent} edge="left" style={styles.profileCard}>
      <View style={styles.profileCardHead}>
        <IconSquare icon={section.icon} accent={section.accent} size={26} />
        <Text style={styles.profileCardTitle}>{t(section.titleKey)}</Text>
      </View>
      {section.rows.map((r) => (
        <View key={r.labelKey} style={styles.fieldRow}>
          <Text style={styles.fieldLabel}>{t(r.labelKey)}</Text>
          {r.value == null ? (
            <Text style={[styles.fieldValue, styles.muted]}>{t("teachers.profileNotFilled")}</Text>
          ) : r.kind === "tel" ? (
            <Text
              style={[styles.fieldValue, styles.link]}
              onPress={() => callNumber(r.value)}
              accessibilityRole="link"
            >
              {r.value}
            </Text>
          ) : (
            <Text style={styles.fieldValue}>{r.value}</Text>
          )}
        </View>
      ))}
    </TintCard>
  );
}

function Notice({ icon, tone, text }) {
  const c = SEMANTIC[tone] ?? SEMANTIC.info;
  return (
    <View style={[styles.notice, { backgroundColor: c.bg }]}>
      <Ionicons name={icon} size={18} color={c.icon ?? c.text} />
      <Text style={[styles.noticeText, { color: c.text }]}>{text}</Text>
    </View>
  );
}

function ClassGroup({ group }) {
  return (
    <TintCard accent="indigo" edge="left" style={styles.classCard}>
      <View style={styles.classHead}>
        <IconSquare icon="school" accent="indigo" size={28} />
        <Text style={styles.className} numberOfLines={1}>{group.className}</Text>
        <Badge label={String(group.items.length)} accent="indigo" />
      </View>
      {group.items.map((s) => (
        <View key={`${s.subjectId}-${s.classId}`} style={styles.subjectRow}>
          <View style={styles.dot} />
          <Text style={styles.subjectName} numberOfLines={1}>{s.name}</Text>
        </View>
      ))}
    </TintCard>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SCREEN
// ─────────────────────────────────────────────────────────────────────────────

export default function TeacherDetail() {
  const { t }    = useTranslation();
  const router   = useRouter();
  const { id }   = useLocalSearchParams();
  const teacherId = Array.isArray(id) ? id[0] : id;

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const [teacher,    setTeacher]    = useState(null);
  const [subjects,   setSubjects]   = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // { state: "loading" | "ok" | "offline" | "error" | "unsynced", data }
  const [remote,     setRemote]     = useState({ state: "loading", data: null });

  const load = useCallback(async (isRefresh = false) => {
    if (!teacherId) { setLoading(false); return; }
    isRefresh ? setRefreshing(true) : setLoading(true);

    // Local first: shows offline, and does not wait on the network.
    try {
      const [row, assigned] = await Promise.all([
        TeacherService.getById(teacherId),
        TeacherService.getAssignedSubjects(teacherId).catch(() => []),
      ]);
      if (!mounted.current) return;
      setTeacher(row ?? null);
      setSubjects(Array.isArray(assigned) ? assigned : []);
    } catch {
      if (mounted.current) setTeacher(null);
    } finally {
      if (mounted.current) setLoading(false);
    }

    setRemote((r) => ({ state: "loading", data: r.data }));
    try {
      const data = await TeacherService.fetchServerProfile(teacherId);
      if (!mounted.current) return;
      setRemote(data ? { state: "ok", data } : { state: "unsynced", data: null });
    } catch (err) {
      if (!mounted.current) return;
      setRemote({ state: isOfflineError(err) ? "offline" : "error", data: null });
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, [teacherId]);

  useEffect(() => { load(); }, [load]);

  // Back from the edit screen: show what was just saved.
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) { firstFocus.current = false; return; }
    load(true);
  }, [load]));

  const groups = useMemo(() => {
    const map = new Map();
    for (const s of subjects) {
      const key = s.classId || `none-${s.subjectId}`;
      if (!map.has(key)) map.set(key, { key, className: s.className, items: [] });
      map.get(key).items.push(s);
    }
    return [...map.values()].sort((a, b) => String(a.className).localeCompare(String(b.className)));
  }, [subjects]);

  const classCount = groups.filter((g) => !String(g.key).startsWith("none-")).length;

  const goEdit = useCallback(
    () => router.push(`/admin/teachers/edit?id=${teacherId}`),
    [router, teacherId]
  );

  // ── Loading / not found ─────────────────────────────────────────────────

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={ACCENT.violet.solid} />
        <Text style={styles.loadingText}>{t("teachers.loading")}</Text>
      </View>
    );
  }

  if (!teacher) {
    return (
      <View style={styles.container}>
        <ScreenHeader title={t("teachers.detailTitle")} onBack={() => router.back()} backLabel={t("common.back")} />
        <View style={styles.body}>
          <Notice icon="alert-circle" tone="error" text={t("teachers.detailNotFound")} />
        </View>
      </View>
    );
  }

  // ── Derived ─────────────────────────────────────────────────────────────

  const profile    = remote.data?.profile ?? null;
  const isActive   = remote.data ? remote.data.isActive : true;
  const phone      = remote.data?.phone || null;
  const staffNo    = staffNoStatus(teacher);
  const sections   = profileSections(profile, t);
  const hasProfile = sections.some((s) => s.rows.some((r) => r.value != null));

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <ScreenHeader
        title={teacher.name || t("teachers.detailTitle")}
        subtitle={t("teachers.detailTitle")}
        onBack={() => router.back()}
        backLabel={t("common.back")}
        right={
          isActive ? (
            <TouchableOpacity
              style={styles.editBtn}
              onPress={goEdit}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={t("common.edit")}
            >
              <Ionicons name="create-outline" size={20} color={COLORS.onPrimary} />
            </TouchableOpacity>
          ) : null
        }
      />

      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => load(true)}
            tintColor={ACCENT.violet.solid}
            colors={[ACCENT.violet.solid]}
          />
        }
      >
        {/* ACCOUNT */}
        <TintCard accent="violet" style={styles.heroCard}>
          <View style={styles.heroTop}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{(teacher.name || "?").charAt(0).toUpperCase()}</Text>
            </View>
            <View style={styles.heroText}>
              <Text style={styles.heroName} numberOfLines={2}>{teacher.name}</Text>
              <View style={styles.badgeRow}>
                <Badge
                  label={isActive ? t("common.active") : t("common.inactive")}
                  tone={isActive ? "success" : "error"}
                />
                {hasProfile && !profile?.completed ? (
                  <Badge label={t("teachers.profileIncomplete")} tone="warning" />
                ) : null}
              </View>
            </View>
          </View>

          <View style={styles.statRow}>
            <View style={styles.stat}>
              <Text style={[styles.statNum, { color: ACCENT.slate.deep }]}>{subjects.length}</Text>
              <Text style={styles.statLabel}>
                {subjects.length === 1 ? t("teachers.subject") : t("teachers.subjects")}
              </Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.stat}>
              <Text style={[styles.statNum, { color: ACCENT.indigo.deep }]}>{classCount}</Text>
              <Text style={styles.statLabel}>
                {classCount === 1 ? t("teachers.klass") : t("teachers.klasses")}
              </Text>
            </View>
          </View>

          <InfoRow
            icon="id-card-outline"
            label={t("staffNo.labelLong")}
            value={staffNoText(t, staffNo)}
            muted={staffNo.kind !== "assigned"}
          />
          <InfoRow
            icon="mail-outline"
            label={t("profileTeacher.labelEmail")}
            value={teacher.email || t("teachers.noEmail")}
            muted={!teacher.email}
            onPress={teacher.email ? () => Linking.openURL(`mailto:${teacher.email}`).catch(() => {}) : undefined}
          />
          {phone ? (
            <InfoRow
              icon="call-outline"
              label={t("profileTeacher.labelPhone")}
              value={phone}
              onPress={() => callNumber(phone)}
            />
          ) : null}
          {teacher.created_at ? (
            <InfoRow icon="calendar-outline" label={t("teachers.joined")} value={formatDate(teacher.created_at)} />
          ) : null}
          {profile?.bio ? <Text style={styles.bio}>{clean(profile.bio)}</Text> : null}
        </TintCard>

        {/* PROFILE */}
        <SectionTitle
          icon="person-circle"
          accent="violet"
          title={t("teachers.profileTitle")}
          right={
            remote.state === "loading" ? (
              <ActivityIndicator size="small" color={ACCENT.violet.solid} />
            ) : profile?.updatedAt ? (
              <Text style={styles.updated}>{t("teachers.profileUpdated", { date: formatDate(profile.updatedAt) })}</Text>
            ) : null
          }
        />

        {remote.state === "offline" ? (
          <Notice icon="cloud-offline-outline" tone="info" text={t("teachers.profileOffline")} />
        ) : remote.state === "error" ? (
          <Notice icon="alert-circle" tone="error" text={t("teachers.profileLoadFailed")} />
        ) : remote.state === "unsynced" || (remote.state === "ok" && !hasProfile) ? (
          <Notice icon="information-circle-outline" tone="info" text={t("teachers.profileNone")} />
        ) : remote.state === "ok" ? (
          sections.map((s) => <ProfileCard key={s.key} section={s} />)
        ) : null}

        {/* SUBJECTS */}
        <SectionTitle icon="book" accent="indigo" title={t("teachers.byClass")} />
        {groups.length === 0 ? (
          <Notice icon="information-circle-outline" tone="warning" text={t("teachers.noSubjects")} />
        ) : (
          groups.map((g) => <ClassGroup key={g.key} group={g} />)
        )}
      </ScrollView>
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// STYLES
// ─────────────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container:   { flex: 1, backgroundColor: COLORS.page },
  centered:    { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: COLORS.page },
  loadingText: { marginTop: 12, fontSize: 14, color: COLORS.textSecondary, fontWeight: "500" },
  body:        { padding: 16, paddingBottom: 48, gap: 12 },

  editBtn: {
    width: 40, height: 40, borderRadius: 12,
    backgroundColor: ACCENT.violet.solid,
    alignItems: "center", justifyContent: "center",
  },

  heroCard:   { padding: 16, borderRadius: 16, borderWidth: 1 },
  heroTop:    { flexDirection: "row", alignItems: "center" },
  avatar: {
    width: 56, height: 56, borderRadius: 16,
    backgroundColor: ACCENT.violet.solid,
    alignItems: "center", justifyContent: "center", marginRight: 12,
  },
  avatarText: { fontSize: 22, fontWeight: "700", color: COLORS.onPrimary },
  heroText:   { flex: 1 },
  heroName:   { fontSize: 18, fontWeight: "700", color: COLORS.text },
  badgeRow:   { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  bio:        { marginTop: 12, fontSize: 14, color: COLORS.textSecondary, lineHeight: 20 },

  statRow: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 24, marginTop: 14, marginBottom: 6, paddingVertical: 10,
    borderTopWidth: 1, borderBottomWidth: 1, borderColor: COLORS.border,
  },
  stat:        { alignItems: "center" },
  statNum:     { fontSize: 20, fontWeight: "700" },
  statLabel:   { fontSize: 11, color: COLORS.textSecondary, fontWeight: "500", marginTop: 1 },
  statDivider: { width: 1, height: 28, backgroundColor: COLORS.border },

  infoRow:   { flexDirection: "row", alignItems: "flex-start", paddingVertical: 8 },
  infoIcon:  { marginTop: 2, marginRight: 10 },
  infoText:  { flex: 1 },
  infoLabel: { fontSize: 12, color: COLORS.textSecondary, fontWeight: "500" },
  infoValue: { fontSize: 14, color: COLORS.text, marginTop: 1 },
  muted:     { color: COLORS.textMuted, fontStyle: "italic" },
  link:      { color: ACCENT.violet.deep },

  sectionTitleRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 8 },
  sectionTitle:    { flex: 1, fontSize: 15, fontWeight: "700", color: COLORS.text },
  updated:         { fontSize: 11, color: COLORS.textSecondary },

  profileCard:      { padding: 14, borderRadius: 14, borderWidth: 1 },
  profileCardHead:  { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  profileCardTitle: { fontSize: 14, fontWeight: "700", color: COLORS.text },
  fieldRow:   { paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.border },
  fieldLabel: { fontSize: 12, color: COLORS.textSecondary, fontWeight: "500" },
  fieldValue: { fontSize: 14, color: COLORS.text, marginTop: 1 },

  notice: {
    flexDirection: "row", alignItems: "flex-start", gap: 8,
    padding: 12, borderRadius: 12,
  },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "500" },

  classCard:  { borderRadius: 14, borderWidth: 1, overflow: "hidden" },
  classHead: {
    flexDirection: "row", alignItems: "center", gap: 10,
    padding: 12, borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  className:  { flex: 1, fontSize: 14, fontWeight: "700", color: COLORS.text },
  subjectRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10 },
  dot:        { width: 8, height: 8, borderRadius: 4, backgroundColor: SEMANTIC.success.icon ?? COLORS.success },
  subjectName:{ flex: 1, fontSize: 14, fontWeight: "600", color: COLORS.text },
});
