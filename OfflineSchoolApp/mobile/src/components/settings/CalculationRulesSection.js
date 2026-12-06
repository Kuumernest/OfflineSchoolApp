// src/components/settings/CalculationRulesSection.js
"use strict";

/**
 * How results are calculated — the phone's copy of
 * web/src/pages/settings/CalculationRulesSection.tsx.
 *
 * Nothing here is a school's choice: the calculation is decided once for every
 * school (shared/academicRules.js), so this states it, says which bar a class
 * without its own is judged against, and counts the year's results. Read only,
 * like web; the bars themselves are set on Promotion → Progression (linked).
 */

import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { router } from "expo-router";
import { hasPermission } from "../../utils/authHelpers";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../../i18n/useTranslation";
import { COLORS, ACCENT, SEMANTIC } from "../../theme/colors";
import { fetchCalculationRules } from "../../services/settings.service";
import { SCard, SCardTitle, Loading, ChipRow, settingsErrorText, ui } from "./SettingsUi";

// Web's own list: last calendar year, this one and the next, opening on this
// one (CalculationRulesSection.tsx:29-40) — not the school's year.
const CURRENT_YEAR = new Date().getFullYear();
const ACADEMIC_YEARS = [
  `${CURRENT_YEAR - 1}/${CURRENT_YEAR}`,
  `${CURRENT_YEAR}/${CURRENT_YEAR + 1}`,
  `${CURRENT_YEAR + 1}/${CURRENT_YEAR + 2}`,
];

const STATEMENTS = ["sequence", "absent", "grading", "promotion", "published"];

const sum = (impact, key) =>
  (impact?.sequence?.[key] ?? 0) + (impact?.term?.[key] ?? 0) + (impact?.annual?.[key] ?? 0);

export default function CalculationRulesSection({ schoolId }) {
  const { t } = useTranslation();
  const [year,    setYear]    = useState(ACADEMIC_YEARS[1]);
  const [data,    setData]    = useState(null);
  const [error,   setError]   = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!schoolId) return undefined;
    let live = true;
    setLoading(true);
    setError(null);
    fetchCalculationRules(schoolId, year)
      .then((d) => { if (live) setData(d); })
      .catch((err) => { if (live) { setData(null); setError(settingsErrorText(t, err, "settingsMore.rules.unavailable")); } })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [schoolId, year, t]);

  let body;
  if (loading) {
    body = <Loading />;
  } else if (error || !data?.bars) {
    body = <Text style={[st.text, { color: SEMANTIC.error.text, marginTop: 12 }]}>{error || t("settingsMore.rules.unavailable")}</Text>;
  } else {
    body = (
      <View style={{ marginTop: 12, gap: 10 }}>
        <Text style={st.text}>
          {data.bars.defaultBarSource === "school"
            ? t("settingsMore.rules.defaultBarSchool", { bar: data.bars.defaultBar })
            : t("settingsMore.rules.defaultBarPassMark", { bar: data.bars.defaultBar })}
          {" "}
          {/* A link, as on web, now that the phone has the progression screen;
              plain text for someone who cannot open it. */}
          {hasPermission("promotion.run", ["super_admin", "school_admin"]) ? (
            <Text
              style={[st.strong, { color: ACCENT.blue.deep, textDecorationLine: "underline" }]}
              onPress={() => router.push("/admin/promotion/progression")}
              accessibilityRole="link"
            >
              {t("settingsMore.rules.editBars")}
            </Text>
          ) : (
            <Text style={st.strong}>{t("settingsMore.rules.editBars")}</Text>
          )}
        </Text>
        <View style={st.countBox}>
          <Ionicons name="information-circle-outline" size={16} color={COLORS.textSecondary} />
          <Text style={[st.text, { flex: 1, color: COLORS.textSecondary }]}>
            {t("settingsMore.rules.counts", {
              published:   sum(data.impact, "published"),
              unpublished: sum(data.impact, "unpublished"),
            })}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <SCard>
      <SCardTitle icon="calculator" accent="slate">{t("settingsMore.rules.title")}</SCardTitle>
      <Text style={ui.blurb}>{t("settingsMore.rules.intro")}</Text>

      <Text style={ui.label}>{t("settingsMore.rules.year")}</Text>
      <ChipRow
        accent="slate"
        value={year}
        options={ACADEMIC_YEARS.map((y) => ({ value: y, label: y }))}
        onChange={setYear}
      />

      <View style={{ marginTop: 12, gap: 8 }}>
        {STATEMENTS.map((key) => (
          <View key={key} style={st.statement}>
            <Text style={st.text}>{t(`settingsMore.rules.statement.${key}`)}</Text>
          </View>
        ))}
      </View>

      {body}
    </SCard>
  );
}

const st = StyleSheet.create({
  statement: { borderWidth: 1, borderColor: COLORS.border, backgroundColor: ACCENT.slate.wash, borderRadius: 12, padding: 10 },
  text:      { fontSize: 13, lineHeight: 19, color: COLORS.text },
  strong:    { fontWeight: "600" },
  countBox:  { flexDirection: "row", gap: 8, alignItems: "flex-start", borderWidth: 1, borderColor: COLORS.border, borderRadius: 12, padding: 10 },
});
