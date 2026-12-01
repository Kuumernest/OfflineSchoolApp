// web/src/pages/teachers/TeacherDetailPage.tsx
//
// One teacher: their account details and the subjects they take, class by
// class. Global search has always linked here (/teachers/:id), but the route
// and the page did not exist, so picking a teacher from search led to Not Found.
// Editing stays on /teachers/:id/edit and assignment changes on
// /teachers/assignments/:id; this screen reads and points to both.

import { useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronLeft,
  Pencil,
  Mail,
  Phone,
  Hash,
  CalendarDays,
  School,
  BookOpen,
  AlertCircle,
  AlertTriangle,
  ClipboardList,
  UserRound,
  GraduationCap,
  MapPin,
  HeartPulse,
} from "lucide-react";

import { fetchTeacherById } from "@/services/teacher.service";
import { fetchAssignmentsByTeacher, type Assignment } from "@/services/assignment.service";
import { useUser } from "@/store/auth.store";
import { getErrorMessage } from "@/lib/axios";
import { formatDate } from "@/i18n/format";
import { Badge } from "@/components/ui/Badge";
import { PageIcon } from "@/components/ui/PageHeader";
import { PageSpinner } from "@/components/ui/Spinner";
import { cn } from "@/utils/cn";
import { ACCENT_BADGE, DASH_TINT, type DashAccent } from "@/config/dashboardTint";
import type { TeacherProfile } from "@/types";
import { useTranslation } from "react-i18next";

// The codes the phone's profile screen stores (mobile/app/teacher/profile/setup.js)
// and the words for them. A value not in the list — typed on an older build —
// is shown as it was saved.
const GENDER_KEYS: Record<string, string> = {
  male:   "teachers.profile.genderMale",
  female: "teachers.profile.genderFemale",
  other:  "teachers.profile.genderOther",
};
const EMPLOYMENT_KEYS: Record<string, string> = {
  full_time:  "teachers.profile.empFullTime",
  part_time:  "teachers.profile.empPartTime",
  contract:   "teachers.profile.empContract",
  substitute: "teachers.profile.empSubstitute",
  volunteer:  "teachers.profile.empVolunteer",
};
const QUALIFICATION_KEYS: Record<string, string> = {
  diploma:   "teachers.profile.qualDiploma",
  bachelors: "teachers.profile.qualBachelors",
  pgde:      "teachers.profile.qualPgde",
  masters:   "teachers.profile.qualMasters",
  phd:       "teachers.profile.qualPhd",
  other:     "teachers.profile.qualOther",
};

interface ProfileRow {
  labelKey: string;
  value:    React.ReactNode;
  wide?:    boolean;
}

interface ProfileSection {
  key:      string;
  titleKey: string;
  icon:     React.ReactNode;
  accent:   DashAccent;
  rows:     ProfileRow[];
}

interface ClassGroup {
  classId:   string;
  className: string;
  items:     Assignment[];
}

