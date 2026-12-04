// app/admin/finance/payroll.js
//
// Payroll: generate a month → review the drafts → confirm — the phone's copy
// of web/src/pages/finance/payroll.tsx, action for action.
//
// While a draft: lines can be edited (stored on the payslip, never written back
// to the salary record), excluded, added by hand; the whole draft can be
// regenerated from the current salary records (edited lines kept), sent to
// staff for review, or discarded. Staff queries are answered under their line.
// Once confirmed a run is never edited: it is corrected by an "Adjustment n"
// run holding only the deltas, or reversed with a reason.
//
// Every action is online-only, as on the web (payroll.tsx:74-76): the figures
// are the server's and payslip numbers come from its counter. Each button is
// disabled with "needs a connection" when the phone is offline, and each
// action checks again before it is sent.
//
// Who may act: payroll.process (backend/src/config/permissions.js:126; every
// write route in finance.routes.js:755-1026 requires it). Someone with only
// payroll.view sees the same screen with no action buttons.
//
// The runs list is cached, so it opens with no signal and says plainly that the
// figures are the last ones this phone fetched. Payslips are not cached: they
// are only useful when current.

import React, { useState, useEffect, useCallback } from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput,
  ActivityIndicator, RefreshControl, StatusBar, Alert,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import PayrollService     from "../../../src/services/payroll.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { formatMoney, formatMonth, formatNumber, formatDateShort, formatDateTime }
  from "../../../src/i18n/format";
import { useAuthStore }   from "../../../src/store/auth.store";
import { hasPermission }  from "../../../src/utils/authHelpers";
import { useNeedsInternet } from "../../../src/hooks/useNeedsInternet";
import { NeedsInternetNote } from "../../../src/components/NeedsInternetNote";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, IconSquare, EmptyState, Badge } from "../../../src/components/Tinted";
import { Sheet, Field, Btn, Chip, Notice, ui, FC } from "../../../src/components/finance/FinanceUi";
import PayslipLineSheet from "../../../src/components/finance/PayslipLineSheet";
import { QueryList, RespondSheet } from "../../../src/components/finance/PayrollQueries";

const FINANCE = ["super_admin", "school_admin", "bursar"];

/** The payment methods confirm accepts (payroll.tsx:52). */
const METHODS = ["cash", "mobile_money", "bank", "cheque", "other"];

const STATUS_TONE = { draft: "warning", approved: "info", confirmed: "success", reversed: "error" };

/** Current month as YYYY-MM, which is what the API expects (payroll.tsx:62). */
const thisMonth = () => new Date().toISOString().slice(0, 7);

/** A "YYYY-MM" moved by `delta` months. */
const shiftMonth = (ym, delta) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

const isAdjustment = (run) => (run?.adjustmentNo ?? 0) > 0;

const runLabel = (t, run) =>
  isAdjustment(run)
    ? t("payroll.adjustmentLabel", { month: formatMonth(run.periodMonth), n: run.adjustmentNo })
    : formatMonth(run.periodMonth);

const sumAmounts = (rows) => (rows ?? []).reduce((s, a) => s + (a.amount ?? 0), 0);

// ─────────────────────────────────────────────────────────────────────────────
// PIECES (module scope — see FinanceUi.js)
// ─────────────────────────────────────────────────────────────────────────────

function Figure({ label, value, tone }) {
  return (
    <View style={styles.figure}>
      <Text style={styles.figureLabel}>{label}</Text>
      <Text style={[styles.figureValue, tone && { color: tone }]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
    </View>
  );
}

function RunRow({ run, onPress }) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity style={styles.card} onPress={onPress} activeOpacity={0.75}>
      <View style={styles.runRow}>
        <IconSquare icon={isAdjustment(run) ? "git-branch" : "cash"} accent="teal" size={32} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.runMonth} numberOfLines={1}>
            {isAdjustment(run)
              ? t("financeMore.payroll.adjustmentBadge", { n: run.adjustmentNo })
              : formatMonth(run.periodMonth)}
          </Text>
          {isAdjustment(run) && (
            <Text style={styles.runMeta} numberOfLines={1}>{formatMonth(run.periodMonth)}</Text>
          )}
          <Text style={styles.runMeta}>
            {t("payroll.staffCount", { count: run.staffCount ?? 0 })} · {t("financeMore.payroll.gross")}{" "}
            {formatMoney(run.totalGross)}
          </Text>
          <Text style={styles.runMeta}>
            {t("financeMore.payroll.net")} <Text style={styles.netFigure}>{formatMoney(run.totalNet)}</Text>
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={COLORS.textSecondary} />
      </View>
      <View style={styles.badges}>
        <Badge tone={STATUS_TONE[run.status] ?? "error"} label={t(`payroll.${run.status}`)} />
        {run.reviewState === "open" && run.status === "draft" && (
          <Badge tone="info" label={t("financeMore.review.inReviewBadge")} />
        )}
        {(run.openQueries ?? 0) > 0 && (
          <Badge tone="warning" label={t("financeMore.review.openQueries", { count: run.openQueries })} />
        )}
      </View>
    </TouchableOpacity>
  );
}

