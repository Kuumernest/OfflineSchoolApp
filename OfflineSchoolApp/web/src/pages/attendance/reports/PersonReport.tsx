// web/src/pages/attendance/reports/PersonReport.tsx
//
// Attendance over a range, one line per pupil or per teacher — the phone's
// two range reports (mobile/app/admin/attendance/report/students.js and
// teachers.js) on the console.
//
// Same endpoints, same presets, same figures (services/attendance.service.ts,
// RANGE REPORTS): present / absent / late / excused (pupils) or on leave
// (teachers) / total per person, the rate as the share marked present, a
// summary over the list as filtered, search, the phone's sorts, and a line
// opening onto that person's records for the range, newest first.

import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, RefreshCw, Users, School } from "lucide-react";

import { Card, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SearchInput } from "@/components/ui/SearchInput";
import { Spinner } from "@/components/ui/Spinner";
import { Table, THead, Th, TBody, Tr, Td, EmptyTable } from "@/components/ui/DataTable";
import { useFormat } from "@/i18n/format";
import { getErrorMessage } from "@/lib/axios";
import { cn } from "@/utils/cn";
import {
  RANGE_PRESETS,
  presetRange,
  fetchRangeReport,
  type RangePreset,
  type PersonAttendance,
} from "@/services/attendance.service";
import type { AttendanceSubject, AttendanceStatus } from "@/types/attendance.types";

type SortKey = "name" | "class" | "rate" | "absent";

/** The phone's rate colours: ≥ 80% green, ≥ 60% amber, else red (report/students.js:50-54). */
const rateVariant = (rate: number): "success" | "warning" | "danger" =>
  rate >= 80 ? "success" : rate >= 60 ? "warning" : "danger";

const STATUS_VARIANT: Record<AttendanceStatus, "success" | "danger" | "warning" | "info"> = {
  present: "success", absent: "danger", late: "warning", excused: "info", on_leave: "info",
};

