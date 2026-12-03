// mobile/src/components/results/PeriodResultsScreen.js
"use strict";

/**
 * Term results and annual results, for the school office — one screen for
 * both, as the two web pages are one layout (web/src/pages/exams/
 * term-results and annual-results). app/admin/exams/term-results.js and
 * annual-results.js render it with layer "term" or "annual".
 *
 * Pick a year (and a term), optionally a class; Compute; read the class list
 * with averages and ranks as the server stored them; Publish / Unpublish
 * (administrators only — results.publish); print one pupil's card or the
 * whole class's, the way the exam report cards print (expo-print, then the
 * print dialog or the share sheet).
 *
 * Everything here is online-only (src/hooks/useNeedsInternet.js): with no
 * connection the screen says so and offers nothing it would have to refuse.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  View, Text, StyleSheet, ScrollView, FlatList, TouchableOpacity,
  ActivityIndicator, Alert, Modal, TextInput, RefreshControl, StatusBar,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { useAuthStore } from "../../store/auth.store";
import { useTranslation } from "../../i18n/useTranslation";
import { useAcademicTerms } from "../../hooks/useAcademicTerms";
import { useNeedsInternet, isOfflineError, NEEDS_INTERNET_KEY } from "../../hooks/useNeedsInternet";
import { useScreenInsets } from "../../hooks/useScreenInsets";
import { errorText, SERVER_CODE_KEYS } from "../../utils/appError";
import { getPickerClasses } from "../../services/pickerData.service";
import {
  listPeriodResults, computePeriodResults, publishPeriodResults,
  unpublishPeriodResults, fetchPeriodCardHtml, combineCardsHtml,
  printHtml, shareHtmlAsPdf,
} from "../../services/periodResults.service";
import { NeedsInternetNote } from "../NeedsInternetNote";
import { ProgressBar } from "../ProgressBar";
import { ScreenHeader, Badge, EmptyState, TintCard } from "../Tinted";
import { COLORS, ACCENT, SEMANTIC } from "../../theme/colors";

// ─────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────

const ADMIN_ROLES = ["super_admin", "school_admin"];

// The same three years the web pages and the exam wizard offer.
const currentYear    = new Date().getFullYear();
const ACADEMIC_YEARS = [
  `${currentYear - 1}/${currentYear}`,
  `${currentYear}/${currentYear + 1}`,
  `${currentYear + 1}/${currentYear + 2}`,
];
const YEAR_ITEMS = ACADEMIC_YEARS.map((y) => ({ value: y, label: y }));

const PAGE_SIZE      = 100;
/** A class's cards are listed in one request, as the web's card page does. */
const CLASS_LIST_MAX = 200;
const MIN_REASON     = 4;

// Stored values → keys; the stored value never changes, only its label.
const PROMO = {
  promoted:    { key: "termResults.promoPromoted",    tone: "success" },
  repeated:    { key: "termResults.promoRepeated",    tone: "error"   },
  conditional: { key: "termResults.promoConditional", tone: "warning" },
  graduated:   { key: "termResults.promoGraduated",   tone: "info"    },
  pending:     { key: "termResults.promoPending",     tone: "info"    },
};

const fmt = (n) => (n == null || !Number.isFinite(Number(n)) ? "—" : Number(n).toFixed(1));

/**
 * What a failed action says: no connection, a refusal the locale files name,
 * no permission, or the screen's own sentence — never axios's English.
 */
const failText = (t, err, key) => {
  if (isOfflineError(err)) return t(NEEDS_INTERNET_KEY);
  const code = err?.response?.data?.code;
  if (err?.i18nKey || (typeof code === "string" && Object.prototype.hasOwnProperty.call(SERVER_CODE_KEYS, code))) {
    return errorText(t, err, key);
  }
  if (err?.response?.status === 403) return t("termResults.errForbidden");
  return t(key);
};

// ─────────────────────────────────────────────────────────
// SUB-COMPONENTS (module scope: see scripts/check-nested-components.js)
// ─────────────────────────────────────────────────────────

