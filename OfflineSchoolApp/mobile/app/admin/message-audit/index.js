// mobile/app/admin/message-audit/index.js
//
// Message audit, for administrators — the phone's copy of the web's
// web/src/pages/messages/audit.tsx.
//
// A safeguarding question starts with "what has this pupil been sending" and
// has to be answerable. Deliberately not comfortable: search for a person,
// see the threads they are in (metadata only), and reading one is a separate
// tap that the server records.
//
// Administrators only: messages.audit is ADMIN_ROLES and non-delegable
// (backend/src/config/permissions.js:289); the server checks it again and
// also refuses when the school has switched auditing off — the screen shows
// that refusal rather than pretending to be empty.
//
// Nothing read here is stored on the phone (src/services/messageAudit.service.js).

import { useCallback, useEffect, useState } from "react";
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator,
  TextInput, Linking, BackHandler,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import AuditService from "../../../src/services/messageAudit.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { formatDateTime } from "../../../src/i18n/format";
import { hasPermission } from "../../../src/utils/authHelpers";
import { participantName } from "../../../src/utils/participantName";
import {
  needsInternetFailureText, isOfflineError, NEEDS_INTERNET_KEY,
} from "../../../src/hooks/useNeedsInternet";
import { useScreenInsets } from "../../../src/hooks/useScreenInsets";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, EmptyState, Badge } from "../../../src/components/Tinted";

/** messages.audit defaults (backend/src/config/permissions.js:289). */
const ADMIN_ROLES = ["super_admin", "school_admin"];

const KINDS = ["direct", "class", "subject", "group"];
const ROLES = ["super_admin", "school_admin", "admin", "bursar", "teacher", "student"];
const MAX_NAMED = 3;

const kindLabel = (t, kind) => (KINDS.includes(kind) ? t(`msgAuditM.kind_${kind}`) : String(kind ?? ""));

/** Up to three names, then a count (web pages/messages/participants.ts). */
const summarise = (participants, t) => {
  const names = (participants ?? []).map((p) => participantName(p, t) || p.id).filter(Boolean);
  if (names.length <= MAX_NAMED) return names.join(", ");
  return t("msgAuditM.andMore", { names: names.slice(0, MAX_NAMED).join(", "), count: names.length - MAX_NAMED });
};

const senderRole = (t, sender) => {
  if (!sender) return "";
  if (sender.kind === "guardian") return t("msgAuditM.role_guardian");
  const r = String(sender.role ?? "");
  return ROLES.includes(r) ? t(`msgAuditM.role_${r}`) : (r || String(sender.kind ?? ""));
};

/** The failure in words: no connection, the server's own refusal, or generic. */
const failText = (t, err, fallbackKey) =>
  isOfflineError(err) ? t(NEEDS_INTERNET_KEY) : (AuditService.auditErrorText(err) || needsInternetFailureText(t, err, fallbackKey));

// ─────────────────────────────────────────────────────────────────────────────