export default function PersonReport({ subject, schoolId }: { subject: AttendanceSubject; schoolId: string }) {
  const { t } = useTranslation();
  const fmt   = useFormat();
  const pupils = subject === "students";

  // "This month" first, as on the phone (useState(1) in both screens).
  const [preset, setPreset]     = useState<RangePreset>("thisMonth");
  const [search, setSearch]     = useState("");
  const [sortBy, setSortBy]     = useState<SortKey>("name");
  const [expanded, setExpanded] = useState<string | null>(null);

  const range = useMemo(() => presetRange(preset), [preset]);

  const q = useQuery({
    queryKey: ["attendance-range", subject, schoolId, range.startDate, range.endDate],
    queryFn:  () => fetchRangeReport({ subject, schoolId, ...range }),
    enabled:  !!schoolId,
  });

  const unknown = pupils ? t("attReportW.unknownPupil") : t("attReportW.unknownTeacher");

  // Search and sort as the phone does (report/students.js:523-552).
  const rows = useMemo(() => {
    const needle = search.toLowerCase().trim();
    const list = (q.data ?? []).filter((p) =>
      !needle ||
      [p.name, p.email, p.className, p.admissionNo]
        .some((v) => (v ?? "").toLowerCase().includes(needle)),
    );
    const byName = (a: PersonAttendance, b: PersonAttendance) =>
      (a.name ?? "").localeCompare(b.name ?? "");
    if (sortBy === "rate")        list.sort((a, b) => b.rate - a.rate);
    else if (sortBy === "absent") list.sort((a, b) => b.counts.absent - a.counts.absent);
    else if (sortBy === "class")  list.sort((a, b) => (a.className ?? "").localeCompare(b.className ?? ""));
    else                          list.sort(byName);
    return list;
  }, [q.data, search, sortBy]);

  // Over the list as shown, as the phone's SummaryBar (report/students.js:347-360).
  const totals = useMemo(() => {
    const sum = { present: 0, absent: 0, late: 0, excused: 0, on_leave: 0, total: 0 };
    for (const r of rows) {
      sum.present  += r.counts.present;
      sum.absent   += r.counts.absent;
      sum.late     += r.counts.late;
      sum.excused  += r.counts.excused;
      sum.on_leave += r.counts.on_leave;
      sum.total    += r.counts.total;
    }
    return { ...sum, rate: sum.total > 0 ? Math.round((sum.present / sum.total) * 100) : 0 };
  }, [rows]);

  const ownKey   = pupils ? "excused" : "on_leave";
  const ownLabel = pupils ? t("attReportW.excused") : t("attReportW.onLeave");
  const sorts: SortKey[] = pupils ? ["name", "class", "rate", "absent"] : ["name", "rate", "absent"];
  const statusLabel = (s: AttendanceStatus) => t(`attReportW.status.${s}`);

  const pill = (active: boolean) => cn(
    "rounded-full border px-3 py-1 text-xs font-medium transition",
    active
      ? "border-primary-300 bg-primary-50 text-primary-800"
      : "border-line bg-surface text-ink-muted hover:text-ink",
  );

  return (
    <Card padding={false}>
      <div className="space-y-3 p-5">
        <CardHeader
          className="mb-0"
          icon={pupils ? Users : School}
          accent="green"
          title={pupils ? t("attReportW.pupilsTitle") : t("attReportW.teachersTitle")}
          subtitle={t("attReportW.rangeLine", {
            from:  fmt.date(range.startDate),
            to:    fmt.date(range.endDate),
            count: rows.length,
          })}
          action={
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw className="h-4 w-4" />}
              onClick={() => void q.refetch()}
              loading={q.isFetching && !q.isLoading}
            >
              {t("attReportW.refresh")}
            </Button>
          }
        />

        <fieldset className="flex flex-wrap items-center gap-2">
          <legend className="sr-only">{t("attReportW.period")}</legend>
          {RANGE_PRESETS.map((p) => (
            <button key={p} type="button" aria-pressed={preset === p} onClick={() => setPreset(p)} className={pill(preset === p)}>
              {t(`attReportW.preset.${p}`)}
            </button>
          ))}
        </fieldset>

        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder={pupils ? t("attReportW.searchPupils") : t("attReportW.searchTeachers")}
            className="w-full sm:w-72"
          />
          <fieldset className="flex flex-wrap items-center gap-2">
            <legend className="sr-only">{t("attReportW.sortBy")}</legend>
            <span className="text-xs text-ink-muted" aria-hidden="true">{t("attReportW.sortBy")}</span>
            {sorts.map((s) => (
              <button key={s} type="button" aria-pressed={sortBy === s} onClick={() => setSortBy(s)} className={pill(sortBy === s)}>
                {t(`attReportW.sort.${s}`)}
              </button>
            ))}
          </fieldset>
        </div>

        {rows.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-control border border-line bg-canvas px-3 py-2 text-xs">
            <Badge variant={rateVariant(totals.rate)}>
              {t("attReportW.overall", { rate: totals.rate })}
            </Badge>
            <span className="text-ink-muted">{t("attReportW.status.present")} <b className="tabular-nums text-ink">{totals.present}</b></span>
            <span className="text-ink-muted">{t("attReportW.status.absent")} <b className="tabular-nums text-ink">{totals.absent}</b></span>
            <span className="text-ink-muted">{t("attReportW.status.late")} <b className="tabular-nums text-ink">{totals.late}</b></span>
            <span className="text-ink-muted">{ownLabel} <b className="tabular-nums text-ink">{totals[ownKey]}</b></span>
            <span className="text-ink-muted">{t("attReportW.total")} <b className="tabular-nums text-ink">{totals.total}</b></span>
          </div>
        )}
      </div>

      {q.isLoading ? (
        <div className="flex h-40 items-center justify-center"><Spinner /></div>
      ) : q.isError ? (
        <div className="space-y-2 px-5 pb-5">
          <p role="alert" className="rounded-control bg-danger-soft px-3 py-2 text-sm text-danger-text">
            {t("attReportW.loadFailed")} {getErrorMessage(q.error)}
          </p>
          <Button variant="secondary" size="sm" onClick={() => void q.refetch()}>
            {t("attReportW.tryAgain")}
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <EmptyTable
          title={search ? t("attReportW.noMatch") : t("attReportW.noRecords")}
          subtitle={search ? undefined : pupils ? t("attReportW.markPupilsFirst") : t("attReportW.markTeachersFirst")}
        />
      ) : (
        <Table>
          <THead>
            <Tr>
              <Th>{pupils ? t("attReportW.pupil") : t("attReportW.teacher")}</Th>
              <Th numeric>{t("attReportW.status.present")}</Th>
              <Th numeric>{t("attReportW.status.absent")}</Th>
              <Th numeric>{t("attReportW.status.late")}</Th>
              <Th numeric>{ownLabel}</Th>
              <Th numeric>{t("attReportW.total")}</Th>
              <Th numeric>{t("attReportW.rate")}</Th>
              <Th />
            </Tr>
          </THead>
          <TBody>
            {rows.map((p) => {
              const open = expanded === p.id;
              const sub = pupils
                ? [p.className, p.admissionNo].filter(Boolean).join(" · ") || p.email || ""
                : p.email || t("attReportW.noEmail");
              return (
                <Fragment key={p.id}>
                  <Tr onClick={() => setExpanded(open ? null : p.id)}>
                    <Td>
                      <p className="font-medium text-ink">{p.name || unknown}</p>
                      {sub && <p className="text-xs text-ink-muted">{sub}</p>}
                    </Td>
                    <Td numeric>{p.counts.present}</Td>
                    <Td numeric>{p.counts.absent}</Td>
                    <Td numeric>{p.counts.late}</Td>
                    <Td numeric>{p.counts[ownKey]}</Td>
                    <Td numeric>{p.counts.total}</Td>
                    <Td numeric><Badge variant={rateVariant(p.rate)}>{`${p.rate}%`}</Badge></Td>
                    <Td numeric>
                      <span className="sr-only">{open ? t("attReportW.hideRecords") : t("attReportW.showRecords")}</span>
                      {open
                        ? <ChevronUp className="ml-auto h-4 w-4 text-ink-muted" aria-hidden="true" />
                        : <ChevronDown className="ml-auto h-4 w-4 text-ink-muted" aria-hidden="true" />}
                    </Td>
                  </Tr>
                  {open && (
                    <tr>
                      <td colSpan={8} className="bg-canvas px-5 py-3">
                        <p className="mb-2 text-xs font-semibold text-ink">
                          {t("attReportW.records", { count: p.records.length })}
                        </p>
                        <ul className="divide-y divide-line">
                          {p.records.map((r, i) => (
                            <li key={`${r.date}-${i}`} className="flex flex-wrap items-center gap-3 py-1.5 text-sm">
                              <span className="w-28 tabular-nums text-ink">{fmt.date(r.date)}</span>
                              <Badge variant={STATUS_VARIANT[r.status] ?? "info"}>{statusLabel(r.status)}</Badge>
                              {r.note && <span className="truncate text-xs text-ink-muted">{r.note}</span>}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </TBody>
        </Table>
      )}
    </Card>
  );
}
