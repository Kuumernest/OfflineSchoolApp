// mobile/src/components/AnnouncementLifecycleBadge.js
//
// The live / scheduled / expired badge web puts on every announcement
// (web/src/pages/announcements/index.tsx:94-99 — live success, scheduled info,
// expired and inactive neutral).

import React from "react";
import { View, Text, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../i18n/useTranslation";
import { lifecycleOf } from "../utils/announcementLifecycle";
import { statusBadge, accentBadge } from "../theme/colors";

const LOOK = {
  live:      { icon: "radio-outline",    labelKey: "annMore.lifecycle.live",      badge: () => statusBadge("success") },
  scheduled: { icon: "calendar-outline", labelKey: "annMore.lifecycle.scheduled", badge: () => statusBadge("info") },
  expired:   { icon: "time-outline",     labelKey: "annMore.lifecycle.expired",   badge: () => accentBadge("slate") },
  inactive:  { icon: "remove-circle-outline", labelKey: "annMore.lifecycle.inactive", badge: () => accentBadge("slate") },
};

export default function AnnouncementLifecycleBadge({ announcement, style }) {
  const { t } = useTranslation();
  const look = LOOK[lifecycleOf(announcement)];
  const c = look.badge();
  return (
    <View style={[styles.badge, { backgroundColor: c.bg, borderColor: c.border }, style]}>
      <Ionicons name={look.icon} size={10} color={c.text} />
      <Text style={[styles.text, { color: c.text }]}>{t(look.labelKey)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row", alignItems: "center", gap: 3,
    paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, borderWidth: 1,
  },
  text: { fontSize: 10, fontWeight: "700" },
});
