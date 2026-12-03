// src/components/RegisterDateStepper.js
"use strict";

/**
 * The day a register is for: previous day / next day, never past today.
 *
 * Mirrors the web console's date stepper (web pages/attendance/index.tsx): a
 * register for a past day can be opened and corrected, one for a future day
 * cannot be marked, so the forward arrow stops at today. There is no limit
 * backwards — the server accepts any day (attendance.routes.js dateStr) and
 * the web picker sets only `max`.
 */

import React from "react";
import { View, Text, StyleSheet, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "../i18n/useTranslation";
import { COLORS, ACCENT } from "../theme/colors";
import { parseDateKey, shiftDateKey, todayKey, isFutureDate } from "../utils/localDate";

/** "Tue, Dec 2", from the catalogue's day and month names. */
export const formatDateKey = (key, t) => {
  const d = parseDateKey(key);
  return `${t(`attAdmin.day${d.getDay()}`)}, ${t(`attAdmin.mon${d.getMonth()}`)} ${d.getDate()}`;
};

export default function RegisterDateStepper({ date, onChange, disabled = false }) {
  const { t } = useTranslation();
  const today   = todayKey();
  const isToday = date === today;
  const nextOff = disabled || isFutureDate(shiftDateKey(date, 1));

  return (
    <View style={s.bar}>
      <TouchableOpacity
        style={[s.arrow, disabled && s.off]}
        onPress={() => onChange(shiftDateKey(date, -1))}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={t("attDate.prevDay")}
        activeOpacity={0.7}
      >
        <Ionicons name="chevron-back" size={18} color={COLORS.text} />
      </TouchableOpacity>

      <View style={s.center}>
        <Text style={s.date} numberOfLines={1}>{formatDateKey(date, t)}</Text>
        <Text style={[s.tag, !isToday && s.tagPast]} numberOfLines={1}>
          {isToday ? t("attDate.today") : t("attDate.pastDay")}
        </Text>
      </View>

      {!isToday && (
        <TouchableOpacity
          style={[s.todayBtn, disabled && s.off]}
          onPress={() => onChange(today)}
          disabled={disabled}
          accessibilityRole="button"
          activeOpacity={0.7}
        >
          <Text style={s.todayBtnText}>{t("attDate.goToday")}</Text>
        </TouchableOpacity>
      )}

      <TouchableOpacity
        style={[s.arrow, nextOff && s.off]}
        onPress={() => onChange(shiftDateKey(date, 1))}
        disabled={nextOff}
        accessibilityRole="button"
        accessibilityLabel={t("attDate.nextDay")}
        accessibilityState={{ disabled: nextOff }}
        activeOpacity={0.7}
      >
        <Ionicons name="chevron-forward" size={18} color={COLORS.text} />
      </TouchableOpacity>
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               8,
    paddingHorizontal: 16,
    paddingVertical:   8,
    backgroundColor:   COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  arrow: {
    width:           36,
    height:          36,
    borderRadius:    10,
    borderWidth:     1,
    borderColor:     COLORS.border,
    backgroundColor: COLORS.page,
    alignItems:      "center",
    justifyContent:  "center",
  },
  off:     { opacity: 0.35 },
  center:  { flex: 1, alignItems: "center" },
  date:    { fontSize: 14, fontWeight: "700", color: COLORS.text },
  tag:     { fontSize: 11, fontWeight: "600", color: ACCENT.green.deep, marginTop: 1 },
  tagPast: { color: ACCENT.amber.deep },
  todayBtn: {
    paddingHorizontal: 10,
    paddingVertical:   6,
    borderRadius:      8,
    borderWidth:       1,
    borderColor:       ACCENT.green.base,
    backgroundColor:   ACCENT.green.wash,
  },
  todayBtnText: { fontSize: 12, fontWeight: "700", color: ACCENT.green.deep },
});
