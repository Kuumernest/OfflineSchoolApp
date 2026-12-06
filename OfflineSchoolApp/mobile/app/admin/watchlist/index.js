// mobile/app/admin/watchlist/index.js
//
// Students to watch — the phone's copy of the web's
// web/src/pages/insights/watchlist.tsx.
//
// Every row is built server-side (GET /insights/early-warning) from records
// the school already keeps: attendance, published results, homework, the fee
// ledger. The screen's job is to show the REASONS, not just a level.
//
// Administrators and the bursar, as on the web (web/src/config/navigation.ts
// "Students to watch"): insights.view defaults to OFFICE_ROLES
// (backend/src/config/permissions.js:293). Teachers are out — the list names
// children by fee arrears. Read-only and online only.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, ActivityIndicator,
  RefreshControl, TextInput, ScrollView,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import WatchlistService, {
  WATCH_WINDOWS, WATCH_SIGNAL_CODES,
} from "../../../src/services/watchlist.service";
import { ClassService } from "../../../src/services/class.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { formatMoney, formatDate } from "../../../src/i18n/format";
import { useAuthStore } from "../../../src/store/auth.store";
import { hasPermission } from "../../../src/utils/authHelpers";
import {
  needsInternetFailureText, isOfflineError, NEEDS_INTERNET_KEY,
} from "../../../src/hooks/useNeedsInternet";
import { useScreenInsets } from "../../../src/hooks/useScreenInsets";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, EmptyState, Badge } from "../../../src/components/Tinted";

/** insights.view defaults (backend/src/config/permissions.js:293, OFFICE_ROLES). */
const OFFICE_ROLES = ["super_admin", "school_admin", "bursar"];

const TIERS = ["high", "medium", "low"];
/** Tier cards: high red, medium amber, low blue (web TIER_TINT). */
const TIER_ACCENT = { high: "red", medium: "amber", low: "blue" };
const TIER_TONE   = { high: "error", medium: "warning", low: "info" };

/** One signal, in the reader's language, with the numbers filled in. */
const signalText = (t, s) => {
  let text;
  if (s.code === "fees_outstanding") {
    const f = WatchlistService.feeFlag(s.data ?? {});
    text = t(`watchM.sig_${f.key}`, {
      balance: formatMoney(f.balance),
      overdue: formatMoney(f.overdue ?? 0),
    });
  } else if (WATCH_SIGNAL_CODES.includes(s.code)) {
    text = t(`watchM.sig_${s.code}`, { ...(s.data ?? {}) });
  } else {
    text = String(s.code ?? "");
  }
  const src = WatchlistService.watchSource(s);
  if (!src) return text;
  return `${text} · ${t(`watchM.source_${src.key}`, {
    exam: src.exam, from: src.from ?? "", date: src.date ? formatDate(src.date) : "",
  })}`;
};

function WatchRow({ item: r, onPress }) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity style={styles.row} onPress={onPress} activeOpacity={0.8} accessibilityRole="button">
      <View style={styles.rowTop}>
        <View style={styles.rowMain}>
          <Text style={styles.rowName} numberOfLines={1}>
            {r.name ?? "—"}
            {r.enrollmentNo ? <Text style={styles.rowEnrol}>{`  ${r.enrollmentNo}`}</Text> : null}
          </Text>
          <Text style={styles.rowClass}>{r.className ?? "—"}</Text>
        </View>
        <Badge
          tone={TIER_TONE[r.tier] ?? "info"}
          icon={r.tier === "high" ? "shield-outline" : undefined}
          label={TIERS.includes(r.tier) ? t(`watchM.tier_${r.tier}`) : String(r.tier ?? "")}
        />
      </View>
      <Text style={styles.signalsLabel}>{t("watchM.signals")}</Text>
      <View style={styles.signals}>
        {(r.signals ?? []).map((s, i) => (
          <View key={`${s.code}-${i}`} style={styles.signal}>
            {s.points >= 2 && (
              <Ionicons name="warning-outline" size={12} color={ACCENT.amber.solid} />
            )}
            <Text style={styles.signalText}>{signalText(t, s)}</Text>
          </View>
        ))}
      </View>
    </TouchableOpacity>
  );
}

