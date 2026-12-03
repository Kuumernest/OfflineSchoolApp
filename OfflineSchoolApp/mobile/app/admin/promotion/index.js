// app/admin/promotion/index.js
//
// End-of-year rollover: generate → review → commit, and reverse or discard —
// the web console's page (web/src/pages/promotion/index.tsx) on the phone.
//
// Every action is online only and is the web's own call against
// backend/src/routes/promotion.routes.js (see the note at the top of
// src/services/promotion.service.js). The whole router requires promotion.run
// (routes :43, config/permissions.js:242), which is non-delegable.
//
// Runs are fetched live and not cached: they matter for about a week a year, and
// a stale copy of something this consequential is worse than saying there is no
// connection.

import React, { useState, useEffect, useCallback } from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput, Modal,
  ActivityIndicator, RefreshControl, StatusBar, Alert, KeyboardAvoidingView, Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import PromotionService   from "../../../src/services/promotion.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { useAuthStore }   from "../../../src/store/auth.store";
import { hasPermission }  from "../../../src/utils/authHelpers";
import { useNeedsInternet } from "../../../src/hooks/useNeedsInternet";
import { NeedsInternetNote } from "../../../src/components/NeedsInternetNote";
import { OptionSheet }    from "../../../src/components/OptionSheet";
import {
  COLORS, ACCENT, SEMANTIC, accentBadge, statusBadge,
} from "../../../src/theme/colors";
import { HeaderIcon, EmptyState } from "../../../src/components/Tinted";

// Promotion is blue, as on the dashboard and the web console.
const PROMO = ACCENT.blue;

/** Who held promotion.run before the permission list existed (ADMIN_ROLES). */
const ADMIN_ROLES = ["super_admin", "school_admin"];

const C = {
  primary:   PROMO.solid,
  danger:    SEMANTIC.error.text,
  dangerBg:  SEMANTIC.error.bg,
  success:   SEMANTIC.success.text,
  info:      PROMO.deep,
  warning:   SEMANTIC.warning.text,
  warningBg: SEMANTIC.warning.bg,
  ink:       COLORS.text,
  inkMuted:  COLORS.textSecondary,
  line:      COLORS.border,
  surface:   COLORS.surface,
  canvas:    COLORS.page,
};

/** A badge's colours as { bg, fg, border } — never grey. */
const pill = ({ bg, text, border }) => ({ bg, fg: text, border });

// web/src/pages/promotion/index.tsx:42-53
const STATUS_TONE = {
  draft:     pill(statusBadge("warning")),
  committed: pill(statusBadge("success")),
  reversed:  pill(statusBadge("error")),
};

const OUTCOME_TONE = {
  promoted:   pill(statusBadge("success")),
  repeated:   pill(statusBadge("warning")),
  graduated:  pill(accentBadge("blue")),
  unassigned: pill(statusBadge("error")),
};

/** Cameroonian school years run September–July (web index.tsx:55-63). */
const yearPair = () => {
  const now   = new Date();
  const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  return { from: `${start}/${start + 1}`, to: `${start + 1}/${start + 2}` };
};

/** The server's year rule (promotion.routes.js:37). */
const YEAR = /^\d{4}[/-]\d{4}$/;

