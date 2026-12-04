// src/components/NavMenu.js
//
// A role's features, grouped as the web console's sidebar groups them
// (src/config/navigation.js). Drawn on each home screen in place of the loose
// tile grids: a labelled heading per group (Overview, People, Academics …),
// and under it one row per page. An entry with pages of its own (Students,
// Fees, Exams …) is a row that opens in place to show them, as a group opens
// in the web rail.
//
// Rows are at least 52 dp tall, labels wrap rather than truncate (a French
// label such as "Progression des classes" must stay whole at 360 dp), and
// nothing here scrolls sideways. The menu does not scroll on its own: it sits
// inside the home screen's ScrollView, which owns the safe-area padding.

import React, { useMemo, useState, useCallback } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTranslation } from "../i18n/useTranslation";
import { useAuthStore } from "../store/auth.store";
import { hasPermission, hasRole } from "../utils/authHelpers";
import { buildMenu } from "../config/navigation";
import { TileIcon } from "./Tiles";
import { COLORS } from "../theme/colors";

const CAN = { hasPermission, hasRole };

const Badge = ({ count }) =>
  count > 0 ? (
    <View style={s.badge}>
      <Text style={s.badgeText}>{count > 99 ? "99+" : count}</Text>
    </View>
  ) : null;

function Row({ item, depth, badge, onPress }) {
  const { t } = useTranslation();
  const label = t(item.labelKey);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={badge > 0 ? `${label} (${badge})` : label}
      testID={`nav-${item.id}`}
      style={({ pressed }) => [s.row, depth > 0 && s.childRow, pressed && s.pressed]}
    >
      {depth > 0 ? <View style={s.dot} /> : <TileIcon kind={item.kind} icon={item.icon} size={36} />}
      <Text style={[s.label, depth > 0 && s.childLabel]}>{label}</Text>
      <Badge count={badge} />
      <Ionicons name="chevron-forward" size={16} color={COLORS.textSecondary} />
    </Pressable>
  );
}

function ParentRow({ item, open, count, badge, onToggle }) {
  const { t } = useTranslation();
  const label = t(item.labelKey);
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t("navM.pages", { count })}
      accessibilityState={{ expanded: open }}
      testID={`nav-${item.id}`}
      style={({ pressed }) => [s.row, pressed && s.pressed]}
    >
      <TileIcon kind={item.kind} icon={item.icon} size={36} />
      <View style={s.labelCol}>
        <Text style={s.colLabel}>{label}</Text>
        {!open ? <Text style={s.sub}>{t("navM.pages", { count })}</Text> : null}
      </View>
      {!open ? <Badge count={badge} /> : null}
      <Ionicons name={open ? "chevron-up" : "chevron-down"} size={18} color={COLORS.textSecondary} />
    </Pressable>
  );
}

/**
 * @param {"office"|"teacher"|"student"} surface  which home screen this is
 * @param {(route: string) => void} onNavigate     what a tap on a page does
 * @param {Record<string, number>} [badges]       counts by an entry's `badge`
 */
export default function NavMenu({ surface, onNavigate, badges = {} }) {
  const { t } = useTranslation();
  // Rebuilt when the session changes: a fresh sign-in brings a new role and
  // a new permission list together.
  const user = useAuthStore((st) => st.user);
  const menu = useMemo(
    () => buildMenu(surface, CAN),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [surface, user?.role, user?.permissions]
  );
  const [open, setOpen] = useState({});
  const toggle = useCallback((id) => setOpen((o) => ({ ...o, [id]: !o[id] })), []);

  return (
    <View style={s.root} accessibilityLabel={t("navM.menuLabel")}>
      {menu.map(({ group, items }) => (
        <View key={group.id} style={s.group} testID={`nav-group-${group.id}`}>
          <Text style={s.heading} accessibilityRole="header">{t(group.labelKey)}</Text>
          <View style={s.card}>
            {items.map((item, i) => (
              <View key={item.id} style={i > 0 && s.divider}>
                {item.children ? (
                  <>
                    <ParentRow
                      item={item}
                      open={!!open[item.id]}
                      count={item.children.length}
                      badge={item.children.reduce((n, c) => n + (badges[c.badge] ?? 0), 0)}
                      onToggle={() => toggle(item.id)}
                    />
                    {open[item.id]
                      ? item.children.map((c) => (
                          <Row key={c.id} item={c} depth={1} badge={badges[c.badge] ?? 0} onPress={() => onNavigate(c.route)} />
                        ))
                      : null}
                  </>
                ) : (
                  <Row item={item} depth={0} badge={badges[item.badge] ?? 0} onPress={() => onNavigate(item.route)} />
                )}
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  root:    { paddingHorizontal: 16, paddingTop: 12 },
  group:   { marginTop: 12 },
  heading: {
    fontSize: 12, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase",
    color: COLORS.textSecondary, marginBottom: 6, marginLeft: 4,
  },
  card: {
    backgroundColor: COLORS.surface, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border,
    overflow: "hidden",
  },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.border },
  row: {
    flexDirection: "row", alignItems: "center", gap: 12,
    minHeight: 52, paddingVertical: 8, paddingHorizontal: 12,
  },
  childRow: { minHeight: 48, paddingLeft: 30 },
  pressed:  { backgroundColor: COLORS.page },
  dot:      { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.textSecondary, marginHorizontal: 4 },
  labelCol: { flex: 1, minWidth: 0 },
  label:    { flex: 1, minWidth: 0, flexShrink: 1, fontSize: 15, fontWeight: "600", color: COLORS.text },
  colLabel: { fontSize: 15, fontWeight: "600", color: COLORS.text },
  childLabel: { fontWeight: "500" },
  sub:      { fontSize: 12, color: COLORS.textSecondary, marginTop: 1 },
  badge: {
    minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6,
    alignItems: "center", justifyContent: "center", backgroundColor: COLORS.danger,
  },
  badgeText: { fontSize: 11, fontWeight: "700", color: COLORS.onPrimary },
});