export default function WatchlistScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");
  const pad      = useScreenInsets({ top: 12, bottom: 24 });
  const allowed  = hasPermission("insights.view", OFFICE_ROLES);

  const [days,    setDays]    = useState(30);
  const [tier,    setTier]    = useState("");
  const [classId, setClassId] = useState("");
  const [search,  setSearch]  = useState("");
  const [list,    setList]    = useState(null);
  const [classes, setClasses] = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError,  setLoadError]  = useState(null);

  const load = useCallback(async () => {
    if (!schoolId || !allowed) { setLoading(false); return; }
    setLoadError(null);
    try {
      setList(await WatchlistService.fetchWatchlist({ schoolId, days }));
    } catch (err) {
      setList(null);
      setLoadError(
        isOfflineError(err) ? t(NEEDS_INTERNET_KEY) : needsInternetFailureText(t, err, "watchM.loadFailed")
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [schoolId, days, allowed, t]);

  useEffect(() => { setLoading(true); load(); }, [load]);

  // The class filter, as the web's (all the school's classes). Read from the
  // phone's copy; any class a flagged row names that is not on it is added.
  useEffect(() => {
    let alive = true;
    ClassService.getAll().then((rows) => { if (alive) setClasses(rows ?? []); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const classOptions = useMemo(() => {
    const seen = new Map((classes ?? []).map((c) => [String(c._id ?? c.id), c.name]));
    for (const s of list?.students ?? []) {
      if (s.classId && !seen.has(String(s.classId))) seen.set(String(s.classId), s.className ?? "—");
    }
    return [...seen.entries()]
      .map(([id, name]) => ({ id, name: name ?? "—" }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }, [classes, list]);

  const rows = useMemo(() => (list?.students ?? []).filter((r) => {
    if (tier && r.tier !== tier) return false;
    if (classId && String(r.classId) !== classId) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (r.name ?? "").toLowerCase().includes(q) || (r.enrollmentNo ?? "").toLowerCase().includes(q);
  }), [list, tier, classId, search]);

  if (!allowed) {
    return (
      <View style={styles.centre}>
        <EmptyState icon="lock-closed-outline" accent="red" message={t("watchM.notAllowed")} />
      </View>
    );
  }

  const hints = { high: t("watchM.highHint"), medium: t("watchM.mediumHint"), low: t("watchM.lowHint") };
  const anyFlagged = (list?.students?.length ?? 0) > 0;

  const header = (
    <View style={styles.headerBlock}>
      <Text style={styles.blurb}>{t("watchM.blurb", { days: list?.windowDays ?? days })}</Text>

      {/* The three tiers, each a filter as well as a figure. */}
      <View style={styles.tiers}>
        {TIERS.map((k) => {
          const a = ACCENT[TIER_ACCENT[k]];
          const on = tier === k;
          return (
            <TouchableOpacity
              key={k}
              style={[styles.tierCard, { backgroundColor: a.wash, borderTopColor: a.base }, on && { borderColor: a.solid, borderWidth: 2 }]}
              onPress={() => setTier(on ? "" : k)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
            >
              <Text style={styles.tierLabel}>{t(`watchM.tier_${k}`)}</Text>
              <Text style={[styles.tierCount, { color: a.deep }]}>{list?.counts?.[k] ?? 0}</Text>
              <Text style={styles.tierHint}>{hints[k]}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <Text style={styles.filterLabel}>{t("watchM.window")}</Text>
      <View style={styles.chips}>
        {WATCH_WINDOWS.map((d) => (
          <TouchableOpacity
            key={d}
            style={[styles.chip, days === d && styles.chipOn]}
            onPress={() => setDays(d)}
            accessibilityRole="button"
            accessibilityState={{ selected: days === d }}
          >
            <Text style={[styles.chipText, days === d && styles.chipTextOn]}>
              {t("watchM.lastDays", { days: d })}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.filterLabel}>{t("academic.class")}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {[{ id: "", name: t("watchM.allClasses") }, ...classOptions].map((c) => (
          <TouchableOpacity
            key={c.id || "all"}
            style={[styles.chip, classId === c.id && styles.chipOn]}
            onPress={() => setClassId(c.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: classId === c.id }}
          >
            <Text style={[styles.chipText, classId === c.id && styles.chipTextOn]}>{c.name}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <View style={styles.search}>
        <Ionicons name="search" size={16} color={COLORS.textSubtle} />
        <TextInput
          style={styles.searchInput}
          value={search}
          onChangeText={setSearch}
          placeholder={t("watchM.searchPh")}
          placeholderTextColor={COLORS.textSubtle}
          autoCorrect={false}
        />
      </View>
    </View>
  );

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { paddingTop: pad.paddingTop }]}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={10} accessibilityRole="button">
          <Ionicons name="chevron-back" size={22} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon icon="eye" accent="red" style={styles.headerIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("watchM.title")}</Text>
        </View>
      </View>

      {loading ? (
        <View style={styles.centre}><ActivityIndicator color={ACCENT.red.solid} /></View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => String(r.studentId)}
          renderItem={({ item }) => (
            <WatchRow
              item={item}
              onPress={() => router.push({ pathname: "/admin/students/detail", params: { studentId: String(item.studentId) } })}
            />
          )}
          ListHeaderComponent={header}
          ListFooterComponent={
            !loadError ? <Text style={styles.footnote}>{t("watchM.footnote")}</Text> : null
          }
          contentContainerStyle={[styles.list, { paddingBottom: pad.paddingBottom }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(); }}
              tintColor={ACCENT.red.solid}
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
                  icon={anyFlagged ? "search-outline" : "eye-outline"}
                  accent="red"
                  title={anyFlagged ? t("watchM.noMatch") : t("watchM.empty")}
                  message={anyFlagged ? undefined : t("watchM.emptyHint")}
                />
              </View>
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

  list: { padding: 16 },
  headerBlock: { marginBottom: 8 },
  blurb: { fontSize: 13, color: COLORS.textSecondary, marginBottom: 12, lineHeight: 18 },

  tiers: { flexDirection: "row", gap: 8 },
  tierCard: {
    flex: 1, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border,
    borderTopWidth: 3, padding: 10,
  },
  tierLabel: { fontSize: 11, fontWeight: "700", color: COLORS.textSecondary, textTransform: "uppercase" },
  tierCount: { marginTop: 4, fontSize: 24, fontWeight: "800", fontVariant: ["tabular-nums"] },
  tierHint: { marginTop: 4, fontSize: 11, color: COLORS.textSecondary },

  filterLabel: { marginTop: 14, marginBottom: 6, fontSize: 13, fontWeight: "600", color: COLORS.text },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
  },
  chipOn: { backgroundColor: ACCENT.violet.wash, borderColor: ACCENT.violet.base },
  chipText: { fontSize: 12, color: COLORS.textSecondary, fontWeight: "500" },
  chipTextOn: { color: ACCENT.violet.deep, fontWeight: "700" },

  search: {
    flexDirection: "row", alignItems: "center", gap: 8, marginTop: 12,
    borderWidth: 1, borderColor: COLORS.border, borderRadius: 10,
    paddingHorizontal: 10, backgroundColor: COLORS.surface,
  },
  searchInput: { flex: 1, paddingVertical: 9, fontSize: 14, color: COLORS.text },

  row: {
    backgroundColor: COLORS.surface, borderRadius: 12,
    borderWidth: 1, borderColor: COLORS.border,
    borderLeftWidth: 3, borderLeftColor: ACCENT.red.base,
    padding: 12, marginBottom: 10,
  },
  rowTop: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  rowMain: { flex: 1, minWidth: 0 },
  rowName: { fontSize: 14, fontWeight: "600", color: COLORS.text },
  rowEnrol: { fontSize: 12, fontWeight: "400", color: COLORS.textSubtle },
  rowClass: { marginTop: 2, fontSize: 12, color: COLORS.textSecondary },
  signalsLabel: { marginTop: 8, fontSize: 11, fontWeight: "600", color: COLORS.textSubtle },
  signals: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 },
  signal: {
    flexDirection: "row", alignItems: "center", gap: 4,
    backgroundColor: COLORS.page, borderRadius: 999,
    borderWidth: 1, borderColor: COLORS.border,
    paddingHorizontal: 8, paddingVertical: 3, maxWidth: "100%",
  },
  signalText: { fontSize: 11, color: COLORS.text, flexShrink: 1 },

  footnote: { marginTop: 8, fontSize: 11, color: COLORS.textSubtle },
  emptyWrap: { paddingVertical: 32, alignItems: "center" },
  errorText: { fontSize: 13, color: SEMANTIC.error.text, textAlign: "center", marginBottom: 12 },
  retry: {
    paddingHorizontal: 16, paddingVertical: 9, borderRadius: 9,
    borderWidth: 1, borderColor: ACCENT.red.base, backgroundColor: ACCENT.red.wash,
  },
  retryText: { fontSize: 13, fontWeight: "600", color: ACCENT.red.deep },
});