const ChipRow = ({ label, items, value, onChange, disabled }) => (
  <View style={s.filter}>
    <Text style={s.filterLabel}>{label}</Text>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chipRow}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <TouchableOpacity
            key={it.value || "all"}
            style={[s.chip, on && s.chipOn]}
            onPress={() => onChange(it.value)}
            disabled={disabled}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
          >
            <Text style={[s.chipText, on && s.chipTextOn]} numberOfLines={1}>{it.label}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  </View>
);

const ActionButton = ({ icon, label, onPress, disabled, busy, accent = "blue", outline }) => {
  const color = ACCENT[accent].solid;
  return (
    <TouchableOpacity
      style={[
        s.actionBtn,
        outline ? { borderColor: color, backgroundColor: COLORS.surface } : { backgroundColor: color, borderColor: color },
        disabled && s.disabled,
      ]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.8}
      accessibilityRole="button"
    >
      {busy
        ? <ActivityIndicator size="small" color={outline ? color : COLORS.onPrimary} />
        : <Ionicons name={icon} size={16} color={outline ? color : COLORS.onPrimary} />}
      <Text style={[s.actionBtnText, { color: outline ? color : COLORS.onPrimary }]}>{label}</Text>
    </TouchableOpacity>
  );
};

const Stat = ({ label, value, accent }) => (
  <View style={[s.stat, { backgroundColor: ACCENT[accent].wash }]}>
    <Text style={[s.statValue, { color: ACCENT[accent].deep }]}>{value}</Text>
    <Text style={s.statLabel} numberOfLines={1}>{label}</Text>
  </View>
);

const ResultRow = ({ item, layer, periodLabel, onPress, t }) => {
  const parts = layer === "term"
    ? (item.sequenceAverages ?? []).map((sa) => ({
        id:    `s${sa.sequence}`,
        label: t("termResults.seqShort", { n: sa.sequence }),
        value: fmt(sa.average),
      }))
    : (item.termAverages ?? []).map((ta) => ({
        id:    `t${ta.term}`,
        label: periodLabel(ta.term),
        value: fmt(ta.average),
      }));
  const average = layer === "term" ? item.termAverage : item.annualAverage;
  const promo   = PROMO[item.promotionStatus] ?? PROMO.pending;
  return (
    <TouchableOpacity
      style={[s.row, item.isStale && s.rowStale]}
      onPress={() => onPress(item)}
      activeOpacity={0.75}
      accessibilityRole="button"
      accessibilityHint={t("termResults.rowHint")}
    >
      <View style={s.rank}>
        <Text style={s.rankText}>{item.classPosition ? String(item.classPosition) : "—"}</Text>
        {item.totalInClass ? <Text style={s.rankOf}>{`/${item.totalInClass}`}</Text> : null}
      </View>
      <View style={s.rowBody}>
        <Text style={s.rowName} numberOfLines={1}>{item.studentName || t("termResults.pupilFallback")}</Text>
        <Text style={s.rowMeta} numberOfLines={1}>
          {[item.admissionNo, item.className].filter(Boolean).join(" · ")}
        </Text>
        {parts.length > 0 && (
          <View style={s.parts}>
            {parts.map((p) => (
              <Text key={p.id} style={s.part}>{`${p.label} ${p.value}`}</Text>
            ))}
          </View>
        )}
        <View style={s.badges}>
          <Badge
            tone={item.isPassing ? "success" : "error"}
            label={item.isPassing ? t("termResults.pass") : t("termResults.fail")}
          />
          {layer === "annual" && <Badge tone={promo.tone} label={t(promo.key)} />}
          <Badge
            tone={item.isPublished ? "success" : "warning"}
            label={item.isPublished ? t("termResults.published") : t("termResults.notPublished")}
          />
          {item.isStale && <Badge tone="warning" icon="alert-circle-outline" label={t("termResults.staleTag")} />}
        </View>
        {item.overallRemark ? <Text style={s.remark} numberOfLines={1}>{item.overallRemark}</Text> : null}
      </View>
      <View style={s.avgBox}>
        <Text style={s.avgValue}>{fmt(average)}</Text>
        <Text style={s.avgLabel}>{t("termResults.average")}</Text>
      </View>
    </TouchableOpacity>
  );
};