export default function PromotionScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");
  const { isOnline, requireOnline, failureText } = useNeedsInternet();
  const canRun   = hasPermission("promotion.run", ADMIN_ROLES);

  const [runs, setRuns]          = useState([]);
  const [classes, setClasses]    = useState([]);
  const [incomplete, setIncomplete] = useState(0);
  const [loading, setLoading]    = useState(true);
  const [refreshing, setRefresh] = useState(false);
  const [offline, setOffline]    = useState(false);

  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail]         = useState(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailFailed, setDetailFailed] = useState(false);

  const [busy, setBusy] = useState(null); // "generate" | "decision" | "commit" | "reverse" | "discard"

  // Generate
  const [genOpen, setGenOpen]   = useState(false);
  const [years, setYears]       = useState(yearPair);
  const [readiness, setReadiness] = useState(null);

  // Change one decision
  const [editing, setEditing]   = useState(null);
  const [edit, setEdit]         = useState({ outcome: "promoted", toClassId: "" });
  const [classSheet, setClassSheet] = useState(false);

  // Reverse
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reason, setReason]           = useState("");

  const load = useCallback(async () => {
    try {
      const [r, prog] = await Promise.all([
        PromotionService.fetchRuns({ schoolId }),
        PromotionService.fetchProgression({ schoolId }),
      ]);
      setRuns(r);
      setClasses(prog.data);
      setIncomplete(prog.incomplete);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, [schoolId]);

  const loadDetail = useCallback(async (runId) => {
    setDetailFailed(false);
    setDetailBusy(true);
    try {
      setDetail(await PromotionService.fetchRun({ schoolId, runId }));
    } catch {
      setDetailFailed(true);
    } finally {
      setDetailBusy(false);
    }
  }, [schoolId]);

  useEffect(() => {
    (async () => {
      try { await load(); } finally { setLoading(false); }
    })();
  }, [load]);

  useEffect(() => {
    if (selectedId) { setDetail(null); loadDetail(selectedId); }
  }, [selectedId, loadDetail]);

  // Before a run is generated: which classes have no published annual result
  // for the year being closed (web index.tsx:102-113).
  const fromYear = years.from.trim();
  useEffect(() => {
    if (!genOpen || !YEAR.test(fromYear)) { setReadiness(null); return undefined; }
    let alive = true;
    PromotionService.fetchProgression({ schoolId, year: fromYear })
      .then((res) => { if (alive) setReadiness(res); })
      .catch(() => { if (alive) setReadiness(null); });
    return () => { alive = false; };
  }, [genOpen, fromYear, schoolId]);

  const classesWithoutResults = (readiness?.data ?? []).filter((c) => {
    const yc = readiness?.year?.classes?.[c._id];
    return !c.isFinalYear && yc && yc.pupils > 0 && yc.publishedAnnual === 0;
  });

  // Everything shown came from the server; after a write it is read again
  // (web invalidates ["promotion"], index.tsx:115).
  const invalidate = useCallback(async (runId) => {
    await load();
    if (runId) await loadDetail(runId);
  }, [load, loadDetail]);

  const refresh = useCallback(async () => {
    setRefresh(true);
    try { await invalidate(selectedId); } finally { setRefresh(false); }
  }, [invalidate, selectedId]);

  // ── Actions (web index.tsx:117-170) ─────────────────────────────────────────
  const doGenerate = async () => {
    if (!(await requireOnline())) return;
    setBusy("generate");
    try {
      const res = await PromotionService.generateRun({
        schoolId, fromYear: years.from, toYear: years.to,
      });
      setGenOpen(false);
      await load();
      if (res?.run?._id) setSelectedId(res.run._id);
    } catch (err) {
      Alert.alert(t("promo.newRun"), failureText(err, "promoMore.actionFailed"));
    } finally {
      setBusy(null);
    }
  };

  const openEditor = (d) => {
    setEditing(d);
    setEdit({
      outcome:   d.outcome === "unassigned" ? "promoted" : d.outcome,
      toClassId: d.toClassId ?? "",
    });
  };

  const doDecision = async () => {
    if (!(await requireOnline())) return;
    setBusy("decision");
    try {
      await PromotionService.setDecision({
        schoolId,
        runId:     selectedId,
        studentId: editing.studentId,
        outcome:   edit.outcome,
        toClassId: edit.outcome === "graduated" ? null : edit.toClassId || null,
      });
      setEditing(null);
      await invalidate(selectedId);
    } catch (err) {
      Alert.alert(t("promo.change"), failureText(err, "promoMore.actionFailed"));
    } finally {
      setBusy(null);
    }
  };

  const doCommit = async () => {
    if (!(await requireOnline())) return;
    setBusy("commit");
    try {
      await PromotionService.commitRun({ schoolId, runId: selectedId });
      Alert.alert(t("promo.committedToast"));
      await invalidate(selectedId);
    } catch (err) {
      Alert.alert(t("promo.commit"), failureText(err, "promoMore.actionFailed"));
    } finally {
      setBusy(null);
    }
  };

  // The web asks in a modal that a backdrop tap cannot dismiss (index.tsx:384-402).
  const askCommit = () => {
    Alert.alert(t("promo.commitTitle"), t("promo.commitBody"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("promo.commit"), onPress: doCommit },
    ], { cancelable: false });
  };

  const doReverse = async () => {
    if (!(await requireOnline())) return;
    setBusy("reverse");
    try {
      await PromotionService.reverseRun({ schoolId, runId: selectedId, reason: reason.trim() });
      Alert.alert(t("promo.reversedToast"));
      setReverseOpen(false);
      setReason("");
      await invalidate(selectedId);
    } catch (err) {
      Alert.alert(t("promo.reverse"), failureText(err, "promoMore.actionFailed"));
    } finally {
      setBusy(null);
    }
  };

  const doDiscard = async () => {
    if (!(await requireOnline())) return;
    setBusy("discard");
    try {
      await PromotionService.discardRun({ schoolId, runId: selectedId });
      setSelectedId(null);
      setDetail(null);
      await load();
    } catch (err) {
      Alert.alert(t("promo.discard"), failureText(err, "promoMore.actionFailed"));
    } finally {
      setBusy(null);
    }
  };

  const askDiscard = () => {
    Alert.alert(t("promo.discardTitle"), t("promo.discardBody"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("promo.discard"), style: "destructive", onPress: doDiscard },
    ]);
  };

  if (loading) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={C.primary} />
      </View>
    );
  }

  // ── Detail ──────────────────────────────────────────────────────────────────
  const renderDetail = () => {
    const run       = detail?.run;
    const decisions = detail?.decisions ?? [];
    const blocked   = run?.counts?.unassigned ?? 0;

    if (detailBusy && !run) return <ActivityIndicator color={C.primary} style={{ marginTop: 24 }} />;
    if (detailFailed || !run) {
      return (
        <View style={styles.card}>
          <Text style={styles.empty}>{t("common.needsInternet")}</Text>
        </View>
      );
    }

    return (
      <>
        {canRun && run.status !== "reversed" && (
          <View style={styles.actions}>
            {run.status === "draft" && (
              <>
                <TouchableOpacity
                  style={[styles.btn, styles.btnSecondary, (!isOnline || busy) && styles.btnOff]}
                  onPress={askDiscard}
                  disabled={!isOnline || !!busy}
                >
                  {busy === "discard"
                    ? <ActivityIndicator color={C.ink} />
                    : <Text style={styles.btnSecondaryText}>{t("promo.discard")}</Text>}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.btn, styles.btnPrimary, (blocked > 0 || !isOnline || busy) && styles.btnOff]}
                  onPress={askCommit}
                  disabled={blocked > 0 || !isOnline || !!busy}
                >
                  {busy === "commit"
                    ? <ActivityIndicator color={COLORS.onPrimary} />
                    : <Text style={styles.btnPrimaryText}>{t("promo.commit")}</Text>}
                </TouchableOpacity>
              </>
            )}
            {run.status === "committed" && (
              <TouchableOpacity
                style={[styles.btn, styles.btnDanger, (!isOnline || busy) && styles.btnOff]}
                onPress={() => setReverseOpen(true)}
                disabled={!isOnline || !!busy}
              >
                <Text style={styles.btnPrimaryText}>{t("promo.reverse")}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        <NeedsInternetNote />

        {run.status === "draft" && blocked === 0 && (
          <View style={styles.banner}>
            <Ionicons name="information-circle-outline" size={15} color={C.warning} />
            <Text style={styles.bannerText}>{t("promo.draftNotice")}</Text>
          </View>
        )}
        {blocked > 0 && (
          <View style={[styles.banner, styles.bannerDanger]}>
            <Ionicons name="alert-circle-outline" size={15} color={C.danger} />
            <Text style={[styles.bannerText, { color: C.danger }]}>
              {t("promo.blockedNotice", { count: blocked })}
            </Text>
          </View>
        )}

        <View style={[styles.card, styles.tallies]}>
          {[
            ["promo.promoted",   run.counts?.promoted  ?? 0, C.success],
            ["promo.repeated",   run.counts?.repeated  ?? 0, C.warning],
            ["promo.graduated",  run.counts?.graduated ?? 0, C.info],
            ["promo.unassigned", blocked, blocked > 0 ? C.danger : C.info],
          ].map(([key, value, colour]) => (
            <View key={key} style={styles.tally}>
              <Text style={[styles.tallyValue, { color: colour }]}>{value}</Text>
              <Text style={styles.tallyLabel} numberOfLines={1}>{t(key)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.card}>
          {decisions.map((d) => {
            const ot = OUTCOME_TONE[d.outcome] ?? OUTCOME_TONE.unassigned;
            return (
              <View key={d._id} style={styles.line}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.lineLabel} numberOfLines={1}>
                    {d.studentName ?? d.enrollmentNo ?? d.studentId}
                  </Text>
                  <Text style={styles.lineMeta} numberOfLines={1}>
                    {d.fromClassName ?? "—"} → {d.toClassName ?? "—"}
                  </Text>
                  <Text style={styles.lineMeta} numberOfLines={2}>
                    {t(`promo.basis_${d.basis}`)}
                    {d.average !== null && d.average !== undefined ? ` (${d.average})` : ""}
                    {d.overridden ? `  ·  ${t("promo.overridden")}` : ""}
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end", gap: 6 }}>
                  <View style={[styles.badge, { backgroundColor: ot.bg, borderColor: ot.border }]}>
                    <Text style={[styles.badgeText, { color: ot.fg }]}>{t(`promo.${d.outcome}`)}</Text>
                  </View>
                  {canRun && run.status === "draft" && (
                    <TouchableOpacity onPress={() => openEditor(d)} hitSlop={8}>
                      <Text style={styles.link}>{t("promo.change")}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            );
          })}
        </View>
      </>
    );
  };

  // ── List ────────────────────────────────────────────────────────────────────
  const renderList = () => (
    <>
      {canRun && (
        <TouchableOpacity
          style={[styles.btn, styles.btnPrimary, styles.btnWide, !isOnline && styles.btnOff]}
          onPress={() => { setYears(yearPair()); setGenOpen(true); }}
          disabled={!isOnline}
        >
          <Ionicons name="play" size={15} color={COLORS.onPrimary} />
          <Text style={styles.btnPrimaryText}>{t("promo.newRun")}</Text>
        </TouchableOpacity>
      )}
      <NeedsInternetNote />

      <TouchableOpacity
        style={[styles.card, styles.linkCard]}
        onPress={() => router.push("/admin/promotion/progression")}
        activeOpacity={0.75}
      >
        <Ionicons name="git-network-outline" size={18} color={PROMO.deep} />
        <Text style={styles.linkCardText}>{t("prog.title")}</Text>
        <Ionicons name="chevron-forward" size={16} color={COLORS.textSecondary} />
      </TouchableOpacity>

      {incomplete > 0 && (
        <View style={styles.banner}>
          <Ionicons name="warning-outline" size={15} color={C.warning} />
          <View style={{ flex: 1 }}>
            <Text style={styles.bannerText}>{t("prog.incomplete", { count: incomplete })}</Text>
            <Text style={styles.bannerSub}>{t("prog.incompleteHint")}</Text>
          </View>
        </View>
      )}

      {runs.length === 0 ? (
        <View style={styles.card}>
          <EmptyState
            icon="trending-up"
            accent="blue"
            title={t("promo.none")}
            message={offline ? t("common.needsInternet") : t("promo.noneHint")}
          />
        </View>
      ) : (
        runs.map((r) => {
          const tone    = STATUS_TONE[r.status] ?? STATUS_TONE.reversed;
          const counts  = r.counts ?? {};
          const blocked = counts.unassigned ?? 0;
          return (
            <TouchableOpacity
              key={r._id}
              style={[styles.card, styles.runCard]}
              onPress={() => setSelectedId(r._id)}
              activeOpacity={0.75}
            >
              <View style={styles.runRow}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.runYears}>{r.fromYear} → {r.toYear}</Text>
                  <Text style={styles.runMeta}>{t("promo.students", { count: counts.total ?? 0 })}</Text>
                </View>
                <View style={[styles.badge, { backgroundColor: tone.bg, borderColor: tone.border }]}>
                  <Text style={[styles.badgeText, { color: tone.fg }]}>{t(`promo.${r.status}`)}</Text>
                </View>
                <Text style={styles.link}>{t("promo.review")}</Text>
              </View>
              <View style={styles.tallies}>
                {[
                  ["promo.promoted",  counts.promoted  ?? 0, C.success],
                  ["promo.repeated",  counts.repeated  ?? 0, C.warning],
                  ["promo.graduated", counts.graduated ?? 0, C.info],
                  ["promo.unassigned", blocked, blocked > 0 ? C.danger : COLORS.textSecondary],
                ].map(([key, value, colour]) => (
                  <View key={key} style={styles.tally}>
                    <Text style={[styles.tallyValue, { color: colour }]}>{value}</Text>
                    <Text style={styles.tallyLabel} numberOfLines={1}>{t(key)}</Text>
                  </View>
                ))}
              </View>
            </TouchableOpacity>
          );
        })
      )}
    </>
  );

  const run = detail?.run;
  const classOptions = classes.map((c) => ({ value: c._id, label: c.name }));
  const editClassName = classes.find((c) => c._id === edit.toClassId)?.name;

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => (selectedId ? (setSelectedId(null), setDetail(null)) : router.back())}
          hitSlop={10}
          accessibilityLabel={t("common.back")}
        >
          <Ionicons name="chevron-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <HeaderIcon style={styles.headerIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>
            {selectedId && run ? `${run.fromYear} → ${run.toYear}` : t("promo.title")}
          </Text>
          <Text style={styles.subtitle} numberOfLines={2}>
            {selectedId && run ? t(`promo.${run.status}`) : t("promo.blurb")}
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={C.primary} />
        }
      >
        {offline && !selectedId && (
          <View style={styles.banner}>
            <Ionicons name="cloud-offline-outline" size={15} color={C.warning} />
            <Text style={styles.bannerText}>{t("common.needsInternet")}</Text>
          </View>
        )}
        {!canRun && (
          <View style={styles.banner}>
            <Ionicons name="lock-closed-outline" size={15} color={C.warning} />
            <Text style={styles.bannerText}>{t("promoMore.noPermission")}</Text>
          </View>
        )}
        {selectedId ? renderDetail() : renderList()}
      </ScrollView>

      {/* Generate (web index.tsx:505-546) */}
      <Modal visible={genOpen} transparent animationType="fade" onRequestClose={() => setGenOpen(false)}>
        <KeyboardAvoidingView style={styles.modalWrap} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>{t("promo.newRun")}</Text>
            <Text style={styles.label}>{t("promo.fromYear")}</Text>
            <TextInput
              style={styles.input}
              value={years.from}
              placeholder="2025/2026" // i18n-exempt — a format sample
              onChangeText={(v) => setYears((y) => ({ ...y, from: v }))}
              autoCapitalize="none"
            />
            <Text style={styles.label}>{t("promo.toYear")}</Text>
            <TextInput
              style={styles.input}
              value={years.to}
              placeholder="2026/2027" // i18n-exempt — a format sample
              onChangeText={(v) => setYears((y) => ({ ...y, to: v }))}
              autoCapitalize="none"
            />
            {classesWithoutResults.length > 0 && (
              <Text style={styles.warnText}>
                {t("promoMore.noResults", { count: classesWithoutResults.length })}{" "}
                {classesWithoutResults.map((c) => c.name).join(", ")} — {t("promoMore.noResultsHint")}
              </Text>
            )}
            <Text style={styles.modalBody}>{t("promo.draftNotice")}</Text>
            <View style={styles.modalActions}>
              <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={() => setGenOpen(false)}>
                <Text style={styles.btnSecondaryText}>{t("common.cancel")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, styles.btnPrimary, (!years.from.trim() || !years.to.trim() || !!busy) && styles.btnOff]}
                disabled={!years.from.trim() || !years.to.trim() || !!busy}
                onPress={doGenerate}
              >
                {busy === "generate"
                  ? <ActivityIndicator color={COLORS.onPrimary} />
                  : <Text style={styles.btnPrimaryText}>{t("promo.newRun")}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Change one decision (web index.tsx:333-381) */}
      <Modal visible={Boolean(editing)} transparent animationType="fade" onRequestClose={() => setEditing(null)}>
        <View style={styles.modalWrap}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>{t("promo.changeTitle")}</Text>
            <Text style={styles.modalBody}>{editing?.studentName ?? editing?.studentId}</Text>

            <Text style={styles.label}>{t("promo.outcome")}</Text>
            <View style={styles.segment}>
              {["promoted", "repeated", "graduated"].map((o) => {
                const on = edit.outcome === o;
                return (
                  <TouchableOpacity
                    key={o}
                    style={[styles.segmentItem, on && styles.segmentOn]}
                    onPress={() => setEdit((s) => ({ ...s, outcome: o }))}
                  >
                    <Text style={[styles.segmentText, on && styles.segmentTextOn]} numberOfLines={1}>
                      {t(`promo.${o}`)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {edit.outcome !== "graduated" && (
              <>
                <Text style={styles.label}>{t("promo.nextClass")}</Text>
                <TouchableOpacity style={styles.select} onPress={() => setClassSheet(true)}>
                  <Text style={[styles.selectText, !editClassName && { color: COLORS.textMuted }]}>
                    {editClassName ?? t("prog.notSet")}
                  </Text>
                  <Ionicons name="chevron-down" size={16} color={COLORS.textSecondary} />
                </TouchableOpacity>
              </>
            )}

            <View style={styles.modalActions}>
              <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={() => setEditing(null)}>
                <Text style={styles.btnSecondaryText}>{t("common.cancel")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, styles.btnPrimary,
                  ((edit.outcome !== "graduated" && !edit.toClassId) || !!busy) && styles.btnOff]}
                disabled={(edit.outcome !== "graduated" && !edit.toClassId) || !!busy}
                onPress={doDecision}
              >
                {busy === "decision"
                  ? <ActivityIndicator color={COLORS.onPrimary} />
                  : <Text style={styles.btnPrimaryText}>{t("common.save")}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
        <OptionSheet
          visible={classSheet}
          title={t("promo.nextClass")}
          options={classOptions}
          value={edit.toClassId || null}
          onPick={(v) => { setEdit((s) => ({ ...s, toClassId: v ?? "" })); setClassSheet(false); }}
          onClose={() => setClassSheet(false)}
          closeLabel={t("common.cancel")}
        />
      </Modal>

      {/* Reverse, with its required reason (web index.tsx:404-431) */}
      <Modal visible={reverseOpen} transparent animationType="fade" onRequestClose={() => setReverseOpen(false)}>
        <KeyboardAvoidingView style={styles.modalWrap} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View style={styles.modal}>
            <Text style={styles.modalTitle}>{t("promo.reverseTitle")}</Text>
            <Text style={styles.modalBody}>{t("promo.reverseBody")}</Text>
            <Text style={styles.label}>{t("promo.reverseReason")}</Text>
            <TextInput
              style={[styles.input, styles.textarea]}
              value={reason}
              onChangeText={setReason}
              multiline
              numberOfLines={3}
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={() => setReverseOpen(false)}>
                <Text style={styles.btnSecondaryText}>{t("common.cancel")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, styles.btnDanger, (!reason.trim() || !!busy) && styles.btnOff]}
                disabled={!reason.trim() || !!busy}
                onPress={doReverse}
              >
                {busy === "reverse"
                  ? <ActivityIndicator color={COLORS.onPrimary} />
                  : <Text style={styles.btnPrimaryText}>{t("promo.reverse")}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.canvas },
  centre: { flex: 1, alignItems: "center", justifyContent: "center" },

  header: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10,
    backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.line,
  },
  headerIcon: { marginRight: 0 },
  title:    { fontSize: 16, fontWeight: "700", color: C.ink },
  subtitle: { marginTop: 1, fontSize: 11, color: C.inkMuted },

  body: { padding: 16, gap: 12, paddingBottom: 40 },

  banner: {
    flexDirection: "row", alignItems: "flex-start", gap: 8,
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10,
    backgroundColor: C.warningBg, borderWidth: 1, borderColor: statusBadge("warning").border,
  },
  bannerDanger: { backgroundColor: C.dangerBg, borderColor: statusBadge("error").border },
  bannerText: { flex: 1, fontSize: 12, color: C.warning, fontWeight: "500" },
  bannerSub:  { marginTop: 2, fontSize: 11, color: C.inkMuted },

  card: {
    backgroundColor: C.surface, borderRadius: 12,
    borderWidth: 1, borderColor: C.line, paddingHorizontal: 14, paddingVertical: 12,
  },
  runCard: { backgroundColor: PROMO.wash, borderTopWidth: 3, borderTopColor: PROMO.base },
  linkCard: { flexDirection: "row", alignItems: "center", gap: 10 },
  linkCardText: { flex: 1, fontSize: 14, fontWeight: "600", color: C.ink },

  runRow:   { flexDirection: "row", alignItems: "center", gap: 10 },
  runYears: { fontSize: 14, fontWeight: "700", color: C.ink },
  runMeta:  { marginTop: 2, fontSize: 11, color: C.inkMuted },

  badge:     { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1 },
  badgeText: { fontSize: 10, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.4 },
  link:      { fontSize: 12, fontWeight: "700", color: PROMO.deep },

  tallies: {
    flexDirection: "row", marginTop: 12,
    borderTopWidth: 1, borderTopColor: C.line, paddingTop: 10,
  },
  tally:      { flex: 1, alignItems: "center" },
  tallyValue: { fontSize: 18, fontWeight: "700", fontVariant: ["tabular-nums"] },
  tallyLabel: { marginTop: 2, fontSize: 9, color: C.inkMuted, textTransform: "uppercase" },

  actions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  btn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    paddingHorizontal: 14, paddingVertical: 11, borderRadius: 10, minWidth: 96,
  },
  btnWide:          { alignSelf: "stretch" },
  btnPrimary:       { backgroundColor: PROMO.solid },
  btnDanger:        { backgroundColor: SEMANTIC.error.icon },
  btnSecondary:     { backgroundColor: C.surface, borderWidth: 1, borderColor: C.line },
  btnOff:           { opacity: 0.45 },
  btnPrimaryText:   { color: COLORS.onPrimary, fontWeight: "700", fontSize: 13 },
  btnSecondaryText: { color: C.ink, fontWeight: "600", fontSize: 13 },

  line: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: C.line,
  },
  lineLabel: { fontSize: 13, color: C.ink, fontWeight: "600" },
  lineMeta:  { marginTop: 2, fontSize: 11, color: C.inkMuted },

  empty: { fontSize: 12, color: C.inkMuted, paddingVertical: 8 },

  modalWrap: {
    flex: 1, justifyContent: "center", padding: 20,
    backgroundColor: "rgba(15,23,42,0.35)",
  },
  modal:        { backgroundColor: C.surface, borderRadius: 14, padding: 18, gap: 6 },
  modalTitle:   { fontSize: 16, fontWeight: "700", color: C.ink, marginBottom: 4 },
  modalBody:    { fontSize: 13, color: C.inkMuted, marginVertical: 4 },
  modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 12 },
  label:        { fontSize: 12, fontWeight: "600", color: C.ink, marginTop: 8 },
  input: {
    borderWidth: 1, borderColor: C.line, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: C.ink,
  },
  textarea:  { minHeight: 80, textAlignVertical: "top" },
  warnText:  { fontSize: 12, color: C.warning, marginTop: 8 },

  segment:       { flexDirection: "row", gap: 6 },
  segmentItem: {
    flex: 1, paddingVertical: 9, borderRadius: 8, alignItems: "center",
    borderWidth: 1, borderColor: C.line,
  },
  segmentOn:     { backgroundColor: PROMO.wash, borderColor: PROMO.base },
  segmentText:   { fontSize: 12, color: C.inkMuted, fontWeight: "600" },
  segmentTextOn: { color: PROMO.deep },

  select: {
    flexDirection: "row", alignItems: "center", gap: 8,
    borderWidth: 1, borderColor: C.line, borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 11,
  },
  selectText: { flex: 1, fontSize: 14, color: C.ink },
});
