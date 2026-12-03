// mobile/app/admin/approvals/index.js
//
// What is waiting for a second signature. The phone's copy of the web's
// web/src/pages/approvals/index.tsx.
//
// One screen, two readings, and the server decides which one you get
// (backend/src/routes/approvals.routes.js:65-80):
//
//   An administrator (approvals.decide) sees the school's queue with Approve
//   and Reject on each row.
//   A bursar (approvals.view only) sees the requests they raised, with a
//   status and the option to withdraw one — and no Approve button, because
//   the API refuses a decision on your own request.
//
// The "Everything" filter is the history, which is what makes this the audit
// trail rather than an inbox. Decided rows are immutable server-side.
//
// Online only: nothing is cached or queued (src/services/approvals.service.js).

import { useCallback, useEffect, useState } from "react";
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator,
  Alert, RefreshControl, Modal, TextInput, KeyboardAvoidingView, Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import ApprovalsService, { APPROVAL_FILTERS } from "../../../src/services/approvals.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { formatMoney, formatDate } from "../../../src/i18n/format";
import { useAuthStore } from "../../../src/store/auth.store";
import { hasPermission } from "../../../src/utils/authHelpers";
import {
  useIsOnline, requireOnline, needsInternetFailureText, isOfflineError, NEEDS_INTERNET_KEY,
} from "../../../src/hooks/useNeedsInternet";
import { NeedsInternetNote } from "../../../src/components/NeedsInternetNote";
import { useScreenInsets } from "../../../src/hooks/useScreenInsets";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, EmptyState, Badge } from "../../../src/components/Tinted";

/** approvals.view defaults to FINANCE_ROLES (backend/src/config/permissions.js:158). */
const FINANCE_ROLES = ["super_admin", "school_admin", "bursar"];

/** Same icons as the web's KIND_ICON (web/src/pages/approvals/index.tsx:48). */
const KIND_ICON = {
  expense:   "receipt-outline",
  refund:    "return-down-back-outline",
  waiver:    "cash-outline",
  payroll:   "calendar-outline",
  agreement: "calendar-outline",
};
const KNOWN_KINDS = Object.keys(KIND_ICON);

/** Status → Badge tone, as web STATUS_STYLE. */
const STATUS_TONE = {
  pending:   "warning",
  approved:  "success",
  rejected:  "error",
  cancelled: "info",
};

const kindLabel = (t, kind) =>
  KNOWN_KINDS.includes(kind) ? t(`approvalsM.kind_${kind}`) : String(kind ?? "");

// ─────────────────────────────────────────────────────────────────────────────
// ROW
// ─────────────────────────────────────────────────────────────────────────────

