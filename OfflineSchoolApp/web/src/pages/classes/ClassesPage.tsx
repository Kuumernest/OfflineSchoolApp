import { useState, useMemo, useRef }                     from "react";
import { useSearchParams }                               from "react-router-dom";
import { useQuery, useMutation, useQueryClient }         from "@tanstack/react-query";
import { School, Plus, Pencil, Trash2, BookOpen, Power, RotateCcw } from "lucide-react";
import { useForm, useWatch }                             from "react-hook-form";
import { zodResolver }                                   from "@hookform/resolvers/zod";
import { z }                                             from "zod";
import { useUser }                                       from "@/store/auth.store";
import {
  fetchClasses,
  createClass,
  updateClass,
  deleteClass,
  setClassActive,
  fetchSubjects,
  createSubject,
  updateSubjectDetailed,
  deleteSubject,
}                                                        from "@/services/class.service";
import { fetchTeachers }                                 from "@/services/teacher.service";
import { createIds }                                     from "@/lib/clientId";
import type {
  Class,
  Subject,
  TeacherRef,
  DeleteConfirmState,
  SelectOption,
  ClassPageTab,
}                                                        from "@/types/classes.types";
import { PageSpinner }                                   from "@/components/ui/Spinner";
import { Button }                                        from "@/components/ui/Button";
import { Badge }                                         from "@/components/ui/Badge";
import { PageIcon }                                      from "@/components/ui/PageHeader";
import { DASH_TINT, levelAccent, type DashAccent }       from "@/config/dashboardTint";
import { cn }                                            from "@/utils/cn";
import { Modal }                                         from "@/components/ui/Modal";
import { SearchInput }                                   from "@/components/ui/SearchInput";
import { FormField, Input, SelectField }                 from "@/components/ui/FormField";
import { useToast }                                    from "@/components/ui/Toast";
import { coefficientCascadeNotice }                    from "@/pages/subjects/coefficientCascade";
import { useTranslation } from "react-i18next";
import { getErrorMessage } from "@/lib/axios";

// ─────────────────────────────────────────────────────────
// SCHEMAS
// ─────────────────────────────────────────────────────────

/*
 * The schemas are built from `t`, not declared with English literals.
 *
 * They sat at module scope, where there is no translator, so every validation
 * message on this screen was English however the app was set — a French admin
 * got a French form that refused them in English. Taking the translator as an
 * argument is the smallest change that fixes it: the rules, their order and
 * their bounds are untouched, and the messages now come from the same catalogue
 * as the labels above them.
 */
type Translate = (key: string, opts?: Record<string, unknown>) => string;

const MAX_CLASS_NAME = 100;

// max(100) matches Class.js maxlength on the server, so the console refuses up
// front what the server would reject as a 500-shaped ValidationError.
const buildClassSchema = (t: Translate) => z.object({
  name: z.string()
    .min(1, t("classes.errNameRequired"))
    .max(MAX_CLASS_NAME, t("classes.errNameMax", { max: MAX_CLASS_NAME })),
  level:   z.string().optional(),
  section: z.string().optional(),
  // The form master. Optional: a class may genuinely not have one assigned
  // yet, and the report card prints an empty signature rule in that case
  // rather than refusing to print.
  classTeacherId: z.string().optional(),
});

const buildSubjectSchema = (t: Translate) => z.object({
  name:      z.string().min(1, t("subjectsEdit.errNameRequired")),
  code:      z.string().optional(),
  classId:   z.string().min(1, t("subjectsEdit.errClassRequired")),
  teacherId: z.string().optional(),
  // Same bounds as the subject pages and the server (parseCoefficient in
  // admin.routes.js). Blank is allowed: on create the server applies 1, on an
  // edit it leaves the stored value alone.
  coefficient: z.string().optional().refine((v) => {
    const raw = (v ?? "").trim();
    return raw === "" || Number.isFinite(Number(raw));
  }, t("subjectsEdit.errCoefficientNumber"))
    .refine((v) => (v ?? "").trim() === "" || Number(v) >= 0.1, t("subjectsEdit.errCoefficientMin"))
    .refine((v) => (v ?? "").trim() === "" || Number(v) <= 20,  t("subjectsEdit.errCoefficientMax")),
});