function ConversationRow({ item: c, onRead }) {
  const { t } = useTranslation();
  return (
    <View style={styles.row}>
      <View style={styles.rowTop}>
        <View style={styles.rowMain}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {c.title || t("msgAuditM.directConversation")}
          </Text>
          <Text style={styles.rowMeta} numberOfLines={2}>{summarise(c.participants, t)}</Text>
        </View>
        <Badge accent="sky" label={kindLabel(t, c.kind)} />
      </View>
      <View style={styles.rowBottom}>
        <Text style={styles.rowMeta}>
          {t("msgAuditM.people", { count: c.participants?.length ?? 0 })}
          {" · "}
          {t("msgAuditM.lastActivity", { date: formatDateTime(c.lastMessageAt) })}
        </Text>
        <TouchableOpacity style={styles.readBtn} onPress={() => onRead(c)} accessibilityRole="button">
          <Ionicons name="eye-outline" size={14} color={COLORS.text} />
          <Text style={styles.readText}>{t("msgAuditM.read")}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function AuditMessage({ item: m }) {
  const { t } = useTranslation();
  const composedElsewhere = m.deviceCreatedAt && m.createdAt
    && new Date(m.deviceCreatedAt).toDateString() !== new Date(m.createdAt).toDateString();
  return (
    <View style={[styles.msg, m.isDeleted && styles.msgDeleted]}>
      <View style={styles.msgHead}>
        <Text style={styles.msgSeq}>{m.seq ?? "—"}</Text>
        <View style={styles.rowMain}>
          <Text style={styles.msgSender} numberOfLines={1}>
            {(m.sender ? participantName(m.sender, t) : "") || t("msgAuditM.unknownSender")}
          </Text>
          <Text style={styles.rowMeta}>{senderRole(t, m.sender)}</Text>
        </View>
        <View style={styles.msgTimes}>
          <Text style={styles.rowMeta}>{formatDateTime(m.createdAt)}</Text>
          {/* What the sender's own clock said, when it disagreed: composed
              long before it reached the server (web audit.tsx:177-186). */}
          {composedElsewhere ? (
            <Text style={styles.composed}>{t("msgAuditM.composed", { date: formatDateTime(m.deviceCreatedAt) })}</Text>
          ) : null}
        </View>
      </View>
      <View style={styles.msgBody}>
        {m.isDeleted && <Badge tone="error" label={t("msgAuditM.deleted")} style={styles.deletedTag} />}
        {m.body
          ? <Text style={styles.msgText} selectable>{m.body}</Text>
          : <Text style={styles.noText}>{t("msgAuditM.noText")}</Text>}
        {(m.attachments ?? []).map((a) => (
          <TouchableOpacity key={a.url} onPress={() => Linking.openURL(a.url).catch(() => {})} accessibilityRole="link">
            <Text style={styles.attachment} numberOfLines={1}>
              {a.name || String(a.url ?? "").split("/").pop()}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

export default function MessageAuditScreen() {
  const router  = useRouter();
  const { t }   = useTranslation();
  const pad     = useScreenInsets({ top: 12, bottom: 24 });
  const allowed = hasPermission("messages.audit", ADMIN_ROLES);

  const [text,      setText]      = useState("");
  const [submitted, setSubmitted] = useState("");
  const [rows,      setRows]      = useState([]);
  const [loading,   setLoading]   = useState(true);
  const [error,     setError]     = useState(null);

  const [opened,   setOpened]   = useState(null);
  const [messages, setMessages] = useState([]);
  const [tLoading, setTLoading] = useState(false);
  const [tError,   setTError]   = useState(null);

  const search = useCallback(async () => {
    if (!allowed) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      setRows(await AuditService.auditConversations({ q: submitted }));
    } catch (err) {
      setRows([]);
      setError(failText(t, err, "msgAuditM.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [allowed, submitted, t]);

  useEffect(() => { search(); }, [search]);

  // Android back from an opened thread returns to the search, as the web's arrow.
  useEffect(() => {
    if (!opened) return undefined;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { setOpened(null); return true; });
    return () => sub.remove();
  }, [opened]);

  const openThread = useCallback(async (c) => {
    setOpened(c);
    setMessages([]);
    setTError(null);
    setTLoading(true);
    try {
      const list = await AuditService.fetchAuditThread(c._id);
      setMessages([...list].sort(AuditService.threadOrder));
    } catch (err) {
      setTError(failText(t, err, "msgAuditM.threadFailed"));
    } finally {
      setTLoading(false);
    }
  }, [t]);

  if (!allowed) {
    return (
      <View style={styles.centre}>
        <EmptyState icon="shield-outline" accent="amber" message={t("msgAuditM.adminOnly")} />
      </View>
    );
  }

  // ── One thread, opened deliberately ─────────────────────────────────────
  if (opened) {
    return (
      <View style={styles.screen}>
        <View style={[styles.header, { paddingTop: pad.paddingTop }]}>
          <TouchableOpacity onPress={() => setOpened(null)} hitSlop={10} accessibilityRole="button">
            <Ionicons name="chevron-back" size={22} color={COLORS.text} />
          </TouchableOpacity>
          <HeaderIcon icon="shield" accent="amber" style={styles.headerIcon} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.title} numberOfLines={1}>
              {opened.title || t("msgAuditM.conversationOf", { kind: kindLabel(t, opened.kind) })}
            </Text>
            <Text style={styles.subtitle}>
              {t("msgAuditM.openedAsAudit", { count: opened.participants?.length ?? 0 })}
            </Text>
          </View>
        </View>
        <View style={styles.notice}>
          <Ionicons name="shield-outline" size={14} color={SEMANTIC.warning.text} />
          <Text style={styles.noticeText}>{t("msgAuditM.auditNotice")}</Text>
        </View>
        {tLoading ? (
          <View style={styles.centre}><ActivityIndicator color={ACCENT.amber.solid} /></View>
        ) : (
          <FlatList
            data={messages}
            keyExtractor={(m) => String(m._id)}
            renderItem={({ item }) => <AuditMessage item={item} />}
            contentContainerStyle={[styles.list, { paddingBottom: pad.paddingBottom }]}
            ListHeaderComponent={tError ? <Text style={styles.errorText}>{tError}</Text> : null}
            ListEmptyComponent={!tError ? <Text style={styles.emptyText}>{t("msgAuditM.noMessages")}</Text> : null}
          />
        )}
      </View>
    );
  }

  // ── Search ──────────────────────────────────────────────────────────────
  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: pad.paddingTop }]}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={10} accessibilityRole="button">
          <Ionicons name="chevron-back" size={22} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon icon="shield" accent="amber" style={styles.headerIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("msgAuditM.title")}</Text>
          <Text style={styles.subtitle} numberOfLines={2}>{t("msgAuditM.blurb")}</Text>
        </View>
      </View>

      <View style={styles.searchBar}>
        <View style={styles.search}>
          <Ionicons name="search" size={16} color={COLORS.textSubtle} />
          <TextInput
            style={styles.searchInput}
            value={text}
            onChangeText={setText}
            onSubmitEditing={() => setSubmitted(text.trim())}
            returnKeyType="search"
            placeholder={t("msgAuditM.searchPh")}
            placeholderTextColor={COLORS.textSubtle}
            autoCorrect={false}
          />
        </View>
        <TouchableOpacity style={styles.searchBtn} onPress={() => setSubmitted(text.trim())} accessibilityRole="button">
          <Text style={styles.searchBtnText}>{t("common.search")}</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.centre}><ActivityIndicator color={ACCENT.amber.solid} /></View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(c) => String(c._id)}
          renderItem={({ item }) => <ConversationRow item={item} onRead={openThread} />}
          contentContainerStyle={[styles.list, { paddingBottom: pad.paddingBottom }]}
          ListEmptyComponent={
            error ? (
              <View style={styles.emptyWrap}>
                <Text style={styles.errorText}>{error}</Text>
                <TouchableOpacity style={styles.retry} onPress={search}>
                  <Text style={styles.retryText}>{t("common.retry")}</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <Text style={styles.emptyText}>{t("msgAuditM.noneFound")}</Text>
            )
          }
        />
      )}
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
  subtitle: { marginTop: 1, fontSize: 12, color: COLORS.textSecondary },

  searchBar: {
    flexDirection: "row", alignItems: "center", gap: 8, padding: 12,
    backgroundColor: COLORS.surface, borderBottomWidth: 1, borderBottomColor: COLORS.border,
  },
  search: {
    flex: 1, flexDirection: "row", alignItems: "center", gap: 8,
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    paddingHorizontal: 10, backgroundColor: COLORS.page,
  },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14, color: COLORS.text },
  searchBtn: { backgroundColor: COLORS.primary, borderRadius: 9, paddingHorizontal: 14, paddingVertical: 10 },
  searchBtnText: { color: COLORS.onPrimary, fontSize: 13, fontWeight: "700" },

  list: { padding: 16 },
  row: {
    backgroundColor: COLORS.surface, borderRadius: 12,
    borderWidth: 1, borderColor: COLORS.border, padding: 12, marginBottom: 10,
  },
  rowTop: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 14, fontWeight: "600", color: COLORS.text },
  rowMeta: { marginTop: 2, fontSize: 12, color: COLORS.textSecondary },
  rowBottom: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8 },
  readBtn: {
    flexDirection: "row", alignItems: "center", gap: 5,
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 6,
  },
  readText: { fontSize: 12, fontWeight: "600", color: COLORS.text },

  notice: {
    flexDirection: "row", alignItems: "flex-start", gap: 6,
    backgroundColor: SEMANTIC.warning.bg, borderBottomWidth: 1, borderBottomColor: SEMANTIC.warning.box,
    paddingHorizontal: 16, paddingVertical: 8,
  },
  noticeText: { flex: 1, fontSize: 12, color: SEMANTIC.warning.text },

  msg: {
    backgroundColor: COLORS.surface, borderRadius: 10,
    borderWidth: 1, borderColor: COLORS.border, padding: 10, marginBottom: 8,
  },
  msgDeleted: { backgroundColor: SEMANTIC.error.bg },
  msgHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  msgSeq: { width: 28, fontSize: 11, color: COLORS.textMuted, fontVariant: ["tabular-nums"] },
  msgSender: { fontSize: 13, fontWeight: "700", color: COLORS.text },
  msgTimes: { alignItems: "flex-end" },
  composed: { marginTop: 2, fontSize: 11, color: SEMANTIC.warning.text },
  msgBody: { marginTop: 6, marginLeft: 36 },
  deletedTag: { alignSelf: "flex-start", marginBottom: 4 },
  msgText: { fontSize: 14, color: COLORS.text },
  noText: { fontSize: 13, color: COLORS.textMuted },
  attachment: { marginTop: 4, fontSize: 12, color: COLORS.primary, textDecorationLine: "underline" },

  emptyWrap: { paddingVertical: 32, alignItems: "center" },
  emptyText: { paddingVertical: 32, textAlign: "center", fontSize: 13, color: COLORS.textSecondary },
  errorText: { fontSize: 13, color: SEMANTIC.error.text, textAlign: "center", marginBottom: 12 },
  retry: {
    paddingHorizontal: 16, paddingVertical: 9, borderRadius: 9,
    borderWidth: 1, borderColor: ACCENT.amber.base, backgroundColor: ACCENT.amber.wash,
  },
  retryText: { fontSize: 13, fontWeight: "600", color: ACCENT.amber.deep },
});
