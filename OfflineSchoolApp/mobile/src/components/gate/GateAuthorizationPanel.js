// src/components/gate/GateAuthorizationPanel.js
//
// Gate passes for one pupil — the ones in force, and issuing or revoking one.
// The phone's copy of web/src/pages/gate/AuthorizationPanel.tsx.
//
// Shown only to a gate.authorize holder who also holds gate.verify, as web
// (VerificationCard.tsx:293): the list is GET /gate/authorizations, which
// needs gate.verify, and issuing/revoking needs gate.authorize
// (backend/src/routes/gate.routes.js:224-268). A reason is required both
// ways (gate.service.js authorize / revokeAuthorization). Everything here
// needs a connection, as on web; offline the buttons say so.
//
// The forms are inline rather than in a Modal: the panel already sits in an
// overlay on the camera, and the date picker opens its own sheet on iOS.

import React, { useCallback, useEffect, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, Alert } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import GateService from "../../services/gate.service";
import DateField from "../DateField";
import { useTranslation } from "../../i18n/useTranslation";
import { formatDate } from "../../i18n/format";
import { errorText } from "../../utils/appError";
import { COLORS, ACCENT, SEMANTIC } from "../../theme/colors";

/** The server's sentence when it gave one; the generic line otherwise. */
const reasonOf = (t, err) => err?.response?.data?.message || errorText(t, err);

