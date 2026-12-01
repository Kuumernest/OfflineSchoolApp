// app/teacher/payroll/index.js
//
// My pay — the signed-in staff member's own payroll lines, and the queries
// they raise while the bursar has a draft out for review.
//
// Opens from the cache with no signal (and says when it was fetched). A query
// raised offline waits in the outbox and is shown as "waiting to send" until a
// fetch shows the server holds it. Withdrawing needs a connection.

import React, { useState, useCallback, useMemo } from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput,
  ActivityIndicator, RefreshControl, StatusBar, Alert,
  KeyboardAvoidingView, Platform,
} from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import MyPayroll          from "../../../src/services/myPayroll.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { formatMoney, formatMonth, formatDateShort, formatDateTime }
  from "../../../src/i18n/format";
import { useNeedsInternet } from "../../../src/hooks/useNeedsInternet";
import { useScreenInsets } from "../../../src/hooks/useScreenInsets";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, EmptyState, Badge } from "../../../src/components/Tinted";

const RUN_TONE = { draft: "warning", approved: "info", confirmed: "success", reversed: "error" };
const QUERY_TONE = { open: "info", accepted: "success", rejected: "error", withdrawn: "warning" };
const KINDS = ["marked_absent", "replacement", "other"];
const KIND_KEY = {
  marked_absent: "myPay.kindMarkedAbsent",
  replacement:   "myPay.kindReplacement",
  other:         "myPay.kindOther",
};
const QUERY_STATUS_KEY = {
  open:      "myPay.qOpen",
  accepted:  "myPay.qAccepted",
  rejected:  "myPay.qRejected",
  withdrawn: "myPay.qWithdrawn",
};
const SERVER_CODES = {
  REVIEW_CLOSED:    "myPay.errReviewClosed",
  NOT_FOUND:        "myPay.errNotFound",
  ALREADY_ANSWERED: "myPay.errAlreadyAnswered",
};
const MAX_PERIODS = 20;

const lineLabel = (t, run) =>
  run?.adjustmentNo > 0
    ? t("payroll.adjustmentLabel", { month: formatMonth(run.periodMonth), n: run.adjustmentNo })
    : formatMonth(run?.periodMonth);

/** Days of a "YYYY-MM" month as YYYY-MM-DD strings. */
const daysOf = (periodMonth) => {
  const [y, m] = String(periodMonth || "").split("-").map(Number);
  if (!y || !m) return [];
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return Array.from({ length: n }, (_, i) => `${y}-${mm}-${String(i + 1).padStart(2, "0")}`);
};

/** One line of what a query is about: kind, date, period, colleague. */
const querySummary = (t, q, periodName, colleagueName) => {
  const bits = [t(KIND_KEY[q.kind] ?? "myPay.kindOther")];
  if (q.date) bits.push(formatDateShort(q.date));
  if (periodName) bits.push(periodName);
  if (q.kind !== "other" && q.periods) bits.push(t("myPay.periodsCount", { count: q.periods }));
  if (colleagueName) bits.push(t("myPay.replacing", { name: colleagueName }));
  return bits.join(" · ");
};

// ─────────────────────────────────────────────────────────────────────────────
// PIECES (module scope: a component defined inside the screen remounts on
// every keystroke)
// ─────────────────────────────────────────────────────────────────────────────

function Chip({ label, selected, onPress }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.chip, selected && styles.chipOn]}
      activeOpacity={0.75}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text style={[styles.chipText, selected && styles.chipTextOn]}>{label}</Text>
    </TouchableOpacity>
  );
}

function MoneyRow({ label, amount, strong, negative }) {
  return (
    <View style={styles.moneyRow}>
      <Text style={[styles.moneyLabel, strong && styles.moneyStrong]}>{label}</Text>
      <Text style={[styles.moneyValue, strong && styles.netFigure, negative && styles.negative]}>
        {negative && amount ? "− " : ""}{formatMoney(amount)}
      </Text>
    </View>
  );
}

