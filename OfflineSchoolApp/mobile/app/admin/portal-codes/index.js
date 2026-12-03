// mobile/app/admin/portal-codes/index.js
//
// Portal access — issuing guardian codes. The phone's copy of the web's
// web/src/pages/portal/codes.tsx.
//
// Keyed on a guardian, not a student: ONE code covers a whole family
// (GuardianAccess.studentIds), so a parent with three children at the school
// signs in once and switches between them. Which children a code covers is
// chosen by the office — siblings are ticked together in "New guardian code".
// Siblings sharing a guardian's name or phone is normal; nothing here calls
// it a duplicate.
//
// "Linked to no student" is shown only when the server says the code has zero
// live children (backend/src/routes/documents.routes.js:678-701).
//
// A code is displayed exactly once — the server keeps only a hash.
// Office work: documents.manage, ADMIN_ROLES by default
// (backend/src/config/permissions.js:250). Online only.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator,
  Alert, RefreshControl, Modal, TextInput, KeyboardAvoidingView, Platform,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";

import PortalCodesService from "../../../src/services/portalCodes.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { formatDateTime } from "../../../src/i18n/format";
import { useAuthStore } from "../../../src/store/auth.store";
import { hasPermission } from "../../../src/utils/authHelpers";
import {
  useIsOnline, requireOnline, needsInternetFailureText, isOfflineError, NEEDS_INTERNET_KEY,
} from "../../../src/hooks/useNeedsInternet";
import { NeedsInternetNote } from "../../../src/components/NeedsInternetNote";
import { useScreenInsets } from "../../../src/hooks/useScreenInsets";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, EmptyState, Badge } from "../../../src/components/Tinted";

/** documents.manage defaults to ADMIN_ROLES (backend/src/config/permissions.js:250). */
const ADMIN_ROLES = ["super_admin", "school_admin"];

// ─────────────────────────────────────────────────────────────────────────────
// ROWS
// ─────────────────────────────────────────────────────────────────────────────

