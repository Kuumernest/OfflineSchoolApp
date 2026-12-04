// web/src/pages/attendance/reports/index.tsx
//
// Attendance at a glance: today's split for students and staff, and the
// seven-day present-rate trend.
//
// The chart is hand-drawn SVG rather than a charting library. It is a single
// seven-point line — pulling in a chart runtime for that costs more than it
// returns, and inline SVG scales and themes without extra work.

import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  Users,
  School,
  ClipboardCheck,
  AlertCircle,
  TrendingUp,
  TrendingDown,
  Minus,
} from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { PageSpinner } from "@/components/ui/Spinner";
import {
  fetchOverview,
  fetchWeeklyTrend,
  todayKey,
} from "@/services/attendance.service";
import type { AttendanceSummary } from "@/types/attendance.types";
import { useUser } from "@/store/auth.store";
import { getErrorMessage } from "@/lib/axios";
import { cn } from "@/utils/cn";
import { DASH_TINT } from "@/config/dashboardTint";
import { PageIcon } from "@/components/ui/PageHeader";
import { useTranslation } from "react-i18next";
import { usePermission } from "@/lib/permissions";
import PersonReport from "@/pages/attendance/reports/PersonReport";

const QK = {
  overview: (schoolId: string, date: string) => ["attendance-overview", schoolId, date] as const,
  weekly:   (schoolId: string) => ["attendance-weekly", schoolId] as const,
};

