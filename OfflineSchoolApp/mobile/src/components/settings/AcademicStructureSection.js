// src/components/settings/AcademicStructureSection.js
"use strict";

/**
 * The year's terms and sequences: names, weights, assessment types and
 * promotion exams, plus the pass mark and the absence limit. The phone's copy
 * of web/src/pages/settings/AcademicStructureSection.tsx — same endpoint, same
 * fields, same shaping rules (1–3 terms, up to 6 sequences, each term keeps at
 * least one) and the same save gate (term weights within 0.5 of 100).
 *
 * Online only: the structure decides every result in the school, and a
 * queued change would be applied to exams created in the meantime.
 */

import React, { useCallback, useEffect, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../../i18n/useTranslation";
import { hasPermission } from "../../utils/authHelpers";
import { useNeedsInternet } from "../../hooks/useNeedsInternet";
import NeedsInternetNote from "../NeedsInternetNote";
import { IconSquare } from "../Tinted";
import { COLORS, ACCENT, SEMANTIC, termAccent } from "../../theme/colors";
import {
  fetchAcademicStructure, saveAcademicStructure, fetchSchoolCurrentYear,
} from "../../services/settings.service";
import {
  SCard, SCardTitle, Loading, Notice, ChipRow, NumberInput, PrimaryButton,
  settingsErrorText, calendarAcademicYear, yearOptionsAround, ui,
} from "./SettingsUi";

// The bounds every stored exam and result lives in (web
// AcademicStructureSection.tsx:124, shared/periodStructure.js:31).
const MAX_TERMS     = 3;
const MAX_SEQUENCES = 6;
/** A number no real sequence has, for one just added (web :127). */
const NEW_SEQUENCE  = 99;

const ASSESSMENT_TYPES = ["test", "practical", "promotion_exam"];

const ADMIN_ROLES = ["super_admin", "school_admin"];

/**
 * Terms numbered 1..n and sequences 1..m across the year, with the promotion
 * exams following their sequences to their new numbers (web :135 reshape).
 */
const reshape = (terms, promotionExams) => {
  let n = 0;
  const moved = new Map();
  const out = terms.map((tm, i) => ({
    ...tm,
    number: i + 1,
    sequences: tm.sequences.map((sq) => {
      n += 1;
      if (sq.number !== NEW_SEQUENCE) moved.set(sq.number, n);
      return { ...sq, number: n };
    }),
  }));
  const promo = (promotionExams ?? []).filter((p) => moved.has(p)).map((p) => moved.get(p));
  return { terms: out, promotionExams: promo };
};

/** Migration-safe defaults, sequences numbered across the year (web :152 normalise). */
const normalise = (raw) => {
  let seq = 0;
  const terms = (raw?.terms ?? []).map((tm, i) => ({
    ...tm,
    number: i + 1,
    sequences: (tm.sequences ?? []).map((s) => {
      seq += 1;
      return {
        ...s,
        number: seq,
        weight: s.weight ?? 50,
        assessment: s.assessment ?? { type: "test" },
      };
    }),
  }));
  return { ...raw, terms };
};

// ─────────────────────────────────────────────────────────────────────────────

const SequenceRow = ({ seq, isPromo, canRemove, disabled, onPatch, onTogglePromo, onRemove, t }) => (
  <View style={st.seqBox}>
    <View style={st.seqHead}>
      {/* web :404 labels each row "Seq n". */}
      <Text style={st.seqLabel}>{t("settingsMore.structure.seqShort", { n: seq.number })}</Text>
      <View style={ui.row}>
        <TouchableOpacity
          onPress={onTogglePromo}
          disabled={disabled}
          style={[st.promo, isPromo && st.promoOn]}
          accessibilityLabel={t("settingsMore.structure.promoNotUsed")}
        >
          <Text style={[st.promoText, isPromo && st.promoTextOn]}>
            {isPromo ? t("settingsMore.structure.promoYes") : t("settingsMore.structure.promoNo")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onRemove}
          disabled={disabled || !canRemove}
          style={[st.iconBtn, (!canRemove || disabled) && ui.disabled]}
          accessibilityLabel={t("settingsMore.structure.removeSequence")}
        >
          <Ionicons name="trash-outline" size={17} color={SEMANTIC.error.text} />
        </TouchableOpacity>
      </View>
    </View>

    <TextInput
      style={ui.input}
      value={seq.name}
      editable={!disabled}
      onChangeText={(v) => onPatch({ name: v })}
    />

    <View style={[ui.row, { marginTop: 8 }]}>
      <Text style={ui.label}>{t("settingsMore.structure.weightPct")}</Text>
      <NumberInput
        style={st.numSmall}
        value={seq.weight}
        editable={!disabled}
        onChangeNumber={(n) => onPatch({ weight: n })}
      />
      <Text style={st.unit}>%</Text>
    </View>

    <Text style={[ui.label, { marginTop: 8 }]}>{t("settingsMore.structure.assessmentType")}</Text>
    <ChipRow
      accent="teal"
      disabled={disabled}
      value={seq.assessment?.type ?? "test"}
      options={ASSESSMENT_TYPES.map((tp) => ({ value: tp, label: t(`settingsMore.structure.type_${tp}`) }))}
      onChange={(tp) => onPatch({ assessment: { ...seq.assessment, type: tp } })}
    />
  </View>
);

// ─────────────────────────────────────────────────────────────────────────────

export default function AcademicStructureSection({ schoolId }) {
  const { t } = useTranslation();
  const { isOnline, requireOnline } = useNeedsInternet();
  const canManage = hasPermission("settings.manage", ADMIN_ROLES);

  // Opens on the school's current year (web :186 useSchoolYear), the calendar's until it is known.
  const [schoolYear, setSchoolYear] = useState(null);
  const [pickedYear, setPickedYear] = useState(null);
  const baseYear     = schoolYear ?? calendarAcademicYear();
  const academicYear = pickedYear ?? baseYear;
  const yearOptions  = yearOptionsAround(baseYear);

  const [structure, setStructure] = useState(null);
  const [loading,   setLoading]   = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving,    setSaving]    = useState(false);
  const [expanded,  setExpanded]  = useState(1);

  useEffect(() => {
    let live = true;
    fetchSchoolCurrentYear(schoolId).then((y) => { if (live && y) setSchoolYear(y); });
    return () => { live = false; };
  }, [schoolId]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const s = await fetchAcademicStructure(schoolId, academicYear);
      setStructure(s ? normalise(s) : null);
    } catch (err) {
      setStructure(null);
      setLoadError(settingsErrorText(t, err, "settingsMore.structure.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [schoolId, academicYear, t]);

  useEffect(() => { if (schoolId) load(); }, [schoolId, load]);

  // ── Mutators (web :235-292) ──
  const updateTerm = (idx, patch) => setStructure((s) => {
    const terms = [...s.terms];
    terms[idx] = { ...terms[idx], ...patch };
    return { ...s, terms };
  });

  const updateSequence = (termIdx, seqIdx, patch) => setStructure((s) => {
    const terms = [...s.terms];
    const sequences = [...terms[termIdx].sequences];
    sequences[seqIdx] = { ...sequences[seqIdx], ...patch };
    terms[termIdx] = { ...terms[termIdx], sequences };
    return { ...s, terms };
  });

  const totalSequences = structure?.terms.reduce((n, tm) => n + tm.sequences.length, 0) ?? 0;
  const applyShape = (terms) => setStructure((s) => ({ ...s, ...reshape(terms, s.promotionExams) }));
  const newSequence = () => ({
    number: NEW_SEQUENCE,
    name: t("settingsMore.structure.newSequenceName", { n: totalSequences + 1 }),
    weight: 50,
    assessment: { type: "test" },
  });
  const addTerm = () => {
    if (!structure || structure.terms.length >= MAX_TERMS || totalSequences >= MAX_SEQUENCES) return;
    applyShape([...structure.terms, {
      number: structure.terms.length + 1,
      name: t("settingsMore.structure.newTermName", { n: structure.terms.length + 1 }),
      weight: 0,
      sequences: [newSequence()],
    }]);
  };
  const removeTerm = (termIdx) => {
    if (!structure || structure.terms.length <= 1) return;
    applyShape(structure.terms.filter((_, i) => i !== termIdx));
  };
  const addSequence = (termIdx) => {
    if (!structure || totalSequences >= MAX_SEQUENCES) return;
    applyShape(structure.terms.map((tm, i) => (i === termIdx ? { ...tm, sequences: [...tm.sequences, newSequence()] } : tm)));
  };
  const removeSequence = (termIdx, seqIdx) => {
    if (!structure || structure.terms[termIdx].sequences.length <= 1) return;
    applyShape(structure.terms.map((tm, i) => (i === termIdx ? { ...tm, sequences: tm.sequences.filter((_, j) => j !== seqIdx) } : tm)));
  };
  const togglePromotionExam = (seqNum) => setStructure((s) => {
    const current = s.promotionExams ?? [];
    const next = current.includes(seqNum) ? current.filter((n) => n !== seqNum) : [...current, seqNum];
    return { ...s, promotionExams: next };
  });

  // ── Derived (web :295) ──
  const termWeightSum = structure?.terms.reduce((s, tm) => s + (tm.weight ?? 0), 0) ?? 0;
  const weightsValid  = Math.abs(termWeightSum - 100) < 0.5;

  const handleSave = async () => {
    if (!structure || !weightsValid) return;
    if (!(await requireOnline())) return;
    setSaving(true);
    try {
      const saved = await saveAcademicStructure(schoolId, academicYear, {
        terms:          structure.terms,
        promotionExams: structure.promotionExams,
        passMark:       structure.passMark,
        maxAbsences:    structure.maxAbsences,
      });
      if (saved) setStructure(normalise(saved));
      Alert.alert(t("settingsMore.structure.saved"));
    } catch (err) {
      Alert.alert(t("settingsMore.common.saveFailed"), settingsErrorText(t, err, "settingsMore.common.somethingWrong"));
    } finally {
      setSaving(false);
    }
  };

  const yearCard = (
    <SCard accent="teal">
      <SCardTitle icon="calendar" accent="teal">{t("settingsMore.structure.title")}</SCardTitle>
      <Text style={ui.blurb}>{t("settingsMore.structure.description")}</Text>
      <Text style={ui.label}>{t("settingsMore.structure.academicYear")}</Text>
      <ChipRow
        accent="teal"
        value={academicYear}
        options={yearOptions.map((y) => ({ value: y, label: y }))}
        onChange={setPickedYear}
      />
    </SCard>
  );

  if (loading) return <View>{yearCard}<Loading accent="teal" /></View>;
  if (!structure) {
    return (
      <View>
        {yearCard}
        <Notice text={loadError || t("settingsMore.structure.loadFailed")} />
      </View>
    );
  }

  const disabled = saving || !canManage;

  return (
    <View>
      {yearCard}

      {/* ── Terms & sequences (web :343) ── */}
      {structure.terms.map((term, termIdx) => {
        const open   = expanded === term.number;
        const accent = termAccent(String(term.number));
        const a      = ACCENT[accent] ?? ACCENT.slate;
        return (
          <View key={term.number} style={[ui.card, { borderTopColor: a.base }]}>
            <TouchableOpacity style={st.termHead} onPress={() => setExpanded(open ? null : term.number)}>
              <IconSquare icon="calendar" accent={accent} size={28} />
              <Text style={st.termTitle}>
                {`${t("settingsMore.structure.term")} ${term.number}: ${term.name}`}
              </Text>
              <Ionicons name={open ? "chevron-up" : "chevron-down"} size={18} color={COLORS.textSecondary} />
            </TouchableOpacity>

            {open && (
              <View style={st.termBody}>
                <Text style={ui.label}>{t("settingsMore.structure.termName")}</Text>
                <TextInput
                  style={ui.input}
                  value={term.name}
                  editable={!disabled}
                  onChangeText={(v) => updateTerm(termIdx, { name: v })}
                />
                <View style={[ui.row, { marginTop: 10 }]}>
                  <Text style={ui.label}>{t("settingsMore.structure.weightPct")}</Text>
                  <NumberInput
                    style={st.numSmall}
                    value={term.weight}
                    editable={!disabled}
                    onChangeNumber={(n) => updateTerm(termIdx, { weight: n })}
                  />
                  <Text style={st.unit}>%</Text>
                </View>

                <Text style={[ui.label, { marginTop: 12 }]}>{t("settingsMore.structure.sequences")}</Text>
                {term.sequences.map((seq, seqIdx) => (
                  <SequenceRow
                    key={`${term.number}-${seqIdx}`}
                    t={t}
                    seq={seq}
                    disabled={disabled}
                    isPromo={(structure.promotionExams ?? []).includes(seq.number)}
                    canRemove={term.sequences.length > 1}
                    onPatch={(patch) => updateSequence(termIdx, seqIdx, patch)}
                    onTogglePromo={() => togglePromotionExam(seq.number)}
                    onRemove={() => removeSequence(termIdx, seqIdx)}
                  />
                ))}
                {/* What the promotion toggle does not do (web :459, a tooltip there). */}
                <Text style={ui.hint}>{t("settingsMore.structure.promoNotUsed")}</Text>

                <View style={[ui.btnRow, { marginTop: 10 }]}>
                  <TouchableOpacity
                    style={[st.smallBtn, (disabled || totalSequences >= MAX_SEQUENCES) && ui.disabled]}
                    disabled={disabled || totalSequences >= MAX_SEQUENCES}
                    onPress={() => addSequence(termIdx)}
                  >
                    <Ionicons name="add" size={15} color={COLORS.text} />
                    <Text style={st.smallBtnText}>{t("settingsMore.structure.addSequence")}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[st.smallBtn, (disabled || structure.terms.length <= 1) && ui.disabled]}
                    disabled={disabled || structure.terms.length <= 1}
                    onPress={() => removeTerm(termIdx)}
                  >
                    <Ionicons name="trash-outline" size={15} color={SEMANTIC.error.text} />
                    <Text style={st.smallBtnText}>{t("settingsMore.structure.removeTerm")}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        );
      })}

      {/* ── Shape of the year (web :516) ── */}
      <View style={{ marginBottom: 12 }}>
        <TouchableOpacity
          style={[st.smallBtn, { alignSelf: "flex-start" },
            (disabled || structure.terms.length >= MAX_TERMS || totalSequences >= MAX_SEQUENCES) && ui.disabled]}
          disabled={disabled || structure.terms.length >= MAX_TERMS || totalSequences >= MAX_SEQUENCES}
          onPress={addTerm}
        >
          <Ionicons name="add" size={16} color={COLORS.text} />
          <Text style={st.smallBtnText}>{t("settingsMore.structure.addTerm")}</Text>
        </TouchableOpacity>
        <Text style={[ui.hint, { marginTop: 6 }]}>
          {t("settingsMore.structure.shapeHint", { terms: MAX_TERMS, sequences: MAX_SEQUENCES })}
        </Text>
      </View>

      {/* ── Global settings (web :531) ── */}
      <SCard>
        <SCardTitle icon="options" accent="slate">{t("settingsMore.structure.globalSettings")}</SCardTitle>
        <Text style={ui.label}>{t("settingsMore.structure.passMark")}</Text>
        <View style={ui.row}>
          <NumberInput
            style={st.numSmall}
            value={structure.passMark ?? 10}
            editable={!disabled}
            onChangeNumber={(n) => setStructure((s) => ({ ...s, passMark: n }))}
          />
          <Text style={st.unit}>/ 20</Text>
        </View>

        <Text style={[ui.label, { marginTop: 12 }]}>{t("settingsMore.structure.maxAbsences")}</Text>
        <NumberInput
          style={st.numSmall}
          allowEmpty
          value={structure.maxAbsences ?? null}
          placeholder={t("settingsMore.structure.noLimit")}
          placeholderTextColor={COLORS.textMuted}
          editable={!disabled}
          onChangeNumber={(n) => setStructure((s) => ({ ...s, maxAbsences: n }))}
        />

        {!weightsValid && (
          <View style={[ui.row, { marginTop: 10 }]}>
            <Ionicons name="alert-circle-outline" size={16} color={SEMANTIC.warning.text} />
            <Text style={[ui.warn, { marginTop: 0, flex: 1 }]}>
              {t("settingsMore.structure.weightsMustSum", { sum: termWeightSum.toFixed(1) })}
            </Text>
          </View>
        )}
      </SCard>

      {!canManage && <Text style={ui.hint}>{t("settingsMore.noPermission")}</Text>}
      <NeedsInternetNote />
      <PrimaryButton
        label={saving ? t("settingsMore.common.saving") : t("settingsMore.common.save")}
        onPress={handleSave}
        busy={saving}
        disabled={!weightsValid || !canManage || !isOnline}
      />
    </View>
  );
}

const st = StyleSheet.create({
  termHead:  { flexDirection: "row", alignItems: "center", gap: 10 },
  termTitle: { flex: 1, fontSize: 15, fontWeight: "600", color: COLORS.text },
  termBody:  { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: COLORS.border },
  seqBox:    { borderWidth: 1, borderColor: COLORS.border, borderRadius: 12, padding: 10, marginBottom: 8, backgroundColor: COLORS.surface },
  seqHead:   { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6 },
  seqLabel:  { fontSize: 12, color: COLORS.textSecondary, fontWeight: "600" },
  promo:     { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: ACCENT.slate.wash },
  promoOn:   { backgroundColor: ACCENT.indigo.wash, borderWidth: 1, borderColor: ACCENT.indigo.base },
  promoText: { fontSize: 12, fontWeight: "600", color: COLORS.textSecondary },
  promoTextOn: { color: ACCENT.indigo.deep },
  iconBtn:   { padding: 6 },
  numSmall:  { width: 90 },
  unit:      { fontSize: 13, color: COLORS.textSecondary },
  smallBtn:  { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: COLORS.surface },
  smallBtnText: { fontSize: 13, fontWeight: "600", color: COLORS.text },
});