export default function GateAuthorizationPanel({
  schoolId, studentId, studentName, isOnline, onChanged, onEditingChange,
}) {
  const { t } = useTranslation();

  const [rows, setRows]         = useState([]);
  const [loading, setLoading]   = useState(false);
  const [failed, setFailed]     = useState(false);

  const [granting, setGranting]     = useState(false);
  const [validFrom, setValidFrom]   = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [reason, setReason]         = useState("");

  const [revoking, setRevoking]         = useState(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [busy, setBusy]                 = useState(false);

  // The screen pauses the camera while a form is open: a card passing the
  // lens must not replace the pupil whose pass is being written.
  useEffect(() => {
    onEditingChange?.(granting || Boolean(revoking));
  }, [granting, revoking, onEditingChange]);
  useEffect(() => () => onEditingChange?.(false), [onEditingChange]);

  const load = useCallback(async () => {
    if (!studentId || !isOnline) return;
    setLoading(true);
    setFailed(false);
    try {
      const list = await GateService.listAuthorizations({ schoolId, studentId });
      setRows(list.filter((a) => !a.revokedAt));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [schoolId, studentId, isOnline]);

  useEffect(() => { load(); }, [load]);

  const after = async () => {
    await load();
    onChanged?.(studentId);
  };

  // web AuthorizationPanel.tsx:90 — an end date, and not before the start.
  const datesOk = Boolean(validUntil) && (!validFrom || validFrom <= validUntil);

  const grant = async () => {
    if (!datesOk || !reason.trim() || !isOnline || busy) return;
    setBusy(true);
    try {
      await GateService.createAuthorization({ schoolId, studentId, validFrom, validUntil, reason });
      Alert.alert(t("gateMore.auth.title"), t("gateMore.auth.granted"));
      setGranting(false);
      setValidFrom(""); setValidUntil(""); setReason("");
      await after();
    } catch (err) {
      Alert.alert(t("gateMore.auth.grantFailed"), reasonOf(t, err));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!revoking || !revokeReason.trim() || !isOnline || busy) return;
    setBusy(true);
    try {
      await GateService.revokeAuthorization({ schoolId, id: revoking._id, reason: revokeReason });
      Alert.alert(t("gateMore.auth.title"), t("gateMore.auth.revoked"));
      setRevoking(null); setRevokeReason("");
      await after();
    } catch (err) {
      Alert.alert(t("gateMore.auth.revokeFailed"), reasonOf(t, err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Ionicons name="shield-checkmark-outline" size={16} color={ACCENT.indigo.solid} />
        <Text style={styles.title}>{t("gateMore.auth.title")}</Text>
        {!granting && (
          <TouchableOpacity
            style={[styles.smallBtn, !isOnline && styles.disabled]}
            onPress={() => { setGranting(true); setRevoking(null); }}
            disabled={!isOnline}
            accessibilityRole="button"
          >
            <Ionicons name="add-circle-outline" size={14} color={ACCENT.indigo.deep} />
            <Text style={styles.smallBtnText}>{t("gateMore.auth.authorize")}</Text>
          </TouchableOpacity>
        )}
      </View>

      {!isOnline ? (
        <Text style={styles.muted}>{t("gateMore.auth.needsConnection")}</Text>
      ) : failed ? (
        <Text style={styles.muted}>{t("gateMore.auth.loadFailed")}</Text>
      ) : loading && rows.length === 0 ? (
        <ActivityIndicator size="small" color={COLORS.textSecondary} style={{ marginTop: 6 }} />
      ) : rows.length === 0 ? (
        <Text style={styles.muted}>{t("gateMore.auth.none")}</Text>
      ) : (
        rows.map((a) => (
          <View key={String(a._id)} style={styles.row}>
            <View style={styles.rowTop}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.range}>
                  {t("gateMore.auth.range", { from: formatDate(a.validFrom), until: formatDate(a.validUntil) })}
                </Text>
                {a.reason ? <Text style={styles.muted}>{a.reason}</Text> : null}
              </View>
              {revoking?._id !== a._id && (
                <TouchableOpacity
                  style={[styles.smallBtn, styles.dangerBtn, !isOnline && styles.disabled]}
                  onPress={() => { setRevoking(a); setRevokeReason(""); setGranting(false); }}
                  disabled={!isOnline}
                  accessibilityRole="button"
                >
                  <Ionicons name="close-circle-outline" size={14} color={SEMANTIC.error.text} />
                  <Text style={[styles.smallBtnText, { color: SEMANTIC.error.text }]}>{t("gateMore.auth.revoke")}</Text>
                </TouchableOpacity>
              )}
            </View>

            {revoking?._id === a._id && (
              <View style={styles.form}>
                <Text style={styles.blurb}>
                  {t("gateMore.auth.revokeBlurb", {
                    name: studentName ?? "",
                    from: formatDate(a.validFrom),
                    until: formatDate(a.validUntil),
                  })}
                </Text>
                <Text style={styles.label}>{t("gateMore.auth.reason")} *</Text>
                <TextInput
                  style={styles.input}
                  value={revokeReason}
                  onChangeText={setRevokeReason}
                  multiline
                  textAlignVertical="top"
                  accessibilityLabel={t("gateMore.auth.reason")}
                />
                <View style={styles.actions}>
                  <TouchableOpacity onPress={() => { setRevoking(null); setRevokeReason(""); }} style={styles.cancelBtn}>
                    <Text style={styles.cancelText}>{t("common.cancel")}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={revoke}
                    disabled={!revokeReason.trim() || busy || !isOnline}
                    style={[styles.primaryBtn, { backgroundColor: SEMANTIC.error.icon },
                      (!revokeReason.trim() || busy || !isOnline) && styles.disabled]}
                  >
                    {busy ? <ActivityIndicator size="small" color={COLORS.onPrimary} />
                      : <Text style={styles.primaryText}>{t("gateMore.auth.revoke")}</Text>}
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        ))
      )}

      {granting && (
        <View style={styles.form}>
          <Text style={styles.formTitle}>{t("gateMore.auth.grantTitle", { name: studentName ?? "" })}</Text>
          <Text style={styles.blurb}>{t("gateMore.auth.grantBlurb")}</Text>
          <DateField
            label={t("gateMore.auth.validFrom")}
            value={validFrom}
            onChange={setValidFrom}
            hint={t("gateMore.auth.validFromHint")}
          />
          <DateField
            label={t("gateMore.auth.validUntil")}
            value={validUntil}
            onChange={setValidUntil}
            required
            error={validFrom && validUntil && validFrom > validUntil ? t("gateMore.auth.endBeforeStart") : undefined}
          />
          <Text style={styles.label}>{t("gateMore.auth.reason")} *</Text>
          <TextInput
            style={styles.input}
            value={reason}
            onChangeText={setReason}
            multiline
            textAlignVertical="top"
            accessibilityLabel={t("gateMore.auth.reason")}
          />
          <View style={styles.actions}>
            <TouchableOpacity onPress={() => setGranting(false)} style={styles.cancelBtn}>
              <Text style={styles.cancelText}>{t("common.cancel")}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={grant}
              disabled={!datesOk || !reason.trim() || busy || !isOnline}
              style={[styles.primaryBtn, (!datesOk || !reason.trim() || busy || !isOnline) && styles.disabled]}
            >
              {busy ? <ActivityIndicator size="small" color={COLORS.onPrimary} />
                : <Text style={styles.primaryText}>{t("gateMore.auth.grant")}</Text>}
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap:   { marginTop: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: COLORS.border },
  head:   { flexDirection: "row", alignItems: "center", gap: 6 },
  title:  { flex: 1, fontSize: 14, fontWeight: "700", color: COLORS.text },
  muted:  { marginTop: 4, fontSize: 12, color: COLORS.textSecondary },
  row:    { marginTop: 8, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: COLORS.border },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  range:  { fontSize: 13, fontWeight: "600", color: COLORS.text },
  smallBtn: {
    flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8,
    backgroundColor: ACCENT.indigo.wash, borderWidth: 1, borderColor: ACCENT.indigo.base + "4D",
  },
  dangerBtn:    { backgroundColor: SEMANTIC.error.bg, borderColor: SEMANTIC.error.box },
  smallBtnText: { fontSize: 12, fontWeight: "700", color: ACCENT.indigo.deep },
  disabled:     { opacity: 0.5 },
  form:      { marginTop: 10 },
  formTitle: { fontSize: 14, fontWeight: "700", color: COLORS.text },
  blurb:     { marginTop: 4, marginBottom: 10, fontSize: 12, lineHeight: 17, color: COLORS.textSecondary },
  label:     { fontSize: 13, fontWeight: "600", color: COLORS.text, marginBottom: 6 },
  input: {
    minHeight: 64, borderWidth: 1.5, borderColor: COLORS.border, borderRadius: 10,
    padding: 10, fontSize: 14, color: COLORS.text, backgroundColor: COLORS.surface,
  },
  actions:     { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 10 },
  cancelBtn:   { paddingHorizontal: 14, height: 40, justifyContent: "center" },
  cancelText:  { fontSize: 14, fontWeight: "600", color: COLORS.textSecondary },
  primaryBtn:  { paddingHorizontal: 16, height: 40, borderRadius: 10, justifyContent: "center", backgroundColor: ACCENT.indigo.solid },
  primaryText: { color: COLORS.onPrimary, fontSize: 14, fontWeight: "700" },
});
