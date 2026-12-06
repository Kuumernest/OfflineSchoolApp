// app/admin/announcements/create.js
"use strict";

import React, {
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import {
  View,
  Text,
  TextInput,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Alert,
  StatusBar,
  KeyboardAvoidingView,
  ActivityIndicator,
} from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { Ionicons }         from "@expo/vector-icons";
import AnnouncementService, { serverPriority } from "../../../src/services/announcement.service";
import { ClassService }     from "../../../src/services/class.service";
import { useTranslation }   from "../../../src/i18n/useTranslation";
import { errorText } from "../../../src/utils/appError";
import DateField from "../../../src/components/DateField";
import { expiryFromDay, dayOfExpiry } from "../../../src/utils/announcementLifecycle";
import { HeaderIcon, IconSquare } from "../../../src/components/Tinted";
import {
  COLORS, ACCENT, SEMANTIC, roleAccent, statusBadge,
} from "../../../src/theme/colors";

// ─────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────

// The preview's priority pill takes the status tone; the chips, the section
// square and the send button take the priority's accent.
const PRIORITY_COLORS = {
  low:       statusBadge("info"),
  normal:    statusBadge("info"),
  high:      statusBadge("warning"),
  urgent:    statusBadge("error"),
};
const PRIORITY_ACCENT = { low: "slate", normal: "sky", high: "amber", urgent: "red" };

const AUDIENCES = [
  {
    key:      "all",
    labelKey: "annAdmin.audAll",
    descKey:  "annAdmin.audAllDesc",
    icon:     "globe-outline",
    accent:   "sky",
  },
  {
    key:      "teachers",
    labelKey: "annAdmin.audTeachers",
    descKey:  "annAdmin.audTeachersDesc",
    icon:     "people-outline",
    accent:   roleAccent("teacher"),
  },
  {
    key:      "students",
    labelKey: "annAdmin.audStudents",
    descKey:  "annAdmin.audStudentsDesc",
    icon:     "school-outline",
    accent:   roleAccent("student"),
  },
  // Every guardian in the school — web's audience set (types/announcement
  // .types.ts:7, 97-99). POST expands it to audiences:["parents"]
  // (Announcement.expandLegacyAudience), read by the guardian portal.
  {
    key:      "parents",
    labelKey: "annMore.audParents",
    descKey:  "annMore.audParentsDesc",
    icon:     "home-outline",
    accent:   roleAccent("parent"),
  },
  {
    key:      "class",
    labelKey: "annAdmin.audClass",
    descKey:  "annAdmin.audClassDesc",
    icon:     "layers-outline",
    accent:   "sky",
  },
];

// The server's own set (Announcement.priority: low, normal, high, urgent),
// as web offers it. This offered "important", which the server's enum
// refuses: such a notice failed to save, or sat in the upload queue.
const PRIORITIES = [
  {
    key:      "low",
    labelKey: "annAdmin.prioLow",
    icon:     "remove-circle-outline",
    accent:   PRIORITY_ACCENT.low,
  },
  {
    key:      "normal",
    labelKey: "annAdmin.prioNormal",
    icon:     "information-circle-outline",
    accent:   PRIORITY_ACCENT.normal,
  },
  {
    key:      "high",
    labelKey: "annAdmin.prioHigh",
    icon:     "alert-circle-outline",
    accent:   PRIORITY_ACCENT.high,
  },
  {
    key:      "urgent",
    labelKey: "annAdmin.prioUrgent",
    icon:     "warning-outline",
    accent:   PRIORITY_ACCENT.urgent,
  },
];

const MAX_BODY = 5000;

/** A form section's title: a small solid square and the label. */
function SectionLabel({ icon, accent = "sky", children }) {
  return (
    <View style={styles.labelRow}>
      <IconSquare icon={icon} accent={accent} size={28} />
      <Text style={[styles.label, styles.labelInRow]}>{children}</Text>
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// MAIN SCREEN
// ─────────────────────────────────────────────────────────

/** A class reference as stored: an id, or a populated { _id, name }. */
const classIdOf = (c) => (typeof c === "string" ? c : String(c?._id || c?.id || ""));

export default function CreateAnnouncementScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const titleRef = useRef(null);
  // ?id=… opens this composer on an existing notice, as web's openEdit does
  // (web/src/pages/announcements/index.tsx:229-243): same form, saved through
  // updateAnnouncement (PUT /announcements/:id, or the outbox offline).
  const { id: editParam } = useLocalSearchParams();
  const editId = Array.isArray(editParam) ? editParam[0] : editParam;
  const isEdit = Boolean(editId);
  const [loadingEdit, setLoadingEdit] = useState(isEdit);

  // ── Form state ──────────────────────────────────────────
  const [title,           setTitle]           = useState("");
  const [body,            setBody]            = useState("");
  const [audience,        setAudience]        = useState("all");
  const [priority,        setPriority]        = useState("normal");
  const [isPinned,        setIsPinned]        = useState(false);
  const [selectedClasses, setSelectedClasses] = useState([]);
  // "YYYY-MM-DD" or "" — web's date input (index.tsx:568-577), optional.
  const [expiryDay,       setExpiryDay]       = useState("");

  // ── Data state ──────────────────────────────────────────
  const [classes,        setClasses]        = useState([]);
  const [loadingClasses, setLoadingClasses] = useState(false);
  const [saving,         setSaving]         = useState(false);

  // ── Load classes on mount ───────────────────────────────
  useEffect(() => {
    const loadClasses = async () => {
      setLoadingClasses(true);
      try {
        const data = await ClassService.getAll();
        setClasses(
          (data || []).filter(
            (c) => c.isActive !== false && c.isActive !== 0
          )
        );
      } catch (err) {
        console.warn("loadClasses failed:", err.message);
        setClasses([]);
      } finally {
        setLoadingClasses(false);
      }
    };

    loadClasses();

    // Auto-focus title after screen transition
    const timer = setTimeout(() => titleRef.current?.focus(), 400);
    return () => clearTimeout(timer);
  }, []);

  // ── Edit: the notice as stored on this phone ────────────
  useEffect(() => {
    if (!editId) return undefined;
    let alive = true;
    (async () => {
      try {
        const a = await AnnouncementService.getAnnouncementById(editId);
        if (!alive || !a) return;
        setTitle(a.title || "");
        setBody(a.body || "");
        setAudience(a.audience || "all");
        setPriority(serverPriority(a.priority));
        setIsPinned(Boolean(a.isPinned));
        setSelectedClasses((a.targetClasses || []).map(classIdOf).filter(Boolean));
        setExpiryDay(dayOfExpiry(a.expiresAt));
      } catch (err) {
        console.warn("load announcement for edit failed:", err.message);
      } finally {
        if (alive) setLoadingEdit(false);
      }
    })();
    return () => { alive = false; };
  }, [editId]);

  // ── Clear class selection when audience changes ─────────
  useEffect(() => {
    if (audience !== "class") setSelectedClasses([]);
  }, [audience]);

  // ── Toggle single class ─────────────────────────────────
  const toggleClass = useCallback((classId) => {
    setSelectedClasses((prev) =>
      prev.includes(classId)
        ? prev.filter((id) => id !== classId)
        : [...prev, classId]
    );
  }, []);

  // ── Toggle all classes ──────────────────────────────────
  const toggleAllClasses = useCallback(() => {
    const allIds = classes.map((c) => c.id || c._id);
    setSelectedClasses((prev) =>
      prev.length === allIds.length ? [] : allIds
    );
  }, [classes]);

  // ── Validation ──────────────────────────────────────────
  const validate = () => {
    if (!title.trim()) {
      Alert.alert(t("annAdmin.alertRequired"), t("annAdmin.errNeedTitle"));
      return false;
    }
    if (title.trim().length < 3) {
      Alert.alert(t("annAdmin.alertTooShort"), t("annAdmin.errTitleShort"));
      return false;
    }
    if (!body.trim()) {
      Alert.alert(t("annAdmin.alertRequired"), t("annAdmin.errNeedBody"));
      return false;
    }
    if (audience === "class" && selectedClasses.length === 0) {
      Alert.alert(t("annAdmin.alertRequired"), t("annAdmin.errNeedClass"));
      return false;
    }
    return true;
  };

  // ── Submit ──────────────────────────────────────────────
  const handleSubmit = async () => {
    if (!validate()) return;

    setSaving(true);
    try {
      if (isEdit) {
        // The fields web's composer sends on edit (index.tsx:168-180). Classes
        // only matter for "class"; the server clears them otherwise.
        await AnnouncementService.updateAnnouncement(editId, {
          title:         title.trim(),
          body:          body.trim(),
          audience,
          targetClasses: audience === "class" ? selectedClasses : [],
          priority,
          isPinned,
          // null clears it (PUT /:id: expiresAt ? new Date(expiresAt) : null).
          expiresAt:     expiryFromDay(expiryDay),
        });
        Alert.alert(
          t("annMore.updatedTitle"),
          t("annMore.updatedBody"),
          [{ text: t("annAdmin.ok"), onPress: () => router.back() }]
        );
        return;
      }

      await AnnouncementService.createAnnouncement({
        title:         title.trim(),
        body:          body.trim(),
        audience,
        targetClasses: audience === "class" ? selectedClasses : [],
        priority,
        isPinned,
        expiresAt:     expiryFromDay(expiryDay),
      });

      Alert.alert(
        t("annAdmin.sentTitle"),
        t("annAdmin.sentBody"),
        [{ text: t("annAdmin.ok"), onPress: () => router.back() }]
      );
    } catch (err) {
      Alert.alert(t("annAdmin.errorTitle"), errorText(t, err, isEdit ? "annMore.errUpdate" : "annAdmin.errCreate"));
    } finally {
      setSaving(false);
    }
  };

  // ── Derived values ──────────────────────────────────────
  const selAudience = AUDIENCES.find((a) => a.key === audience) || AUDIENCES[0];
  const canPreview  = title.trim().length > 0;
  const allSelected =
    classes.length > 0 && selectedClasses.length === classes.length;

  const submitLabel = isEdit
    ? t("annMore.saveChanges")
    : audience === "class" && selectedClasses.length > 0
      ? t("announceCreate.sendClasses", { count: selectedClasses.length })
      : audience !== "all"
      ? t("annAdmin.sendToAudience", { name: t(selAudience.labelKey) })
      : t("announceCreate.sendAnnouncement");

  if (loadingEdit) {
    return (
      <View style={[styles.container, styles.centered]}>
        <ActivityIndicator size="large" color={ACCENT.sky.solid} />
      </View>
    );
  }

  // ─────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────
  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor={COLORS.page} />

      {/* ── Header ── */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backBtn}
          activeOpacity={0.7}
          disabled={saving}
        >
          <Ionicons name="close" size={24} color={COLORS.text} />
        </TouchableOpacity>

        <View style={styles.headerCenter}>
          <HeaderIcon />
          <Text style={styles.headerTitle}>{isEdit ? t("annMore.editTitle") : t("announcements.new")}</Text>
        </View>

        <TouchableOpacity
          onPress={handleSubmit}
          style={[styles.sendBtn, saving && styles.sendBtnDisabled]}
          disabled={saving}
          activeOpacity={0.7}
        >
          {saving ? (
            <ActivityIndicator size="small" color={COLORS.textSecondary} />
          ) : (
            <>
              <Ionicons name={isEdit ? "checkmark" : "send"} size={18} color={COLORS.onPrimary} />
              <Text style={styles.sendText}>{isEdit ? t("annMore.save") : t("announceCreate.send")}</Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior="padding"
      >
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {/* ── Title ── */}
          <SectionLabel icon="text">{t("annAdmin.fieldTitle")}</SectionLabel>
          <TextInput
            ref={titleRef}
            style={styles.titleInput}
            value={title}
            onChangeText={setTitle}
            placeholder={t("annAdmin.phTitle")}
            placeholderTextColor={COLORS.textMuted}
            maxLength={200}
            returnKeyType="next"
          />

          {/* ── Body ── */}
          <SectionLabel icon="chatbox-ellipses">{t("annAdmin.fieldMessage")}</SectionLabel>
          <TextInput
            style={styles.bodyInput}
            value={body}
            onChangeText={setBody}
            placeholder={t("announceCreate.phBody")}
            placeholderTextColor={COLORS.textMuted}
            multiline
            textAlignVertical="top"
            maxLength={MAX_BODY}
          />
          <Text style={[
            styles.charCount,
            body.length > MAX_BODY * 0.9 && { color: SEMANTIC.error.text },
          ]}>
            {body.length}/{MAX_BODY}
          </Text>

          {/* ── Audience ── */}
          <SectionLabel icon="people">{t("annAdmin.fieldAudience")}</SectionLabel>
          <View style={styles.optionsGrid}>
            {AUDIENCES.map((a) => (
              <TouchableOpacity
                key={a.key}
                style={[
                  styles.optionCard,
                  audience === a.key && {
                    borderColor:     ACCENT[a.accent].base,
                    backgroundColor: ACCENT[a.accent].wash,
                  },
                ]}
                onPress={() => setAudience(a.key)}
                activeOpacity={0.7}
              >
                <View style={[
                  styles.optionIcon,
                  {
                    backgroundColor:
                      audience === a.key ? ACCENT[a.accent].solid : ACCENT[a.accent].wash,
                  },
                ]}>
                  <Ionicons
                    name={a.icon}
                    size={18}
                    color={audience === a.key ? COLORS.onPrimary : ACCENT[a.accent].solid}
                  />
                </View>
                <Text style={[
                  styles.optionLabel,
                  audience === a.key && { color: ACCENT[a.accent].deep },
                ]}>
                  {t(a.labelKey)}
                </Text>
                <Text style={styles.optionDesc}>{t(a.descKey)}</Text>
                {audience === a.key && (
                  <View style={[styles.checkMark, { backgroundColor: ACCENT[a.accent].solid }]}>
                    <Ionicons name="checkmark" size={10} color={COLORS.onPrimary} />
                  </View>
                )}
              </TouchableOpacity>
            ))}
          </View>

          {/* ── Class selection (only when audience === "class") ── */}
          {audience === "class" && (
            <>
              <View style={styles.classTitleRow}>
                <SectionLabel icon="school" accent="indigo">{t("annAdmin.fieldClasses")}</SectionLabel>
                {classes.length > 0 && (
                  <TouchableOpacity
                    onPress={toggleAllClasses}
                    style={styles.selectAllBtn}
                  >
                    <Text style={styles.selectAllText}>
                      {allSelected
                        ? t("announceCreate.deselectAll")
                        : t("announceCreate.selectAll")}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>

              {loadingClasses ? (
                <View style={styles.classesLoader}>
                  <ActivityIndicator size="small" color={ACCENT.indigo.solid} />
                  <Text style={styles.classesLoaderText}>
                    {t("annAdmin.loadingClasses")}
                  </Text>
                </View>
              ) : classes.length === 0 ? (
                <Text style={styles.noClassText}>
                  {t("annAdmin.noActiveClasses")}
                </Text>
              ) : (
                <View style={styles.classGrid}>
                  {classes.map((c) => {
                    const cid = c.id || c._id;
                    const sel = selectedClasses.includes(cid);
                    return (
                      <TouchableOpacity
                        key={cid}
                        style={[
                          styles.classChip,
                          sel && styles.classChipSelected,
                        ]}
                        onPress={() => toggleClass(cid)}
                        activeOpacity={0.7}
                      >
                        <Ionicons
                          name={sel ? "checkbox" : "square-outline"}
                          size={16}
                          color={sel ? ACCENT.indigo.solid : COLORS.textSecondary}
                        />
                        <Text style={[
                          styles.classChipText,
                          sel && styles.classChipTextSelected,
                        ]}>
                          {c.name}
                          {c.section ? ` ${c.section}` : ""}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}

              {selectedClasses.length > 0 && (
                <Text style={styles.selectedCount}>
                  {t("announceCreate.classesSelected", {
                    count: selectedClasses.length,
                  })}
                </Text>
              )}
            </>
          )}

          {/* ── Priority ── */}
          <SectionLabel icon="flag" accent={PRIORITY_ACCENT[priority] || "sky"}>{t("announcements.priority")}</SectionLabel>
          <View style={styles.priorityRow}>
            {PRIORITIES.map((p) => (
              <TouchableOpacity
                key={p.key}
                style={[
                  styles.priorityChip,
                  priority === p.key && {
                    backgroundColor: ACCENT[p.accent].wash,
                    borderColor:     ACCENT[p.accent].base,
                  },
                ]}
                onPress={() => setPriority(p.key)}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={p.icon}
                  size={14}
                  color={priority === p.key ? ACCENT[p.accent].solid : COLORS.textSecondary}
                />
                <Text style={[
                  styles.priorityText,
                  priority === p.key && { color: ACCENT[p.accent].deep, fontWeight: "700" },
                ]}>
                  {t(p.labelKey)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* ── Expiry ── */}
          <SectionLabel icon="time" accent="amber">{t("annMore.expiry")}</SectionLabel>
          <DateField
            label={t("annMore.expiryOn")}
            value={expiryDay}
            onChange={setExpiryDay}
            hint={t("annMore.expiryHint")}
            minimumDate={isEdit ? undefined : new Date()}
          />
          {expiryDay ? (
            <TouchableOpacity onPress={() => setExpiryDay("")} style={styles.clearExpiry} hitSlop={8}>
              <Ionicons name="close-circle-outline" size={15} color={COLORS.textSecondary} />
              <Text style={styles.clearExpiryText}>{t("annMore.expiryClear")}</Text>
            </TouchableOpacity>
          ) : null}

          {/* ── Pin toggle ── */}
          <View style={styles.optionRow}>
            <View style={styles.optionLeft}>
              <IconSquare icon="pin" accent="sky" size={28} />
              <View>
                <Text style={styles.optionTitle}>{t("annAdmin.pinTitle")}</Text>
                <Text style={styles.optionSubtitle}>
                  {t("annAdmin.pinSub")}
                </Text>
              </View>
            </View>
            <TouchableOpacity
              onPress={() => setIsPinned(!isPinned)}
              style={[styles.toggle, isPinned && styles.toggleActive]}
              activeOpacity={0.7}
            >
              <View style={[
                styles.toggleDot,
                isPinned && styles.toggleDotActive,
              ]} />
            </TouchableOpacity>
          </View>

          {/* ── Preview ── */}
          {canPreview && (
            <View style={styles.previewSection}>
              <Text style={styles.previewLabel}>{t("common.preview")}</Text>
              <View style={styles.previewCard}>
                {isPinned && (
                  <View style={styles.previewPin}>
                    <Ionicons name="pin" size={10} color={ACCENT.sky.deep} />
                    <Text style={styles.previewPinText}>{t("annAdmin.pinned")}</Text>
                  </View>
                )}
                <Text style={styles.previewTitle} numberOfLines={2}>
                  {title.trim()}
                </Text>
                {body.trim().length > 0 && (
                  <Text style={styles.previewBody} numberOfLines={3}>
                    {body.trim()}
                  </Text>
                )}
                <View style={styles.previewMeta}>
                  <View style={[
                    styles.previewBadge,
                    {
                      backgroundColor: PRIORITY_COLORS[priority]?.bg,
                      borderColor:     PRIORITY_COLORS[priority]?.border,
                    },
                  ]}>
                    <Text style={{
                      fontSize:      10,
                      fontWeight:    "700",
                      color:         PRIORITY_COLORS[priority]?.text,
                      textTransform: "capitalize",
                    }}>
                      {t(
                        PRIORITIES.find((p) => p.key === priority)?.labelKey ||
                          "annAdmin.prioNormal"
                      )}
                    </Text>
                  </View>
                  <Text style={styles.previewAudience}>
                    {t("annAdmin.previewTo", { name: t(selAudience.labelKey) })}
                  </Text>
                  {audience === "class" && selectedClasses.length > 0 && (
                    <Text style={styles.previewAudience}>
                      {t("annAdmin.previewClasses", {
                        count: selectedClasses.length,
                      })}
                    </Text>
                  )}
                </View>
              </View>
            </View>
          )}

          {/* ── Submit ── */}
          <TouchableOpacity
            style={[
              styles.submitBtn,
              { backgroundColor: ACCENT[PRIORITY_ACCENT[priority] || "sky"].solid },
              saving && { opacity: 0.6 },
            ]}
            onPress={handleSubmit}
            disabled={saving}
            activeOpacity={0.85}
          >
            {saving ? (
              <ActivityIndicator color={COLORS.onPrimary} size="small" />
            ) : (
              <>
                <Ionicons name="megaphone-outline" size={20} color={COLORS.onPrimary} />
                <Text style={styles.submitText}>
                  {submitLabel}
                </Text>
              </>
            )}
          </TouchableOpacity>

          <View style={{ height: 40 }} />
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// STYLES
// ─────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.page },
  centered:  { alignItems: "center", justifyContent: "center" },
  clearExpiry:     { flexDirection: "row", alignItems: "center", gap: 6, marginTop: -8, marginBottom: 12 },
  clearExpiryText: { fontSize: 13, color: COLORS.textSecondary, fontWeight: "600" },

  // ── Header ──────────────────────────────────────────────
  header: {
    flexDirection:     "row",
    alignItems:        "center",
    paddingHorizontal: 20,
    paddingTop:        60,
    paddingBottom:     16,
    backgroundColor:   COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  backBtn: {
    width:           40,
    height:          40,
    borderRadius:    12,
    backgroundColor: COLORS.border,
    alignItems:      "center",
    justifyContent:  "center",
  },
  headerCenter: {
    flex:              1,
    flexDirection:     "row",
    alignItems:        "center",
    justifyContent:    "center",
    paddingHorizontal: 12,
  },
  headerTitle: {
    fontSize:   17,
    fontWeight: "700",
    color:      COLORS.text,
  },
  sendBtn: {
    flexDirection:     "row",
    alignItems:        "center",
    justifyContent:    "center",
    gap:               6,
    backgroundColor:   ACCENT.sky.solid,
    paddingHorizontal: 16,
    paddingVertical:   10,
    borderRadius:      12,
    minWidth:          80,
    shadowColor:       ACCENT.sky.solid,
    shadowOpacity:     0.3,
    shadowRadius:      6,
    shadowOffset:      { width: 0, height: 2 },
    elevation:         3,
  },
  sendBtnDisabled: {
    backgroundColor: COLORS.border,
    shadowOpacity:   0,
    elevation:       0,
  },
  sendText: {
    color:      COLORS.onPrimary,
    fontSize:   14,
    fontWeight: "700",
  },

  // ── Scroll content ──────────────────────────────────────
  scrollContent: {
    padding:       20,
    paddingBottom: 40,
  },

  // ── Field labels ────────────────────────────────────────
  label: {
    fontSize:      13,
    fontWeight:    "700",
    color:         COLORS.text,
    marginTop:     20,
    marginBottom:  8,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  labelRow: {
    flexDirection: "row",
    alignItems:    "center",
    gap:           8,
    marginTop:     20,
    marginBottom:  8,
  },
  labelInRow: { marginTop: 0, marginBottom: 0, flexShrink: 1 },

  // ── Inputs ──────────────────────────────────────────────
  titleInput: {
    borderWidth:       1.5,
    borderColor:       COLORS.border,
    borderRadius:      12,
    paddingHorizontal: 14,
    paddingVertical:   14,
    fontSize:          16,
    fontWeight:        "600",
    color:             COLORS.text,
    backgroundColor:   COLORS.surface,
  },
  bodyInput: {
    borderWidth:       1.5,
    borderColor:       COLORS.border,
    borderRadius:      12,
    paddingHorizontal: 14,
    paddingVertical:   14,
    fontSize:          15,
    color:             COLORS.text,
    backgroundColor:   COLORS.surface,
    minHeight:         160,
    maxHeight:         320,
    lineHeight:        22,
  },
  charCount: {
    fontSize:   11,
    color:      COLORS.textSubtle,
    textAlign:  "right",
    marginTop:  6,
    fontWeight: "600",
  },

  // ── Audience cards grid ─────────────────────────────────
  optionsGrid: {
    flexDirection: "row",
    flexWrap:      "wrap",
    gap:           10,
  },
  optionCard: {
    width:           "48%",
    borderWidth:     1.5,
    borderColor:     COLORS.border,
    borderRadius:    14,
    padding:         14,
    backgroundColor: COLORS.surface,
    position:        "relative",
    gap:             6,
  },
  optionIcon: {
    width:          34,
    height:         34,
    borderRadius:   10,
    alignItems:     "center",
    justifyContent: "center",
    marginBottom:   4,
  },
  optionLabel: {
    fontSize:   14,
    fontWeight: "700",
    color:      COLORS.text,
  },
  optionDesc: {
    fontSize:   11,
    color:      COLORS.textSecondary,
    lineHeight: 15,
  },
  checkMark: {
    position:       "absolute",
    top:            10,
    right:          10,
    width:          18,
    height:         18,
    borderRadius:   9,
    alignItems:     "center",
    justifyContent: "center",
  },

  // ── Class selection ─────────────────────────────────────
  classTitleRow: {
    flexDirection:  "row",
    alignItems:     "center",
    justifyContent: "space-between",
  },
  selectAllBtn: {
    marginTop:         12,
    paddingHorizontal: 10,
    paddingVertical:   4,
    borderRadius:      8,
    backgroundColor:   ACCENT.indigo.wash,
  },
  selectAllText: {
    fontSize:   12,
    color:      ACCENT.indigo.deep,
    fontWeight: "700",
  },
  classesLoader: {
    flexDirection:   "row",
    alignItems:      "center",
    justifyContent:  "center",
    gap:             10,
    paddingVertical: 20,
  },
  classesLoaderText: {
    fontSize: 13,
    color:    COLORS.textSecondary,
  },
  noClassText: {
    fontSize:          13,
    color:             COLORS.textSecondary,
    fontStyle:         "italic",
    textAlign:         "center",
    paddingVertical:   20,
    paddingHorizontal: 14,
    backgroundColor:   COLORS.page,
    borderRadius:      12,
    borderWidth:       1,
    borderColor:       COLORS.border,
    borderStyle:       "dashed",
  },
  classGrid: {
    flexDirection: "row",
    flexWrap:      "wrap",
    gap:           8,
  },
  classChip: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               6,
    paddingHorizontal: 12,
    paddingVertical:   9,
    borderRadius:      10,
    borderWidth:       1.5,
    borderColor:       COLORS.border,
    backgroundColor:   COLORS.surface,
  },
  classChipSelected: {
    borderColor:     ACCENT.indigo.base,
    backgroundColor: ACCENT.indigo.wash,
  },
  classChipText: {
    fontSize:   13,
    color:      COLORS.textSecondary,
    fontWeight: "600",
  },
  classChipTextSelected: {
    color:      ACCENT.indigo.deep,
    fontWeight: "700",
  },
  selectedCount: {
    fontSize:   12,
    color:      ACCENT.indigo.deep,
    fontWeight: "700",
    marginTop:  10,
    textAlign:  "right",
  },

  // ── Priority chips row ──────────────────────────────────
  priorityRow: {
    flexDirection: "row",
    gap:           8,
    flexWrap:      "wrap",
  },
  priorityChip: {
    flex:              1,
    minWidth:          90,
    flexDirection:     "row",
    alignItems:        "center",
    justifyContent:    "center",
    gap:               6,
    paddingVertical:   11,
    paddingHorizontal: 12,
    borderRadius:      10,
    borderWidth:       1.5,
    borderColor:       COLORS.border,
    backgroundColor:   COLORS.surface,
  },
  priorityText: {
    fontSize:   13,
    color:      COLORS.textSecondary,
    fontWeight: "600",
  },

  // ── Pin toggle row ──────────────────────────────────────
  optionRow: {
    flexDirection:     "row",
    alignItems:        "center",
    justifyContent:    "space-between",
    padding:           14,
    marginTop:         20,
    borderRadius:      12,
    borderWidth:       1.5,
    borderColor:       COLORS.border,
    backgroundColor:   COLORS.surface,
  },
  optionLeft: {
    flexDirection: "row",
    alignItems:    "center",
    gap:           12,
    flex:          1,
  },
  optionTitle: {
    fontSize:   14,
    fontWeight: "700",
    color:      COLORS.text,
  },
  optionSubtitle: {
    fontSize:  11,
    color:     COLORS.textSecondary,
    marginTop: 2,
  },
  toggle: {
    width:           46,
    height:          26,
    borderRadius:    13,
    backgroundColor: COLORS.border,
    padding:         3,
    justifyContent:  "center",
  },
  toggleActive: {
    backgroundColor: ACCENT.sky.solid,
  },
  toggleDot: {
    width:           20,
    height:          20,
    borderRadius:    10,
    backgroundColor: COLORS.surface,
    shadowColor:     COLORS.shadow,
    shadowOpacity:   0.15,
    shadowRadius:    2,
    shadowOffset:    { width: 0, height: 1 },
    elevation:       2,
  },
  toggleDotActive: {
    transform: [{ translateX: 20 }],
  },

  // ── Preview section ─────────────────────────────────────
  previewSection: {
    marginTop: 24,
  },
  previewLabel: {
    fontSize:      12,
    fontWeight:    "700",
    color:         COLORS.textSecondary,
    marginBottom:  8,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  previewCard: {
    borderRadius:    14,
    borderWidth:     1.5,
    borderColor:     COLORS.border,
    borderTopWidth:  3,
    borderTopColor:  ACCENT.sky.base,
    backgroundColor: ACCENT.sky.wash,
    padding:         14,
    gap:             8,
    shadowColor:     COLORS.shadow,
    shadowOpacity:   0.04,
    shadowRadius:    6,
    shadowOffset:    { width: 0, height: 2 },
    elevation:       1,
  },
  previewPin: {
    flexDirection:     "row",
    alignItems:        "center",
    gap:               4,
    alignSelf:         "flex-start",
    paddingHorizontal: 8,
    paddingVertical:   3,
    borderRadius:      6,
    borderWidth:       1,
    borderColor:       ACCENT.sky.base + "4D",
    backgroundColor:   COLORS.surface,
  },
  previewPinText: {
    fontSize:   10,
    color:      ACCENT.sky.deep,
    fontWeight: "700",
  },
  previewTitle: {
    fontSize:   15,
    fontWeight: "700",
    color:      COLORS.text,
    lineHeight: 20,
  },
  previewBody: {
    fontSize:   13,
    color:      COLORS.textSecondary,
    lineHeight: 19,
  },
  previewMeta: {
    flexDirection: "row",
    alignItems:    "center",
    flexWrap:      "wrap",
    gap:           8,
    marginTop:     4,
  },
  previewBadge: {
    paddingHorizontal: 8,
    paddingVertical:   3,
    borderRadius:      6,
    borderWidth:       1,
  },
  previewAudience: {
    fontSize:   11,
    color:      COLORS.textSecondary,
    fontWeight: "600",
  },

  // ── Submit button ───────────────────────────────────────
  submitBtn: {
    flexDirection:   "row",
    alignItems:      "center",
    justifyContent:  "center",
    gap:             10,
    paddingVertical: 16,
    borderRadius:    14,
    marginTop:       28,
    shadowColor:     COLORS.shadow,
    shadowOpacity:   0.15,
    shadowRadius:    8,
    shadowOffset:    { width: 0, height: 4 },
    elevation:       4,
  },
  submitText: {
    color:      COLORS.onPrimary,
    fontSize:   15,
    fontWeight: "700",
  },
});