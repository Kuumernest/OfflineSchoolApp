// web/src/pages/gate/HistoryPanel.tsx
//
// One day's passages (today unless another day is picked): what the server
// has recorded, with this device's unsent scans of that day on top, marked as
// waiting. Earlier days no longer pile under today's. A scan that is only on this machine must
// look different from one that is safely recorded — the operator is the one
// who will be asked "did she come in?" if the laptop is closed before it syncs.

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { History, LogIn, LogOut, CreditCard, Search, UploadCloud, CloudCheck, ChevronLeft, ChevronRight } from "lucide-react";

import { Card, CardHeader } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/FormField";
import { useFormat } from "@/i18n/format";
import type { GateHistoryRow, QueuedScan } from "@/services/gate.service";
import type { ComplianceStatus } from "../../../../shared/compliance.js";
import { StatusPill } from "./VerificationCard";
import { localDayKey, shiftDay } from "./gateLogic";

interface Row {
  id:        string;
  name:      string | null;
  enrollmentNo: string | null;
  at:        string;
  direction: "in" | "out" | null;
  method:    "card" | "manual";
  status:    ComplianceStatus | null;
  waiting:   boolean;
  voided:    boolean;
}

export function HistoryPanel({
  rows, queue, showStatus, loadFailed, day, isToday, today, onDayChange,
}: {
  rows:       GateHistoryRow[];
  queue:      QueuedScan[];
  showStatus: boolean;
  loadFailed: boolean;
  /** The day shown, YYYY-MM-DD. */
  day:        string;
  isToday:    boolean;
  /** This device's today, YYYY-MM-DD: no later day can be picked. */
  today:      string;
  onDayChange: (day: string) => void;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();

  const merged = useMemo<Row[]>(() => {
    // Unsent scans of the day shown only.
    const fromQueue: Row[] = queue.filter((q) => localDayKey(new Date(q.body.at)) === day).map((q) => ({
      id:        q.body._id,
      name:      q.display.name,
      enrollmentNo: q.display.enrollmentNo,
      at:        q.body.at,
      direction: q.body.direction ?? null,
      method:    q.display.method,
      status:    q.display.status,
      waiting:   true,
      voided:    false,
    }));
    const fromServer: Row[] = rows.map((r) => ({
        id:        String(r._id),
        name:      r.studentName,
        enrollmentNo: r.enrollmentNo,
        at:        r.at,
        direction: r.direction,
        method:    r.method ?? "card",
        status:    r.serverVerification?.status ?? r.verification?.status ?? null,
        waiting:   false,
        voided:    r.voided,
      }));
    // A scan that reached the server but whose answer did not is in both
    // lists until the queue replays it; the server's copy is the one to show.
    const serverIds = new Set(fromServer.map((r) => r.id));
    return [...fromQueue.filter((r) => !serverIds.has(r.id)), ...fromServer]
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }, [rows, queue, day]);

  return (
    <Card padding={false}>
      <div className="p-5 pb-3">
        <CardHeader title={t("gatePage.history.title")} icon={History} />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => onDayChange(shiftDay(day, -1))}
            aria-label={t("gatePage.history.prevDay")} title={t("gatePage.history.prevDay")}>
            <ChevronLeft aria-hidden="true" />
          </Button>
          <span className="min-w-[6.5rem] text-center text-sm font-medium text-ink" aria-live="polite">
            {isToday ? t("gatePage.history.today") : fmt.date(day)}
          </span>
          <Button variant="secondary" size="sm" onClick={() => onDayChange(shiftDay(day, 1))} disabled={isToday}
            aria-label={t("gatePage.history.nextDay")} title={t("gatePage.history.nextDay")}>
            <ChevronRight aria-hidden="true" />
          </Button>
          <Input type="date" value={day} max={today} className="h-9 w-auto text-xs"
            aria-label={t("gatePage.history.pickDay")}
            onChange={(e) => { if (e.target.value) onDayChange(e.target.value); }} />
          {!isToday && (
            <Button variant="ghost" size="sm" onClick={() => onDayChange(today)}>
              {t("gatePage.history.backToToday")}
            </Button>
          )}
        </div>
      </div>
      {loadFailed && (
        <p className="px-5 pb-2 text-xs text-ink-muted">{t("gatePage.history.offline")}</p>
      )}
      {merged.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-ink-muted">
          {isToday ? t("gatePage.history.empty") : t("gatePage.history.emptyDay", { date: fmt.date(day) })}
        </p>
      ) : (
        <ul className="max-h-[32rem] divide-y divide-line overflow-y-auto">
          {merged.map((r) => {
            const DirIcon = r.direction === "out" ? LogOut : LogIn;
            return (
              <li key={r.id} className={r.voided ? "px-5 py-2.5 opacity-60" : "px-5 py-2.5"}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-ink">
                      {r.name ?? t("gatePage.unknownCard")}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                      <span>{fmt.time(r.at)}</span>
                      {r.direction ? (
                        <span className="inline-flex items-center gap-1">
                          <DirIcon className="h-3 w-3" aria-hidden="true" />
                          {r.direction === "out" ? t("gatePage.dirOut") : t("gatePage.dirIn")}
                        </span>
                      ) : (
                        <span>{t("gatePage.dirLater")}</span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        {r.method === "manual"
                          ? <Search className="h-3 w-3" aria-hidden="true" />
                          : <CreditCard className="h-3 w-3" aria-hidden="true" />}
                        {r.method === "manual" ? t("gatePage.methodManual") : t("gatePage.methodCard")}
                      </span>
                      {r.voided && <span>{t("gatePage.history.voided")}</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {showStatus && r.status && <StatusPill status={r.status} />}
                    {r.waiting ? (
                      <span className="inline-flex items-center gap-1 text-xs text-info-text">
                        <UploadCloud className="h-3 w-3" aria-hidden="true" />
                        {t("gatePage.history.waiting")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-ink-faint">
                        <CloudCheck className="h-3 w-3" aria-hidden="true" />
                        {t("gatePage.history.synced")}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