export default function AttendanceReportsPage() {
  const { t } = useTranslation();
  const user     = useUser();
  const schoolId = user?.schoolId ?? "";

  const [date, setDate] = useState(todayKey());

  // The range reports by pupil and by teacher. The phone shows them from its
  // attendance hub, which an administrator reaches holding attendance.mark
  // (mobile/app/admin/dashboard/index.js:308-317, "attendance.mark rather
  // than attendance.view"); this route is office-only already (App.tsx). The
  // teacher report also needs the server's gate on GET /attendance/teachers
  // and its roster, attendance.view (attendance.routes.js:216, :942, :1040).
  const canMark   = usePermission("attendance.mark");
  const canView   = usePermission("attendance.view");
  const byPupil   = canMark;
  const byTeacher = canMark && canView;
  const [rangeOf, setRangeOf] = useState<"students" | "teachers">("students");
  const shownRange = rangeOf === "teachers" && byTeacher ? "teachers" : byPupil ? "students" : null;

  const overviewQ = useQuery({
    queryKey: QK.overview(schoolId, date),
    queryFn:  () => fetchOverview(schoolId, date),
    enabled:  !!schoolId,
  });

  const weeklyQ = useQuery({
    queryKey: QK.weekly(schoolId),
    queryFn:  () => fetchWeeklyTrend(schoolId),
    enabled:  !!schoolId,
  });

  const trend = useMemo(() => weeklyQ.data ?? [], [weeklyQ.data]);

  // Direction of travel: today's rate against the mean of the days before it.
  // A single day-on-day comparison swings wildly (a Monday against a Friday),
  // so the baseline is the rest of the week.
  const movement = useMemo(() => {
    const rates = trend
      .map((t) => t.students?.rate)
      .filter((r): r is number => typeof r === "number");
    if (rates.length < 2) return null;

    const latest   = rates[rates.length - 1];
    const previous = rates.slice(0, -1);
    const baseline = previous.reduce((a, b) => a + b, 0) / previous.length;
    return { latest, delta: Math.round(latest - baseline) };
  }, [trend]);

  if (overviewQ.isLoading) return <PageSpinner />;

  if (overviewQ.error) {
    return (
      <Card>
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-ink">
              {t("attendance.figuresFailed")}
            </h3>
            <p className="text-sm text-ink-muted mt-0.5">
              {getErrorMessage(overviewQ.error)}
            </p>
          </div>
        </div>
      </Card>
    );
  }

  const students = overviewQ.data?.students;
  const teachers = overviewQ.data?.teachers;

  return (
    <div className="space-y-5">

      {/* ── Header ──────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-center gap-3">
          <PageIcon />
          <div>
            <h1 className="text-lg font-semibold text-ink">{t("attendance.reportsTitle")}</h1>
            <p className="text-sm text-ink-muted mt-0.5">
              {t("attendance.reportBlurb")}
            </p>
          </div>
        </div>

        <div className="flex items-end gap-2">
          <label className="block">
            <span className="block text-xs font-medium text-ink-muted mb-1.5">{t("common.date")}</span>
            <input
              type="date"
              value={date}
              max={todayKey()}
              onChange={(e) => setDate(e.target.value)}
              className="px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
          </label>
          <Link to="/attendance">
            <Button variant="secondary" size="sm" icon={<ClipboardCheck className="w-4 h-4" />}>
              {t("attendance.markRegister")}
            </Button>
          </Link>
        </div>
      </div>

      {/* ── Headline ────────────────────────────────────────────────────── */}
      <div className="grid md:grid-cols-2 gap-4">
        <SummaryPanel
          title={t("academic.student_other")}
          icon={Users}
          summary={students}
          statuses={[
            { key: "present", label: t("academic.present"), tone: "bg-emerald-500" },
            { key: "absent",  label: t("academic.absent"),  tone: "bg-red-500" },
            { key: "late",    label: t("academic.late"),    tone: "bg-amber-500" },
            { key: "excused", label: t("academic.excused"), tone: "bg-blue-500" },
          ]}
        />
        <SummaryPanel
          title={t("academic.teacher_other")}
          icon={School}
          summary={teachers}
          statuses={[
            { key: "present",  label: t("academic.present"), tone: "bg-emerald-500" },
            { key: "absent",   label: t("academic.absent"),  tone: "bg-red-500" },
            { key: "late",     label: t("academic.late"),    tone: "bg-amber-500" },
            { key: "on_leave", label: t("attendance.onLeave"), tone: "bg-blue-500" },
          ]}
        />
      </div>

      {/* ── Trend ───────────────────────────────────────────────────────── */}
      <Card>
        <CardHeader
          icon={TrendingUp}
          accent="green"
          title={t("attendance.last7d")}
          subtitle={t("attendance.shareMarked")}
          action={
            movement && (
              <div className="flex items-center gap-1.5">
                {movement.delta > 1 ? (
                  <TrendingUp className="w-4 h-4 text-success-text" />
                ) : movement.delta < -1 ? (
                  <TrendingDown className="w-4 h-4 text-danger-text" />
                ) : (
                  <Minus className="w-4 h-4 text-ink-muted" />
                )}
                <span
                  className={cn(
                    "text-sm font-medium",
                    movement.delta > 1
                      ? "text-success-text"
                      : movement.delta < -1
                        ? "text-danger-text"
                        : "text-ink-muted",
                  )}
                >
                  {t("attendance.ptsVsWeek", { delta: `${movement.delta > 0 ? "+" : ""}${movement.delta}` })}
                </span>
              </div>
            )
          }
        />

        {weeklyQ.isLoading ? (
          <div className="h-48 flex items-center justify-center">
            <span className="text-sm text-ink-muted">{t("attendance.loadingTrend")}</span>
          </div>
        ) : trend.length === 0 ? (
          <div className="h-48 flex flex-col items-center justify-center gap-2">
            <BarChart3 className={cn("w-7 h-7", DASH_TINT.green.glyph)} />
            <p className="text-sm text-ink-muted">
              {t("attendance.noneLastWeek")}
            </p>
          </div>
        ) : (
          <TrendChart
            points={trend.map((t) => ({
              date: t.date,
              rate: t.students?.rate ?? null,
            }))}
          />
        )}
      </Card>

      {/* ── By pupil / by teacher, over a range ────────────────────────── */}
      {shownRange && (
        <section className="space-y-3" aria-label={t("attReportW.sectionLabel")}>
          {byPupil && byTeacher && (
            <div role="tablist" aria-label={t("attReportW.sectionLabel")} className="flex flex-wrap gap-2">
              {(["students", "teachers"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={shownRange === k}
                  onClick={() => setRangeOf(k)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-sm font-medium transition",
                    shownRange === k
                      ? "border-primary-300 bg-primary-50 text-primary-800"
                      : "border-line bg-surface text-ink-muted hover:text-ink",
                  )}
                >
                  {k === "students" ? t("attReportW.tabPupils") : t("attReportW.tabTeachers")}
                </button>
              ))}
            </div>
          )}
          <PersonReport key={shownRange} subject={shownRange} schoolId={schoolId} />
        </section>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SUMMARY PANEL
// ─────────────────────────────────────────────────────────────────────────────

function SummaryPanel({
  title,
  icon: Icon,
  summary,
  statuses,
}: {
  title:    string;
  icon:     React.ComponentType<{ className?: string }>;
  summary?: AttendanceSummary;
  statuses: { key: keyof AttendanceSummary; label: string; tone: string }[];
}) {
  const { t } = useTranslation();
  const total   = summary?.total ?? 0;
  const marked  = summary?.marked ?? 0;
  const rate    = summary?.rate ?? null;
  const unmarked = summary?.unmarked ?? Math.max(0, total - marked);

  // Attendance is green (config/dashboardTint.ts): tinted card, solid icon
  // square, the rate in the deep shade, ink-muted labels on the wash.
  return (
    <Card className={DASH_TINT.green.card}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className={cn("w-9 h-9 rounded-control flex items-center justify-center", DASH_TINT.green.box)}>
            <Icon className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-ink">{title}</h3>
            <p className="text-xs text-ink-muted">{t("attendance.onRoster", { count: total })}</p>
          </div>
        </div>

        <div className="text-right">
          <p className={cn("text-2xl font-semibold leading-none tabular-nums", DASH_TINT.green.number)}>
            {rate == null ? "–" : `${rate}%`}
          </p>
          <p className="text-xs text-ink-muted mt-0.5">present</p>
        </div>
      </div>

      {/* Stacked bar. Unmarked is shown as its own segment rather than folded
          into "absent" — not knowing where someone is, is different from
          knowing they are away. */}
      <div className="mt-4 h-2 rounded-full overflow-hidden bg-surface flex">
        {statuses.map((s) => {
          const n = Number(summary?.[s.key] ?? 0);
          if (!n || !total) return null;
          return (
            <div
              key={String(s.key)}
              className={s.tone}
              style={{ width: `${(n / total) * 100}%` }}
              title={`${s.label}: ${n}`}
            />
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
        {statuses.map((s) => (
          <div key={String(s.key)} className="flex items-center gap-1.5">
            <span className={cn("w-2 h-2 rounded-full", s.tone)} />
            <span className="text-xs text-ink-muted">{s.label}</span>
            <span className="text-xs font-semibold text-ink tabular-nums">
              {Number(summary?.[s.key] ?? 0)}
            </span>
          </div>
        ))}
        {unmarked > 0 && (
          <div className="flex items-center gap-1.5">
            {/* Unmarked is the bar's empty track, so its dot is the track's colour. */}
            <span className="w-2 h-2 rounded-full bg-surface ring-1 ring-line-strong" />
            <span className="text-xs text-ink-muted">{t("attendance.unmarked")}</span>
            <Badge label={String(unmarked)} variant="warning" />
          </div>
        )}
      </div>
    </Card>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TREND CHART
// ─────────────────────────────────────────────────────────────────────────────

function TrendChart({ points }: { points: { date: string; rate: number | null }[] }) {
  const { t } = useTranslation();
  const W = 100;   // viewBox units — the SVG scales to its container
  const H = 40;
  const PAD = 3;

  const { line, area, dots } = useMemo(() => {
    if (points.length === 0) return { line: "", area: "", dots: [] };

    const stepX = points.length > 1 ? (W - PAD * 2) / (points.length - 1) : 0;
    // The y axis is pinned to 0–100 rather than scaled to the data. An
    // auto-scaled axis makes a drop from 98% to 95% look like a collapse.
    const toY = (rate: number) => H - PAD - (Math.max(0, Math.min(100, rate)) / 100) * (H - PAD * 2);

    // A day nobody marked has no point (C3): the line joins the days that
    // were, and the day's label says "–" rather than drawing a fall to 0%.
    const coords = points
      .map((p, i) => ({ x: PAD + i * stepX, y: toY(p.rate ?? 0), ...p }))
      .filter((c) => c.rate != null);
    if (coords.length === 0) return { line: "", area: "", dots: [] };

    return {
      line: coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x} ${c.y}`).join(" "),
      area:
        `M ${coords[0].x} ${H - PAD} ` +
        coords.map((c) => `L ${c.x} ${c.y}`).join(" ") +
        ` L ${coords[coords.length - 1].x} ${H - PAD} Z`,
      dots: coords,
    };
  }, [points]);

  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="w-full h-40"
        role="img"
        aria-label={t("attendance.rate7d")}
      >
        {/* Gridlines at 25% intervals, for reading a value off the line. */}
        {[0, 25, 50, 75, 100].map((pct) => {
          const y = H - PAD - (pct / 100) * (H - PAD * 2);
          return (
            <line
              key={pct}
              x1={PAD} y1={y} x2={W - PAD} y2={y}
              stroke="currentColor"
              className="text-line"
              strokeWidth="0.3"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}

        <path d={area} fill="rgb(37 99 235 / 0.08)" />
        <path
          d={line}
          fill="none"
          stroke="rgb(37 99 235)"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        {dots.map((d) => (
          <circle
            key={d.date}
            cx={d.x} cy={d.y} r="1.2"
            fill="white"
            stroke="rgb(37 99 235)"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>

      <div className="flex justify-between mt-1">
        {points.map((p) => (
          <div key={p.date} className="text-center flex-1 min-w-0">
            <p className="text-[11px] text-ink-muted">{weekdayOf(p.date)}</p>
            <p className="text-xs font-medium text-ink tabular-nums">
              {p.rate == null ? "–" : `${p.rate}%`}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Weekday initial from a "YYYY-MM-DD" key.
 *
 * Parsed as local calendar fields rather than `new Date(key)`, which treats a
 * bare date string as UTC and can label the wrong day west of Greenwich.
 */
const weekdayOf = (key: string): string => {
  const [y, m, d] = key.split("-").map(Number);
  if (!y || !m || !d) return "";
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][
    new Date(y, m - 1, d).getDay()
  ];
};
