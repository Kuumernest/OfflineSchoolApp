// src/components/OptionSheet.js
"use strict";

/**
 * A bottom sheet that picks one value from a list — the phone's version of a
 * web <SelectField>. Used where the web console offers a dropdown (a pupil's
 * next class, a class's destination). The list is given whole by the caller;
 * this component only shows it and answers with the chosen value.
 *
 *   <OptionSheet
 *     visible={open} title={t("…")} value={current}
 *     options={[{ value, label }]} emptyOption={{ value: null, label: t("…") }}
 *     onPick={(v) => …} onClose={() => …}
 *   />
 */

import React from "react";
import {
  Modal, View, Text, TouchableOpacity, FlatList, StyleSheet,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { COLORS, ACCENT } from "../theme/colors";

export function OptionSheet({
  visible, title, options = [], value, emptyOption, onPick, onClose, closeLabel,
}) {
  const rows = emptyOption ? [emptyOption, ...options] : options;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={onClose} />
      <View style={styles.sheet}>
        <View style={styles.head}>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          <TouchableOpacity
            onPress={onClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={closeLabel}
          >
            <Ionicons name="close" size={22} color={COLORS.textSecondary} />
          </TouchableOpacity>
        </View>
        <FlatList
          data={rows}
          keyExtractor={(o) => String(o.value ?? "__none__")}
          renderItem={({ item }) => {
            const selected = (item.value ?? null) === (value ?? null);
            return (
              <TouchableOpacity
                style={[styles.row, selected && styles.rowSelected]}
                onPress={() => onPick(item.value ?? null)}
                activeOpacity={0.7}
              >
                <Text style={[styles.rowText, selected && styles.rowTextSelected]} numberOfLines={2}>
                  {item.label}
                </Text>
                {selected && <Ionicons name="checkmark" size={18} color={ACCENT.blue.deep} />}
              </TouchableOpacity>
            );
          }}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(15,23,42,0.35)" },
  sheet: {
    maxHeight: "70%", backgroundColor: COLORS.surface,
    borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingBottom: 24,
  },
  head: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 16, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  title: { flex: 1, fontSize: 15, fontWeight: "700", color: COLORS.text },
  row: {
    flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: 16, paddingVertical: 13,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  rowSelected:     { backgroundColor: ACCENT.blue.wash },
  rowText:         { flex: 1, fontSize: 14, color: COLORS.text },
  rowTextSelected: { fontWeight: "700", color: ACCENT.blue.deep },
});

export default OptionSheet;