/** One class's results, with a reason that is recorded (docs/41 §7). */
const UnpublishModal = ({ visible, layer, classes, presetClassId, busy, onConfirm, onCancel }) => {
  const { t } = useTranslation();
  const [classId, setClassId] = useState("");
  const [reason,  setReason]  = useState("");

  useEffect(() => {
    if (visible) {
      setReason("");
      setClassId(presetClassId || (classes.length === 1 ? classes[0].id : ""));
    }
  }, [visible, classes, presetClassId]);

  const ready = Boolean(classId) && reason.trim().length >= MIN_REASON && !busy;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={m.overlay}>
        <View style={m.box}>
          <Text style={m.title}>{t("termResults.unpublishTitle")}</Text>
          <Text style={m.sub}>
            {layer === "term" ? t("termResults.unpublishBodyTerm") : t("termResults.unpublishBodyAnnual")}
          </Text>
          <Text style={m.sub}>{t("termResults.unpublishIssued")}</Text>

          {!presetClassId && classes.length > 1 && (
            <View style={m.chips}>
              <Text style={m.label}>{t("termResults.unpublishClass")}</Text>
              <View style={m.chipRow}>
                {classes.map((c) => (
                  <TouchableOpacity
                    key={c.id}
                    style={[m.chip, classId === c.id && m.chipOn]}
                    onPress={() => setClassId(c.id)}
                  >
                    <Text style={[m.chipText, classId === c.id && m.chipTextOn]}>{c.name}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

          <TextInput
            style={m.input}
            placeholder={t("termResults.unpublishReasonPh")}
            placeholderTextColor={COLORS.textMuted}
            value={reason}
            onChangeText={setReason}
            multiline
            numberOfLines={3}
          />
          <View style={m.actions}>
            <TouchableOpacity style={m.cancelBtn} onPress={onCancel}>
              <Text style={m.cancelText}>{t("common.cancel")}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[m.confirmBtn, !ready && s.disabled]}
              onPress={() => {
                if (!ready) {
                  Alert.alert(t("termResults.unpublishTitle"), t("termResults.unpublishNeedBoth"));
                  return;
                }
                onConfirm(classId, reason.trim());
              }}
            >
              {busy
                ? <ActivityIndicator size="small" color={COLORS.onPrimary} />
                : <Text style={m.confirmText}>{t("termResults.unpublishConfirm")}</Text>}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

// ─────────────────────────────────────────────────────────
// SCREEN
// ─────────────────────────────────────────────────────────

export default function PeriodResultsScreen({ layer = "term" }) {
  const { t }   = useTranslation();
  const router  = useRouter();
  const insets  = useScreenInsets({ top: 12, bottom: 24 });
  const user    = useAuthStore((st) => st.user);
  const schoolId = user?.schoolId ?? user?.school_id ?? null;
  const isAdmin  = ADMIN_ROLES.includes(user?.role);
  const { isOnline, requireOnline } = useNeedsInternet();
  const isTerm   = layer === "term";

  const [academicYear, setAcademicYear] = useState(ACADEMIC_YEARS[1]);
  const [term,         setTerm]         = useState("1");
  const [classId,      setClassId]      = useState("");
  const [page,         setPage]         = useState(1);
  const [classes,      setClasses]      = useState([]);
  const [data,         setData]         = useState(null);
  const [loading,      setLoading]      = useState(false);
  const [refreshing,   setRefreshing]   = useState(false);
  const [loadFailed,   setLoadFailed]   = useState("");
  const [reloadKey,    setReloadKey]    = useState(0);
  const [busy,         setBusy]         = useState(null); // compute | publish | unpublish | print
  const [progress,     setProgress]     = useState(null); // { done, total }
  const [unpublishOpen, setUnpublishOpen] = useState(false);

  const termLabel = useCallback((n) => t("termResults.termN", { n }), [t]);
  const { options: termOptions } = useAcademicTerms(schoolId, academicYear, termLabel);
  useEffect(() => {
    if (!termOptions.some((o) => o.value === term)) setTerm(termOptions[0]?.value ?? "1");
  }, [termOptions, term]);
  const periodLabel = useCallback(
    (n) => termOptions.find((o) => o.value === String(n))?.label ?? termLabel(n),
    [termOptions, termLabel]
  );

  // The classes come from the phone's own list (local-first), so the picker
  // is there even before the results can be read.
  useEffect(() => {
    let live = true;
    getPickerClasses()
      .then((rows) => { if (live) setClasses((rows ?? []).map((c) => ({ id: String(c._id || c.id), name: c.name || "" }))); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const classItems = useMemo(
    () => [{ value: "", label: t("termResults.allClasses") }, ...classes.map((c) => ({ value: c.id, label: c.name }))],
    [classes, t]
  );
  const className = classes.find((c) => c.id === classId)?.name ?? "";
  const params = useMemo(
    () => ({ schoolId, academicYear, term, classId }),
    [schoolId, academicYear, term, classId]
  );

  // ── Load ───────────────────────────────────────────────
  useEffect(() => {
    let live = true;
    if (!schoolId || !isOnline) { setLoading(false); setRefreshing(false); return undefined; }
    setLoading(true);
    setLoadFailed("");
    listPeriodResults(layer, { ...params, page, limit: PAGE_SIZE })
      .then((res) => { if (live) setData(res); })
      .catch((err) => { if (live) { setData(null); setLoadFailed(failText(t, err, "termResults.errLoad")); } })
      .finally(() => { if (live) { setLoading(false); setRefreshing(false); } });
    return () => { live = false; };
  }, [layer, params, page, isOnline, reloadKey, schoolId, t]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const pick = (setter) => (v) => { setter(v); setPage(1); };

  const results    = useMemo(() => data?.results ?? [], [data]);
  const total      = data?.total ?? 0;
  const staleCount = data?.staleCount ?? 0;
  const totalPages = data?.totalPages ?? 1;

  const stats = useMemo(() => {
    const avgOf = (r) => Number(isTerm ? r.termAverage : r.annualAverage) || 0;
    const passed = results.filter((r) => r.isPassing).length;
    return {
      avg:      results.length ? (results.reduce((a, r) => a + avgOf(r), 0) / results.length).toFixed(1) : "—",
      passed,
      passRate: results.length ? `${((passed / results.length) * 100).toFixed(0)}%` : "—",
      promoted: results.filter((r) => r.promotionStatus === "promoted").length,
    };
  }, [results, isTerm]);

  // The classes that have something published, which is what can be unpublished.
  const publishedClasses = useMemo(() => {
    const seen = new Map();
    for (const r of results) {
      if (r.isPublished && r.classId && !seen.has(String(r.classId))) {
        seen.set(String(r.classId), { id: String(r.classId), name: r.className || String(r.classId) });
      }
    }
    return [...seen.values()];
  }, [results]);

  const working = Boolean(busy);

  // ── Compute ────────────────────────────────────────────
  const handleCompute = useCallback(async () => {
    if (working || !(await requireOnline())) return;
    setBusy("compute");
    try {
      const res = await computePeriodResults(layer, params);
      const lines = [];
      const computed = Number(res?.computed) || 0;
      if (computed > 0) lines.push(t("termResults.computedCount", { count: computed }));
      else if (res?.reason === "no_sequence_on_exams") lines.push(t("termResults.reasonNoSequence"));
      else if (res?.reason === "no_marks") lines.push(t("termResults.reasonNoMarks"));
      else if (!isTerm && Number(res?.noTerms) > 0) lines.push(t("termResults.reasonNoTerms"));
      else lines.push(t("termResults.computedNone"));
      if (Array.isArray(res?.refusedClasses) && res.refusedClasses.length) {
        lines.push(t("termResults.refusedPublished", {
          classes: res.refusedClasses.map((c) => c.className ?? c.classId).join(", "),
        }));
      }
      Alert.alert(t("termResults.computedTitle"), lines.join("\n\n"));
      setPage(1);
      reload();
    } catch (err) {
      Alert.alert(t("termResults.errTitle"), failText(t, err, "termResults.errCompute"));
    } finally {
      setBusy(null);
    }
  }, [working, requireOnline, layer, params, isTerm, t, reload]);

  // ── Publish ────────────────────────────────────────────
  const runPublish = useCallback(async () => {
    if (!(await requireOnline())) return;
    setBusy("publish");
    try {
      const res = await publishPeriodResults(layer, params);
      Alert.alert(t("termResults.publishDoneTitle"), t("termResults.publishDone", { count: Number(res?.published) || 0 }));
      reload();
    } catch (err) {
      Alert.alert(t("termResults.errTitle"), failText(t, err, "termResults.errPublish"));
    } finally {
      setBusy(null);
    }
  }, [requireOnline, layer, params, t, reload]);

  const handlePublish = useCallback(() => {
    if (working) return;
    Alert.alert(
      t("termResults.publishConfirmTitle"),
      classId
        ? t("termResults.publishConfirmClass", { className })
        : t("termResults.publishConfirmAll"),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("termResults.publish"), onPress: runPublish },
      ]
    );
  }, [working, classId, className, runPublish, t]);

  // ── Unpublish ──────────────────────────────────────────
  const handleUnpublish = useCallback(async (targetClassId, reason) => {
    if (!(await requireOnline())) return;
    setBusy("unpublish");
    try {
      const res = await unpublishPeriodResults(layer, { ...params, classId: targetClassId, reason });
      setUnpublishOpen(false);
      Alert.alert(
        t("termResults.unpublishDoneTitle"),
        `${t("termResults.unpublishDone", { count: Number(res?.unpublished) || 0 })}\n\n${t("termResults.unpublishIssued")}`
      );
      reload();
    } catch (err) {
      Alert.alert(t("termResults.errTitle"), failText(t, err, "termResults.errUnpublish"));
    } finally {
      setBusy(null);
    }
  }, [requireOnline, layer, params, t, reload]);

  // ── Print ──────────────────────────────────────────────
  /** Print or share a finished document, as the person chooses. */
  const offerOutput = useCallback((html, title, body) => {
    const share = async () => {
      try {
        const { uri, shared } = await shareHtmlAsPdf(html, t("termResults.shareTitle"));
        if (!shared) Alert.alert(t("termResults.pdfSaved"), t("termResults.savedTo", { uri }));
      } catch (err) {
        Alert.alert(t("termResults.errTitle"), failText(t, err, "termResults.errPrint"));
      }
    };
    const print = async () => {
      try { await printHtml(html); } catch (err) {
        Alert.alert(t("termResults.errTitle"), failText(t, err, "termResults.errPrint"));
      }
    };
    Alert.alert(title, body, [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("termResults.sharePdf"), onPress: share },
      { text: t("termResults.print"), onPress: print },
    ]);
  }, [t]);

  const handlePrintOne = useCallback(async (row) => {
    if (working || !(await requireOnline())) return;
    setBusy("print");
    try {
      const html = await fetchPeriodCardHtml(layer, {
        ...params, classId: String(row.classId), studentId: String(row.studentId),
      });
      if (!html) {
        Alert.alert(t("termResults.errTitle"), t("termResults.printNone"));
        return;
      }
      offerOutput(html, t("termResults.cardReadyTitle"), row.studentName || t("termResults.pupilFallback"));
    } catch (err) {
      Alert.alert(t("termResults.errTitle"), failText(t, err, "termResults.errPrint"));
    } finally {
      setBusy(null);
    }
  }, [working, requireOnline, layer, params, t, offerOutput]);

  const handlePrintClass = useCallback(async () => {
    if (working) return;
    if (!classId) {
      Alert.alert(t("termResults.printClass"), t("termResults.pickClassToPrint"));
      return;
    }
    if (!(await requireOnline())) return;
    setBusy("print");
    try {
      // Every pupil of the class with a result, not only the page on screen.
      const list = await listPeriodResults(layer, { ...params, page: 1, limit: CLASS_LIST_MAX });
      const rows = list.results;
      if (!rows.length) {
        Alert.alert(t("termResults.errTitle"), t("termResults.printNone"));
        return;
      }
      setProgress({ done: 0, total: rows.length });
      const htmls = [];
      let failed = 0;
      for (let i = 0; i < rows.length; i++) {
        try {
          const html = await fetchPeriodCardHtml(layer, {
            ...params, classId: String(rows[i].classId), studentId: String(rows[i].studentId),
          });
          if (html) htmls.push(html); else failed++;
        } catch (err) {
          // No connection any more: the rest would fail the same way.
          if (isOfflineError(err)) throw err;
          failed++;
        }
        setProgress({ done: i + 1, total: rows.length });
      }
      if (!htmls.length) {
        Alert.alert(t("termResults.errTitle"), t("termResults.printNone"));
        return;
      }
      const body = [
        t("termResults.classCardsReady", { count: htmls.length, className }),
        failed ? t("termResults.printSomeFailed", { count: failed }) : "",
      ].filter(Boolean).join("\n\n");
      offerOutput(combineCardsHtml(htmls), t("termResults.cardReadyTitle"), body);
    } catch (err) {
      Alert.alert(t("termResults.errTitle"), failText(t, err, "termResults.errPrint"));
    } finally {
      setProgress(null);
      setBusy(null);
    }
  }, [working, classId, className, requireOnline, layer, params, t, offerOutput]);

  // ── Render ─────────────────────────────────────────────
  const listHeader = (
    <View style={s.headerBlock}>
      <NeedsInternetNote />

      <ChipRow label={t("termResults.academicYear")} items={YEAR_ITEMS} value={academicYear} onChange={pick(setAcademicYear)} disabled={working} />
      {isTerm && (
        <ChipRow label={t("termResults.term")} items={termOptions} value={term} onChange={pick(setTerm)} disabled={working} />
      )}
      <ChipRow label={t("termResults.class")} items={classItems} value={classId} onChange={pick(setClassId)} disabled={working} />

      <View style={s.actions}>
        {isAdmin && (
          <ActionButton
            icon="calculator-outline" label={t("termResults.compute")} accent="blue"
            onPress={handleCompute} disabled={!isOnline || working} busy={busy === "compute"}
          />
        )}
        {isAdmin && (
          <ActionButton
            icon="megaphone-outline" label={t("termResults.publish")} accent="green"
            onPress={handlePublish} disabled={!isOnline || working || !results.length} busy={busy === "publish"}
          />
        )}
        {isAdmin && (
          <ActionButton
            icon="arrow-undo-outline" label={t("termResults.unpublish")} accent="red" outline
            onPress={() => setUnpublishOpen(true)}
            disabled={!isOnline || working || !publishedClasses.length}
            busy={busy === "unpublish"}
          />
        )}
        <ActionButton
          icon="print-outline" label={t("termResults.printClass")} accent="slate" outline
          onPress={handlePrintClass} disabled={!isOnline || working || !classId || !results.length}
          busy={busy === "print" && !!progress}
        />
      </View>
      {!classId && results.length > 0 && <Text style={s.hint}>{t("termResults.pickClassToPrint")}</Text>}

      {progress && (
        <ProgressBar
          done={progress.done}
          total={progress.total}
          label={t("termResults.preparing", { done: progress.done, total: progress.total })}
          hideCount
        />
      )}

      {staleCount > 0 && (
        <TintCard accent="amber" tone="warning" edge="left" style={s.stale}>
          <View style={s.staleRow}>
            <Ionicons name="alert-circle-outline" size={18} color={SEMANTIC.warning.icon} />
            <View style={s.staleText}>
              <Text style={s.staleTitle}>{t("termResults.staleTitle", { count: staleCount })}</Text>
              <Text style={s.staleBody}>{t("termResults.staleBody")}</Text>
            </View>
          </View>
          {isAdmin && (
            <TouchableOpacity
              style={[s.staleBtn, (!isOnline || working) && s.disabled]}
              onPress={handleCompute}
              disabled={!isOnline || working}
            >
              <Text style={s.staleBtnText}>{t("termResults.recompute")}</Text>
            </TouchableOpacity>
          )}
        </TintCard>
      )}

      {results.length > 0 && (
        <View style={s.stats}>
          <Stat label={t("termResults.statTotal")}    value={String(total)}   accent="blue" />
          <Stat label={t("termResults.statAverage")}  value={stats.avg}       accent="slate" />
          <Stat label={t("termResults.statPassed")}   value={String(stats.passed)} accent="green" />
          {isTerm
            ? <Stat label={t("termResults.statPassRate")} value={stats.passRate} accent="indigo" />
            : <Stat label={t("termResults.statPromoted")} value={String(stats.promoted)} accent="violet" />}
        </View>
      )}
      {results.length > 0 && <Text style={s.hint}>{t("termResults.tapToPrint")}</Text>}
    </View>
  );

  const empty = loading ? (
    <View style={s.centered}><ActivityIndicator size="large" color={COLORS.primary} /></View>
  ) : !isOnline ? (
    <EmptyState icon="cloud-offline-outline" accent="amber" title={t("termResults.offlineTitle")} message={t("termResults.offlineBody")} />
  ) : loadFailed ? (
    <EmptyState
      icon="alert-circle-outline" accent="red" title={t("termResults.errTitle")} message={loadFailed}
      action={(
        <TouchableOpacity style={s.retry} onPress={reload}>
          <Text style={s.retryText}>{t("termResults.retry")}</Text>
        </TouchableOpacity>
      )}
    />
  ) : (
    <EmptyState
      icon="school-outline" accent="slate" title={t("termResults.noResults")}
      message={isAdmin ? t("termResults.noResultsAdmin") : t("termResults.noResultsBody")}
    />
  );

  const footer = totalPages > 1 ? (
    <View style={s.pager}>
      <TouchableOpacity style={[s.pageBtn, page <= 1 && s.disabled]} disabled={page <= 1 || loading} onPress={() => setPage((p) => Math.max(1, p - 1))}>
        <Text style={s.pageBtnText}>{t("termResults.previous")}</Text>
      </TouchableOpacity>
      <Text style={s.pageText}>{t("termResults.pageOf", { page, total: totalPages })}</Text>
      <TouchableOpacity style={[s.pageBtn, page >= totalPages && s.disabled]} disabled={page >= totalPages || loading} onPress={() => setPage((p) => Math.min(totalPages, p + 1))}>
        <Text style={s.pageBtnText}>{t("termResults.next")}</Text>
      </TouchableOpacity>
    </View>
  ) : null;

  return (
    <View style={s.container}>
      <StatusBar barStyle="dark-content" backgroundColor={COLORS.surface} />
      <ScreenHeader
        title={isTerm ? t("termResults.titleTerm") : t("termResults.titleAnnual")}
        subtitle={isTerm ? t("termResults.subtitleTerm") : t("termResults.subtitleAnnual")}
        onBack={() => router.back()}
        backLabel={t("common.back")}
        icon={isTerm ? "calendar" : "ribbon"}
        accent="amber"
        style={{ paddingTop: insets.paddingTop }}
      />

      <FlatList
        data={loading ? [] : results}
        keyExtractor={(r) => String(r._id || `${r.studentId}:${r.classId}`)}
        renderItem={({ item }) => (
          <ResultRow item={item} layer={layer} periodLabel={periodLabel} onPress={handlePrintOne} t={t} />
        )}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        contentContainerStyle={[s.scroll, { paddingBottom: insets.paddingBottom }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={(
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { if (isOnline) { setRefreshing(true); reload(); } }}
            tintColor={COLORS.primary}
            colors={[COLORS.primary]}
          />
        )}
      />

      <UnpublishModal
        visible={unpublishOpen}
        layer={layer}
        classes={publishedClasses}
        presetClassId={classId && publishedClasses.some((c) => c.id === classId) ? classId : ""}
        busy={busy === "unpublish"}
        onConfirm={handleUnpublish}
        onCancel={() => setUnpublishOpen(false)}
      />
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// STYLES
// ─────────────────────────────────────────────────────────

const s = StyleSheet.create({
  container:   { flex: 1, backgroundColor: COLORS.page },
  centered:    { paddingVertical: 48, alignItems: "center", justifyContent: "center" },
  scroll:      { padding: 16, gap: 10 },
  headerBlock: { gap: 12, marginBottom: 4 },

  filter:      { gap: 6 },
  filterLabel: { fontSize: 12, fontWeight: "700", color: COLORS.textSecondary, textTransform: "uppercase", letterSpacing: 0.4 },
  chipRow:     { gap: 8, paddingRight: 8 },
  chip: {
    paddingVertical: 7, paddingHorizontal: 14, borderRadius: 18,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  chipOn:      { borderColor: COLORS.primary, backgroundColor: COLORS.primaryLight },
  chipText:    { fontSize: 13, color: COLORS.text, fontWeight: "500" },
  chipTextOn:  { color: COLORS.primaryDark, fontWeight: "700" },

  actions:     { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  actionBtn: {
    flexDirection: "row", alignItems: "center", gap: 6,
    paddingVertical: 10, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1,
  },
  actionBtnText: { fontSize: 14, fontWeight: "700" },
  disabled:    { opacity: 0.45 },
  hint:        { fontSize: 12, color: COLORS.textSubtle },

  stale:       { gap: 10 },
  staleRow:    { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  staleText:   { flex: 1 },
  staleTitle:  { fontSize: 14, fontWeight: "700", color: SEMANTIC.warning.text },
  staleBody:   { fontSize: 12, color: SEMANTIC.warning.text, marginTop: 2 },
  staleBtn: {
    alignSelf: "flex-start", backgroundColor: ACCENT.amber.solid,
    paddingVertical: 7, paddingHorizontal: 12, borderRadius: 10,
  },
  staleBtnText: { color: COLORS.onPrimary, fontSize: 13, fontWeight: "700" },

  stats:       { flexDirection: "row", gap: 8 },
  stat:        { flex: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 6, alignItems: "center" },
  statValue:   { fontSize: 17, fontWeight: "800" },
  statLabel:   { fontSize: 11, color: COLORS.textSecondary, marginTop: 2 },

  row: {
    flexDirection: "row", gap: 12, alignItems: "center",
    backgroundColor: COLORS.surface, borderRadius: 14, padding: 12,
    borderWidth: 1, borderColor: COLORS.border,
  },
  rowStale:    { backgroundColor: SEMANTIC.warning.bg, borderColor: ACCENT.amber.base },
  rank: {
    width: 44, height: 44, borderRadius: 12, backgroundColor: ACCENT.indigo.wash,
    alignItems: "center", justifyContent: "center",
  },
  rankText:    { fontSize: 16, fontWeight: "800", color: ACCENT.indigo.deep },
  rankOf:      { fontSize: 10, color: COLORS.textSecondary },
  rowBody:     { flex: 1, minWidth: 0, gap: 3 },
  rowName:     { fontSize: 15, fontWeight: "700", color: COLORS.text },
  rowMeta:     { fontSize: 12, color: COLORS.textSecondary },
  parts:       { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  part:        { fontSize: 12, color: COLORS.textSubtle },
  badges:      { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 },
  remark:      { fontSize: 12, color: COLORS.textSecondary, fontStyle: "italic" },
  avgBox:      { alignItems: "center", minWidth: 52 },
  avgValue:    { fontSize: 18, fontWeight: "800", color: COLORS.text },
  avgLabel:    { fontSize: 10, color: COLORS.textSecondary },

  retry:       { marginTop: 8, paddingVertical: 8, paddingHorizontal: 16, borderRadius: 10, backgroundColor: COLORS.primary },
  retryText:   { color: COLORS.onPrimary, fontWeight: "700" },

  pager:       { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12, marginTop: 8 },
  pageBtn:     { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 10, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  pageBtnText: { fontSize: 13, fontWeight: "600", color: COLORS.text },
  pageText:    { fontSize: 13, color: COLORS.textSecondary },
});

const m = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", alignItems: "center", padding: 24 },
  box:     { backgroundColor: COLORS.surface, borderRadius: 20, padding: 24, width: "100%", gap: 12 },
  title:   { fontSize: 18, fontWeight: "700", color: COLORS.text },
  sub:     { fontSize: 13, color: COLORS.textSecondary },
  chips:   { gap: 6 },
  label:   { fontSize: 12, fontWeight: "600", color: COLORS.text },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingVertical: 6, paddingHorizontal: 12, borderRadius: 16,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  chipOn:     { borderColor: ACCENT.red.base, backgroundColor: ACCENT.red.wash },
  chipText:   { fontSize: 13, color: COLORS.text },
  chipTextOn: { color: ACCENT.red.deep, fontWeight: "700" },
  input: {
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, padding: 12,
    fontSize: 14, color: COLORS.text, backgroundColor: COLORS.page,
    minHeight: 80, textAlignVertical: "top",
  },
  actions:    { flexDirection: "row", gap: 10 },
  cancelBtn:  { flex: 1, paddingVertical: 12, borderRadius: 10, alignItems: "center", backgroundColor: COLORS.border },
  cancelText: { fontSize: 14, fontWeight: "600", color: COLORS.text },
  confirmBtn: { flex: 1, paddingVertical: 12, borderRadius: 10, alignItems: "center", backgroundColor: ACCENT.red.solid },
  confirmText: { fontSize: 14, fontWeight: "700", color: COLORS.onPrimary },
});