function AccessRow({ item: a, busy, isOnline, onReissue, onRevoke }) {
  const { t } = useTranslation();
  const title = a.label || a.guardianNames.join(", ") || "—";
  const off = busy || !isOnline;
  return (
    <View style={styles.row}>
      <Text style={styles.rowTitle}>{title}</Text>
      {/* The office's label, then whom the records name, if different. */}
      {a.label && a.guardianNames.some((g) => g !== a.label) ? (
        <Text style={styles.rowMeta}>{a.guardianNames.join(", ")}</Text>
      ) : null}

      <Text style={styles.fieldLabel}>{t("portalCodesM.covers")}</Text>
      {a.linkedToNoStudent ? (
        <Badge tone="warning" icon="warning-outline" label={t("portalCodesM.noStudent")} style={styles.selfStart} />
      ) : (
        <View style={styles.badges}>
          {a.children.map((c) => (
            <Badge key={c._id} accent="sky" label={c.name || c.enrollmentNo || "—"} />
          ))}
        </View>
      )}

      <View style={styles.statusLine}>
        {a.hasCode ? (
          <>
            <Badge tone="success" label={t("portalCodesM.hasAccess")} />
            {a.hint ? <Text style={styles.rowMeta}>{t("portalCodesM.endingIn", { hint: a.hint })}</Text> : null}
          </>
        ) : a.revokedAt ? (
          <Badge tone="error" label={t("portalCodesM.revoked")} />
        ) : (
          <Badge tone="warning" label={t("portalCodesM.noAccess")} />
        )}
      </View>
      <Text style={styles.rowMeta}>
        {t("portalCodesM.lastOpened", {
          date: a.lastSeenAt ? formatDateTime(a.lastSeenAt) : t("portalCodesM.neverShort"),
        })}
      </Text>

      <View style={styles.actions}>
        <TouchableOpacity
          style={[styles.btn, styles.btnSecondary, off && styles.btnOff]}
          onPress={() => onReissue(a)}
          disabled={off}
          accessibilityRole="button"
        >
          <Ionicons name="key-outline" size={15} color={COLORS.text} />
          <Text style={styles.btnSecondaryText}>{t("portalCodesM.reissue")}</Text>
        </TouchableOpacity>
        {a.hasCode && (
          <TouchableOpacity
            style={[styles.btn, styles.btnSecondary, off && styles.btnOff]}
            onPress={() => onRevoke(a)}
            disabled={off}
            accessibilityRole="button"
          >
            <Ionicons name="ban-outline" size={15} color={SEMANTIC.error.text} />
            <Text style={[styles.btnSecondaryText, { color: SEMANTIC.error.text }]}>{t("portalCodesM.revoke")}</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

function ChildPickRow({ item: s, picked, onToggle }) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity
      style={[styles.pickRow, picked && styles.pickRowOn]}
      onPress={() => onToggle(s._id)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: picked }}
    >
      <Ionicons
        name={picked ? "checkbox" : "square-outline"}
        size={20}
        color={picked ? ACCENT.sky.solid : COLORS.textSubtle}
      />
      <View style={styles.pickMain}>
        <Text style={styles.pickName} numberOfLines={1}>{s.name || s.enrollmentNo || s._id}</Text>
        {/* The recorded guardian helps find a family's other children. */}
        {(s.className || s.guardianName) ? (
          <Text style={styles.pickMeta} numberOfLines={1}>
            {[s.className, s.guardianName ? t("portalCodesM.guardianOf", { name: s.guardianName }) : null]
              .filter(Boolean).join(" · ")}
          </Text>
        ) : null}
      </View>
      <Text style={styles.pickEnrol}>{s.enrollmentNo ?? "—"}</Text>
    </TouchableOpacity>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SCREEN
// ─────────────────────────────────────────────────────────────────────────────

export default function PortalCodesScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");
  const isOnline = useIsOnline();
  const pad      = useScreenInsets({ top: 12, bottom: 24 });
  const allowed  = hasPermission("documents.manage", ADMIN_ROLES);

  const [rows,       setRows]       = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError,  setLoadError]  = useState(null);
  const [busy,       setBusy]       = useState(false);

  // New guardian code
  const [open,      setOpen]      = useState(false);
  const [label,     setLabel]     = useState("");
  const [picked,    setPicked]    = useState([]);
  const [query,     setQuery]     = useState("");
  const [students,  setStudents]  = useState([]);
  const [stuLoading, setStuLoading] = useState(false);
  const [stuError,  setStuError]  = useState(null);

  // Shown once
  const [issued, setIssued] = useState(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!schoolId || !allowed) { setLoading(false); return; }
    setLoadError(null);
    try {
      setRows(await PortalCodesService.fetchGuardianAccess({ schoolId }));
    } catch (err) {
      setRows([]);
      setLoadError(
        isOfflineError(err) ? t(NEEDS_INTERNET_KEY) : needsInternetFailureText(t, err, "portalCodesM.loadFailed")
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [schoolId, allowed, t]);

  useEffect(() => { setLoading(true); load(); }, [load]);

  // The roster is read when the form opens, as the web's query is enabled on `open`.
  useEffect(() => {
    if (!open || !schoolId) return undefined;
    let alive = true;
    setStuLoading(true);
    setStuError(null);
    PortalCodesService.fetchApprovedStudents({ schoolId })
      .then((list) => { if (alive) setStudents(list); })
      .catch((err) => {
        if (alive) setStuError(needsInternetFailureText(t, err, "portalCodesM.studentsFailed"));
      })
      .finally(() => { if (alive) setStuLoading(false); });
    return () => { alive = false; };
  }, [open, schoolId, t]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return students;
    return students.filter((s) => `${s.name ?? ""} ${s.enrollmentNo ?? ""}`.toLowerCase().includes(q));
  }, [students, query]);

  const toggle = useCallback((id) => {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  }, []);

  const closeForm = () => { setOpen(false); setLabel(""); setPicked([]); setQuery(""); };

  /**
   * The children are the identity that is always there: "Ateba Marie, Ateba
   * Paul" is what the person handing the slip over recognises
   * (web codes.tsx:70-90).
   */
  const issue = useCallback(async ({ accessId, studentIds, labelText }) => {
    if (!(await requireOnline(t, { title: t("portalCodesM.title") }))) return;
    setBusy(true);
    try {
      const payload = accessId
        ? { schoolId, accessId }
        : { schoolId, studentIds, label: labelText || null };
      const res = await PortalCodesService.issueGuardianCode(payload);

      const access = accessId ? rows.find((a) => a._id === accessId) : null;
      const childNames = access
        ? access.children.map((c) => c.name || c.enrollmentNo).filter(Boolean)
        : students.filter((s) => (studentIds ?? []).includes(s._id)).map((s) => s.name || s.enrollmentNo || s._id);
      const who = [access?.label || labelText, childNames.join(", ")].filter(Boolean).join(" · ");

      setIssued({ code: res.code, who });
      setCopied(false);
      closeForm();
      load();
    } catch (err) {
      Alert.alert(t("portalCodesM.issueFailed"), needsInternetFailureText(t, err, "portalCodesM.issueFailed"));
    } finally {
      setBusy(false);
    }
  }, [schoolId, rows, students, t, load]);

  const confirmReissue = useCallback((a) => {
    Alert.alert(
      t("portalCodesM.reissueTitle"),
      t("portalCodesM.reissueBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("portalCodesM.reissue"), onPress: () => issue({ accessId: a._id }) },
      ],
    );
  }, [issue, t]);

  const confirmRevoke = useCallback((a) => {
    Alert.alert(
      t("portalCodesM.revokeTitle"),
      t("portalCodesM.revokeBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("portalCodesM.revoke"),
          style: "destructive",
          onPress: async () => {
            if (!(await requireOnline(t, { title: t("portalCodesM.title") }))) return;
            setBusy(true);
            try {
              await PortalCodesService.revokeGuardianAccess({ schoolId, accessId: a._id });
            } catch (err) {
              Alert.alert(t("portalCodesM.revokeFailed"), needsInternetFailureText(t, err, "portalCodesM.revokeFailed"));
            } finally {
              setBusy(false);
              load();
            }
          },
        },
      ],
    );
  }, [schoolId, t, load]);

  const copy = async () => {
    if (!issued) return;
    try {
      await Clipboard.setStringAsync(issued.code);
      setCopied(true);
    } catch {
      // The code is on screen either way, which is what matters.
    }
  };

  if (!allowed) {
    return (
      <View style={styles.centre}>
        <EmptyState icon="lock-closed-outline" accent="sky" message={t("portalCodesM.notAllowed")} />
      </View>
    );
  }

  const orphanCount = rows.filter((a) => a.linkedToNoStudent).length;

  const header = (
    <View style={styles.headerBlock}>
      <Text style={styles.blurb}>{t("portalCodesM.blurb")}</Text>
      <Text style={styles.small}>{t("portalCodesM.portalWhere")}</Text>
      <NeedsInternetNote online={isOnline} />
      {orphanCount > 0 && (
        <View style={styles.warnBox}>
          <Ionicons name="warning-outline" size={16} color={SEMANTIC.warning.text} />
          <Text style={styles.warnText}>{t("portalCodesM.noStudentCount", { count: orphanCount })}</Text>
        </View>
      )}
    </View>
  );

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: pad.paddingTop }]}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={10} accessibilityRole="button">
          <Ionicons name="chevron-back" size={22} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon icon="key" accent="sky" style={styles.headerIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("portalCodesM.title")}</Text>
        </View>
        <TouchableOpacity
          style={[styles.newBtn, !isOnline && styles.btnOff]}
          onPress={() => setOpen(true)}
          disabled={!isOnline}
          accessibilityRole="button"
          accessibilityLabel={t("portalCodesM.newAccess")}
        >
          <Ionicons name="add" size={18} color={COLORS.onPrimary} />
          <Text style={styles.newBtnText}>{t("portalCodesM.newShort")}</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.centre}><ActivityIndicator color={ACCENT.sky.solid} /></View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(a) => String(a._id)}
          renderItem={({ item }) => (
            <AccessRow
              item={item}
              busy={busy}
              isOnline={isOnline}
              onReissue={confirmReissue}
              onRevoke={confirmRevoke}
            />
          )}
          ListHeaderComponent={header}
          contentContainerStyle={[styles.list, { paddingBottom: pad.paddingBottom }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(); }}
              tintColor={ACCENT.sky.solid}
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
                  icon="key-outline"
                  accent="sky"
                  title={t("portalCodesM.noAccess2")}
                  message={t("portalCodesM.noAccessHint")}
                />
              </View>
            )
          }
        />
      )}

      {/* New guardian code: one code, as many of the family's children as apply. */}
      <Modal visible={open} animationType="slide" onRequestClose={closeForm}>
        <KeyboardAvoidingView
          style={[styles.sheet, { paddingTop: pad.paddingTop, paddingBottom: pad.paddingBottom }]}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{t("portalCodesM.newAccess")}</Text>
            <TouchableOpacity onPress={closeForm} hitSlop={10} accessibilityRole="button" accessibilityLabel={t("common.close")}>
              <Ionicons name="close" size={22} color={COLORS.text} />
            </TouchableOpacity>
          </View>

          <Text style={styles.label}>{t("portalCodesM.guardianLabel")}</Text>
          <TextInput
            style={styles.input}
            value={label}
            onChangeText={setLabel}
            placeholder={t("portalCodesM.guardianPh")}
            placeholderTextColor={COLORS.textSubtle}
          />
          <Text style={styles.small}>{t("portalCodesM.guardianHint")}</Text>

          <Text style={styles.label}>{t("portalCodesM.pickChildren")}</Text>
          <Text style={styles.small}>{t("portalCodesM.childrenHint")}</Text>
          <View style={styles.search}>
            <Ionicons name="search" size={16} color={COLORS.textSubtle} />
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder={t("portalCodesM.searchChild")}
              placeholderTextColor={COLORS.textSubtle}
              autoCorrect={false}
            />
          </View>

          <View style={styles.pickList}>
            {stuLoading ? (
              <View style={styles.centre}><ActivityIndicator color={ACCENT.sky.solid} /></View>
            ) : stuError ? (
              <Text style={[styles.errorText, styles.pad]}>{stuError}</Text>
            ) : (
              <FlatList
                data={filtered}
                keyExtractor={(s) => s._id}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item }) => (
                  <ChildPickRow item={item} picked={picked.includes(item._id)} onToggle={toggle} />
                )}
              />
            )}
          </View>

          <View style={styles.selectedLine}>
            <Ionicons name="people-outline" size={15} color={COLORS.textSecondary} />
            <Text style={styles.small}>{t("portalCodesM.selectedCount", { count: picked.length })}</Text>
          </View>

          <View style={styles.sheetActions}>
            <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={closeForm}>
              <Text style={styles.btnSecondaryText}>{t("common.cancel")}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.btn, styles.btnPrimary, (picked.length === 0 || busy || !isOnline) && styles.btnOff]}
              disabled={picked.length === 0 || busy || !isOnline}
              onPress={() => issue({ studentIds: picked, labelText: label.trim() })}
            >
              {busy
                ? <ActivityIndicator color={COLORS.onPrimary} size="small" />
                : <Text style={styles.btnPrimaryText}>{t("portalCodesM.issue")}</Text>}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Shown once. There is no way back to it. */}
      <Modal visible={Boolean(issued)} transparent animationType="fade" onRequestClose={() => {}}>
        <View style={styles.backdrop}>
          <View style={styles.card}>
            <Text style={styles.sheetTitle}>{t("portalCodesM.newCodeTitle")}</Text>
            <Text style={[styles.small, styles.mt]}>{t("portalCodesM.newCodeBody")}</Text>
            <View style={styles.codeBox}>
              {issued?.who ? <Text style={styles.codeWho}>{issued.who}</Text> : null}
              <Text style={styles.code} selectable>{issued?.code}</Text>
            </View>
            <View style={styles.sheetActions}>
              <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={copy}>
                <Ionicons name={copied ? "checkmark" : "copy-outline"} size={15} color={COLORS.text} />
                <Text style={styles.btnSecondaryText}>{copied ? t("portalCodesM.copied") : t("portalCodesM.copy")}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.btn, styles.btnPrimary]} onPress={() => setIssued(null)}>
                <Text style={styles.btnPrimaryText}>{t("common.done")}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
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
  newBtn: {
    flexDirection: "row", alignItems: "center", gap: 4,
    backgroundColor: ACCENT.sky.solid, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 7,
  },
  newBtnText: { color: COLORS.onPrimary, fontSize: 13, fontWeight: "700" },

  list: { padding: 16 },
  headerBlock: { marginBottom: 8 },
  blurb: { fontSize: 13, color: COLORS.textSecondary, lineHeight: 18 },
  small: { fontSize: 12, color: COLORS.textSecondary, marginTop: 4 },
  mt: { marginTop: 8 },
  pad: { padding: 16 },
  warnBox: {
    flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8,
    backgroundColor: SEMANTIC.warning.bg, borderColor: SEMANTIC.warning.box, borderWidth: 1,
    borderRadius: 10, padding: 10,
  },
  warnText: { flex: 1, fontSize: 13, color: SEMANTIC.warning.text },

  row: {
    backgroundColor: COLORS.surface, borderRadius: 12,
    borderWidth: 1, borderColor: COLORS.border,
    borderLeftWidth: 3, borderLeftColor: ACCENT.sky.base,
    padding: 12, marginBottom: 10,
  },
  rowTitle: { fontSize: 14, fontWeight: "600", color: COLORS.text },
  rowMeta: { marginTop: 2, fontSize: 12, color: COLORS.textSecondary },
  fieldLabel: { marginTop: 8, marginBottom: 4, fontSize: 11, fontWeight: "600", color: COLORS.textSubtle },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  selfStart: { alignSelf: "flex-start" },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 10 },

  btn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 9, minHeight: 38,
  },
  btnPrimary: { backgroundColor: ACCENT.sky.solid },
  btnSecondary: { backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border },
  btnOff: { opacity: 0.45 },
  btnPrimaryText: { color: COLORS.onPrimary, fontSize: 13, fontWeight: "700" },
  btnSecondaryText: { color: COLORS.text, fontSize: 13, fontWeight: "600" },

  emptyWrap: { paddingVertical: 32, alignItems: "center" },
  errorText: { fontSize: 13, color: SEMANTIC.error.text, textAlign: "center", marginBottom: 12 },
  retry: {
    paddingHorizontal: 16, paddingVertical: 9, borderRadius: 9,
    borderWidth: 1, borderColor: ACCENT.sky.base, backgroundColor: ACCENT.sky.wash,
  },
  retryText: { fontSize: 13, fontWeight: "600", color: ACCENT.sky.deep },

  sheet: { flex: 1, backgroundColor: COLORS.surface, paddingHorizontal: 16 },
  sheetHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sheetTitle: { fontSize: 17, fontWeight: "700", color: COLORS.text },
  label: { marginTop: 14, marginBottom: 6, fontSize: 13, fontWeight: "600", color: COLORS.text },
  input: {
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    paddingHorizontal: 10, paddingVertical: 9, fontSize: 14, color: COLORS.text, backgroundColor: COLORS.page,
  },
  search: {
    flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8,
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    paddingHorizontal: 10, backgroundColor: COLORS.page,
  },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14, color: COLORS.text },
  pickList: {
    flex: 1, marginTop: 8, borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, overflow: "hidden",
  },
  pickRow: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 12, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  pickRowOn: { backgroundColor: ACCENT.sky.wash },
  pickMain: { flex: 1, minWidth: 0 },
  pickName: { fontSize: 14, color: COLORS.text },
  pickMeta: { marginTop: 1, fontSize: 11, color: COLORS.textSubtle },
  pickEnrol: { fontSize: 12, color: COLORS.textSecondary },
  selectedLine: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 },
  sheetActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 14 },

  backdrop: { flex: 1, backgroundColor: "rgba(15,23,42,0.45)", justifyContent: "center", padding: 20 },
  card: { backgroundColor: COLORS.surface, borderRadius: 14, padding: 18 },
  codeBox: {
    marginTop: 14, borderWidth: 1, borderColor: COLORS.border, borderRadius: 12,
    backgroundColor: COLORS.page, paddingVertical: 18, paddingHorizontal: 12, alignItems: "center",
  },
  codeWho: { fontSize: 12, color: COLORS.textSecondary, textAlign: "center" },
  code: {
    marginTop: 8, fontSize: 24, fontWeight: "800", letterSpacing: 3, color: COLORS.text,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
});
