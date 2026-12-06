// src/components/finance/BursarFinancePanel.js
//
// The money a bursar opens the app on — the phone's copy of
// web/src/pages/dashboard/BursarDashboardPage.tsx, from the same endpoints.
//
// On the web /dashboard is one path and two pages: a bursar gets this one
// (web/src/App.tsx:197-204). The phone's bursar shares the admin dashboard
// screen (src/services/routes.js), so this panel takes the place of the
// academic "System health" there, which a bursar cannot read anyway.
//
// Two kinds of figure, never added together (BursarDashboardPage.tsx:11-24):
//   a POSITION as of now — expected, collected, outstanding, waived — from the
//   `arrears` half of /finance/reports/summary, which ignores from/to;
//   a FLOW over today — collected, spent, net — from its `summary` half.
//
// Offline it shows what it has: the cached report (stamped with when it was
// fetched), the phone's expense mirror and cached payroll runs. Who owes and
// approvals need the server and say so.

import React, { useEffect, useState, useCallback } from "react";
import { View, Text, StyleSheet, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import ReportService   from "../../services/financeReport.service";
import ExpenseService  from "../../services/expense.service";
import PayrollService  from "../../services/payroll.service";
import { useTranslation } from "../../i18n/useTranslation";
import { formatMoney, formatMonth, formatDateShort, formatDateTime } from "../../i18n/format";
import { COLORS, ACCENT, SEMANTIC } from "../../theme/colors";
import { tileShell } from "../Tiles";
import { IconSquare, Badge } from "../Tinted";
import { Notice } from "./FinanceUi";

const iso = (d) => d.toISOString().slice(0, 10);

/** Cameroonian school years run September–July (BursarDashboardPage.tsx:77-81). */
const currentAcademicYear = () => {
  const now   = new Date();
  const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}/${start + 1}`;
};

const ARREARS_PREVIEW = 6;
const RECENT_EXPENSES = 5;

const RUN_TONE = { draft: "warning", approved: "warning", confirmed: "success", reversed: "error" };

function Tile({ icon, title, value, sub, subTone, onPress }) {
  const Box = onPress ? TouchableOpacity : View;
  return (
    <Box
      style={[styles.tile, tileShell("fees")]}
      {...(onPress ? { onPress, activeOpacity: 0.8, accessibilityRole: "button" } : {})}
    >
      <View style={styles.tileHead}>
        <IconSquare icon={icon} kind="fees" size={26} />
        <Text style={styles.tileTitle} numberOfLines={1}>{title}</Text>
      </View>
      <Text style={styles.tileValue} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      {!!sub && (
        <Text style={[styles.tileSub, subTone === "warning" && styles.subWarn]} numberOfLines={2}>{sub}</Text>
      )}
    </Box>
  );
}

function Panel({ icon, accent = "teal", title, linkLabel, onLink, children }) {
  return (
    <View style={styles.panel}>
      <View style={styles.panelHead}>
        <IconSquare icon={icon} accent={accent} size={26} />
        <Text style={styles.panelTitle} numberOfLines={1}>{title}</Text>
        {!!linkLabel && (
          <TouchableOpacity onPress={onLink} hitSlop={8} accessibilityRole="link" style={styles.link}>
            <Text style={styles.linkText}>{linkLabel}</Text>
            <Ionicons name="arrow-forward" size={12} color={COLORS.primary} />
          </TouchableOpacity>
        )}
      </View>
      {children}
    </View>
  );
}

/**
 * @param {{ schoolId: string, reloadKey: number, onNavigate: (path: string) => void }} props
 *   reloadKey — bumped by the dashboard on focus and pull-to-refresh.
 */
export default function BursarFinancePanel({ schoolId, reloadKey, onNavigate }) {
  const { t } = useTranslation();
  const [year]  = useState(currentAcademicYear);

  const [report, setReport]       = useState(null);
  const [reportFailed, setRFail]  = useState(false);
  const [arrears, setArrears]     = useState(null);
  const [arrearsFailed, setAFail] = useState(false);
  const [approvals, setApprovals] = useState(null);
  const [expenses, setExpenses]   = useState(null);
  const [lastRun, setLastRun]     = useState(undefined);

  const load = useCallback(async () => {
    if (!schoolId) return;
    const today = iso(new Date());

    // Each part on its own, as on the web: one refusal does not blank the rest.
    const reportP = (async () => {
      try {
        setReport(await ReportService.pullReport({ schoolId, from: today, to: today, academicYear: year }));
        setRFail(false);
      } catch {
        const cached = await ReportService.cachedReport({ from: today, to: today }).catch(() => null);
        setReport(cached);
        setRFail(!cached);
      }
    })();

    const arrearsP = ReportService.fetchOutstandingList({ schoolId, academicYear: year })
      .then((a) => { setArrears(a); setAFail(false); })
      .catch(() => setAFail(true));

    const approvalsP = ReportService.fetchApprovalSummary({ schoolId })
      .then(setApprovals)
      .catch(() => setApprovals(null));

    const expensesP = (async () => {
      await ExpenseService.pullExpenses({ schoolId }).catch(() => {});
      const { expenses: list } = await ExpenseService.listExpenses({ limit: 50 });
      // Voided rows are out of every total, so out of "recent" too
      // (BursarDashboardPage.tsx:203-207).
      setExpenses(list.filter((e) => !e.voidedAt).slice(0, RECENT_EXPENSES));
    })().catch(() => setExpenses([]));

    const payrollP = (async () => {
      await PayrollService.pullRuns({ schoolId }).catch(() => {});
      const runs = await PayrollService.listCachedRuns();
      setLastRun(runs[0] ?? null);
    })().catch(() => setLastRun(null));

    await Promise.all([reportP, arrearsP, approvalsP, expensesP, payrollP]);
  }, [schoolId, year]);

  useEffect(() => { load(); }, [load, reloadKey]);

  const position = report?.arrears;
  const flow     = report?.summary;
  const owing    = arrears?.count ?? 0;
  const top      = (arrears?.rows ?? []).slice(0, ARREARS_PREVIEW);

  // The tile only where the school has asked for approvals at all
  // (BursarDashboardPage.tsx:213-224).
  const th = approvals?.thresholds;
  const approvalsInUse = Boolean(th && (
    th.expenseThreshold !== null || th.refundThreshold !== null ||
    th.waiverThreshold !== null || th.payrollRequired
  ));
  const pending = approvals?.pending ?? 0;
  const mine    = approvals?.mine ?? 0;

  return (
    <View style={styles.wrap}>
      <View>
        <Text style={styles.title}>{t("financeMore.bursar.title")}</Text>
        <Text style={styles.subtitle}>{t("financeMore.bursar.subtitle")}</Text>
        <Text style={styles.subtitle}>{t("financeMore.bursar.academicYear", { year })}</Text>
      </View>

      {reportFailed && <Notice tone="error" icon="alert-circle-outline" text={t("financeMore.bursar.reportFailed")} />}
      {!reportFailed && report?.stale && (
        <Notice tone="warning" icon="cloud-offline-outline"
          text={t("financeMore.bursar.stale", { date: formatDateTime(report.fetchedAt) })} />
      )}

      {/* ── The position: the year as of now ─────────────────────────── */}
      <View style={styles.grid}>
        <Tile icon="wallet" title={t("financeMore.bursar.expected")}
          value={formatMoney(position?.billed ?? 0)} sub={t("financeMore.bursar.expectedNote")} />
        <Tile icon="trending-up" title={t("financeMore.bursar.collected")}
          value={formatMoney(position?.paid ?? 0)}
          // Null rather than 0% when nothing is billed (BursarDashboardPage.tsx:250-259).
          sub={position?.collectionRate == null
            ? t("financeMore.bursar.rateUnknown")
            : t("financeMore.bursar.rate", { rate: position.collectionRate })} />
        <Tile icon="trending-down" title={t("financeMore.bursar.outstanding")}
          value={formatMoney(position?.outstanding ?? 0)}
          sub={t("financeMore.bursar.owingStudents", { count: owing })}
          subTone={(position?.outstanding ?? 0) > 0 ? "warning" : undefined}
          onPress={() => onNavigate("/admin/fees")} />
        <Tile icon="people" title={t("financeMore.bursar.waived")}
          value={formatMoney(position?.waived ?? 0)} sub={t("financeMore.bursar.waivedNote")} />
      </View>

      {/* ── Waiting for a signature ──────────────────────────────────── */}
      {approvalsInUse && (
        // Opens the approvals screen, as web's "Open approvals" link does.
        <TouchableOpacity
          style={[styles.panel, styles.amberEdge]}
          onPress={() => onNavigate("/admin/approvals")}
          activeOpacity={0.8}
          accessibilityRole="button"
        >
          <Text style={styles.kicker}>{t("financeMore.bursar.approvalsTitle")}</Text>
          <View style={styles.approvalRow}>
            <Text style={[styles.bigNumber, pending > 0 && { color: SEMANTIC.warning.text }]}>{pending}</Text>
            <Text style={styles.muted}>{t("financeMore.bursar.approvalsWaiting")}</Text>
          </View>
          {mine > 0 && <Text style={styles.faint}>{t("financeMore.bursar.approvalsMine", { total: mine })}</Text>}
        </TouchableOpacity>
      )}

      {/* ── The flow: today only ─────────────────────────────────────── */}
      <Panel icon="wallet" title={t("financeMore.bursar.todayTitle")}
        linkLabel={t("financeMore.bursar.fullReport")} onLink={() => onNavigate("/admin/finance/reports")}>
        <Text style={styles.faint}>{t("financeMore.bursar.todayNote")}</Text>
        <View style={styles.flowRow}>
          <View style={styles.flowCell}>
            <Text style={styles.kicker}>{t("financeMore.bursar.collectedToday")}</Text>
            <Text style={styles.bigMoney}>{formatMoney(flow?.income?.total ?? 0)}</Text>
            <Text style={styles.faint}>{t("financeMore.bursar.payments", { count: flow?.income?.count ?? 0 })}</Text>
          </View>
          <View style={styles.flowCell}>
            <Text style={styles.kicker}>{t("financeMore.bursar.spentToday")}</Text>
            <Text style={styles.bigMoney}>{formatMoney(flow?.expenditure?.total ?? 0)}</Text>
            <Text style={styles.faint}>
              {t("financeMore.bursar.spentBreakdown", {
                expenses: formatMoney(flow?.expenditure?.expenses ?? 0),
                payroll:  formatMoney(flow?.expenditure?.payroll ?? 0),
              })}
            </Text>
          </View>
          <View style={styles.flowCell}>
            <Text style={styles.kicker}>{t("financeMore.bursar.netToday")}</Text>
            <Text style={[styles.bigMoney, (flow?.net ?? 0) < 0 && { color: SEMANTIC.error.text }]}>
              {formatMoney(flow?.net ?? 0)}
            </Text>
          </View>
        </View>
      </Panel>

      {/* ── Who owes ─────────────────────────────────────────────────── */}
      <Panel icon="alert-circle" accent="red" title={t("financeMore.bursar.arrearsTitle")}
        linkLabel={t("financeMore.bursar.seeAll", { total: owing })} onLink={() => onNavigate("/admin/fees")}>
        {arrearsFailed ? (
          <Text style={styles.muted}>{t("financeMore.bursar.arrearsOffline")}</Text>
        ) : top.length === 0 ? (
          <Text style={styles.muted}>
            {arrears ? t("financeMore.bursar.nobodyOwes") : t("financeMore.bursar.loading")}
          </Text>
        ) : (
          top.map((row) => (
            // Into the ledger, not the student record (BursarDashboardPage.tsx:428-432).
            <TouchableOpacity key={row.studentId} style={styles.listRow}
              onPress={() => onNavigate(`/admin/fees/${row.studentId}`)} activeOpacity={0.75}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.rowName} numberOfLines={1}>{row.name}</Text>
                {!!row.enrollmentNo && <Text style={styles.faint}>{row.enrollmentNo}</Text>}
              </View>
              <Text style={styles.owed}>{formatMoney(row.balance)}</Text>
            </TouchableOpacity>
          ))
        )}
      </Panel>

      {/* ── What went out ────────────────────────────────────────────── */}
      <Panel icon="trending-down" title={t("financeMore.bursar.expensesTitle")}
        linkLabel={t("financeMore.bursar.recordExpense")} onLink={() => onNavigate("/admin/finance/expenses")}>
        {!expenses || expenses.length === 0 ? (
          <Text style={styles.muted}>
            {expenses ? t("financeMore.bursar.noExpenses") : t("financeMore.bursar.loading")}
          </Text>
        ) : (
          expenses.map((e) => (
            <View key={e._id} style={styles.listRow}>
              <Ionicons name="receipt-outline" size={14} color={ACCENT.teal.solid} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.rowName} numberOfLines={1}>
                  {e.description || e.vendor || t("financeMore.bursar.untitledExpense")}
                </Text>
                <Text style={styles.faint}>{formatDateShort(e.incurredAt)}</Text>
              </View>
              <Text style={styles.amount}>{formatMoney(e.amount)}</Text>
            </View>
          ))
        )}
      </Panel>

      {/* ── Payroll: one line ────────────────────────────────────────── */}
      <Panel icon="people" title={t("financeMore.bursar.payrollTitle")}
        linkLabel={t("financeMore.bursar.openPayroll")} onLink={() => onNavigate("/admin/finance/payroll")}>
        {lastRun ? (
          <View style={styles.payrollRow}>
            <Text style={styles.rowName}>{formatMonth(lastRun.periodMonth)}</Text>
            <Text style={styles.muted}>{t("financeMore.bursar.staffCount", { count: lastRun.staffCount ?? 0 })}</Text>
            <Text style={styles.amount}>{formatMoney(lastRun.totalNet)}</Text>
            <Badge tone={RUN_TONE[lastRun.status] ?? "warning"}
              label={t(`financeMore.bursar.runStatus.${lastRun.status}`)} />
          </View>
        ) : (
          <Text style={styles.muted}>
            {lastRun === undefined ? t("financeMore.bursar.loading") : t("financeMore.bursar.noPayroll")}
          </Text>
        )}
      </Panel>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap:     { paddingHorizontal: 16, paddingTop: 20, gap: 12 },
  title:    { fontSize: 16, fontWeight: "700", color: COLORS.text },
  subtitle: { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },

  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: {
    flexBasis: "47%", flexGrow: 1, borderRadius: 12, borderWidth: 1, padding: 12, gap: 4,
  },
  tileHead:  { flexDirection: "row", alignItems: "center", gap: 8 },
  tileTitle: { flex: 1, fontSize: 11, fontWeight: "700", color: COLORS.textSecondary, textTransform: "uppercase", letterSpacing: 0.5 },
  tileValue: { fontSize: 18, fontWeight: "700", color: ACCENT.teal.deep, fontVariant: ["tabular-nums"] },
  tileSub:   { fontSize: 11, color: COLORS.textSecondary },
  subWarn:   { color: SEMANTIC.warning.text, fontWeight: "600" },

  panel: {
    backgroundColor: COLORS.surface, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border,
    padding: 12, gap: 8,
  },
  amberEdge: { borderLeftWidth: 3, borderLeftColor: ACCENT.amber.base },
  panelHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  panelTitle: { flex: 1, fontSize: 14, fontWeight: "700", color: COLORS.text },
  link:      { flexDirection: "row", alignItems: "center", gap: 4 },
  linkText:  { fontSize: 12, fontWeight: "600", color: COLORS.primary },

  kicker:  { fontSize: 10, fontWeight: "700", color: COLORS.textSecondary, textTransform: "uppercase", letterSpacing: 0.5 },
  approvalRow: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  bigNumber: { fontSize: 22, fontWeight: "700", color: COLORS.text },
  bigMoney:  { fontSize: 18, fontWeight: "700", color: COLORS.text, fontVariant: ["tabular-nums"], marginTop: 2 },
  muted:   { fontSize: 13, color: COLORS.textSecondary },
  faint:   { fontSize: 11, color: COLORS.textSubtle },

  flowRow:  { gap: 12 },
  flowCell: { gap: 1 },

  listRow: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingVertical: 8, borderTopWidth: 1, borderTopColor: COLORS.border,
  },
  rowName: { fontSize: 13, fontWeight: "600", color: COLORS.text },
  owed:    { fontSize: 13, fontWeight: "700", color: SEMANTIC.warning.text, fontVariant: ["tabular-nums"] },
  amount:  { fontSize: 13, fontWeight: "600", color: COLORS.text, fontVariant: ["tabular-nums"] },

  payrollRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 },
});