export default function TeacherDetailPage() {
  const { t }    = useTranslation();
  const navigate = useNavigate();
  const { id }   = useParams<{ id: string }>();
  const user     = useUser();
  const schoolId = user?.schoolId ?? "";

  // Same keys as the assignment screen, so the two share one cache entry.
  const teacherQuery = useQuery({
    queryKey:  ["teacher", id ?? ""],
    queryFn:   () => fetchTeacherById(id!),
    enabled:   !!id,
    staleTime: 60_000,
  });

  const assignmentsQuery = useQuery<Assignment[], Error>({
    queryKey:  ["teacher-assignments", id ?? ""],
    queryFn:   () => fetchAssignmentsByTeacher(id!, schoolId || undefined),
    enabled:   !!id,
    staleTime: 30_000,
  });

  const teacher     = teacherQuery.data;
  const assignments = useMemo(() => assignmentsQuery.data ?? [], [assignmentsQuery.data]);

  const groups = useMemo((): ClassGroup[] => {
    const map: Record<string, ClassGroup> = {};
    for (const a of assignments) {
      const cid = a.classId ?? `unknown-${a._id}`;
      if (!map[cid]) {
        map[cid] = { classId: cid, className: a.class?.name ?? t("common.unknown"), items: [] };
      }
      map[cid].items.push(a);
    }
    return Object.values(map).sort((a, b) => a.className.localeCompare(b.className));
  }, [assignments, t]);

  const classCount = groups.filter((g) => !g.classId.startsWith("unknown-")).length;

  if (!id) {
    return <ErrorBox message={t("teachers.noId")} onBack={() => navigate("/teachers")} />;
  }

  if (teacherQuery.isLoading) return <PageSpinner />;

  if (teacherQuery.isError || !teacher?._id) {
    return (
      <ErrorBox
        message={teacherQuery.isError ? getErrorMessage(teacherQuery.error) : t("teachers.notFound")}
        onBack={() => navigate("/teachers")}
      />
    );
  }

  const manageAssignments = () => navigate(`/teachers/assignments/${teacher._id}`);
  const profile  = teacher.profile ?? null;
  const phone    = profile?.phone || teacher.phone || "";
  const sections = profileSections(profile, t);
  const hasProfile = sections.some((sec) => sec.rows.some((r) => r.value !== null));

  return (
    <div className="flex flex-col gap-6">
      {/* HEADER */}
      <div className="flex flex-wrap items-center gap-4">
        <button
          onClick={() => navigate("/teachers")}
          title={t("common.back")}
          aria-label={t("common.back")}
          className="flex h-10 w-10 items-center justify-center rounded-xl bg-gray-100 text-gray-700 hover:bg-gray-200 transition-colors"
        >
          <ChevronLeft size={20} />
        </button>
        <PageIcon />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold text-ink">{teacher.name}</h1>
          <p className="text-sm text-ink-muted">{t("teachers.details")}</p>
        </div>
        {teacher.isActive && (
          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={manageAssignments}
              className="flex items-center gap-2 rounded-xl bg-gray-100 px-4 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-200 transition-colors"
            >
              <ClipboardList size={16} />
              {t("teachers.manageSubjects")}
            </button>
            <button
              onClick={() => navigate(`/teachers/${teacher._id}/edit`)}
              className="flex items-center gap-2 rounded-xl bg-primary-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-primary-700 transition-colors"
            >
              <Pencil size={16} />
              {t("common.edit")}
            </button>
          </div>
        )}
      </div>

      {!teacher.isActive && (
        <div className="flex items-center gap-2 rounded-xl bg-amber-50 px-4 py-3">
          <AlertTriangle size={16} className="shrink-0 text-amber-600" />
          <p className="text-sm font-medium text-amber-800">{t("teachers.removedNotice")}</p>
        </div>
      )}

      {/* PROFILE */}
      <div className={cn(DASH_TINT.violet.card, "rounded-2xl p-5")}>
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-accent-violet-solid text-xl font-bold text-white">
            {teacher.name.charAt(0).toUpperCase() || "?"}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-bold text-ink">{teacher.name}</p>
            {profile?.bio && (
              <p className="mt-0.5 whitespace-pre-line text-sm text-ink-muted">{profile.bio}</p>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <Badge
                label={teacher.isActive ? t("common.active") : t("common.inactive")}
                variant={teacher.isActive ? "success" : "danger"}
              />
              {hasProfile && !profile?.completed && (
                <Badge label={t("teachers.profile.incomplete")} variant="warning" />
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-6">
            <Stat value={assignments.length} label={t("academic.subject_other")} tone="text-accent-slate-deep" />
            <div className="h-8 w-px bg-line" />
            <Stat value={classCount} label={t("academic.class_other")} tone="text-accent-indigo-deep" />
          </div>
        </div>

        <dl className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field icon={<Hash size={14} />} label={t("teachers.staffNo")}>
            {teacher.staffNo
              ? <span className="font-mono">{teacher.staffNo}</span>
              : <span className="italic text-ink-muted">{t("teachers.staffNoNone")}</span>}
          </Field>
          <Field icon={<Mail size={14} />} label={t("common.email")}>
            {teacher.email
              ? <a href={`mailto:${teacher.email}`} className="hover:text-primary-600 break-all">{teacher.email}</a>
              : "—"}
          </Field>
          <Field icon={<Phone size={14} />} label={t("common.phone")}>
            {phone
              ? <a href={`tel:${phone}`} className="hover:text-primary-600">{phone}</a>
              : <span className="italic text-ink-muted">{t("teachers.noPhone")}</span>}
          </Field>
          <Field icon={<CalendarDays size={14} />} label={t("teachers.joined")}>
            {teacher.createdAt ? formatDate(teacher.createdAt) : "—"}
          </Field>
        </dl>
      </div>

      {/* THE TEACHER'S OWN PROFILE */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
            <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-control", DASH_TINT.violet.box)} aria-hidden="true">
              <UserRound className="h-4 w-4" />
            </span>
            {t("teachers.profile.title")}
          </h2>
          {profile?.updatedAt && (
            <p className="text-xs text-ink-muted">
              {t("teachers.profile.updated", { date: formatDate(profile.updatedAt) })}
            </p>
          )}
        </div>

        {!hasProfile ? (
          <div className="rounded-2xl border border-dashed border-line bg-surface px-4 py-6 text-center text-sm text-ink-muted">
            {t("teachers.profile.noneYet")}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {sections.map((sec) => (
              <div
                key={sec.key}
                className={cn("overflow-hidden rounded-2xl border border-line bg-surface shadow-sm", DASH_TINT[sec.accent].edge)}
              >
                <div className="flex items-center gap-2 border-b border-line px-4 py-3">
                  <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-control", DASH_TINT[sec.accent].box)} aria-hidden="true">
                    {sec.icon}
                  </span>
                  <span className="text-sm font-bold text-ink">{t(sec.titleKey)}</span>
                </div>
                <dl className="grid grid-cols-1 gap-x-4 gap-y-3 p-4 sm:grid-cols-2">
                  {sec.rows.map((r) => (
                    <div key={r.labelKey} className={cn("min-w-0", r.wide && "sm:col-span-2")}>
                      <dt className="text-xs font-medium text-ink-muted">{t(r.labelKey)}</dt>
                      <dd className="mt-0.5 break-words text-sm text-ink">
                        {r.value ?? <span className="italic text-ink-muted">{t("teachers.profile.notFilled")}</span>}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* SUBJECTS BY CLASS */}
      <div className="flex flex-col gap-4">
        <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
          <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-control", DASH_TINT.indigo.box)} aria-hidden="true">
            <School className="h-4 w-4" />
          </span>
          {t("assignments.byClass")}
        </h2>

        {assignmentsQuery.isError && (
          <div className="flex items-center gap-2 rounded-xl bg-red-50 px-4 py-3">
            <AlertCircle size={16} className="shrink-0 text-red-500" />
            <p className="text-sm font-medium text-red-700">{getErrorMessage(assignmentsQuery.error)}</p>
          </div>
        )}

        {assignmentsQuery.isLoading ? (
          <PageSpinner />
        ) : !assignmentsQuery.isError && groups.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-line bg-surface py-12 text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-violet-solid text-white">
              <BookOpen size={24} />
            </div>
            <p className="text-base font-bold text-ink">{t("assignments.none")}</p>
            <p className="mt-1 text-sm text-ink-muted">{t("assignments.noneForTeacher")}</p>
            {teacher.isActive && (
              <button
                onClick={manageAssignments}
                className="mt-4 rounded-xl bg-primary-50 px-5 py-2.5 text-sm font-semibold text-primary-700 hover:bg-primary-100 transition-colors"
              >
                {t("assignments.assignSubjects")}
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {groups.map((g) => (
              <div
                key={g.classId}
                className={cn("overflow-hidden rounded-2xl border border-line bg-surface shadow-sm", DASH_TINT.indigo.edge)}
              >
                <div className="flex items-center gap-3 border-b border-line bg-accent-indigo-soft px-4 py-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent-indigo-solid text-white">
                    <School size={16} />
                  </div>
                  <span className="flex-1 truncate text-sm font-bold text-ink">{g.className}</span>
                  <span className={cn("rounded-lg px-2 py-0.5 text-xs font-bold ring-1 ring-inset", ACCENT_BADGE.indigo)}>
                    {g.items.length}
                  </span>
                </div>
                <ul className="divide-y divide-gray-50">
                  {g.items.map((a) => (
                    <li key={a._id} className="flex items-center gap-3 px-4 py-3">
                      <div className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                      <p className="min-w-0 flex-1 truncate text-sm font-semibold text-gray-900">
                        {a.subject?.name ?? "—"}
                      </p>
                      {a.subject?.code && <span className="text-xs text-gray-400">{a.subject.code}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Every field the teacher can fill in, in the four steps of the phone's form.
 * A blank field stays on the list as "Not filled in", so the office can see
 * what is missing rather than wonder whether the screen forgot it.
 */
function profileSections(
  p: TeacherProfile | null,
  t: (key: string) => string,
): ProfileSection[] {
  const text = (v?: string | null): React.ReactNode =>
    v && v.trim() ? v.trim() : null;
  const coded = (v: string | undefined, keys: Record<string, string>): React.ReactNode =>
    v && v.trim() ? (keys[v.trim()] ? t(keys[v.trim()]) : v.trim()) : null;
  const day = (v?: string): React.ReactNode =>
    v && v.trim() ? formatDate(v.trim()) || v.trim() : null;
  const tel = (v?: string): React.ReactNode =>
    v && v.trim() ? <a href={`tel:${v.trim()}`} className="hover:text-primary-600">{v.trim()}</a> : null;
  const multiline = (v?: string): React.ReactNode =>
    v && v.trim() ? <span className="whitespace-pre-line">{v.trim()}</span> : null;

  return [
    {
      key: "personal", titleKey: "teachers.profile.stepPersonal",
      icon: <UserRound className="h-4 w-4" />, accent: "violet",
      rows: [
        { labelKey: "teachers.profile.labelFirstName",  value: text(p?.firstName) },
        { labelKey: "teachers.profile.labelLastName",   value: text(p?.lastName) },
        { labelKey: "teachers.profile.labelGender",     value: coded(p?.gender, GENDER_KEYS) },
        { labelKey: "teachers.profile.labelDob",        value: day(p?.dateOfBirth) },
        { labelKey: "teachers.profile.labelNationalId", value: text(p?.nationalId) },
        { labelKey: "teachers.profile.labelBloodGroup", value: text(p?.bloodGroup) },
        { labelKey: "teachers.profile.labelBio",        value: multiline(p?.bio), wide: true },
      ],
    },
    {
      key: "professional", titleKey: "teachers.profile.stepProfessional",
      icon: <GraduationCap className="h-4 w-4" />, accent: "indigo",
      rows: [
        { labelKey: "teachers.profile.labelQualification",   value: coded(p?.qualification, QUALIFICATION_KEYS) },
        { labelKey: "teachers.profile.labelEmploymentType",  value: coded(p?.employmentType, EMPLOYMENT_KEYS) },
        { labelKey: "teachers.profile.labelJoinDate",        value: day(p?.joinDate) },
        { labelKey: "teachers.profile.labelYearsExperience", value: text(p?.yearsOfExperience) },
        { labelKey: "teachers.profile.labelPreviousSchool",  value: text(p?.previousSchool), wide: true },
      ],
    },
    {
      key: "contact", titleKey: "teachers.profile.stepContact",
      icon: <MapPin className="h-4 w-4" />, accent: "sky",
      rows: [
        { labelKey: "teachers.profile.labelPhone",    value: tel(p?.phone) },
        { labelKey: "teachers.profile.labelAltPhone", value: tel(p?.alternatePhone) },
        { labelKey: "teachers.profile.labelAddress",  value: text(p?.address), wide: true },
        { labelKey: "teachers.profile.labelCity",     value: text(p?.city) },
        { labelKey: "teachers.profile.labelState",    value: text(p?.state) },
      ],
    },
    {
      key: "emergency", titleKey: "teachers.profile.stepEmergency",
      icon: <HeartPulse className="h-4 w-4" />, accent: "red",
      rows: [
        { labelKey: "teachers.profile.labelEmergencyName",  value: text(p?.emergencyName) },
        { labelKey: "teachers.profile.labelRelation",       value: text(p?.emergencyRelation) },
        { labelKey: "teachers.profile.labelEmergencyPhone", value: tel(p?.emergencyPhone) },
        { labelKey: "teachers.profile.labelMedical",        value: multiline(p?.medicalConditions), wide: true },
      ],
    },
  ];
}

function Stat({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className="text-center">
      <p className={cn("text-xl font-bold", tone)}>{value}</p>
      <p className="text-xs text-ink-muted">{label}</p>
    </div>
  );
}

function Field({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
        {icon}
        {label}
      </dt>
      <dd className="mt-0.5 text-sm text-ink">{children}</dd>
    </div>
  );
}

function ErrorBox({ message, onBack }: { message: string; onBack: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
      <AlertCircle size={32} className="text-red-500" />
      <p className="text-sm font-medium text-red-700">{message}</p>
      <button
        onClick={onBack}
        className="rounded-xl bg-gray-100 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-200"
      >
        {t("common.back")}
      </button>
    </div>
  );
}