/** "" → leave to the server; anything else was validated as a number above. */
const coefficientValue = (raw?: string): number | undefined =>
  raw && raw.trim() !== "" ? Number(raw.trim()) : undefined;

/*
 * The form types come from the builders' return types, not from a placeholder
 * schema built with a stub translator. A placeholder would be a real value
 * nothing validates against — the kind of thing that survives a refactor and
 * then quietly becomes the resolver somebody reaches for.
 */
type ClassForm   = z.infer<ReturnType<typeof buildClassSchema>>;
type SubjectForm = z.infer<ReturnType<typeof buildSubjectSchema>>;

// ─────────────────────────────────────────────────────────
// TEACHER TYPE
// ─────────────────────────────────────────────────────────

interface Teacher extends TeacherRef {
  firstName?: string;
  lastName?:  string;
}

// ─────────────────────────────────────────────────────────
// QUERY KEY FACTORY
// ─────────────────────────────────────────────────────────

const QK = {
  classes:  (schoolId: string)                   => ["classes",  schoolId]            as const,
  subjects: (schoolId: string, classId?: string) => ["subjects", schoolId, classId ?? ""] as const,
  teachers: (schoolId: string)                   => ["teachers", schoolId]            as const,
};

// ─────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────

const resolveTeacherDisplayName = (t: Teacher): string => {
  if (t.name) return t.name;
  return `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || "—";
};

const resolveSubjectTeacherName = (
  sub:      Subject,
  teachers: Teacher[],
): string => {
  if (sub.teacher?.name) return sub.teacher.name;
  if (sub.teacherName)   return sub.teacherName;
  if (!sub.teacherId)    return "—";

  const t = teachers.find((x) => x._id === sub.teacherId);
  return t ? resolveTeacherDisplayName(t) : "—";
};

// ═════════════════════════════════════════════════════════════════════════════
// PAGE
// ═════════════════════════════════════════════════════════════════════════════

export default function ClassesPage() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const user     = useUser();
  const schoolId = user?.schoolId ?? "";
  const qc       = useQueryClient();

  // The id each new class or subject is created under: kept while the same
  // form is retried, renewed once it is created (lib/clientId.ts). It is what
  // lets the desktop create them with no connection.
  const classIds   = useRef(createIds());
  const subjectIds = useRef(createIds());

  // ── URL-driven tab ─────────────────────────────────────
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = (searchParams.get("tab") as ClassPageTab) ?? "classes";

  const setTab = (next: ClassPageTab) => {
    setSearch("");
    setSearchParams(next === "classes" ? {} : { tab: next }, { replace: true });
  };

  // ── UI state ───────────────────────────────────────────
  const [search,        setSearch]        = useState("");
  const [filterClassId, setFilterClassId] = useState("");

  // ── Modal state ────────────────────────────────────────
  const [classModal,   setClassModal]   = useState(false);
  const [editingClass, setEditingClass] = useState<Class | null>(null);

  const [subjectModal,   setSubjectModal]   = useState(false);
  const [editingSubject, setEditingSubject] = useState<Subject | null>(null);

  const [deleteConfirm, setDeleteConfirm] =
    useState<DeleteConfirmState | null>(null);

  // ─────────────────────────────────────────────────────
  // QUERIES
  // ─────────────────────────────────────────────────────

  // Inactive classes too, so one turned off (here or on a phone) can be
  // seen and turned back on. Its own key under QK.classes: other screens
  // cache the active-only list there, and invalidating QK.classes still
  // refreshes this one.
  const classesQuery = useQuery({
    queryKey:  [...QK.classes(schoolId), "withInactive"],
    queryFn:   () => fetchClasses(schoolId, true),
    enabled:   !!schoolId,
    staleTime: 30_000,
  });

  const subjectsQuery = useQuery({
    queryKey:  QK.subjects(schoolId, filterClassId),
    queryFn:   () => fetchSubjects(schoolId, filterClassId || undefined),
    enabled:   !!schoolId,
    staleTime: 30_000,
  });

  const teachersQuery = useQuery({
    queryKey:  QK.teachers(schoolId),
    queryFn:   () => fetchTeachers({ schoolId, limit: 100 }),
    enabled:   !!schoolId,
    staleTime: 60_000,
  });

  const classes:  Class[]   = classesQuery.data            ?? [];
  const subjects: Subject[] = subjectsQuery.data           ?? [];
  const teachers: Teacher[] = (teachersQuery.data?.teachers as Teacher[]) ?? [];

  // ── Filtered lists ─────────────────────────────────────

  const q = search.toLowerCase();

  // Active classes first; inactive ones after them, marked on the card.
  const filteredClasses = classes
    .filter((c) => c.name.toLowerCase().includes(q))
    .sort((a, b) => Number(b.isActive) - Number(a.isActive));

  const filteredSubjects = subjects.filter((s) =>
    s.name.toLowerCase().includes(q) ||
    (s.code ?? "").toLowerCase().includes(q)
  );

  // ─────────────────────────────────────────────────────
  // FORMS
  // ─────────────────────────────────────────────────────

  // Rebuilt on a language change so a message already on screen is replaced
  // rather than left in the previous language.
  const classRules   = useMemo(() => buildClassSchema(t),   [t]);
  const subjectRules = useMemo(() => buildSubjectSchema(t), [t]);

  // ── Class form ─────────────────────────────────────────
  const classForm = useForm<ClassForm>({
    resolver:      zodResolver(classRules),
    defaultValues: { name: "", level: "", section: "", classTeacherId: "" },
  });

  const openClassModal = (cls?: Class) => {
    setEditingClass(cls ?? null);
    classForm.reset(
      cls
        ? { name: cls.name, level: cls.level ?? "", section: cls.section ?? "",
            classTeacherId: cls.classTeacherId ?? "" }
        : { name: "",       level: "",              section: "",
            classTeacherId: "" }
    );
    setClassModal(true);
  };

  const closeClassModal = () => {
    setClassModal(false);
    classForm.reset();
  };

  const classMutation = useMutation({
    mutationFn: (values: ClassForm) =>
      editingClass
        ? updateClass(editingClass._id, { ...values, schoolId })
        : createClass({ ...values, schoolId, id: classIds.current.forAttempt({ ...values, schoolId }) }),
    onSuccess: () => {
      classIds.current.created();
      qc.invalidateQueries({ queryKey: QK.classes(schoolId) });
      closeClassModal();
    },
  });

  // ── Subject form ───────────────────────────────────────
  const subjectForm = useForm<SubjectForm>({
    resolver:      zodResolver(subjectRules),
    defaultValues: { name: "", code: "", classId: "", teacherId: "", coefficient: "" },
  });

  const openSubjectModal = (sub?: Subject) => {
      setEditingSubject(sub ?? null);
    subjectForm.reset(
      sub
        ? {
            name:      sub.name,
            code:      sub.code      ?? "",
            classId:   sub.classId   ?? "",
            teacherId: sub.teacherId ?? "",
            coefficient: String(sub.coefficient ?? 1),
          }
        : {
            name:      "",
            code:      "",
            classId:   filterClassId ?? "",
            teacherId: "",
            coefficient: "",
          }
    );
    setSubjectModal(true);
  };

  const closeSubjectModal = () => {
    setSubjectModal(false);
    subjectForm.reset();
  };

  const subjectMutation = useMutation({
    mutationFn: async ({ coefficient, ...values }: SubjectForm) => {
      const coeff = coefficientValue(coefficient);
      if (!editingSubject) {
        const attempt = { ...values, schoolId, coefficient: coeff };
        await createSubject({ ...attempt, id: subjectIds.current.forAttempt(attempt) });
        subjectIds.current.created();
        return null;
      }
      // Sent only when it changed: the field opens on the value the list
      // shows, which is 1 for a subject that never had one stored, and
      // resaving that should not write a coefficient nobody chose.
      const changed = coeff !== undefined && coeff !== editingSubject.coefficient;
      const { cascade } = await updateSubjectDetailed(editingSubject._id, {
        ...values, schoolId, ...(changed && { coefficient: coeff }),
      });
      return cascade;
    },
    onSuccess: (cascade) => {
      // The edit page says where a coefficient change went; this modal edits
      // the same field and owes the head the same account.
      const notice = coefficientCascadeNotice(t, cascade);
      if (notice) toast(notice);
      qc.invalidateQueries({ queryKey: ["subjects", schoolId] });
      closeSubjectModal();
    },
  });

  // ── Activate / deactivate ──────────────────────────────
  // The server refuses to enrol or move a pupil into an inactive class, so a
  // class turned off on a phone had no way back on this console.
  const activeMutation = useMutation({
    mutationFn: ({ cls, isActive }: { cls: Class; isActive: boolean }) =>
      setClassActive(cls._id, isActive),
    onSuccess: (_data, { cls, isActive }) => {
      qc.invalidateQueries({ queryKey: QK.classes(schoolId) });
      toast({
        title: t(isActive ? "classes.reactivated" : "classes.deactivated", { name: cls.name }),
        kind:  "success",
      });
    },
    onError: (err) =>
      toast({ title: t("classes.errToggle"), message: getErrorMessage(err), kind: "error" }),
  });

  // ── Delete ─────────────────────────────────────────────
  const deleteMutation = useMutation({
    // deleteClass resolves a DeleteClassResult while deleteSubject resolves
    // void, and the union of the two is not a valid MutationFunction<void>.
    // Neither result is read, so the mutation is typed as void.
    mutationFn: async ({ type, id }: Pick<DeleteConfirmState, "type" | "id">) => {
      if (type === "class") await deleteClass(id);
      else                  await deleteSubject(id);
    },
    onSuccess: (_data, vars) => {
      if (vars.type === "class") {
        qc.invalidateQueries({ queryKey: QK.classes(schoolId) });
        qc.invalidateQueries({ queryKey: ["subjects", schoolId] });
      } else {
        qc.invalidateQueries({ queryKey: ["subjects", schoolId] });
      }
      setDeleteConfirm(null);
    },
  });

  // ─────────────────────────────────────────────────────
  // DROPDOWN OPTIONS
  // ─────────────────────────────────────────────────────

  const classOptions: SelectOption[] = classes.map((c) => ({
    value: c._id,
    label: c.isActive ? c.name : `${c.name} (${t("classes.inactive")})`,
  }));

  // A new subject goes on an active class; a subject already on an inactive
  // one keeps its class on offer while it is edited.
  const subjectClassId = useWatch({ control: subjectForm.control, name: "classId" });
  const subjectClassOptions: SelectOption[] = classes
    .filter((c) => c.isActive || c._id === subjectClassId)
    .map((c) => ({ value: c._id, label: c.name }));

  const teacherOptions: SelectOption[] = [
    { value: "", label: t("subjects.noTeacher") },
    ...teachers.map((t) => ({
      value: t._id,
      label: resolveTeacherDisplayName(t),
    })),
  ];

  // A form master who has left keeps their name on the class — that is what
  // their pupils' report cards print — but their account is deactivated and
  // /admin/teachers does not list them. A <select> given a value no option
  // carries falls back to its first option, so the dialog would show them as
  // unassigned and Save would then clear the name those cards depend on. The
  // class being edited therefore always carries an option for whoever holds
  // it, listed or not.
  if (
    editingClass?.classTeacherId &&
    !teacherOptions.some((o) => o.value === editingClass.classTeacherId)
  ) {
    teacherOptions.splice(1, 0, {
      value: String(editingClass.classTeacherId),
      label: editingClass.classTeacherName
        ? t("classes.noLongerOnStaff", { name: editingClass.classTeacherName })
        : t("classes.currentFormMaster"),
    });
  }

  const filterClassOptions: SelectOption[] = [
    { value: "", label: t("students.allClasses") },
    ...classOptions,
  ];

  // ─────────────────────────────────────────────────────
  // DERIVED HELPERS
  // ─────────────────────────────────────────────────────

  const getClassName = (cid: string): string =>
    classes.find((c) => c._id === cid)?.name ?? "—";

  const getTeacherName = (sub: Subject): string =>
    resolveSubjectTeacherName(sub, teachers);

  // ─────────────────────────────────────────────────────
  // LOADING GATE
  // ─────────────────────────────────────────────────────

  if (classesQuery.isLoading) return <PageSpinner />;

  // ─────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────

  return (
    <div className="space-y-6">

      {/* Page Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-start gap-3">
          <PageIcon />
          <div>
            <h1 className="text-2xl font-bold text-ink">
              {t("classes.pageTitle")}
            </h1>
            <p className="text-sm text-ink-muted mt-1">
              {t("classes.pageBlurb")}
            </p>
          </div>
        </div>

        <Button
          onClick={() =>
            tab === "classes" ? openClassModal() : openSubjectModal()
          }
          className="flex items-center gap-2"
        >
          <Plus className="h-4 w-4" />
          {tab === "classes" ? t("classes.add") : t("subjects.add")}
        </Button>
      </div>

      {/* Tabs */}
      <div className="border-b border-line">
        <nav className="flex gap-6" aria-label={t("classes.pageTabs")}>
          {(["classes", "subjects"] as const).map((key) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              aria-selected={tab === key}
              role="tab"
              className={`pb-3 text-sm font-medium border-b-2 transition-colors ${
                tab === key
                  ? "border-primary-600 text-primary-600"
                  : "border-transparent text-ink-muted hover:text-ink"
              }`}
            >
              {key === "classes" ? t("classes.title") : t("subjects.title")}
              <Badge
                variant={tab === key ? "primary" : "secondary"}
                className="ml-2"
              >
                {key === "classes" ? classes.length : subjects.length}
              </Badge>
            </button>
          ))}
        </nav>
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-3 flex-wrap">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder={tab === "classes"
            ? t("classes.searchPh")
            : t("subjects.searchPh")}
          className="max-w-xs"
        />

        {tab === "subjects" && (
          <select
            value={filterClassId}
            onChange={(e) => setFilterClassId(e.target.value)}
            aria-label={t("classes.filterByClass")}
            className="
              rounded-md border border-gray-300
              bg-white
              text-sm text-gray-700
              px-3 py-2
              focus:outline-none focus:ring-2 focus:ring-primary-500
            "
          >
            {filterClassOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* CLASSES TAB */}
      {tab === "classes" && (
        filteredClasses.length === 0 ? (
          <EmptyState
            icon={<School className="h-6 w-6" />}
            accent="indigo"
            title={t("classes.none")}
            description={
              search
                ? t("common.tryDifferentSearch")
                : t("classes.firstOne")
            }
            action={
              <Button onClick={() => openClassModal()}>
                <Plus className="h-4 w-4 mr-1" /> {t("classes.add")}
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredClasses.map((cls) => {
              const subjectCount = subjects.filter(
                (s) => s.classId === cls._id
              ).length;

              return (
                <ClassCard
                  key={cls._id}
                  cls={cls}
                  subjectCount={subjectCount}
                  onEdit={openClassModal}
                  onDelete={(c) =>
                    setDeleteConfirm({ type: "class", id: c._id, name: c.name })
                  }
                  onToggleActive={(c) => activeMutation.mutate({ cls: c, isActive: !c.isActive })}
                  toggling={activeMutation.isPending && activeMutation.variables?.cls._id === cls._id}
                  onViewSubjects={(c) => {
                    setFilterClassId(c._id);
                    setTab("subjects");
                  }}
                />
              );
            })}
          </div>
        )
      )}

      {/* SUBJECTS TAB */}
      {tab === "subjects" && (
        subjectsQuery.isLoading ? (
          <PageSpinner />
        ) : filteredSubjects.length === 0 ? (
          <EmptyState
            icon={<BookOpen className="h-6 w-6" />}
            accent="slate"
            title={t("subjects.none")}
            description={
              search
                ? t("common.tryDifferentSearch")
                : t("subjects.firstOne")
            }
            action={
              <Button onClick={() => openSubjectModal()}>
                <Plus className="h-4 w-4 mr-1" /> {t("subjects.add")}
              </Button>
            }
          />
        ) : (
          <SubjectsTable
            subjects={filteredSubjects}
            getClassName={getClassName}
            getTeacherName={getTeacherName}
            onEdit={openSubjectModal}
            onDelete={(sub) =>
              setDeleteConfirm({ type: "subject", id: sub._id, name: sub.name })
            }
          />
        )
      )}

      {/* CLASS MODAL */}
      <Modal
        open={classModal}
        onClose={closeClassModal}
        title={editingClass ? t("classes.edit") : t("classes.add")}
      >
        <form
          onSubmit={classForm.handleSubmit((v) => classMutation.mutate(v))}
          className="space-y-4"
          noValidate
        >
          <FormField
            label={t("classes.nameLabel")}
            error={classForm.formState.errors.name?.message}
            required
          >
            <Input
              {...classForm.register("name")}
              placeholder={t("classes.namePh")}
              autoFocus
            />
          </FormField>

          <FormField
            label={t("common.level")}
            error={classForm.formState.errors.level?.message}
          >
            <Input
              {...classForm.register("level")}
              placeholder={t("classes.levelPh")}
            />
          </FormField>

          <FormField
            label={t("common.section")}
            error={classForm.formState.errors.section?.message}
          >
            <Input
              {...classForm.register("section")}
              placeholder={t("classes.sectionPh")}
            />
          </FormField>

          {/*
            The form master. This is the name printed over the signature rule
            at the foot of every report card the class issues — until now
            there was nowhere to set it, so that rule sat over a blank.
          */}
          <FormField
            label={t("classes.classTeacher")}
            error={classForm.formState.errors.classTeacherId?.message}
            hint={t("classes.classTeacherHint")}
          >
            <SelectField
              {...classForm.register("classTeacherId")}
              options={teacherOptions}
            />
          </FormField>

          {classMutation.isError && (
            <p className="text-sm text-red-600">
              {(classMutation.error as { response?: { data?: { message?: string } } })
                ?.response?.data?.message ??
                "Something went wrong. Please try again."}
            </p>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="ghost" onClick={closeClassModal}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" loading={classMutation.isPending}>
              {editingClass ? t("common.saveChanges") : t("classes.create")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* SUBJECT MODAL */}
      <Modal
        open={subjectModal}
        onClose={closeSubjectModal}
        title={editingSubject ? t("subjects.edit") : t("subjects.add")}
      >
        <form
          onSubmit={subjectForm.handleSubmit((v) => subjectMutation.mutate(v))}
          className="space-y-4"
          noValidate
        >
          <FormField
            label={t("subjects.nameLabel")}
            error={subjectForm.formState.errors.name?.message}
            required
          >
            <Input
              {...subjectForm.register("name")}
              placeholder={t("subjects.namePh")}
              autoFocus
            />
          </FormField>

          <FormField
            label={t("subjects.codeLabel")}
            error={subjectForm.formState.errors.code?.message}
          >
            <Input
              {...subjectForm.register("code")}
              placeholder={t("subjects.codePh")}
            />
          </FormField>

          <FormField
            label={t("subjects.coefficientLabel")}
            error={subjectForm.formState.errors.coefficient?.message}
            hint={t("subjects.coefficientHint")}
          >
            <Input
              {...subjectForm.register("coefficient")}
              type="number"
              inputMode="decimal"
              step="0.5"
              min={0.1}
              max={20}
              placeholder={t("subjects.coefficientPh")}
            />
          </FormField>

          <FormField
            label={t("academic.class")}
            error={subjectForm.formState.errors.classId?.message}
            required
          >
            <SelectField
              {...subjectForm.register("classId")}
              options={subjectClassOptions}
              placeholder={t("classes.selectClass")}
            />
          </FormField>

          <FormField
            label={t("classes.assignedTeacher")}
            error={subjectForm.formState.errors.teacherId?.message}
          >
            <SelectField
              {...subjectForm.register("teacherId")}
              options={teacherOptions}
            />
          </FormField>

          {subjectMutation.isError && (
            <p className="text-sm text-red-600">
              {(subjectMutation.error as { response?: { data?: { message?: string } } })
                ?.response?.data?.message ??
                "Something went wrong. Please try again."}
            </p>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="ghost" onClick={closeSubjectModal}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" loading={subjectMutation.isPending}>
              {editingSubject ? t("common.saveChanges") : t("subjects.create")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* DELETE CONFIRM MODAL */}
      <Modal
        open={!!deleteConfirm}
        onClose={() => setDeleteConfirm(null)}
        title={deleteConfirm?.type === "class"
            ? t("classes.deleteTitle")
            : t("subjects.deleteTitle")}
      >
        <div className="space-y-4">
          <p className="text-sm text-gray-600">
            {t("classes.deleteConfirmBody", { name: deleteConfirm?.name })}{" "}
            {deleteConfirm?.type === "class" &&
              t("classes.deleteWarning") + " "}
            {t("common.cannotUndo")}
          </p>

          {deleteMutation.isError && (
            <p className="text-sm text-red-600">
              {(deleteMutation.error as { response?: { data?: { message?: string } } })
                ?.response?.data?.message ??
                t("common.deleteFailed")}
            </p>
          )}

          <div className="flex justify-end gap-3">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setDeleteConfirm(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              loading={deleteMutation.isPending}
              onClick={() =>
                deleteConfirm &&
                deleteMutation.mutate({
                  type: deleteConfirm.type,
                  id:   deleteConfirm.id,
                })
              }
            >
              {t("common.delete")}
            </Button>
          </div>
        </div>
      </Modal>

    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// CLASS CARD
// ═════════════════════════════════════════════════════════════════════════════

interface ClassCardProps {
  cls:            Class;
  subjectCount:   number;
  onEdit:         (cls: Class) => void;
  onDelete:       (cls: Class) => void;
  onViewSubjects: (cls: Class) => void;
  onToggleActive: (cls: Class) => void;
  toggling:       boolean;
}

function ClassCard({
  cls,
  subjectCount,
  onEdit,
  onDelete,
  onViewSubjects,
  onToggleActive,
  toggling,
}: ClassCardProps) {
  const { t } = useTranslation();
  const accent = levelAccent(cls.level);
  const tint   = DASH_TINT[accent];
  return (
    <div
      className={cn(
        tint.card,
        "p-5 flex flex-col gap-3 hover:shadow-lift transition-shadow",
        !cls.isActive && "opacity-70",
      )}
    >
      <div className="flex items-start justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span
            className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-control", tint.box)}
            aria-hidden="true"
          >
            <School className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold text-ink text-lg truncate">
              {cls.name}
            </h3>
            <div className="flex gap-2 mt-1 flex-wrap">
              {!cls.isActive && (
                <Badge variant="danger">{t("classes.inactive")}</Badge>
              )}
              {cls.level && (
                <Badge accent={accent}>{t("common.level")} {cls.level}</Badge>
              )}
              {cls.section && (
                <Badge accent={accent}>{t("common.section")} {cls.section}</Badge>
              )}
            </div>
          </div>
        </div>

        <div className="flex gap-1 ml-2 flex-shrink-0">
          <button
            onClick={() => onToggleActive(cls)}
            disabled={toggling}
            className={cn(
              "p-1.5 rounded-lg text-ink-muted transition disabled:opacity-50",
              cls.isActive
                ? "hover:text-amber-600 hover:bg-amber-50"
                : "hover:text-green-600 hover:bg-green-50",
            )}
            title={t(cls.isActive ? "classes.deactivate" : "classes.reactivate")}
            aria-label={t(cls.isActive ? "classes.deactivateFor" : "classes.reactivateFor", { name: cls.name })}
          >
            {cls.isActive ? <Power className="h-4 w-4" /> : <RotateCcw className="h-4 w-4" />}
          </button>
          <button
            onClick={() => onEdit(cls)}
            className="
              p-1.5 rounded-lg text-ink-muted
              hover:text-primary-600 hover:bg-primary-50
 transition
            "
            title={t("classes.edit")}
            aria-label={`Edit ${cls.name}`}
          >
            <Pencil className="h-4 w-4" />
          </button>
          <button
            onClick={() => onDelete(cls)}
            className="
              p-1.5 rounded-lg text-ink-muted
              hover:text-red-600 hover:bg-red-50
 transition
            "
            title={t("classes.delete")}
            aria-label={`Delete ${cls.name}`}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      <button
        type="button"
        className="
          flex items-center gap-2 text-sm text-ink-muted
          hover:text-primary-600 transition-colors text-left
        "
        onClick={() => onViewSubjects(cls)}
        aria-label={t("classes.viewSubjectsFor", { name: cls.name })}
      >
        <BookOpen className={cn("h-4 w-4 flex-shrink-0", tint.glyph)} />
        <span>
          {t("academic.subjectCount", { count: subjectCount })}
        </span>
      </button>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// SUBJECTS TABLE
// ═════════════════════════════════════════════════════════════════════════════

interface SubjectsTableProps {
  subjects:       Subject[];
  getClassName:   (id: string) => string;
  getTeacherName: (sub: Subject) => string;
  onEdit:         (sub: Subject) => void;
  onDelete:       (sub: Subject) => void;
}

function SubjectsTable({
  subjects,
  getClassName,
  getTeacherName,
  onEdit,
  onDelete,
}: SubjectsTableProps) {
  const { t } = useTranslation();
  return (
    <div
      className="
        bg-surface rounded-xl
        border border-line
        overflow-hidden shadow-card
      "
    >
      <table className="w-full text-sm" role="grid">
        <thead>
          <tr className="border-b border-line bg-surface">
            {([
            t("academic.subject"),
            t("common.code"),
            t("subjects.coefficientLabel"),
            t("academic.class"),
            t("academic.teacher"),
            "",
          ]).map((h) => (
              <th
                key={h}
                className="text-left px-4 py-3 font-medium text-ink-muted"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>

        <tbody className="divide-y divide-line">
          {subjects.map((sub) => (
            <tr
              key={sub._id}
              className="hover:bg-accent-blue-soft/70 transition-colors"
            >
              <td className="px-4 py-3 font-medium text-ink">
                {sub.name}
              </td>

              <td className="px-4 py-3 text-ink-muted">
                {sub.code
                  ? <Badge accent="slate">{sub.code}</Badge>
                  : "—"}
              </td>

              <td className="px-4 py-3 text-ink-body tabular-nums">
                {sub.coefficient}
              </td>

              <td className="px-4 py-3 text-ink-body">
                {sub.class?.name ?? getClassName(sub.classId)}
              </td>

              <td className="px-4 py-3 text-ink-body">
                {getTeacherName(sub)}
              </td>

              <td className="px-4 py-3">
                <div className="flex justify-end gap-1">
                  <button
                    onClick={() => onEdit(sub)}
                    className="
                      p-1.5 rounded-lg text-gray-400
                      hover:text-primary-600 hover:bg-primary-50
 transition
                    "
                    title={t("subjects.edit")}
                    aria-label={`Edit ${sub.name}`}
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => onDelete(sub)}
                    className="
                      p-1.5 rounded-lg text-gray-400
                      hover:text-red-600 hover:bg-red-50
 transition
                    "
                    title={t("subjects.delete")}
                    aria-label={`Delete ${sub.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// EMPTY STATE
// ═════════════════════════════════════════════════════════════════════════════

interface EmptyStateProps {
  icon:        React.ReactNode;
  accent?:     DashAccent;
  title:       string;
  description: string;
  action?:     React.ReactNode;
}

function EmptyState({ icon, accent = "indigo", title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center gap-3">
      <div className={cn("flex h-12 w-12 items-center justify-center rounded-card", DASH_TINT[accent].box)} aria-hidden="true">
        {icon}
      </div>
      <h3 className="text-lg font-semibold text-ink">
        {title}
      </h3>
      <p className="text-sm text-ink-muted max-w-xs">
        {description}
      </p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}