function QueryRow({ q, t, online, busy, onWithdraw }) {
  return (
    <View style={styles.query}>
      <View style={styles.queryHead}>
        <Text style={styles.queryTitle}>
          {querySummary(t, q, q.periodName, q.replacedUserName)}
        </Text>
        <Badge tone={QUERY_TONE[q.status] ?? "info"} label={t(QUERY_STATUS_KEY[q.status] ?? "myPay.qOpen")} />
      </View>
      {!!q.message && <Text style={styles.queryMsg}>{q.message}</Text>}
      {!!q.response && (
        <View style={styles.response}>
          <Text style={styles.responseLabel}>{t("myPay.bursarReply")}</Text>
          <Text style={styles.responseText}>{q.response}</Text>
          {!!q.respondedAt && (
            <Text style={styles.stamp}>{formatDateTime(q.respondedAt)}</Text>
          )}
        </View>
      )}
      {q.status === "accepted" && q.periodsAdded > 0 && (
        <Text style={styles.added}>{t("myPay.periodsAdded", { count: q.periodsAdded })}</Text>
      )}
      {q.status === "open" && (
        <View style={styles.queryActions}>
          {!online && <Text style={styles.stamp}>{t("myPay.withdrawNeedsSignal")}</Text>}
          <TouchableOpacity
            onPress={() => onWithdraw(q)}
            disabled={!online || busy}
            style={[styles.linkBtn, (!online || busy) && styles.disabled]}
            accessibilityRole="button"
          >
            <Text style={styles.linkBtnText}>{t("myPay.withdraw")}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

function PendingRow({ p, t, options, onDismiss }) {
  const period = options.periods.find((x) => String(x._id) === String(p.body.periodId));
  const colleague = options.colleagues.find((x) => String(x._id) === String(p.body.replacedUserId));
  const failed = p.state === "failed";
  return (
    <View style={[styles.query, styles.pending]}>
      <View style={styles.queryHead}>
        <Text style={styles.queryTitle}>
          {querySummary(t, p.body, period?.name, colleague?.name)}
        </Text>
        <Badge
          tone={failed ? "error" : "warning"}
          icon={failed ? "alert-circle-outline" : "cloud-upload-outline"}
          label={failed ? t("myPay.notAccepted") : p.state === "sent" ? t("myPay.sentRefresh") : t("myPay.waiting")}
        />
      </View>
      {!!p.body.message && <Text style={styles.queryMsg}>{p.body.message}</Text>}
      {failed && (
        <>
          <Text style={styles.errorText}>{p.error || t("myPay.notAcceptedHint")}</Text>
          <TouchableOpacity onPress={() => onDismiss(p)} style={styles.linkBtn} accessibilityRole="button">
            <Text style={styles.linkBtnText}>{t("common.dismiss")}</Text>
          </TouchableOpacity>
        </>
      )}
    </View>
  );
}

function QueryForm({ t, run, lineId, options, onDone, onCancel, describeError }) {
  const [kind, setKind]         = useState("marked_absent");
  const [date, setDate]         = useState("");
  const [periodId, setPeriodId] = useState("");
  const [periods, setPeriods]   = useState(1);
  const [colleague, setColleague] = useState("");
  const [search, setSearch]     = useState("");
  const [message, setMessage]   = useState("");
  const [error, setError]       = useState("");
  const [busy, setBusy]         = useState(false);

  const days = useMemo(() => daysOf(run.periodMonth), [run.periodMonth]);
  const isPeriodKind = kind !== "other";
  const colleagues = useMemo(() => {
    const s = search.trim().toLowerCase();
    const list = options.colleagues ?? [];
    return s ? list.filter((c) => String(c.name ?? "").toLowerCase().includes(s)) : list;
  }, [options.colleagues, search]);

  const submit = async () => {
    setError("");
    if (isPeriodKind && !date) return setError(t("myPay.errDate"));
    if (kind === "replacement" && !colleague) return setError(t("myPay.errColleague"));
    if (kind === "other" && !message.trim()) return setError(t("myPay.errMessage"));

    const body = { kind, message: message.trim() };
    if (isPeriodKind) {
      body.date = date;
      body.periods = periods;
      if (periodId) body.periodId = periodId;
      if (kind === "replacement") body.replacedUserId = colleague;
    } else if (date) {
      body.date = date;
    }

    setBusy(true);
    try {
      const res = await MyPayroll.raiseQuery(lineId, body);
      onDone(res);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.form}>
      <Text style={styles.formTitle}>{t("myPay.raise")}</Text>

      <Text style={styles.fieldLabel}>{t("myPay.kindLabel")}</Text>
      <View style={styles.chipRow}>
        {KINDS.map((k) => (
          <Chip key={k} label={t(KIND_KEY[k])} selected={kind === k} onPress={() => setKind(k)} />
        ))}
      </View>

      <Text style={styles.fieldLabel}>
        {t(isPeriodKind ? "myPay.dayLabel" : "myPay.dayLabelOptional", { month: formatMonth(run.periodMonth) })}
      </Text>
      <View style={styles.dayGrid}>
        {days.map((d) => (
          <TouchableOpacity
            key={d}
            onPress={() => setDate(date === d ? "" : d)}
            style={[styles.day, date === d && styles.chipOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: date === d }}
          >
            <Text style={[styles.dayText, date === d && styles.chipTextOn]}>{Number(d.slice(8))}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {isPeriodKind && (
        <>
          <Text style={styles.fieldLabel}>{t("myPay.periodLabel")}</Text>
          {options.periods.length === 0 ? (
            <Text style={styles.hint}>{t("myPay.noPeriods")}</Text>
          ) : (
            <View style={styles.chipRow}>
              <Chip label={t("myPay.anyPeriod")} selected={!periodId} onPress={() => setPeriodId("")} />
              {options.periods.map((p) => (
                <Chip
                  key={p._id}
                  label={p.name}
                  selected={String(periodId) === String(p._id)}
                  onPress={() => setPeriodId(String(p._id))}
                />
              ))}
            </View>
          )}

          <Text style={styles.fieldLabel}>{t("myPay.periodsLabel")}</Text>
          <View style={styles.stepper}>
            <TouchableOpacity
              onPress={() => setPeriods((n) => Math.max(1, n - 1))}
              disabled={periods <= 1}
              style={[styles.stepBtn, periods <= 1 && styles.disabled]}
              accessibilityRole="button"
              accessibilityLabel={t("myPay.fewer")}
            >
              <Ionicons name="remove" size={18} color={COLORS.text} />
            </TouchableOpacity>
            <Text style={styles.stepValue}>{t("myPay.periodsCount", { count: periods })}</Text>
            <TouchableOpacity
              onPress={() => setPeriods((n) => Math.min(MAX_PERIODS, n + 1))}
              disabled={periods >= MAX_PERIODS}
              style={[styles.stepBtn, periods >= MAX_PERIODS && styles.disabled]}
              accessibilityRole="button"
              accessibilityLabel={t("myPay.more")}
            >
              <Ionicons name="add" size={18} color={COLORS.text} />
            </TouchableOpacity>
          </View>
        </>
      )}

      {kind === "replacement" && (
        <>
          <Text style={styles.fieldLabel}>{t("myPay.colleagueLabel")}</Text>
          {(options.colleagues ?? []).length === 0 ? (
            <Text style={styles.hint}>{t("myPay.noColleagues")}</Text>
          ) : (
            <>
              <TextInput
                style={styles.input}
                value={search}
                onChangeText={setSearch}
                placeholder={t("myPay.colleagueSearch")}
                placeholderTextColor={COLORS.textSubtle}
              />
              <View style={styles.chipRow}>
                {colleagues.slice(0, 40).map((c) => (
                  <Chip
                    key={c._id}
                    label={c.name}
                    selected={String(colleague) === String(c._id)}
                    onPress={() => setColleague(String(c._id))}
                  />
                ))}
              </View>
            </>
          )}
        </>
      )}

      <Text style={styles.fieldLabel}>
        {t(kind === "other" ? "myPay.messageRequired" : "myPay.messageOptional")}
      </Text>
      <TextInput
        style={[styles.input, styles.textarea]}
        value={message}
        onChangeText={setMessage}
        multiline
        maxLength={1000}
        placeholder={t("myPay.messagePlaceholder")}
        placeholderTextColor={COLORS.textSubtle}
      />

      {!!error && <Text style={styles.errorText}>{error}</Text>}

      <View style={styles.formActions}>
        <TouchableOpacity onPress={onCancel} style={styles.secondaryBtn} disabled={busy} accessibilityRole="button">
          <Text style={styles.secondaryBtnText}>{t("common.cancel")}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={submit}
          style={[styles.primaryBtn, busy && styles.disabled]}
          disabled={busy}
          accessibilityRole="button"
        >
          {busy
            ? <ActivityIndicator color={COLORS.onPrimary} />
            : <Text style={styles.primaryBtnText}>{t("myPay.send")}</Text>}
        </TouchableOpacity>
      </View>
    </View>
  );
}

function LineCard({
  item, t, pending, options, online, formOpen, withdrawingId,
  onOpenForm, onCloseForm, onRaised, onWithdraw, onDismiss, describeError,
}) {
  const { run, line } = item;
  const queries = item.queries ?? [];
  const canRaise = MyPayroll.canRaise(run);
  const reviewClosed = run.status === "draft" && run.reviewState === "closed";
  const allowances = line.allowances ?? [];
  const deductions = line.deductions ?? [];

  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.month} numberOfLines={1}>{lineLabel(t, run)}</Text>
          <Text style={styles.meta} numberOfLines={1}>
            {line.payslipNo
              ? t("myPay.payslipNo", { no: line.payslipNo })
              : t("payroll.pendingNumber")}
            {line.paidAt ? ` · ${t("myPay.paidOn", { date: formatDateShort(line.paidAt) })}` : ""}
          </Text>
        </View>
        <Badge tone={RUN_TONE[run.status] ?? "info"} label={t(`payroll.${run.status}`)} />
      </View>

      {canRaise && (
        <View style={styles.reviewOpen}>
          <Ionicons name="time-outline" size={16} color={SEMANTIC.info.icon} />
          <Text style={styles.reviewOpenText}>
            {run.reviewDeadline
              ? t("myPay.reviewOpen", { deadline: formatDateTime(run.reviewDeadline) })
              : t("myPay.reviewOpenNoDeadline")}
          </Text>
        </View>
      )}
      {reviewClosed && (
        <View style={styles.reviewClosed}>
          <Ionicons name="lock-closed-outline" size={15} color={SEMANTIC.warning.icon} />
          <Text style={styles.reviewClosedText}>{t("myPay.reviewClosed")}</Text>
        </View>
      )}

      {line.excluded && (
        <View style={styles.reviewClosed}>
          <Ionicons name="remove-circle-outline" size={15} color={SEMANTIC.warning.icon} />
          <Text style={styles.reviewClosedText}>{t("myPay.excluded")}</Text>
        </View>
      )}

      <View style={styles.money}>
        <MoneyRow label={t("myPay.base")} amount={line.baseAmount} />
        {line.payType === "hourly" && line.hourlyRate != null && (
          <Text style={styles.hoursLine}>
            {line.periodsTaught != null
              ? t("payroll.periodsLine", { count: line.periodsTaught, rate: formatMoney(line.hourlyRate) })
              : t("payroll.hoursLine", { hours: line.hoursWorked ?? 0, rate: formatMoney(line.hourlyRate) })}
          </Text>
        )}
        {allowances.map((a, i) => (
          <MoneyRow key={`a${a.code ?? i}`} label={a.label || a.code} amount={a.amount} />
        ))}
        {deductions.map((d, i) => (
          <MoneyRow key={`d${d.code ?? i}`} label={d.label || d.code} amount={d.amount} negative />
        ))}
        <MoneyRow label={t("myPay.gross")} amount={line.gross} />
        {line.totalDeductions > 0 && (
          <MoneyRow label={t("myPay.totalDeductions")} amount={line.totalDeductions} negative />
        )}
        <MoneyRow label={t("myPay.net")} amount={line.net} strong />
      </View>

      {(queries.length > 0 || pending.length > 0) && (
        <View style={styles.queries}>
          <Text style={styles.sectionLabel}>{t("myPay.queriesTitle")}</Text>
          {queries.map((q) => (
            <QueryRow
              key={q._id}
              q={q}
              t={t}
              online={online}
              busy={withdrawingId === q._id}
              onWithdraw={onWithdraw}
            />
          ))}
          {pending.map((p) => (
            <PendingRow key={p.clientId} p={p} t={t} options={options} onDismiss={onDismiss} />
          ))}
        </View>
      )}

      {canRaise && !formOpen && (
        <TouchableOpacity style={styles.raiseBtn} onPress={onOpenForm} accessibilityRole="button">
          <Ionicons name="chatbox-ellipses-outline" size={16} color={ACCENT.teal.solid} />
          <Text style={styles.raiseBtnText}>{t("myPay.raise")}</Text>
        </TouchableOpacity>
      )}
      {canRaise && formOpen && (
        <QueryForm
          t={t}
          run={run}
          lineId={line._id}
          options={options}
          onCancel={onCloseForm}
          onDone={onRaised}
          describeError={describeError}
        />
      )}
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SCREEN
// ─────────────────────────────────────────────────────────────────────────────

export default function MyPayScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const { isOnline, failureText } = useNeedsInternet();
  const pad = useScreenInsets({ top: 14, bottom: 0 });

  const [items, setItems]         = useState([]);
  const [fetchedAt, setFetchedAt] = useState(null);
  const [pending, setPending]     = useState([]);
  const [options, setOptions]     = useState({ periods: [], colleagues: [] });
  const [loading, setLoading]     = useState(true);
  const [refreshing, setRefresh]  = useState(false);
  const [stale, setStale]         = useState(false);
  const [formLine, setFormLine]   = useState(null);
  const [withdrawingId, setWithdrawing] = useState(null);

  const readLocal = useCallback(async () => {
    const cached = await MyPayroll.listCached();
    setItems(cached.items);
    setFetchedAt(cached.fetchedAt);
    setPending(await MyPayroll.listPending());
    setOptions(await MyPayroll.cachedFormOptions());
  }, []);

  const load = useCallback(async () => {
    // Cache first, so something is on screen before the network is tried.
    await readLocal().catch(() => {});
    try {
      await MyPayroll.pull();
      setStale(false);
    } catch {
      setStale(true);
    }
    await MyPayroll.pullFormOptions().catch(() => {});
    await readLocal().catch(() => {});
  }, [readLocal]);

  useFocusEffect(useCallback(() => {
    let alive = true;
    (async () => {
      try { await load(); } finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, [load]));

  const refresh = useCallback(async () => {
    setRefresh(true);
    try { await load(); } finally { setRefresh(false); }
  }, [load]);

  const describeError = useCallback((err) => {
    const code = err?.response?.data?.code;
    if (typeof code === "string" && SERVER_CODES[code]) return t(SERVER_CODES[code]);
    return failureText(err, "myPay.errGeneric");
  }, [t, failureText]);

  const onRaised = useCallback(async (res) => {
    setFormLine(null);
    await readLocal().catch(() => {});
    Alert.alert(
      t("myPay.title"),
      res?.status === "queued" ? t("myPay.queuedNotice") : t("myPay.sentNotice")
    );
  }, [readLocal, t]);

  const doWithdraw = useCallback(async (q) => {
    setWithdrawing(q._id);
    try {
      await MyPayroll.withdrawQuery(q._id);
      await readLocal().catch(() => {});
    } catch (err) {
      Alert.alert(t("myPay.withdraw"), describeError(err));
    } finally {
      setWithdrawing(null);
    }
  }, [readLocal, describeError, t]);

  const onWithdraw = useCallback((q) => {
    Alert.alert(t("myPay.withdrawTitle"), t("myPay.withdrawBody"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("myPay.withdraw"), style: "destructive", onPress: () => doWithdraw(q) },
    ]);
  }, [doWithdraw, t]);

  const onDismiss = useCallback(async (p) => {
    await MyPayroll.dismissPending(p.clientId).catch(() => {});
    await readLocal().catch(() => {});
  }, [readLocal]);

  if (loading) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={ACCENT.teal.solid} />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <StatusBar barStyle="dark-content" />

      <View style={[styles.header, { paddingTop: pad.paddingTop }]}>
        <TouchableOpacity
          onPress={() => router.back()}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t("common.back")}
        >
          <Ionicons name="chevron-back" size={22} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("myPay.title")}</Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {fetchedAt
              ? t("myPay.fetchedAt", { date: formatDateTime(fetchedAt) })
              : t("myPay.subtitle")}
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={ACCENT.teal.solid} />
        }
      >
        {stale && items.length > 0 && (
          <View style={styles.staleBanner}>
            <Ionicons name="cloud-offline-outline" size={15} color={SEMANTIC.warning.text} />
            <Text style={styles.staleText}>{t("myPay.offline")}</Text>
          </View>
        )}

        {items.length === 0 ? (
          <EmptyState
            icon="cash-outline"
            accent="teal"
            title={t("myPay.none")}
            message={stale ? t("myPay.offlineEmpty") : t("myPay.noneHint")}
          />
        ) : (
          items.map((item) => (
            <LineCard
              key={item.line._id}
              item={item}
              t={t}
              pending={pending.filter((p) => String(p.lineId) === String(item.line._id))}
              options={options}
              online={isOnline}
              formOpen={formLine === item.line._id}
              withdrawingId={withdrawingId}
              onOpenForm={() => setFormLine(item.line._id)}
              onCloseForm={() => setFormLine(null)}
              onRaised={onRaised}
              onWithdraw={onWithdraw}
              onDismiss={onDismiss}
              describeError={describeError}
            />
          ))
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.page },
  centre: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.page },

  header: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingBottom: 10,
    backgroundColor: COLORS.surface, borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  title:    { fontSize: 16, fontWeight: "700", color: COLORS.text },
  subtitle: { marginTop: 1, fontSize: 11, color: COLORS.textSecondary },

  body: { padding: 16, gap: 12, paddingBottom: 48 },

  staleBanner: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10,
    backgroundColor: SEMANTIC.warning.bg, borderWidth: 1, borderColor: SEMANTIC.warning.box,
  },
  staleText: { flex: 1, fontSize: 12, color: SEMANTIC.warning.text, fontWeight: "500" },

  card: {
    backgroundColor: ACCENT.teal.wash, borderRadius: 12,
    borderWidth: 1, borderColor: COLORS.border, paddingHorizontal: 14, paddingVertical: 12,
    borderLeftWidth: 3, borderLeftColor: ACCENT.teal.base, gap: 10,
  },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  month:    { fontSize: 15, fontWeight: "700", color: COLORS.text },
  meta:     { marginTop: 2, fontSize: 11, color: COLORS.textSecondary },

  reviewOpen: {
    flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: 10,
    backgroundColor: SEMANTIC.info.bg, borderWidth: 1, borderColor: SEMANTIC.info.box,
  },
  reviewOpenText: { flex: 1, fontSize: 12, color: SEMANTIC.info.text, fontWeight: "600" },
  reviewClosed: {
    flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: 10,
    backgroundColor: SEMANTIC.warning.bg, borderWidth: 1, borderColor: SEMANTIC.warning.box,
  },
  reviewClosedText: { flex: 1, fontSize: 12, color: SEMANTIC.warning.text, fontWeight: "500" },

  money:      { borderTopWidth: 1, borderTopColor: COLORS.border, paddingTop: 6 },
  moneyRow:   { flexDirection: "row", justifyContent: "space-between", paddingVertical: 3, gap: 8 },
  moneyLabel: { flex: 1, fontSize: 13, color: COLORS.textSecondary },
  moneyStrong:{ color: COLORS.text, fontWeight: "700" },
  moneyValue: { fontSize: 13, color: COLORS.text, fontVariant: ["tabular-nums"] },
  netFigure:  { color: ACCENT.teal.deep, fontWeight: "700", fontSize: 14 },
  negative:   { color: SEMANTIC.error.text },
  hoursLine:  { fontSize: 11, color: COLORS.textSecondary, marginBottom: 2 },

  queries:      { borderTopWidth: 1, borderTopColor: COLORS.border, paddingTop: 8, gap: 8 },
  sectionLabel: { fontSize: 12, fontWeight: "700", color: COLORS.textSecondary, textTransform: "uppercase", letterSpacing: 0.4 },
  query: {
    backgroundColor: COLORS.surface, borderRadius: 10, borderWidth: 1, borderColor: COLORS.border,
    padding: 10, gap: 6,
  },
  pending:      { borderStyle: "dashed" },
  queryHead:    { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  queryTitle:   { flex: 1, fontSize: 13, fontWeight: "600", color: COLORS.text },
  queryMsg:     { fontSize: 12, color: COLORS.text },
  response:     { backgroundColor: COLORS.page, borderRadius: 8, padding: 8, gap: 2 },
  responseLabel:{ fontSize: 11, fontWeight: "700", color: COLORS.textSecondary },
  responseText: { fontSize: 12, color: COLORS.text },
  added:        { fontSize: 12, color: SEMANTIC.success.text, fontWeight: "600" },
  queryActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 },
  stamp:        { fontSize: 10, color: COLORS.textSecondary },
  linkBtn:      { alignSelf: "flex-end", paddingVertical: 4, paddingHorizontal: 8 },
  linkBtnText:  { fontSize: 13, fontWeight: "700", color: SEMANTIC.error.text },
  disabled:     { opacity: 0.45 },
  errorText:    { fontSize: 12, color: SEMANTIC.error.text, fontWeight: "500" },

  raiseBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: ACCENT.teal.base,
    backgroundColor: COLORS.surface,
  },
  raiseBtnText: { fontSize: 13, fontWeight: "700", color: ACCENT.teal.solid },

  form: {
    backgroundColor: COLORS.surface, borderRadius: 10, borderWidth: 1, borderColor: COLORS.border,
    padding: 12, gap: 8,
  },
  formTitle:  { fontSize: 14, fontWeight: "700", color: COLORS.text },
  fieldLabel: { marginTop: 4, fontSize: 12, fontWeight: "600", color: COLORS.textSecondary },
  hint:       { fontSize: 12, color: COLORS.textSecondary },
  chipRow:    { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    paddingHorizontal: 10, paddingVertical: 7, borderRadius: 16,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.page,
  },
  chipOn:     { backgroundColor: ACCENT.teal.solid, borderColor: ACCENT.teal.solid },
  chipText:   { fontSize: 12, color: COLORS.text },
  chipTextOn: { color: COLORS.onPrimary, fontWeight: "700" },
  dayGrid:    { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  day: {
    width: 38, height: 34, borderRadius: 8, alignItems: "center", justifyContent: "center",
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.page,
  },
  dayText:    { fontSize: 12, color: COLORS.text, fontVariant: ["tabular-nums"] },
  stepper:    { flexDirection: "row", alignItems: "center", gap: 12 },
  stepBtn: {
    width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center",
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.page,
  },
  stepValue:  { minWidth: 90, textAlign: "center", fontSize: 13, fontWeight: "600", color: COLORS.text },
  input: {
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, backgroundColor: COLORS.page,
    paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, color: COLORS.text,
  },
  textarea:   { minHeight: 70, textAlignVertical: "top" },
  formActions:{ flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 4 },
  secondaryBtn: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: COLORS.border },
  secondaryBtnText: { fontSize: 13, fontWeight: "600", color: COLORS.text },
  primaryBtn: {
    minWidth: 110, alignItems: "center", paddingHorizontal: 14, paddingVertical: 10,
    borderRadius: 10, backgroundColor: ACCENT.teal.solid,
  },
  primaryBtnText: { fontSize: 13, fontWeight: "700", color: COLORS.onPrimary },
});