function LineCard({ p, queries, isDraft, canAct, online, busy, onEdit, onToggleExcluded, onRespond }) {
  const { t } = useTranslation();
  return (
    <View style={[styles.line, p.excluded && styles.lineExcluded]}>
      <View style={styles.lineHead}>
        <Text style={[styles.lineName, p.excluded && styles.struck]} numberOfLines={2}>
          {p.staff?.name ?? p.userId}
        </Text>
        <Text style={styles.lineNet}>{formatMoney(p.net)}</Text>
      </View>
      <View style={styles.badges}>
        {p.excluded && <Badge tone="error" label={t("financeMore.payroll.excludedBadge")} />}
        {queries.some((q) => q.status === "open") && (
          <Badge tone="warning" label={t("financeMore.query.openBadge")} />
        )}
        {!!p.editedAt && <Badge tone="info" label={t("financeMore.payroll.editedBadge")} />}
      </View>
      {!!p.note && <Text style={styles.lineNote}>{p.note}</Text>}
      <Text style={styles.lineMeta}>
        {p.payslipNo
          ? t("financeMore.payroll.payslipNo", { no: p.payslipNo })
          : t("financeMore.payroll.pendingNumber")}
      </Text>
      <Text style={styles.lineMeta}>
        {t("financeMore.payroll.base")} {formatMoney(p.baseAmount)} · {t("financeMore.payroll.allowances")}{" "}
        {formatMoney(sumAmounts(p.allowances))} · {t("financeMore.payroll.deductions")}{" "}
        {formatMoney(p.totalDeductions)}
      </Text>
      {p.payType === "hourly" && p.hoursWorked != null && p.hourlyRate != null && (
        <Text style={styles.lineMeta}>
          {p.periodsTaught != null
            ? t("financeMore.payroll.periodsLine", { count: p.periodsTaught, rate: formatMoney(p.hourlyRate) })
            : t("financeMore.payroll.hoursLine", { hours: p.hoursWorked, rate: formatMoney(p.hourlyRate) })}
        </Text>
      )}
      {isDraft && canAct && (
        <View style={styles.lineActions}>
          <Btn small tone="secondary" icon="create-outline" label={t("financeMore.payroll.editLine")}
            disabled={!online || !!p.excluded || !!busy} onPress={() => onEdit(p)} />
          <Btn small tone="ghost" icon={p.excluded ? "arrow-undo-outline" : "ban-outline"}
            label={p.excluded ? t("financeMore.payroll.include") : t("financeMore.payroll.exclude")}
            disabled={!online || !!busy} onPress={() => onToggleExcluded(p)} />
        </View>
      )}
      {queries.length > 0 && (
        <View style={{ marginTop: 8 }}>
          <QueryList
            queries={queries}
            canRespond={isDraft && canAct && online}
            onRespond={onRespond}
          />
        </View>
      )}
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SCREEN
// ─────────────────────────────────────────────────────────────────────────────

export default function PayrollScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");
  const role     = useAuthStore((s) => s.user?.role);
  const { isOnline, requireOnline, failureText } = useNeedsInternet();

  // Decides what is OFFERED; the server checks every request for itself.
  // Read each render: the permission list arrives with the session (role).
  const canAct = Boolean(role) && hasPermission("payroll.process", FINANCE);

  const [runs, setRuns]          = useState([]);
  const [loading, setLoading]    = useState(true);
  const [refreshing, setRefresh] = useState(false);
  const [stale, setStale]        = useState(false);

  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail]         = useState(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailFailed, setFailed]   = useState(false);

  const [notice, setNotice] = useState(null);
  const [busy, setBusy]     = useState(null);

  const [genOpen, setGenOpen]         = useState(false);
  const [month, setMonth]             = useState(thisMonth());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [method, setMethod]           = useState("bank");
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reason, setReason]           = useState("");
  /** The line in the editor: a payslip, "new" to add one, or null when closed. */
  const [editing, setEditing]         = useState(null);
  const [staff, setStaff]             = useState([]);
  /** The query being answered, and how. */
  const [responding, setResponding]   = useState(null);

  const loadRuns = useCallback(async () => {
    // Cache first, so something is on screen before the network is tried.
    setRuns(await PayrollService.listCachedRuns());
    try {
      await PayrollService.pullRuns({ schoolId });
      setRuns(await PayrollService.listCachedRuns());
      setStale(false);
    } catch {
      setStale(true);
    }
  }, [schoolId]);

  const loadDetail = useCallback(async (runId) => {
    if (!runId) return;
    setFailed(false);
    setDetailBusy(true);
    try {
      setDetail(await PayrollService.fetchRunDetail({ schoolId, runId }));
    } catch {
      setFailed(true);
    } finally {
      setDetailBusy(false);
    }
  }, [schoolId]);

  useEffect(() => {
    (async () => {
      try { await loadRuns(); } finally { setLoading(false); }
    })();
  }, [loadRuns]);

  const refresh = useCallback(async () => {
    setRefresh(true);
    try {
      await loadRuns();
      if (selectedId) await loadDetail(selectedId);
    } finally { setRefresh(false); }
  }, [loadRuns, loadDetail, selectedId]);

  const open = (runId) => {
    setNotice(null);
    setSelectedId(runId);
    setDetail(null);
    loadDetail(runId);
  };

  const close = () => {
    setSelectedId(null);
    setDetail(null);
    setNotice(null);
  };

  // The staff list, only when a line is being added (payroll.tsx:142-146).
  useEffect(() => {
    if (editing !== "new" || !schoolId) return;
    let alive = true;
    PayrollService.fetchStaff({ schoolId })
      .then((rows) => { if (alive) setStaff(rows); })
      .catch((err) => {
        if (alive) Alert.alert(t("financeMore.payroll.addLineTitle"), failureText(err, "financeMore.payroll.staffFailed"));
      });
    return () => { alive = false; };
  }, [editing, schoolId, failureText, t]);

  /**
   * Run one online-only action: check the connection, send it, then refresh
   * the list (the service has already updated the cache) and the open run.
   */
  const act = async (key, title, fn, after) => {
    if (!(await requireOnline({ title }))) return;
    setBusy(key);
    setNotice(null);
    try {
      const res = await fn();
      setRuns(await PayrollService.listCachedRuns());
      await after?.(res);
    } catch (err) {
      Alert.alert(title, failureText(err));
    } finally {
      setBusy(null);
    }
  };

  /** A yes/no question before a draft action (payroll.tsx ConfirmDialog). */
  const ask = (title, body, action, onYes, destructive = false) =>
    Alert.alert(title, body, [
      { text: t("common.cancel"), style: "cancel" },
      { text: action, style: destructive ? "destructive" : "default", onPress: onYes },
    ]);

  if (loading) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={FC.primary} />
      </View>
    );
  }

  // ── Detail ─────────────────────────────────────────────────────────────────
  const run      = detail?.run ?? null;
  const payslips = detail?.payslips ?? [];
  const queries  = detail?.queries ?? [];
  const isDraft    = run?.status === "draft";
  const adjustment = isAdjustment(run);
  const excludedCount = payslips.filter((p) => p.excluded && p.status === "draft").length;
  const includedCount = payslips.filter((p) => !p.excluded && !p.reversesId).length;
  const onRun = new Set(payslips.map((p) => String(p.userId)));
  const reviewState = run?.reviewState ?? "none";
  const openQueries = queries.filter((q) => q.status === "open").length;
  const queriesByLine = new Map();
  for (const q of queries) {
    const k = String(q.lineId);
    queriesByLine.set(k, [...(queriesByLine.get(k) ?? []), q]);
  }
  // Why payment is held back, if it is: the review, then queries (payroll.tsx:262-267).
  const reviewHold =
    reviewState === "open"
      ? t("financeMore.review.holdOpen", { date: formatDateTime(run?.reviewDeadline) })
      : openQueries > 0
        ? t("financeMore.review.holdQueries", { count: openQueries })
        : null;
  const respondingLine = responding
    ? payslips.find((p) => String(p._id) === String(responding.query.lineId))
    : undefined;

  const offline = !isOnline;

  const header = (
    <View style={styles.header}>
      <TouchableOpacity
        onPress={selectedId ? close : () => router.back()}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={selectedId ? t("financeMore.payroll.back") : t("common.back")}
      >
        <Ionicons name="chevron-back" size={22} color={FC.ink} />
      </TouchableOpacity>
      <HeaderIcon style={styles.headerIcon} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.title} numberOfLines={1}>
          {selectedId && run ? runLabel(t, run) : t("payroll.title")}
        </Text>
        <Text style={styles.subtitle} numberOfLines={2}>
          {selectedId && run
            ? t(`payroll.${run.status}`)
            : canAct ? t("financeMore.payroll.blurb") : t("financeMore.payroll.readOnlyNote")}
        </Text>
      </View>
    </View>
  );

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />
      {header}

      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={FC.primary} />
        }
      >
        {canAct && <NeedsInternetNote online={isOnline} />}
        {!!notice && <Notice tone="success" icon="checkmark-circle-outline" text={notice} />}

        {!selectedId ? (
          // ── List ───────────────────────────────────────────────────────────
          <>
            {canAct && (
              <Btn
                icon="play"
                label={t("financeMore.payroll.generate")}
                disabled={offline}
                onPress={() => { setMonth(thisMonth()); setGenOpen(true); }}
              />
            )}

            {stale && runs.length > 0 && (
              <Notice tone="warning" icon="cloud-offline-outline" text={t("payroll.offlineRuns")} />
            )}

            {runs.length === 0 ? (
              <EmptyState
                icon="cash-outline"
                accent="teal"
                title={t("payroll.none")}
                message={stale ? t("payroll.offlineRuns") : t("payroll.noneHint")}
              />
            ) : (
              runs.map((r) => <RunRow key={r._id} run={r} onPress={() => open(r._id)} />)
            )}

            {runs[0]?.fetchedAt && (
              <Text style={styles.stamp}>
                {t("payroll.lastUpdated", { date: formatDateShort(runs[0].fetchedAt) })}
              </Text>
            )}
          </>
        ) : (
          // ── Detail ─────────────────────────────────────────────────────────
          <>
            {detailBusy && !run && <ActivityIndicator color={FC.primary} />}
            {detailFailed && <Notice tone="warning" icon="cloud-offline-outline" text={t("financeMore.payroll.detailFailed")} />}

            {run && (
              <>
                {canAct && (
                  <View style={styles.actions}>
                    {isDraft && !adjustment && (
                      <Btn small tone="secondary" icon="refresh" label={t("financeMore.payroll.regenerate")}
                        disabled={offline} busy={busy === "regen"}
                        onPress={() => ask(
                          t("financeMore.payroll.regenerateTitle"), t("financeMore.payroll.regenerateBody"),
                          t("financeMore.payroll.regenerate"),
                          () => act("regen", t("financeMore.payroll.regenerate"),
                            () => PayrollService.regenerateRun({ schoolId, runId: run._id }),
                            async (res) => {
                              setNotice(t("financeMore.payroll.regeneratedToast", {
                                recomputed: res?.recomputed ?? 0, kept: res?.kept ?? 0,
                                added: res?.added ?? 0, removed: res?.removed ?? 0,
                              }));
                              await loadDetail(run._id);
                            }),
                        )} />
                    )}
                    {isDraft && (
                      <Btn small tone="secondary" icon="add" label={t("financeMore.payroll.addLine")}
                        disabled={offline} onPress={() => setEditing("new")} />
                    )}
                    {isDraft && reviewState !== "open" && (
                      <Btn small tone="secondary" icon="send"
                        label={reviewState === "closed" ? t("financeMore.review.sendAgain") : t("financeMore.review.send")}
                        disabled={offline || includedCount === 0} busy={busy === "review"}
                        onPress={() => ask(
                          t("financeMore.review.sendTitle"), t("financeMore.review.sendBody"),
                          t("financeMore.review.send"),
                          () => act("review", t("financeMore.review.send"),
                            () => PayrollService.sendForReview({ schoolId, runId: run._id }),
                            async (res) => {
                              setNotice(t("financeMore.review.sentToast", { count: res?.staff ?? 0, days: res?.days ?? 0 }));
                              await loadDetail(run._id);
                            }),
                        )} />
                    )}
                    {reviewState === "open" && isDraft && (
                      <Btn small tone="secondary" icon="lock-closed" label={t("financeMore.review.closeEarly")}
                        disabled={offline || openQueries > 0} busy={busy === "closeReview"}
                        onPress={() => ask(
                          t("financeMore.review.closeTitle"), t("financeMore.review.closeBody"),
                          t("financeMore.review.closeEarly"),
                          () => act("closeReview", t("financeMore.review.closeEarly"),
                            () => PayrollService.closeReview({ schoolId, runId: run._id }),
                            async () => {
                              setNotice(t("financeMore.review.closedToast"));
                              await loadDetail(run._id);
                            }),
                        )} />
                    )}
                    {(isDraft || run.status === "approved") && (
                      <Btn small icon="checkmark-done" label={t("financeMore.payroll.confirmRun")}
                        disabled={offline || includedCount === 0 || !!reviewHold}
                        onPress={() => setConfirmOpen(true)} />
                    )}
                    {run.status === "confirmed" && !adjustment && (
                      <Btn small tone="secondary" icon="add-circle-outline" label={t("financeMore.payroll.addAdjustment")}
                        disabled={offline} busy={busy === "adjust"}
                        onPress={() => ask(
                          t("financeMore.payroll.adjustmentTitle"), t("financeMore.payroll.adjustmentBody"),
                          t("financeMore.payroll.addAdjustment"),
                          () => act("adjust", t("financeMore.payroll.addAdjustment"),
                            () => PayrollService.createAdjustment({ schoolId, runId: run._id }),
                            async (res) => {
                              const next = res?.run?._id;
                              if (next) open(next);
                              setNotice(t("financeMore.payroll.adjustmentCreated"));
                            }),
                        )} />
                    )}
                    {run.status === "confirmed" && (
                      <Btn small tone="danger" icon="arrow-undo" label={t("financeMore.payroll.reverseRun")}
                        disabled={offline} onPress={() => { setReason(""); setReverseOpen(true); }} />
                    )}
                    {(isDraft || run.status === "approved") && (
                      <Btn small tone="ghost" icon="trash-outline" label={t("financeMore.payroll.discard")}
                        disabled={offline} busy={busy === "discard"}
                        onPress={() => ask(
                          t("financeMore.payroll.discardTitle"), t("financeMore.payroll.discardBody"),
                          t("financeMore.payroll.discard"),
                          () => act("discard", t("financeMore.payroll.discard"),
                            () => PayrollService.discardRun({ schoolId, runId: run._id }),
                            async () => {
                              close();
                              setNotice(t("financeMore.payroll.discardedToast"));
                            }),
                          true,
                        )} />
                    )}
                  </View>
                )}

                {canAct && (isDraft || run.status === "approved") && !!reviewHold && (
                  <Notice tone="info" icon="time-outline" text={reviewHold} />
                )}

                {(run.status === "draft" || adjustment) && run.status !== "reversed" && (
                  <Notice
                    tone="warning"
                    text={[
                      run.status === "draft" ? t("financeMore.payroll.draftNotice") : null,
                      adjustment ? t("financeMore.payroll.adjustmentNotice") : null,
                    ].filter(Boolean).join(" ")}
                  />
                )}
                {reviewState !== "none" && run.status !== "reversed" && (
                  <Notice
                    tone={reviewState === "open" || openQueries > 0 ? "info" : "success"}
                    icon="chatbubbles-outline"
                    text={[
                      reviewState === "open"
                        ? t("financeMore.review.openNotice", { date: formatDateTime(run.reviewDeadline) })
                        : t("financeMore.review.closedNotice", { date: formatDateTime(run.reviewClosedAt ?? run.reviewDeadline) }),
                      openQueries > 0
                        ? t("financeMore.review.openQueries", { count: openQueries })
                        : queries.length > 0 ? t("financeMore.review.allAnswered") : t("financeMore.review.noQueries"),
                    ].join(" ")}
                  />
                )}
                {run.status === "reversed" && (
                  <Notice
                    tone="error"
                    text={t("financeMore.payroll.reversedNotice", {
                      date: formatDateTime(run.reversedAt),
                      reason: run.reversalReason ?? "—",
                    })}
                  />
                )}

                <View style={styles.figures}>
                  <Figure label={t("financeMore.payroll.staffLabel")} value={formatNumber(run.staffCount ?? 0)} />
                  <Figure label={t("financeMore.payroll.gross")} value={formatMoney(run.totalGross)} />
                  <Figure label={t("financeMore.payroll.deductions")} value={formatMoney(run.totalDeductions)} tone={SEMANTIC.error.text} />
                  <Figure label={t("financeMore.payroll.net")} value={formatMoney(run.totalNet)} tone={SEMANTIC.success.text} />
                </View>

                {payslips.length === 0 ? (
                  <Text style={styles.empty}>{t("financeMore.payroll.noLines")}</Text>
                ) : (
                  payslips.map((p) => (
                    <LineCard
                      key={p._id}
                      p={p}
                      queries={queriesByLine.get(String(p._id)) ?? []}
                      isDraft={isDraft}
                      canAct={canAct}
                      online={isOnline}
                      busy={busy}
                      onEdit={setEditing}
                      onToggleExcluded={(line) => act("exclude", t("financeMore.payroll.exclude"),
                        () => PayrollService.setLineExcluded({
                          schoolId, runId: run._id, lineId: line._id, excluded: !line.excluded,
                        }),
                        () => loadDetail(run._id))}
                      onRespond={(query, decision) => setResponding({ query, decision })}
                    />
                  ))
                )}
              </>
            )}
          </>
        )}
      </ScrollView>

      {/* ── Generate ───────────────────────────────────────────────────── */}
      <Sheet
        open={genOpen}
        title={t("financeMore.payroll.generate")}
        onClose={() => setGenOpen(false)}
        footer={
          <>
            <Btn tone="secondary" label={t("common.cancel")} onPress={() => setGenOpen(false)} />
            <Btn
              label={t("financeMore.payroll.generate")}
              disabled={!month}
              busy={busy === "generate"}
              onPress={() => act("generate", t("financeMore.payroll.generate"),
                () => PayrollService.generateRun({ schoolId, periodMonth: month }),
                async (res) => {
                  setGenOpen(false);
                  if (res?.run?._id) open(res.run._id);
                  setNotice(t("financeMore.payroll.generated"));
                })}
            />
          </>
        }
      >
        <Field label={t("financeMore.payroll.month")} required>
          <View style={styles.monthRow}>
            <TouchableOpacity
              onPress={() => setMonth((m) => shiftMonth(m, -1))}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t("financeMore.payroll.prevMonth")}
            >
              <Ionicons name="chevron-back-circle-outline" size={30} color={FC.primary} />
            </TouchableOpacity>
            <Text style={styles.monthText}>{formatMonth(month)}</Text>
            <TouchableOpacity
              onPress={() => setMonth((m) => shiftMonth(m, 1))}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t("financeMore.payroll.nextMonth")}
            >
              <Ionicons name="chevron-forward-circle-outline" size={30} color={FC.primary} />
            </TouchableOpacity>
          </View>
        </Field>
        <Text style={ui.body}>{t("financeMore.payroll.draftNotice")}</Text>
      </Sheet>

      {/* ── Confirm and pay ────────────────────────────────────────────── */}
      <Sheet
        open={confirmOpen && !!run}
        title={t("financeMore.payroll.confirmTitle")}
        onClose={() => setConfirmOpen(false)}
        footer={
          <>
            <Btn tone="secondary" label={t("common.cancel")} onPress={() => setConfirmOpen(false)} />
            <Btn
              label={t("financeMore.payroll.confirmRun")}
              busy={busy === "confirm"}
              onPress={() => act("confirm", t("financeMore.payroll.confirmRun"),
                () => PayrollService.confirmRun({ schoolId, runId: run._id, method }),
                async () => {
                  setConfirmOpen(false);
                  setNotice(t("financeMore.payroll.confirmedToast"));
                  await loadDetail(run._id);
                })}
            />
          </>
        }
      >
        <Text style={ui.body}>{t("financeMore.payroll.confirmBody")}</Text>
        {run && (
          <View style={styles.confirmBox}>
            <Text style={styles.confirmHead}>{t("financeMore.payroll.confirmTotals")}</Text>
            <View style={styles.kv}><Text style={styles.k}>{t("financeMore.payroll.staffLabel")}</Text><Text style={styles.v}>{formatNumber(run.staffCount ?? 0)}</Text></View>
            <View style={styles.kv}><Text style={styles.k}>{t("financeMore.payroll.gross")}</Text><Text style={styles.v}>{formatMoney(run.totalGross)}</Text></View>
            <View style={styles.kv}><Text style={styles.k}>{t("financeMore.payroll.deductions")}</Text><Text style={styles.v}>{formatMoney(run.totalDeductions)}</Text></View>
            <View style={styles.kv}><Text style={[styles.k, styles.strong]}>{t("financeMore.payroll.net")}</Text><Text style={[styles.v, styles.strong]}>{formatMoney(run.totalNet)}</Text></View>
            {excludedCount > 0 && (
              <Text style={styles.warnText}>{t("financeMore.payroll.confirmExcluded", { count: excludedCount })}</Text>
            )}
          </View>
        )}
        <Field label={t("financeMore.payroll.method")} required>
          <View style={ui.chips}>
            {METHODS.map((m) => (
              <Chip key={m} label={t(`method.${m}`)} selected={method === m} onPress={() => setMethod(m)} />
            ))}
          </View>
        </Field>
      </Sheet>

      {/* ── Reverse ────────────────────────────────────────────────────── */}
      <Sheet
        open={reverseOpen && !!run}
        title={t("financeMore.payroll.reverseTitle")}
        onClose={() => setReverseOpen(false)}
        footer={
          <>
            <Btn tone="secondary" label={t("common.cancel")} onPress={() => setReverseOpen(false)} />
            <Btn
              tone="danger"
              label={t("financeMore.payroll.reverseRun")}
              disabled={!reason.trim()}
              busy={busy === "reverse"}
              onPress={() => act("reverse", t("financeMore.payroll.reverseRun"),
                () => PayrollService.reverseRun({ schoolId, runId: run._id, reason: reason.trim() }),
                async () => {
                  setReverseOpen(false);
                  setReason("");
                  setNotice(t("financeMore.payroll.reversedToast"));
                  await loadDetail(run._id);
                })}
            />
          </>
        }
      >
        <Text style={ui.body}>{t("financeMore.payroll.reverseBody")}</Text>
        <Field label={t("financeMore.payroll.reverseReason")} required>
          <TextInput
            style={[ui.input, ui.multiline]}
            value={reason}
            onChangeText={setReason}
            multiline
            accessibilityLabel={t("financeMore.payroll.reverseReason")}
          />
        </Field>
      </Sheet>

      {/* ── Edit / add a line ──────────────────────────────────────────── */}
      <PayslipLineSheet
        open={editing !== null && !!run}
        line={editing === "new" ? null : editing}
        isAdjustment={adjustment}
        staffOptions={staff.filter((s) => !onRun.has(String(s._id)))}
        saving={busy === "line"}
        onClose={() => setEditing(null)}
        onSave={(patch, userId) => act("line", t("financeMore.payroll.editLineTitle"),
          () => (editing && editing !== "new"
            ? PayrollService.editLine({ schoolId, runId: run._id, lineId: editing._id, patch })
            : PayrollService.addLine({ schoolId, runId: run._id, userId, patch })),
          async () => {
            setEditing(null);
            setNotice(t("financeMore.payroll.lineSaved"));
            await loadDetail(run._id);
          })}
      />

      {/* ── Answer a query ─────────────────────────────────────────────── */}
      <RespondSheet
        query={run ? responding?.query ?? null : null}
        decision={responding?.decision ?? "accept"}
        addsPeriods={respondingLine?.payType === "hourly" && responding?.query.kind !== "other"}
        saving={busy === "respond"}
        onClose={() => setResponding(null)}
        onSubmit={(body) => act("respond", body.decision === "reject" ? t("financeMore.query.rejectTitle") : t("financeMore.query.acceptTitle"),
          () => PayrollService.respondToQuery({
            schoolId, runId: run._id, queryId: responding.query._id, body,
          }),
          async () => {
            setResponding(null);
            setNotice(t("financeMore.query.answeredToast"));
            await loadDetail(run._id);
          })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: FC.canvas },
  centre: { flex: 1, alignItems: "center", justifyContent: "center" },

  header: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10,
    backgroundColor: FC.surface, borderBottomWidth: 1, borderBottomColor: FC.line,
  },
  title:      { fontSize: 16, fontWeight: "700", color: FC.ink },
  subtitle:   { marginTop: 1, fontSize: 11, color: FC.inkMuted },
  headerIcon: { marginRight: 0 },

  body: { padding: 16, gap: 12, paddingBottom: 40 },

  card: {
    backgroundColor: ACCENT.teal.wash, borderRadius: 12, gap: 8,
    borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 14, paddingVertical: 12,
    borderLeftWidth: 3, borderLeftColor: ACCENT.teal.base,
  },
  runRow:    { flexDirection: "row", alignItems: "center", gap: 10 },
  runMonth:  { fontSize: 14, fontWeight: "700", color: FC.ink },
  runMeta:   { marginTop: 2, fontSize: 11, color: FC.inkMuted, fontVariant: ["tabular-nums"] },
  netFigure: { color: ACCENT.teal.deep, fontWeight: "700" },
  badges:    { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  stamp:     { fontSize: 10, color: COLORS.textSecondary },

  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },

  figures: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  figure: {
    flexBasis: "47%", flexGrow: 1, padding: 12, borderRadius: 10,
    backgroundColor: ACCENT.teal.wash, borderWidth: 1, borderColor: FC.line,
  },
  figureLabel: {
    fontSize: 10, fontWeight: "700", color: FC.inkMuted,
    textTransform: "uppercase", letterSpacing: 0.6,
  },
  figureValue: { marginTop: 4, fontSize: 18, fontWeight: "700", color: ACCENT.teal.deep, fontVariant: ["tabular-nums"] },

  line: {
    backgroundColor: FC.surface, borderRadius: 12, borderWidth: 1, borderColor: FC.line,
    padding: 12, gap: 4,
  },
  lineExcluded: { opacity: 0.6 },
  lineHead:     { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  lineName:     { flex: 1, fontSize: 14, fontWeight: "600", color: FC.ink },
  struck:       { textDecorationLine: "line-through" },
  lineNet:      { fontSize: 14, fontWeight: "700", color: FC.ink, fontVariant: ["tabular-nums"] },
  lineNote:     { fontSize: 11, color: FC.inkFaint },
  lineMeta:     { fontSize: 11, color: FC.inkMuted, fontVariant: ["tabular-nums"] },
  lineActions:  { flexDirection: "row", gap: 8, marginTop: 6 },
  empty:        { fontSize: 12, color: COLORS.textSecondary, paddingVertical: 8 },

  monthRow:  { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  monthText: { flex: 1, textAlign: "center", fontSize: 16, fontWeight: "700", color: FC.ink },

  confirmBox: {
    borderWidth: 1, borderColor: FC.line, borderRadius: 10, backgroundColor: FC.canvas,
    padding: 12, gap: 4,
  },
  confirmHead: { fontSize: 13, fontWeight: "600", color: FC.ink, marginBottom: 4 },
  kv:       { flexDirection: "row", justifyContent: "space-between" },
  k:        { fontSize: 13, color: FC.inkMuted },
  v:        { fontSize: 13, color: FC.ink, fontVariant: ["tabular-nums"] },
  strong:   { fontWeight: "700", color: FC.ink },
  warnText: { marginTop: 6, fontSize: 12, color: SEMANTIC.warning.text },
});