function ApprovalRow({ item: r, myId, canDecide, busy, isOnline, onApprove, onReject, onWithdraw }) {
  const { t } = useTranslation();
  const mine  = String(r.requestedBy ?? "") === String(myId ?? "");
  const what  = r.summary || kindLabel(t, r.kind);
  const tone  = STATUS_TONE[r.status] ?? "info";
  const off   = busy || !isOnline;

  return (
    <View style={styles.row}>
      <View style={styles.rowTop}>
        <Ionicons
          name={KIND_ICON[r.kind] ?? "receipt-outline"}
          size={18}
          color={ACCENT.amber.solid}
          style={styles.rowIcon}
        />
        <View style={styles.rowMain}>
          <Text style={styles.rowTitle}>{what}</Text>
          <Text style={styles.rowMeta}>
            {kindLabel(t, r.kind)}{r.reason ? ` — ${r.reason}` : ""}
          </Text>

          {/* The rule that caught it, as it stood then. */}
          {r.thresholdAtRequest !== null && r.thresholdAtRequest !== undefined && (
            <Text style={styles.rowMeta}>
              {t("approvalsM.threshold", { amount: formatMoney(r.thresholdAtRequest) })}
            </Text>
          )}

          {r.decisionNote ? (
            <Text style={styles.rowNote}>{t("approvalsM.note", { note: r.decisionNote })}</Text>
          ) : null}

          {/* Approved but never carried out — loud on purpose. */}
          {r.applyError ? (
            <View style={styles.applyError}>
              <Ionicons name="warning-outline" size={13} color={SEMANTIC.error.text} />
              <Text style={styles.applyErrorText}>
                {t("approvalsM.notApplied", { error: r.applyError })}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={styles.rowRight}>
          <Text style={styles.amount}>{formatMoney(r.amount)}</Text>
          <Badge
            tone={tone}
            icon={r.status === "pending" ? "time-outline" : undefined}
            label={STATUS_TONE[r.status] ? t(`approvalsM.status_${r.status}`) : String(r.status ?? "")}
            style={styles.badge}
          />
        </View>
      </View>

      <Text style={styles.raised}>
        {t("approvalsM.raisedOn", { date: formatDate(r.requestedAt) })}
        {mine ? ` · ${t("approvalsM.byYou")}` : ""}
      </Text>

      {r.status === "pending" && (
        canDecide && !mine ? (
          <View style={styles.actions}>
            <TouchableOpacity
              style={[styles.btn, styles.btnPrimary, off && styles.btnOff]}
              onPress={() => onApprove(r)}
              disabled={off}
              accessibilityRole="button"
            >
              <Ionicons name="checkmark" size={15} color={COLORS.onPrimary} />
              <Text style={styles.btnPrimaryText}>{t("approvalsM.approve")}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.btn, styles.btnSecondary, off && styles.btnOff]}
              onPress={() => onReject(r)}
              disabled={off}
              accessibilityRole="button"
            >
              <Ionicons name="close" size={15} color={COLORS.text} />
              <Text style={styles.btnSecondaryText}>{t("approvalsM.reject")}</Text>
            </TouchableOpacity>
          </View>
        ) : mine ? (
          <View style={styles.actionsCol}>
            <TouchableOpacity
              style={[styles.btn, styles.btnSecondary, off && styles.btnOff]}
              onPress={() => onWithdraw(r)}
              disabled={off}
              accessibilityRole="button"
            >
              <Ionicons name="arrow-undo-outline" size={15} color={COLORS.text} />
              <Text style={styles.btnSecondaryText}>{t("approvalsM.withdraw")}</Text>
            </TouchableOpacity>
            {/* Said rather than left to be discovered: an administrator who
                raised a request is looking for Approve and needs to know why
                it is not there (web index.tsx:313-322). */}
            {canDecide && <Text style={styles.hint}>{t("approvalsM.cannotDecideOwn")}</Text>}
          </View>
        ) : (
          <Text style={styles.hint}>{t("approvalsM.awaitingOther")}</Text>
        )
      )}
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SCREEN
// ─────────────────────────────────────────────────────────────────────────────

export default function ApprovalsScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const user     = useAuthStore((s) => s.user);
  const schoolId = user?.schoolId ?? "";
  const myId     = user?._id ?? user?.id ?? "";
  const isOnline = useIsOnline();
  const pad      = useScreenInsets({ top: 12, bottom: 24 });
  const allowed  = hasPermission("approvals.view", FINANCE_ROLES);

  const [status,     setStatus]     = useState("pending");
  const [rows,       setRows]       = useState([]);
  const [canDecide,  setCanDecide]  = useState(false);
  const [loading,    setLoading]    = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError,  setLoadError]  = useState(null);
  const [busy,       setBusy]       = useState(false);

  /** The row being rejected, and the reason being typed for it. */
  const [rejecting, setRejecting] = useState(null);
  const [note,      setNote]      = useState("");

  const load = useCallback(async () => {
    if (!schoolId || !allowed) { setLoading(false); return; }
    setLoadError(null);
    try {
      const res = await ApprovalsService.fetchApprovals({ schoolId, status });
      setRows(res.rows);
      setCanDecide(res.canDecide);
    } catch (err) {
      setRows([]);
      setLoadError(
        isOfflineError(err) ? t(NEEDS_INTERNET_KEY) : needsInternetFailureText(t, err, "approvalsM.loadFailed")
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [schoolId, status, allowed, t]);

  useEffect(() => { setLoading(true); load(); }, [load]);

  const decide = useCallback(async (r, approve, reason) => {
    if (!(await requireOnline(t, { title: t("approvalsM.title") }))) return;
    setBusy(true);
    try {
      if (approve) await ApprovalsService.approveRequest({ id: r._id, schoolId });
      else         await ApprovalsService.rejectRequest({ id: r._id, schoolId, note: reason });
      setRejecting(null);
      setNote("");
      Alert.alert(approve ? t("approvalsM.approved") : t("approvalsM.rejected"));
    } catch (err) {
      // Both facts are told when the decision was recorded but did not take
      // effect (web index.tsx:115-131).
      Alert.alert(
        ApprovalsService.decisionWasRecorded(err)
          ? t("approvalsM.recordedNotApplied")
          : t("approvalsM.decisionFailed"),
        needsInternetFailureText(t, err, "approvalsM.decisionFailed"),
      );
    } finally {
      setBusy(false);
      load();
    }
  }, [schoolId, t, load]);

  const confirmApprove = useCallback((r) => {
    Alert.alert(
      t("approvalsM.approveTitle"),
      t("approvalsM.approveBody", { what: r.summary || kindLabel(t, r.kind), amount: formatMoney(r.amount) }),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("approvalsM.approve"), onPress: () => decide(r, true) },
      ],
    );
  }, [decide, t]);

  const withdraw = useCallback((r) => {
    Alert.alert(
      t("approvalsM.withdrawTitle"),
      t("approvalsM.withdrawBody", { what: r.summary || kindLabel(t, r.kind), amount: formatMoney(r.amount) }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("approvalsM.withdraw"),
          style: "destructive",
          onPress: async () => {
            if (!(await requireOnline(t, { title: t("approvalsM.title") }))) return;
            setBusy(true);
            try {
              await ApprovalsService.cancelRequest({ id: r._id, schoolId });
              Alert.alert(t("approvalsM.withdrawn"));
            } catch (err) {
              Alert.alert(t("approvalsM.withdrawFailed"), needsInternetFailureText(t, err, "approvalsM.withdrawFailed"));
            } finally {
              setBusy(false);
              load();
            }
          },
        },
      ],
    );
  }, [schoolId, t, load]);

  const closeReject = () => { setRejecting(null); setNote(""); };

  if (!allowed) {
    return (
      <View style={styles.centre}>
        <EmptyState icon="lock-closed-outline" accent="amber" message={t("approvalsM.notAllowed")} />
      </View>
    );
  }

  const header = (
    <View style={styles.headerBlock}>
      <Text style={styles.blurb}>
        {canDecide ? t("approvalsM.blurbDecider") : t("approvalsM.blurbRequester")}
      </Text>
      <View style={styles.filters}>
        {APPROVAL_FILTERS.map((f) => (
          <TouchableOpacity
            key={f}
            style={[styles.chip, status === f && styles.chipOn]}
            onPress={() => setStatus(f)}
            accessibilityRole="button"
            accessibilityState={{ selected: status === f }}
          >
            <Text style={[styles.chipText, status === f && styles.chipTextOn]}>
              {t(`approvalsM.filter_${f}`)}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      {status === "pending" && rows.length > 0 && (
        <Text style={styles.count}>{t("approvalsM.waitingCount", { count: rows.length })}</Text>
      )}
      <NeedsInternetNote online={isOnline} />
    </View>
  );

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: pad.paddingTop }]}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={10} accessibilityRole="button">
          <Ionicons name="chevron-back" size={22} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon icon="shield-checkmark" accent="amber" style={styles.headerIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("approvalsM.title")}</Text>
        </View>
      </View>

      {loading ? (
        <View style={styles.centre}><ActivityIndicator color={ACCENT.amber.solid} /></View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => String(r._id)}
          renderItem={({ item }) => (
            <ApprovalRow
              item={item}
              myId={myId}
              canDecide={canDecide}
              busy={busy}
              isOnline={isOnline}
              onApprove={confirmApprove}
              onReject={(r) => { setRejecting(r); setNote(""); }}
              onWithdraw={withdraw}
            />
          )}
          ListHeaderComponent={header}
          contentContainerStyle={[styles.list, { paddingBottom: pad.paddingBottom }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(); }}
              tintColor={ACCENT.amber.solid}
            />
          }
          ListEmptyComponent={
            loadError ? (
              <View style={styles.emptyWrap}>
                <Text style={styles.errorText}>{loadError}</Text>
                <TouchableOpacity style={styles.retry} onPress={() => { setLoading(true); load(); }}>
                  <Text style={styles.retryText}>{t("common.retry")}</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.emptyWrap}>
                <EmptyState
                  icon="shield-checkmark-outline"
                  accent="amber"
                  title={status === "pending" ? t("approvalsM.noneWaiting") : t("approvalsM.noneMatching")}
                  message={status === "pending" && canDecide ? t("approvalsM.noneWaitingHint") : undefined}
                />
              </View>
            )
          }
        />
      )}

      {/* Rejecting needs a reason (approvals.routes.js:131-137). */}
      <Modal visible={Boolean(rejecting)} transparent animationType="fade" onRequestClose={closeReject}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{t("approvalsM.rejectTitle")}</Text>
            <Text style={styles.modalBody}>
              {t("approvalsM.rejectBlurb", {
                what:   rejecting ? (rejecting.summary || kindLabel(t, rejecting.kind)) : "",
                amount: formatMoney(rejecting?.amount ?? 0),
              })}
            </Text>
            <Text style={styles.label}>{t("approvalsM.reason")}</Text>
            <TextInput
              style={styles.input}
              value={note}
              onChangeText={setNote}
              multiline
              numberOfLines={3}
              placeholder={t("approvalsM.reasonPlaceholder")}
              placeholderTextColor={COLORS.textSubtle}
              textAlignVertical="top"
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={closeReject}>
                <Text style={styles.btnSecondaryText}>{t("common.cancel")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, styles.btnDanger, (!note.trim() || busy || !isOnline) && styles.btnOff]}
                disabled={!note.trim() || busy || !isOnline}
                onPress={() => rejecting && decide(rejecting, false, note.trim())}
              >
                {busy
                  ? <ActivityIndicator color={COLORS.onPrimary} size="small" />
                  : <Text style={styles.btnPrimaryText}>{t("approvalsM.reject")}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.page },
  centre: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },

  header: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingBottom: 10,
    backgroundColor: COLORS.surface, borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  headerIcon: { marginRight: 0 },
  title: { fontSize: 16, fontWeight: "700", color: COLORS.text },

  list: { padding: 16 },
  headerBlock: { marginBottom: 8 },
  blurb: { fontSize: 13, color: COLORS.textSecondary, marginBottom: 10 },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  chipOn: { backgroundColor: ACCENT.amber.wash, borderColor: ACCENT.amber.base },
  chipText: { fontSize: 12, color: COLORS.textSecondary, fontWeight: "500" },
  chipTextOn: { color: ACCENT.amber.deep, fontWeight: "700" },
  count: { marginTop: 8, fontSize: 12, color: COLORS.textSecondary, fontWeight: "600" },

  row: {
    backgroundColor: COLORS.surface, borderRadius: 12,
    borderWidth: 1, borderColor: COLORS.border,
    borderLeftWidth: 3, borderLeftColor: ACCENT.amber.base,
    padding: 12, marginBottom: 10,
  },
  rowTop: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  rowIcon: { marginTop: 2 },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 14, fontWeight: "600", color: COLORS.text },
  rowMeta: { marginTop: 2, fontSize: 12, color: COLORS.textSubtle },
  rowNote: { marginTop: 4, fontSize: 12, fontStyle: "italic", color: COLORS.textSecondary },
  applyError: { flexDirection: "row", alignItems: "flex-start", gap: 5, marginTop: 4 },
  applyErrorText: { flex: 1, fontSize: 12, color: SEMANTIC.error.text },
  rowRight: { alignItems: "flex-end", gap: 6 },
  amount: { fontSize: 14, fontWeight: "700", color: COLORS.text, fontVariant: ["tabular-nums"] },
  badge: { alignSelf: "flex-end" },
  raised: { marginTop: 8, fontSize: 12, color: COLORS.textSecondary },

  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 10 },
  actionsCol: { alignItems: "flex-end", gap: 4, marginTop: 10 },
  hint: { marginTop: 6, fontSize: 12, color: COLORS.textSubtle, textAlign: "right" },

  btn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 9, minHeight: 38,
  },
  btnPrimary: { backgroundColor: ACCENT.green.solid },
  btnDanger: { backgroundColor: SEMANTIC.error.icon },
  btnSecondary: { backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  btnOff: { opacity: 0.45 },
  btnPrimaryText: { color: COLORS.onPrimary, fontSize: 13, fontWeight: "700" },
  btnSecondaryText: { color: COLORS.text, fontSize: 13, fontWeight: "600" },

  emptyWrap: { paddingVertical: 32, alignItems: "center" },
  errorText: { fontSize: 13, color: SEMANTIC.error.text, textAlign: "center", marginBottom: 12 },
  retry: {
    paddingHorizontal: 16, paddingVertical: 9, borderRadius: 9,
    borderWidth: 1, borderColor: ACCENT.amber.base, backgroundColor: ACCENT.amber.wash,
  },
  retryText: { fontSize: 13, fontWeight: "600", color: ACCENT.amber.deep },

  modalBackdrop: { flex: 1, backgroundColor: "rgba(15,23,42,0.45)", justifyContent: "center", padding: 20 },
  modalCard: { backgroundColor: COLORS.surface, borderRadius: 14, padding: 18 },
  modalTitle: { fontSize: 16, fontWeight: "700", color: COLORS.text },
  modalBody: { marginTop: 6, fontSize: 13, color: COLORS.textSecondary },
  label: { marginTop: 14, marginBottom: 6, fontSize: 13, fontWeight: "600", color: COLORS.text },
  input: {
    minHeight: 80, borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    padding: 10, fontSize: 14, color: COLORS.text, backgroundColor: COLORS.page,
  },
  modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 16 },
});
