// app/admin/settings/index.js

import React, {
  useState,
  useEffect,
  useCallback,
} from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Alert,
  ActivityIndicator,
  StatusBar,
  Switch,
  Modal,
  Image,
  Platform,
} from "react-native";
import { Ionicons }        from "@expo/vector-icons";
import { useRouter }       from "expo-router";
import * as ImagePicker    from "expo-image-picker";
import * as Clipboard      from "expo-clipboard";
import { toDisplayUri }    from "../../../src/utils/logoUri";
import { useTranslation }  from "../../../src/i18n/useTranslation";
import LanguageSwitcher from "../../../src/components/LanguageSwitcher";
import { useAuthStore }    from "../../../src/store/auth.store";
import { hasPermission }   from "../../../src/utils/authHelpers";
import AcademicStructureSection from "../../../src/components/settings/AcademicStructureSection";
import CalculationRulesSection  from "../../../src/components/settings/CalculationRulesSection";
import ReportLayoutSection      from "../../../src/components/settings/ReportLayoutSection";
import PermissionsSection       from "../../../src/components/settings/PermissionsSection";
import ApprovalsSection         from "../../../src/components/settings/ApprovalsSection";
import { NumberInput }          from "../../../src/components/settings/SettingsUi";
import DateField           from "../../../src/components/DateField";
import {
  fetchProfile,
  updateProfile,
  changePassword,
  fetchGradingConfig,
  saveGradingConfig,
  fetchAdmins,
  createAdmin,
  removeAdmin,
  resetAdminPassword,
  fetchAnalytics,
  fetchSchoolSettings,
  saveSchoolSettings,
  fetchIdCardSettings,
  saveIdCardSettings,
} from "../../../src/services/settings.service";
// Settings writes are online-only (owner decision): a failure for want of a
// connection says so rather than a generic "could not save".
import { needsInternetFailureText, orNeedsInternet } from "../../../src/hooks/useNeedsInternet";
import { HeaderIcon, IconSquare } from "../../../src/components/Tinted";
import {
  COLORS, ACCENT, SEMANTIC, roleAccent, accentBadge,
} from "../../../src/theme/colors";

// ─────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────

// Each section's colour: school identity indigo, the admin's own profile and
// the admins by role, grading amber, ID cards blue (students), analytics slate.
const SECTIONS = [
  { id: "school",    labelKey: "adminSettings.secSchool",    icon: "business-outline",      accent: "indigo" },
  { id: "profile",   labelKey: "adminSettings.secProfile",   icon: "person-circle-outline", accent: roleAccent("school_admin") },
  { id: "grading",   labelKey: "adminSettings.secGrading",   icon: "school-outline",        accent: "amber"  },
  // Web's order (SettingsPage.tsx:122-141). Each section the phone could not
  // show before is listed only for an account holding the permission its
  // endpoint reads with (backend/src/config/permissions.js keys).
  { id: "academicStructure", labelKey: "settingsMore.tabs.secAcademicStructure", icon: "calendar-outline", accent: "teal", perm: "settings.view" },
  { id: "calculationRules",  labelKey: "settingsMore.tabs.secCalculationRules",  icon: "calculator-outline", accent: "slate", perm: "settings.view" },
  { id: "reportLayout",      labelKey: "settingsMore.tabs.secReportLayout",      icon: "document-text-outline", accent: "sky", perm: "reports.manage" },
  { id: "admins",   labelKey: "adminSettings.secAdmins",    icon: "shield-outline",        accent: roleAccent("admin") },
  { id: "permissions", labelKey: "settingsMore.tabs.secPermissions", icon: "shield-checkmark-outline", accent: "indigo", perm: "permissions.manage" },
  { id: "approvals",   labelKey: "settingsMore.tabs.secApprovals",   icon: "alert-circle-outline",     accent: "amber",  perm: "approvals.view" },
  { id: "idcards",   labelKey: "adminSettings.secIdCards",   icon: "card-outline",          accent: "blue"   },
  { id: "analytics", labelKey: "adminSettings.secAnalytics", icon: "bar-chart-outline",     accent: "slate"  },
];

/** The roles every settings permission defaults to (backend config/permissions.js ADMIN_ROLES). */
const ADMIN_ROLES = ["super_admin", "school_admin"];
const visibleSections = () => SECTIONS.filter((s) => !s.perm || hasPermission(s.perm, ADMIN_ROLES));

const ROLE_LABEL_KEYS = {
  super_admin:  "adminSettings.roleSuperAdmin",
  school_admin: "adminSettings.roleSchoolAdmin",
  admin:        "adminSettings.roleAdmin",
  teacher:      "adminSettings.roleTeacher",
};

/** A role pill: the role's accent badge (never grey). */
const roleBadge = (role) => accentBadge(roleAccent(role));

// Cameroon's school types, as web offers them: Collège and Lycée, each
// general or technical.
const SCHOOL_TYPES = [
  { value: "primary",           labelKey: "adminSettings.typePrimary"          },
  { value: "college_general",   labelKey: "adminSettings.typeCollegeGeneral"   },
  { value: "college_technical", labelKey: "adminSettings.typeCollegeTechnical" },
  { value: "lycee_general",     labelKey: "adminSettings.typeLyceeGeneral"     },
  { value: "lycee_technical",   labelKey: "adminSettings.typeLyceeTechnical"   },
  { value: "combined",          labelKey: "adminSettings.typeCombined"         },
  { value: "other",             labelKey: "adminSettings.typeOther"            },
];

// Types a school may have saved before; not offered, but shown (selected)
// when it is the school's current value, as on web.
const LEGACY_SCHOOL_TYPES = [
  { value: "jhs",        labelKey: "adminSettings.typeJhs"        },
  { value: "shs",        labelKey: "adminSettings.typeShs"        },
  { value: "vocational", labelKey: "adminSettings.typeVocational" },
  { value: "university", labelKey: "adminSettings.typeUniversity" },
];

const REPORT_LANGUAGES = [
  // Each language named in itself, as on web.
  { value: "en", label: "English"  },
  { value: "fr", label: "Français" },
];

const TERM_SYSTEMS = [
  { value: "trimester", labelKey: "adminSettings.termTrimester" },
  { value: "semester",  labelKey: "adminSettings.termSemester"  },
  { value: "quarter",   labelKey: "adminSettings.termQuarter"   },
];

const DAYS_OF_WEEK = [
  "Monday","Tuesday","Wednesday","Thursday","Friday","Saturday",
];

/** Stored/sent values stay English; only the chip label is localised. */
const DAY_SHORT_KEYS = {
  Monday:    "adminSettings.dayMon",
  Tuesday:   "adminSettings.dayTue",
  Wednesday: "adminSettings.dayWed",
  Thursday:  "adminSettings.dayThu",
  Friday:    "adminSettings.dayFri",
  Saturday:  "adminSettings.daySat",
};

// ─────────────────────────────────────────────────────────
// LOGO FORMAT HELPER
// ─────────────────────────────────────────────────────────

/**
 * Delegates to the shared resolver. The previous local version turned
 * anything not starting with "http"/"data:" into a base64 data URI, so a
 * server path like "/uploads/logos/x.jpg" became an unrenderable blob.
 */
const normaliseLogo = (raw) => toDisplayUri(raw);

// ─────────────────────────────────────────────────────────
// SHARED SUB-COMPONENTS
// ─────────────────────────────────────────────────────────

const SectionTab = React.memo(({ section, active, onPress }) => {
  const { t } = useTranslation();
  const a = ACCENT[section.accent] ?? ACCENT.slate;
  return (
    <TouchableOpacity
      style={[styles.tab, active && [styles.tabActive, { backgroundColor: a.wash }]]}
      onPress={onPress}
      activeOpacity={0.75}
    >
      <Ionicons
        name={section.icon}
        size={18}
        color={active ? a.solid : COLORS.textSecondary}
      />
      <Text style={[styles.tabLabel, active && [styles.tabLabelActive, { color: a.deep }]]}>
        {t(section.labelKey)}
      </Text>
    </TouchableOpacity>
  );
});

const SettingRow = React.memo(({ label, children, hint }) => (
  <View style={styles.settingRow}>
    <Text style={styles.settingLabel}>{label}</Text>
    {children}
    {!!hint && <Text style={styles.settingHint}>{hint}</Text>}
  </View>
));

const Card = React.memo(({ children, style }) => (
  <View style={[styles.card, style]}>{children}</View>
));

/** A card's title: a small solid square in the section's colour, then the words. */
const CardTitle = React.memo(({ icon, accent = "slate", children, style }) => (
  <View style={[styles.cardTitleIconRow, style]}>
    <IconSquare icon={icon} accent={accent} size={28} />
    <Text style={[styles.cardTitle, styles.cardTitleInRow]}>{children}</Text>
  </View>
));

// ─────────────────────────────────────────────────────────
// SCHOOL SECTION
// ─────────────────────────────────────────────────────────

const SchoolSection = ({ schoolId }) => {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [saving,  setSaving]  = useState(false);

  const [name,          setName]          = useState("");
  const [motto,         setMotto]         = useState("");
  const [email,         setEmail]         = useState("");
  const [phone,         setPhone]         = useState("");
  const [website,       setWebsite]       = useState("");
  const [address,       setAddress]       = useState("");
  const [city,          setCity]          = useState("");
  const [state,         setState]         = useState("");
  const [country,       setCountry]       = useState("");
  const [postalCode,    setPostalCode]    = useState("");
  const [schoolType,    setSchoolType]    = useState("primary");
  const [termSystem,    setTermSystem]    = useState("trimester");
  const [schoolCode,    setSchoolCode]    = useState("");
  const [regNumber,     setRegNumber]     = useState("");
  const [foundedYear,   setFoundedYear]   = useState("");
  const [principalName, setPrincipalName] = useState("");
  const [description,   setDescription]  = useState("");
  const [academicYearStart, setAcademicYearStart] = useState("");
  const [academicYearEnd,   setAcademicYearEnd]   = useState("");
  const [schoolDays,    setSchoolDays]    = useState([
    "Monday","Tuesday","Wednesday","Thursday","Friday",
  ]);
  const [schoolStartTime, setSchoolStartTime] = useState("07:30");
  const [schoolEndTime,   setSchoolEndTime]   = useState("15:30");
  const [region,             setRegion]             = useState("");
  const [division,           setDivision]           = useState("");
  const [nextTermResumption, setNextTermResumption] = useState("");
  const [defaultLanguage,    setDefaultLanguage]    = useState("en");
  // True only when the form was filled from the server, not the offline copy
  // (which lacks the four fields above): only then are they sent back.
  const [fullyLoaded,        setFullyLoaded]        = useState(false);

  const [logoStatus, setLogoStatus] = useState("loading");
  const [logoUri,    setLogoUri]    = useState(null);
  const [logoBase64, setLogoBase64] = useState(null);

  useEffect(() => { if (schoolId) load(); }, [schoolId]);

  const load = async () => {
    try {
      setLoading(true);
      const data = await fetchSchoolSettings(schoolId);
      if (data) populate(data);
    } catch (err) {
      console.warn("School settings load error:", err.message);
    } finally {
      setLoading(false);
    }
  };

  const populate = (d) => {
    setName(d.name                    || "");
    setMotto(d.motto                  || "");
    setEmail(d.email                  || "");
    setPhone(d.phone                  || "");
    setWebsite(d.website              || "");
    setAddress(d.address              || "");
    setCity(d.city                    || "");
    setState(d.state                  || "");
    setCountry(d.country              || "");
    setPostalCode(d.postalCode        || "");
    setSchoolType(d.schoolType        || "primary");
    setTermSystem(d.termSystem        || "trimester");
    setSchoolCode(d.code || d.schoolCode || "");
    setRegNumber(d.registrationNumber || "");
    setFoundedYear(String(d.foundedYear || ""));
    setPrincipalName(d.principalName  || "");
    setDescription(d.description      || "");
    setAcademicYearStart(d.academicYearStart || "");
    setAcademicYearEnd(d.academicYearEnd     || "");
    setSchoolDays(
      Array.isArray(d.schoolDays) && d.schoolDays.length > 0
        ? d.schoolDays
        : ["Monday","Tuesday","Wednesday","Thursday","Friday"]
    );
    setSchoolStartTime(d.schoolStartTime || "07:30");
    setSchoolEndTime(d.schoolEndTime     || "15:30");
    setRegion(d.region                   || "");
    setDivision(d.division               || "");
    setNextTermResumption(d.nextTermResumption || "");
    setDefaultLanguage(d.defaultLanguage === "fr" ? "fr" : "en");
    setFullyLoaded(d._fromServer === true);

    const rawLogo    = d.logo || d.logoUrl || d.logo_url || null;
    const normalised = normaliseLogo(rawLogo);

    if (normalised) {
      setLogoUri(normalised);
      setLogoStatus("ready");
    } else {
      setLogoUri(null);
      setLogoStatus("empty");
    }
    setLogoBase64(null);
  };

  const pickLogo = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") {
      Alert.alert(t("adminSettings.permTitle"), t("adminSettings.permPhotoBody"));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.7,
      base64: true,
    });
    if (!result.canceled && result.assets?.[0]) {
      const asset = result.assets[0];
      setLogoUri(asset.uri);
      setLogoBase64(asset.base64 || null);
      setLogoStatus("ready");
    }
  };

  const removeLogo = () => {
    Alert.alert(t("adminSettings.removeLogoTitle"), t("adminSettings.removeLogoBody"), [
      { text: t("adminSettings.cancel"), style: "cancel" },
      {
        text: t("adminSettings.remove"),
        style: "destructive",
        onPress: () => {
          setLogoUri(null);
          setLogoBase64(null);
          setLogoStatus("empty");
        },
      },
    ]);
  };

  const toggleDay = (day) => {
    setSchoolDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
    );
  };

  const handleSave = async () => {
    if (!name.trim()) {
      Alert.alert(t("adminSettings.errTitle"), t("adminSettings.errSchoolName"));
      return;
    }
    try {
      setSaving(true);
      const cleanedBase64 = logoBase64
        ? logoBase64.replace(/^data:[^;]+;base64,/, "")
        : undefined;

      const saved = await saveSchoolSettings({
        schoolId,
        name:               name.trim(),
        motto:              motto.trim(),
        email:              email.trim(),
        phone:              phone.trim(),
        website:            website.trim(),
        address:            address.trim(),
        city:               city.trim(),
        state:              state.trim(),
        country:            country.trim(),
        postalCode:         postalCode.trim(),
        schoolType,
        termSystem,
        schoolCode:         schoolCode.trim(),
        registrationNumber: regNumber.trim(),
        foundedYear:        foundedYear ? Number(foundedYear) : null,
        principalName:      principalName.trim(),
        description:        description.trim(),
        academicYearStart:  academicYearStart.trim(),
        academicYearEnd:    academicYearEnd.trim(),
        schoolDays,
        schoolStartTime:    schoolStartTime.trim(),
        schoolEndTime:      schoolEndTime.trim(),
        // Saved as web saves them (admin.routes.js PUT /school-info). Only
        // when read from the server: from the offline copy they are blank
        // and would erase what the school set.
        ...(fullyLoaded ? {
          region:             region.trim(),
          division:           division.trim(),
          nextTermResumption: nextTermResumption.trim(),
          defaultLanguage,
        } : {}),
        ...(cleanedBase64 ? { logoBase64: cleanedBase64 } : {}),
        ...(logoStatus === "empty" ? { removeLogo: true } : {}),
      });

      if (saved) {
        const norm = normaliseLogo(saved.logo || saved.logoUrl || saved.logo_url);
        if (norm) {
          setLogoUri(norm);
          setLogoStatus("ready");
          setLogoBase64(null);
        }
      }
      Alert.alert(t("adminSettings.savedTitle"), t("adminSettings.schoolSaved"));
    } catch (err) {
      Alert.alert(
        t("adminSettings.errTitle"),
        orNeedsInternet(t, err, err?.response?.data?.message || t("adminSettings.errSaveSettings"))
      );
    } finally {
      setSaving(false);
    }
  };

  // Called as a function, not rendered as {renderLogo()}: a component defined
  // in here would remount the logo image on every keystroke in this form.
  const renderLogo = () => {
    if (logoStatus === "loading") {
      return (
        <View style={sc.logoPlaceholder}>
          <ActivityIndicator size="small" color={COLORS.textSecondary} />
        </View>
      );
    }
    if (logoStatus === "ready" && logoUri) {
      return (
        <Image
          key={logoUri}
          source={{ uri: logoUri }}
          style={sc.logoImage}
          resizeMode="cover"
          onError={() => setLogoStatus("error")}
        />
      );
    }
    return (
      <View style={sc.logoPlaceholder}>
        <Ionicons
          name={logoStatus === "error" ? "alert-circle-outline" : "business-outline"}
          size={34}
          color={logoStatus === "error" ? COLORS.danger : ACCENT.indigo.solid}
        />
        <Text style={sc.logoPlaceholderText}>
          {logoStatus === "error"
            ? t("adminSettings.logoLoadFailed")
            : t("adminSettings.noLogo")}
        </Text>
      </View>
    );
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={ACCENT.indigo.solid} />
      </View>
    );
  }

  return (
    <View>
      {/* ── Logo ── */}
      <Card>
        <CardTitle icon="image" accent="indigo">{t("adminSettings.schoolLogo")}</CardTitle>
        <View style={sc.logoRow}>
          <TouchableOpacity style={sc.logoBox} onPress={pickLogo} activeOpacity={0.8}>
            {renderLogo()}
          </TouchableOpacity>
          <View style={sc.logoActions}>
            <TouchableOpacity style={sc.logoBtn} onPress={pickLogo} activeOpacity={0.8}>
              <Ionicons name="cloud-upload-outline" size={16} color={ACCENT.indigo.solid} />
              <Text style={sc.logoBtnText}>
                {logoStatus === "ready"
                  ? t("adminSettings.changeLogo")
                  : t("adminSettings.uploadLogo")}
              </Text>
            </TouchableOpacity>
            {logoStatus === "ready" && (
              <TouchableOpacity
                style={[sc.logoBtn, sc.logoBtnDanger]}
                onPress={removeLogo}
                activeOpacity={0.8}
              >
                <Ionicons name="trash-outline" size={16} color={COLORS.danger} />
                <Text style={[sc.logoBtnText, { color: SEMANTIC.error.text }]}>
                  {t("adminSettings.remove")}
                </Text>
              </TouchableOpacity>
            )}
            <Text style={sc.logoHint}>{t("adminSettings.logoHint")}</Text>
          </View>
        </View>
      </Card>

      {/* ── Basic Info ── */}
      <Card style={{ marginTop: 12 }}>
        <CardTitle icon="business" accent="indigo">{t("adminSettings.basicInfo")}</CardTitle>
        <SettingRow label={t("adminSettings.schoolName")}>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder={t("adminSettings.schoolNamePh")}
            autoCapitalize="words"
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.motto")}>
          <TextInput
            style={styles.input}
            value={motto}
            onChangeText={setMotto}
            placeholder={t("adminSettings.mottoPh")}
            autoCapitalize="sentences"
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.schoolType")}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={sc.chipRow}
          >
            {[
              ...SCHOOL_TYPES,
              ...LEGACY_SCHOOL_TYPES.filter((o) => o.value === schoolType),
            ].map((opt) => (
              <TouchableOpacity
                key={opt.value}
                style={[sc.chip, schoolType === opt.value && sc.chipActive]}
                onPress={() => setSchoolType(opt.value)}
              >
                <Text style={[sc.chipText, schoolType === opt.value && sc.chipTextActive]}>
                  {t(opt.labelKey)}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </SettingRow>
        <SettingRow label={t("adminSettings.schoolCode")}>
          <TextInput
            style={[styles.input, styles.inputSmall]}
            value={schoolCode}
            onChangeText={setSchoolCode}
            placeholder={t("adminSettings.schoolCodePh")}
            autoCapitalize="characters"
            maxLength={10}
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.regNumber")}>
          <TextInput
            style={styles.input}
            value={regNumber}
            onChangeText={setRegNumber}
            placeholder={t("adminSettings.regNumberPh")}
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.yearFounded")}>
          <TextInput
            style={[styles.input, styles.inputSmall]}
            value={foundedYear}
            onChangeText={setFoundedYear}
            placeholder={t("adminSettings.yearFoundedPh")}
            keyboardType="numeric"
            maxLength={4}
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.principal")}>
          <TextInput
            style={styles.input}
            value={principalName}
            onChangeText={setPrincipalName}
            placeholder={t("adminSettings.principalPh")}
            autoCapitalize="words"
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.about")}>
          <TextInput
            style={[styles.input, sc.textarea]}
            value={description}
            onChangeText={setDescription}
            placeholder={t("adminSettings.aboutPh")}
            multiline
            numberOfLines={3}
            textAlignVertical="top"
          />
        </SettingRow>
      </Card>

      {/* ── Contact ── */}
      <Card style={{ marginTop: 12 }}>
        <CardTitle icon="call" accent="sky">{t("adminSettings.contactDetails")}</CardTitle>
        <SettingRow label={t("adminSettings.schoolEmail")}>
          <TextInput
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            placeholder="school@example.com"
            keyboardType="email-address"
            autoCapitalize="none"
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.phone")}>
          <TextInput
            style={styles.input}
            value={phone}
            onChangeText={setPhone}
            placeholder="+233..."
            keyboardType="phone-pad"
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.website")}>
          <TextInput
            style={styles.input}
            value={website}
            onChangeText={setWebsite}
            placeholder="https://..."
            keyboardType="url"
            autoCapitalize="none"
          />
        </SettingRow>
      </Card>

      {/* ── Location ── */}
      <Card style={{ marginTop: 12 }}>
        <CardTitle icon="location" accent="indigo">{t("adminSettings.location")}</CardTitle>
        <SettingRow label={t("adminSettings.address")}>
          <TextInput
            style={[styles.input, sc.textarea]}
            value={address}
            onChangeText={setAddress}
            placeholder={t("adminSettings.addressPh")}
            multiline
            numberOfLines={2}
            textAlignVertical="top"
          />
        </SettingRow>
        <View style={sc.row2}>
          <View style={{ flex: 1 }}>
            <SettingRow label={t("adminSettings.city")}>
              <TextInput
                style={styles.input}
                value={city}
                onChangeText={setCity}
                placeholder={t("adminSettings.city")}
                autoCapitalize="words"
              />
            </SettingRow>
          </View>
          <View style={{ width: 10 }} />
          <View style={{ flex: 1 }}>
            <SettingRow label={t("adminSettings.state")}>
              <TextInput
                style={styles.input}
                value={state}
                onChangeText={setState}
                placeholder={t("adminSettings.state")}
                autoCapitalize="words"
              />
            </SettingRow>
          </View>
        </View>
        {/* The regional and divisional delegations printed down the margins of
            every report card. Blank falls back to the region and city above.
            Shown only when read from the server (see fullyLoaded). */}
        {fullyLoaded && (<>
        <SettingRow label={t("adminSettings.region")}>
          <TextInput
            style={styles.input}
            value={region}
            onChangeText={setRegion}
            placeholder={t("adminSettings.regionPh")}
            autoCapitalize="words"
            maxLength={120}
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.division")}>
          <TextInput
            style={styles.input}
            value={division}
            onChangeText={setDivision}
            placeholder={t("adminSettings.divisionPh")}
            autoCapitalize="words"
            maxLength={120}
          />
        </SettingRow>
        </>)}
      </Card>

      {/* ── Academic Calendar ── */}
      <Card style={{ marginTop: 12 }}>
        <CardTitle icon="calendar" accent="teal">{t("adminSettings.academicCalendar")}</CardTitle>
        <SettingRow label={t("adminSettings.system")}>
          <View style={styles.segmented}>
            {TERM_SYSTEMS.map((opt) => (
              <TouchableOpacity
                key={opt.value}
                style={[styles.segment, termSystem === opt.value && styles.segmentActive]}
                onPress={() => setTermSystem(opt.value)}
              >
                <Text
                  style={[
                    styles.segmentText,
                    termSystem === opt.value && styles.segmentTextActive,
                  ]}
                >
                  {t(opt.labelKey)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </SettingRow>
        <View style={sc.row2}>
          <View style={{ flex: 1 }}>
            <DateField
              label={t("adminSettings.yearStart")}
              value={academicYearStart}
              onChange={setAcademicYearStart}
            />
          </View>
          <View style={{ width: 10 }} />
          <View style={{ flex: 1 }}>
            <DateField
              label={t("adminSettings.yearEnd")}
              value={academicYearEnd}
              onChange={setAcademicYearEnd}
            />
          </View>
        </View>
        {fullyLoaded && (
          <>
            <DateField
              label={t("adminSettings.nextTermResumption")}
              value={nextTermResumption}
              onChange={setNextTermResumption}
              hint={t("adminSettings.nextTermResumptionHint")}
            />
            <SettingRow
              label={t("adminSettings.cardLanguage")}
              hint={t("adminSettings.cardLanguageHint")}
            >
              <View style={styles.segmented}>
                {REPORT_LANGUAGES.map((opt) => (
                  <TouchableOpacity
                    key={opt.value}
                    style={[styles.segment, defaultLanguage === opt.value && styles.segmentActive]}
                    onPress={() => setDefaultLanguage(opt.value)}
                  >
                    <Text
                      style={[
                        styles.segmentText,
                        defaultLanguage === opt.value && styles.segmentTextActive,
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </SettingRow>
          </>
        )}
        <SettingRow label={t("adminSettings.schoolDays")}>
          <View style={sc.dayRow}>
            {DAYS_OF_WEEK.map((day) => {
              const active = schoolDays.includes(day);
              return (
                <TouchableOpacity
                  key={day}
                  style={[sc.dayChip, active && sc.dayChipActive]}
                  onPress={() => toggleDay(day)}
                >
                  <Text style={[sc.dayChipText, active && sc.dayChipTextActive]}>
                    {t(DAY_SHORT_KEYS[day])}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </SettingRow>
      </Card>

      {/* ── Save ── */}
      <TouchableOpacity
        style={[
          styles.btn,
          styles.btnPrimary,
          { marginTop: 16 },
          saving && styles.btnDisabled,
        ]}
        onPress={handleSave}
        disabled={saving}
        activeOpacity={0.8}
      >
        {saving ? (
          <ActivityIndicator color={COLORS.onPrimary} size="small" />
        ) : (
          <>
            <Ionicons name="save-outline" size={18} color={COLORS.onPrimary} />
            <Text style={styles.btnText}>{t("adminSettings.saveSchool")}</Text>
          </>
        )}
      </TouchableOpacity>
    </View>
  );
};

const sc = StyleSheet.create({
  logoRow:             { flexDirection: "row", alignItems: "flex-start", gap: 16 },
  logoBox:             { width: 90, height: 90, borderRadius: 14, overflow: "hidden", borderWidth: 1.5, borderColor: COLORS.border, backgroundColor: ACCENT.indigo.wash },
  logoImage:           { width: "100%", height: "100%", resizeMode: "cover" },
  logoPlaceholder:     { flex: 1, alignItems: "center", justifyContent: "center", gap: 4, padding: 4 },
  logoPlaceholderText: { fontSize: 10, color: COLORS.textSecondary, fontWeight: "500", textAlign: "center" },
  logoActions:         { flex: 1, gap: 8 },
  logoBtn:             { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  logoBtnDanger:       { borderColor: SEMANTIC.error.box, backgroundColor: SEMANTIC.error.bg },
  logoBtnText:         { fontSize: 13, fontWeight: "600", color: ACCENT.indigo.deep },
  logoHint:            { fontSize: 11, color: COLORS.textSubtle, marginTop: 2 },
  chipRow:             { gap: 8, paddingVertical: 2 },
  chip:                { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  chipActive:          { backgroundColor: ACCENT.indigo.wash, borderColor: ACCENT.indigo.base },
  chipText:            { fontSize: 13, color: COLORS.textSecondary, fontWeight: "500" },
  chipTextActive:      { color: ACCENT.indigo.deep, fontWeight: "700" },
  dayRow:              { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  dayChip:             { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  dayChipActive:       { backgroundColor: ACCENT.teal.wash, borderColor: ACCENT.teal.base },
  dayChipText:         { fontSize: 13, color: COLORS.textSecondary, fontWeight: "500" },
  dayChipTextActive:   { color: ACCENT.teal.deep, fontWeight: "700" },
  row2:                { flexDirection: "row" },
  textarea:            { height: 72, textAlignVertical: "top", paddingTop: 10 },
});

// ─────────────────────────────────────────────────────────
// PROFILE SECTION
// ─────────────────────────────────────────────────────────

const ProfileSection = ({ user, onProfileUpdated }) => {
  const { t } = useTranslation();
  const [name,            setName]            = useState("");
  const [email,           setEmail]           = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword,     setNewPassword]     = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving,          setSaving]          = useState(false);
  const [changingPw,      setChangingPw]      = useState(false);
  const [showPwForm,      setShowPwForm]      = useState(false);
  const [showCurrentPw,   setShowCurrentPw]   = useState(false);
  const [showNewPw,       setShowNewPw]       = useState(false);

  useEffect(() => {
    setName(user?.name   || "");
    setEmail(user?.email || "");
  }, [user]);

  const handleSaveProfile = async () => {
    if (!name.trim()) {
      Alert.alert(t("adminSettings.errTitle"), t("adminSettings.errName"));
      return;
    }
    try {
      setSaving(true);
      const updated = await updateProfile({ name: name.trim(), email });
      onProfileUpdated?.(updated);
      Alert.alert(t("adminSettings.successTitle"), t("adminSettings.profileSaved"));
    } catch (err) {
      Alert.alert(t("adminSettings.errTitle"), orNeedsInternet(t, err, t("adminSettings.errProfileSave")));
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword || !newPassword || !confirmPassword) {
      Alert.alert(t("adminSettings.errTitle"), t("adminSettings.errAllFields"));
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert(t("adminSettings.errTitle"), t("adminSettings.errPwMismatch"));
      return;
    }
    try {
      setChangingPw(true);
      await changePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setShowPwForm(false);
      Alert.alert(t("adminSettings.successTitle"), t("adminSettings.pwChanged"));
    } catch (err) {
      Alert.alert(t("adminSettings.errTitle"), orNeedsInternet(t, err, t("adminSettings.errPwChange")));
    } finally {
      setChangingPw(false);
    }
  };

  return (
    <View>
      {/*
        Language is a personal preference, not a school-wide one, so it sits in
        Profile beside this admin's own name rather than under School where the
        whole institution's settings live. First card, because an admin hunting
        for it cannot read the tabs above it.
      */}
      <Card>
        <CardTitle icon="options" accent="slate">{t("adminSettings.preferences")}</CardTitle>
        <LanguageSwitcher />
        <Text style={{ fontSize: 11, color: COLORS.textSecondary, marginTop: 6 }}>
          {t("common.languageHint")}
        </Text>
      </Card>

      <Card>
        <CardTitle icon="person" accent={roleAccent(user?.role)}>{t("adminSettings.personalInfo")}</CardTitle>
        <SettingRow label={t("adminSettings.fullName")}>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            autoCapitalize="words"
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.email")}>
          <TextInput
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            keyboardType="email-address"
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.role")}>
          <View
            style={[
              styles.roleBadge,
              { backgroundColor: roleBadge(user?.role).bg, borderColor: roleBadge(user?.role).border },
            ]}
          >
            <Text style={[styles.roleText, { color: roleBadge(user?.role).text }]}>
              {ROLE_LABEL_KEYS[user?.role]
                ? t(ROLE_LABEL_KEYS[user?.role])
                : user?.role}
            </Text>
          </View>
        </SettingRow>
        <TouchableOpacity
          style={[styles.btn, styles.btnPrimary, saving && styles.btnDisabled]}
          onPress={handleSaveProfile}
          disabled={saving}
        >
          <Text style={styles.btnText}>{t("adminSettings.saveProfile")}</Text>
        </TouchableOpacity>
      </Card>

      <Card style={{ marginTop: 12 }}>
        <View style={styles.cardTitleRow}>
          <CardTitle icon="lock-closed" accent="slate" style={styles.cardTitleRowItem}>
            {t("adminSettings.password")}
          </CardTitle>
          <TouchableOpacity onPress={() => setShowPwForm(!showPwForm)}>
            <Text style={styles.linkText}>
              {showPwForm ? t("adminSettings.cancel") : t("adminSettings.changePw")}
            </Text>
          </TouchableOpacity>
        </View>
        {showPwForm && (
          <View>
            <View style={styles.pwField}>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                value={currentPassword}
                onChangeText={setCurrentPassword}
                placeholder={t("adminSettings.currentPwPh")}
                secureTextEntry={!showCurrentPw}
              />
              <TouchableOpacity
                onPress={() => setShowCurrentPw(!showCurrentPw)}
                style={styles.eyeBtn}
              >
                <Ionicons
                  name={showCurrentPw ? "eye-off-outline" : "eye-outline"}
                  size={20}
                  color={COLORS.textSecondary}
                />
              </TouchableOpacity>
            </View>
            <View style={styles.pwField}>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                value={newPassword}
                onChangeText={setNewPassword}
                placeholder={t("adminSettings.newPwPh")}
                secureTextEntry={!showNewPw}
              />
              <TouchableOpacity
                onPress={() => setShowNewPw(!showNewPw)}
                style={styles.eyeBtn}
              >
                <Ionicons
                  name={showNewPw ? "eye-off-outline" : "eye-outline"}
                  size={20}
                  color={COLORS.textSecondary}
                />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.input}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder={t("adminSettings.confirmPwPh")}
              secureTextEntry
            />
            <TouchableOpacity
              style={[styles.btn, styles.btnPrimary, changingPw && styles.btnDisabled]}
              onPress={handleChangePassword}
              disabled={changingPw}
            >
              <Text style={styles.btnText}>{t("adminSettings.updatePw")}</Text>
            </TouchableOpacity>
          </View>
        )}
      </Card>
    </View>
  );
};

// ─────────────────────────────────────────────────────────
// GRADING SECTION
// ─────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────
// ID CARDS AND THE GATE
// ─────────────────────────────────────────────────────────

/**
 * One screen, because from the office it is one decision: what the card says,
 * and what happens when somebody scans it.
 */
const IdCardSection = ({ schoolId }) => {
  const { t } = useTranslation();
  const [settings, setSettings] = useState(null);
  const [loading,  setLoading]  = useState(true);
  const [saving,   setSaving]   = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const config = await fetchIdCardSettings(schoolId);
        if (alive) setSettings(config);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [schoolId]);

  const patchGate   = (patch) =>
    setSettings((prev) => ({ ...prev, gate:   { ...prev.gate,   ...patch } }));
  const patchIdCard = (patch) =>
    setSettings((prev) => ({ ...prev, idCard: { ...prev.idCard, ...patch } }));

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const config = await saveIdCardSettings({
        schoolId,
        validUntil:      settings.idCard.validUntil,
        gateNotify:      settings.gate.notify,
        gateLateAfter:   settings.gate.lateAfter,
        gateEarlyBefore: settings.gate.earlyBefore,
      });
      setSettings(config);
      Alert.alert(
        t("adminSettings.savedTitle"),
        // Said every time, because it is the thing an admin gets wrong: this
        // changes cards printed from now on, not cards already laminated.
        t("adminSettings.idCardSavedBody")
      );
    } catch (err) {
      Alert.alert(t("adminSettings.errSaveTitle"), needsInternetFailureText(t, err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <View style={{ paddingVertical: 40, alignItems: "center" }}>
        <ActivityIndicator color={ACCENT.blue.solid} />
      </View>
    );
  }

  if (!settings?.idCard) {
    return (
      <View style={styles.card}>
        <Text style={{ fontSize: 13, color: SEMANTIC.warning.text }}>
          {t("adminSettings.idCardOfflineNote")}
        </Text>
      </View>
    );
  }

  const { idCard, gate } = settings;
  const usingDefault = !idCard.validUntil;

  const CHOICES = [
    { value: "off",        label: t("adminSettings.gateOffLabel"),
      hint: t("adminSettings.gateOffHint") },
    { value: "exceptions", label: t("adminSettings.gateExceptionsLabel"),
      hint: t("adminSettings.gateExceptionsHint") },
    { value: "all",        label: t("adminSettings.gateAllLabel"),
      hint: t("adminSettings.gateAllHint") },
  ];

  return (
    <View style={{ gap: 14 }}>

      <View style={styles.card}>
        <CardTitle icon="card" accent="blue" style={idCardStyles.titleRow}>
          {t("adminSettings.cardExpiryTitle")}
        </CardTitle>
        <Text style={idCardStyles.blurb}>{t("adminSettings.cardExpiryBlurb")}</Text>

        <Text style={idCardStyles.label}>{t("adminSettings.validUntil")}</Text>
        <TextInput
          style={styles.input}
          value={idCard.validUntil}
          onChangeText={(v) => patchIdCard({ validUntil: v.trim() })}
          placeholder={t("adminSettings.datePh")}
          placeholderTextColor={COLORS.textMuted}
          autoCapitalize="none"
          keyboardType={Platform.OS === "ios" ? "numbers-and-punctuation" : "default"}
        />

        {/* What an empty box actually means, spelled out — otherwise it reads
            as "no expiry" rather than "the usual date". */}
        <Text style={idCardStyles.hint}>
          {usingDefault
            ? t("adminSettings.validUntilDefaultHint", { date: idCard.defaultValidUntil })
            : t("adminSettings.validUntilHint", { date: idCard.effectiveValidUntil })}
        </Text>

        {!usingDefault && (
          <TouchableOpacity onPress={() => patchIdCard({ validUntil: "" })}>
            <Text style={idCardStyles.link}>{t("adminSettings.useDefaultDate")}</Text>
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.card}>
        <CardTitle icon="qr-code" accent="green" style={idCardStyles.titleRow}>
          {t("adminSettings.gateTitle")}
        </CardTitle>
        <Text style={idCardStyles.blurb}>{t("adminSettings.gateBlurb")}</Text>

        {CHOICES.map((choice) => {
          const active = gate.notify === choice.value;
          return (
            <TouchableOpacity
              key={choice.value}
              onPress={() => patchGate({ notify: choice.value })}
              activeOpacity={0.8}
              style={[idCardStyles.choice, active && idCardStyles.choiceOn]}
            >
              <Ionicons
                name={active ? "radio-button-on" : "radio-button-off"}
                size={18}
                color={active ? ACCENT.green.solid : COLORS.textSecondary}
              />
              <View style={{ flex: 1 }}>
                <Text style={idCardStyles.choiceLabel}>{choice.label}</Text>
                <Text style={idCardStyles.choiceHint}>{choice.hint}</Text>
              </View>
            </TouchableOpacity>
          );
        })}

        {/* Only meaningful under "exceptions" — the thresholds define what an
            exception IS, so they are hidden rather than left inert. */}
        {gate.notify === "exceptions" && (
          <View style={{ marginTop: 12, gap: 12 }}>
            <View>
              <Text style={idCardStyles.label}>{t("adminSettings.lateAfter")}</Text>
              <TextInput
                style={styles.input}
                value={gate.lateAfter}
                onChangeText={(v) => patchGate({ lateAfter: v.trim() })}
                placeholder="07:45"
                placeholderTextColor={COLORS.textMuted}
              />
            </View>
            <View>
              <Text style={idCardStyles.label}>{t("adminSettings.earlyBefore")}</Text>
              <TextInput
                style={styles.input}
                value={gate.earlyBefore}
                onChangeText={(v) => patchGate({ earlyBefore: v.trim() })}
                placeholder="14:00"
                placeholderTextColor={COLORS.textMuted}
              />
            </View>
          </View>
        )}
      </View>

      <TouchableOpacity
        onPress={handleSave}
        disabled={saving}
        activeOpacity={0.85}
        style={[idCardStyles.saveBtn, saving && { opacity: 0.6 }]}
      >
        {saving
          ? <ActivityIndicator color={COLORS.onPrimary} size="small" />
          : <Ionicons name="save-outline" size={17} color={COLORS.onPrimary} />}
        <Text style={idCardStyles.saveTxt}>{t("adminSettings.save")}</Text>
      </TouchableOpacity>
    </View>
  );
};

const idCardStyles = StyleSheet.create({
  title:    { fontSize: 15, fontWeight: "700", color: COLORS.text, marginBottom: 6 },
  titleRow: { marginBottom: 6 },
  blurb:  { fontSize: 12, lineHeight: 18, color: COLORS.textSecondary, marginBottom: 14 },
  label:  { fontSize: 12, fontWeight: "600", color: COLORS.text, marginBottom: 6 },
  hint:   { marginTop: 8, fontSize: 12, color: COLORS.textSecondary, lineHeight: 17 },
  link:   { marginTop: 10, fontSize: 12, fontWeight: "600", color: COLORS.primary },

  choice: {
    flexDirection: "row", alignItems: "flex-start", gap: 10,
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
    borderRadius: 12, padding: 12, marginBottom: 8,
  },
  choiceOn:    { borderColor: ACCENT.green.base, backgroundColor: ACCENT.green.wash },
  choiceLabel: { fontSize: 13, fontWeight: "600", color: COLORS.text },
  choiceHint:  { marginTop: 2, fontSize: 11, color: COLORS.textSecondary, lineHeight: 16 },

  saveBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
    backgroundColor: COLORS.primary, borderRadius: 12, paddingVertical: 13,
  },
  saveTxt: { color: COLORS.onPrimary, fontSize: 15, fontWeight: "600" },
});

/** One grade band: min/max out of 20 and the English and French remarks. */
const GradeBandRow = React.memo(({ band, showGpa, last, onPatch }) => {
  const { t } = useTranslation();
  return (
    <View style={[styles.bandRow, last && styles.gradeRowLast]}>
      <View style={styles.bandHead}>
        <Text style={[styles.gradeGrade, styles.bandGrade]}>{band.grade ?? "—"}</Text>
        {showGpa && (
          <Text style={styles.gradeCell}>
            {`${t("adminSettings.colPoints")}: ${band.gpaPoints ?? "—"}`}
          </Text>
        )}
      </View>
      <View style={styles.bandNums}>
        <View style={{ flex: 1 }}>
          <Text style={styles.settingLabel}>{t("settingsMore.grading.minOf20")}</Text>
          <NumberInput value={band.minMark} onChangeNumber={(n) => onPatch({ minMark: n })} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.settingLabel}>{t("settingsMore.grading.maxOf20")}</Text>
          <NumberInput value={band.maxMark} onChangeNumber={(n) => onPatch({ maxMark: n })} />
        </View>
      </View>
      <Text style={styles.settingLabel}>{t("settingsMore.grading.remarkEn")}</Text>
      <TextInput
        style={[styles.input, { marginBottom: 8 }]}
        value={band.remark ?? ""}
        onChangeText={(v) => onPatch({ remark: v })}
      />
      <Text style={styles.settingLabel}>{t("settingsMore.grading.remarkFr")}</Text>
      <TextInput
        style={styles.input}
        value={band.remarkFr ?? ""}
        placeholder={band.remark ?? ""}
        placeholderTextColor={COLORS.textMuted}
        onChangeText={(v) => onPatch({ remarkFr: v })}
      />
    </View>
  );
});

const GradingSection = ({ schoolId }) => {
  const { t } = useTranslation();
  const [config,  setConfig]  = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving,  setSaving]  = useState(false);

  useEffect(() => { loadConfig(); }, [schoolId]);

  const loadConfig = async () => {
    try {
      setLoading(true);
      const data = await fetchGradingConfig(schoolId);
      setConfig(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  /*
   * CA + Test must add to 100 before the save is attempted.
   *
   * Checked on the form as well as on the server because the server answers a
   * bad split with a 400, and a 400 stops the offline queue and waits for a
   * person. Saying so here is the difference between a corrected number and a
   * stuck outbox on a phone with no signal.
   */
  const caSplitError = (() => {
    if (!config || config.caEnabled === false) return null;
    const ca   = Number(config.caWeight);
    const test = Number(config.testWeight);
    if (!Number.isFinite(ca) || !Number.isFinite(test)) {
      return t("adminSettings.caWeightInvalid");
    }
    if (ca < 0 || test < 0) return t("adminSettings.caWeightNegative");
    if (Math.round((ca + test) * 100) / 100 !== 100) {
      return t("adminSettings.caWeightSum", {
        total: Math.round((ca + test) * 100) / 100,
      });
    }
    return null;
  })();

  // A band's min and max are marks out of 20: web's inputs are bounded 0–20
  // (SettingsPage.tsx:1311-1340) and the server requires both as numbers
  // (backend GradingConfig.js:18-19). Checked before the save is tried.
  const bandsError = (config?.grades ?? []).some((g) =>
    ![g.minMark, g.maxMark].every((m) => typeof m === "number" && Number.isFinite(m) && m >= 0 && m <= 20)
  ) ? t("settingsMore.grading.bandInvalid") : null;

  const patchBand = (i, patch) => setConfig((c) => {
    const grades = [...(c.grades ?? [])];
    grades[i] = { ...grades[i], ...patch };
    return { ...c, grades };
  });

  const handleSave = async () => {
    if (caSplitError) {
      Alert.alert(t("adminSettings.errTitle"), caSplitError);
      return;
    }
    if (bandsError) {
      Alert.alert(t("adminSettings.errTitle"), bandsError);
      return;
    }
    try {
      setSaving(true);
      await saveGradingConfig({ ...config, schoolId });
      Alert.alert(t("adminSettings.successTitle"), t("adminSettings.gradingSaved"));
    } catch (err) {
      Alert.alert(t("adminSettings.errTitle"), orNeedsInternet(t, err, t("adminSettings.errGradingSave")));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <View style={styles.centered}><ActivityIndicator color={ACCENT.amber.solid} /></View>;
  }
  if (!config) return null;

  // In the stored order, as web lists them (SettingsPage.tsx:1306): sorting
  // by min would make a row jump while its min is being typed.
  const bands = config.grades ?? [];

  // The top of the scale, taken from the bands themselves. A school marking
  // out of 20 and one marking out of 100 both get described correctly.
  const scaleMax = bands.length
    ? Math.max(...bands.map((b) => b.maxMark ?? 0))
    : 100;

  return (
    <View>
      <Card>
        <CardTitle icon="school" accent="amber">{t("adminSettings.gradingSettings")}</CardTitle>
        {/* Out of the scale's own top mark, not a percentage.

            The label was "Pass Mark %" and the value it showed was 10 — a
            mark out of twenty, which is how this school grades: the bands
            below run 0-20, with A+ at 18 and F under 8. An admin reading
            "Pass Mark % : 10" would reasonably conclude the pass mark was
            ten per cent.

            Read off the bands rather than hardcoded, so a school on a
            different scale is described correctly without another edit. */}
        <SettingRow label={t("adminSettings.passMark", { max: scaleMax })}>
          <TextInput
            style={[styles.input, styles.inputSmall]}
            value={String(config.passMark ?? 50)}
            onChangeText={(v) => setConfig({ ...config, passMark: Number(v) || 0 })}
            keyboardType="numeric"
          />
        </SettingRow>
        <SettingRow label={t("adminSettings.showGrades")}>
          <Switch
            value={config.showGrades !== false}
            onValueChange={(v) => setConfig({ ...config, showGrades: v })}
            trackColor={{ false: COLORS.border, true: ACCENT.amber.solid }}
          />
        </SettingRow>
        {/* ── Continuous assessment ─────────────────────────────────────

            ON by default. Turning it off hides CA from report cards and stops
            requiring it; it deletes nothing, so the marks already entered are
            there for the day a school turns it back on — which is also why the
            weights stay editable while it is off. */}
        <SettingRow label={t("adminSettings.caEnabled")}>
          <Switch
            value={config.caEnabled !== false}
            onValueChange={(v) => setConfig({ ...config, caEnabled: v })}
            trackColor={{ false: COLORS.border, true: ACCENT.amber.solid }}
          />
        </SettingRow>
        {config.caEnabled !== false && (
          <>
            <SettingRow label={t("adminSettings.caWeight")}>
              <TextInput
                style={[styles.input, styles.inputSmall]}
                value={String(config.caWeight ?? 40)}
                onChangeText={(v) => setConfig({ ...config, caWeight: Number(v) || 0 })}
                keyboardType="numeric"
              />
            </SettingRow>
            <SettingRow label={t("adminSettings.testWeight")}>
              <TextInput
                style={[styles.input, styles.inputSmall]}
                value={String(config.testWeight ?? 60)}
                onChangeText={(v) => setConfig({ ...config, testWeight: Number(v) || 0 })}
                keyboardType="numeric"
              />
            </SettingRow>
            <Text style={caSplitError ? styles.caError : styles.caHint}>
              {caSplitError || t("adminSettings.caSplitHint")}
            </Text>
          </>
        )}
        <SettingRow label={t("adminSettings.gpaSystem")}>
          <Switch
            value={config.useGpa}
            onValueChange={(v) => setConfig({ ...config, useGpa: v })}
            trackColor={{ false: COLORS.border, true: ACCENT.amber.solid }}
          />
        </SettingRow>
        {/* Only when GPA is on; a scale for a system nobody uses is noise. */}
        {config.useGpa && (
          <SettingRow label={t("adminSettings.gpaScale")}>
            <TextInput
              style={[styles.input, styles.inputSmall]}
              value={String(config.gpaScale ?? 4)}
              onChangeText={(v) => setConfig({ ...config, gpaScale: Number(v) || 0 })}
              keyboardType="numeric"
            />
          </SettingRow>
        )}
      </Card>

      {/* ── The grade bands, editable as on web (SettingsPage.tsx:1290-1385) ──

          Each band's min and max (out of 20) and both remarks: a report
          card prints the remark in the reader's language, so a school that
          rewrites its wording has to be able to rewrite both. The grade
          letter and the GPA points are shown, not edited — web does not
          edit them either. Stored order, as web lists them. */}
      <Card style={{ marginTop: 16 }}>
        <CardTitle icon="stats-chart" accent="amber">{t("settingsMore.grading.gradeBands")}</CardTitle>
        <Text style={styles.gradeHint}>{t("settingsMore.grading.bandsHint")}</Text>

        {bands.length === 0 ? (
          <Text style={styles.gradeHint}>{t("adminSettings.noBands")}</Text>
        ) : (
          bands.map((b, i) => (
            <GradeBandRow
              key={`band-${i}`}
              band={b}
              showGpa={!!config.useGpa}
              last={i === bands.length - 1}
              onPatch={(patch) => patchBand(i, patch)}
            />
          ))
        )}
        {!!bandsError && <Text style={styles.caError}>{bandsError}</Text>}
      </Card>
      <TouchableOpacity
        style={[styles.btn, styles.btnPrimary, { marginTop: 16 }, saving && styles.btnDisabled]}
        onPress={handleSave}
        disabled={saving}
      >
        <Text style={styles.btnText}>{t("adminSettings.saveGrading")}</Text>
      </TouchableOpacity>
    </View>
  );
};

// ─────────────────────────────────────────────────────────
// ADMINS SECTION
// ─────────────────────────────────────────────────────────

/** The name an office role is shown under (web utils/roleLabel.ts). */
const officeRoleLabel = (t, role) => {
  if (role === "bursar") return t("settingsMore.admins.roleBursar");
  return ROLE_LABEL_KEYS[role] ? t(ROLE_LABEL_KEYS[role]) : (role ?? "");
};

// The role values web's form sends (SettingsPage.tsx:1849-1850): the
// identifiers the API stores, not the "admin" alias.
const OFFICE_ROLE_OPTIONS = ["school_admin", "bursar"];

/**
 * The credentials of an account just created, restored or reset: on screen,
 * not in a passing alert, because when the email did not go this is the only
 * copy of the password (web SettingsPage.tsx:1693-1800).
 */
const CredentialsPanel = ({ created, onAddAnother, onDone }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const role = officeRoleLabel(t, created.role);

  const copy = async () => {
    try {
      await Clipboard.setStringAsync(created.tempPassword);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <View>
      <Text style={styles.credBody}>
        {created.restored
          ? t("settingsMore.admins.accountRestoredBody", { name: created.name, role })
          : t("settingsMore.admins.accountReadyBody", { name: created.name, role })}
      </Text>

      <View style={styles.credBox}>
        <Text style={styles.credLabel}>{t("settingsMore.common.email")}</Text>
        <Text style={styles.credValue} selectable>{created.email}</Text>
        <Text style={styles.credHint}>{t("settingsMore.admins.signsInWithEmail")}</Text>
      </View>

      <View style={styles.credBox}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Text style={styles.credLabel}>{t("settingsMore.admins.tempPassword")}</Text>
            <Text style={styles.credValue} selectable>{created.tempPassword || "—"}</Text>
          </View>
          {!!created.tempPassword && (
            <TouchableOpacity style={styles.copyBtn} onPress={copy}>
              <Text style={styles.copyBtnText}>
                {copied ? t("settingsMore.common.copied") : t("settingsMore.common.copy")}
              </Text>
            </TouchableOpacity>
          )}
        </View>
        <Text style={styles.credHint}>{t("settingsMore.admins.mustChangeOnFirstSignIn")}</Text>
      </View>

      {/* Honest about the email (web :1770). */}
      <View style={[styles.credMail, created.emailSent ? styles.credMailOk : styles.credMailWarn]}>
        <Ionicons
          name="alert-circle-outline"
          size={16}
          color={created.emailSent ? SEMANTIC.success.text : SEMANTIC.warning.text}
        />
        <Text style={[styles.credMailText, { color: created.emailSent ? SEMANTIC.success.text : SEMANTIC.warning.text }]}>
          {created.emailSent
            ? t("settingsMore.admins.emailSentTo", { email: created.email })
            : t("settingsMore.admins.emailNotSent")}
        </Text>
      </View>

      <View style={styles.modalActions}>
        <TouchableOpacity style={[styles.btn, styles.btnOutline, { flex: 1 }]} onPress={onAddAnother}>
          <Text style={styles.btnOutlineText}>{t("settingsMore.admins.addAnother")}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.btn, styles.btnPrimary, { flex: 1 }]} onPress={onDone}>
          <Text style={styles.btnText}>{t("settingsMore.common.done")}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

/**
 * The office accounts: school admins and the bursar. Create either role,
 * re-issue a password, remove an account, bring a removed one back — the
 * endpoints, confirmations and self-protection web uses (SettingsPage.tsx
 * AdminsSection :1398). Online only; users.manage on the server.
 */
const AdminsSection = ({ schoolId, currentUserId }) => {
  const { t } = useTranslation();
  const [admins,     setAdmins]     = useState([]);
  const [loading,    setLoading]    = useState(true);
  const [showModal,  setShowModal]  = useState(false);
  const [creating,   setCreating]   = useState(false);
  const [newName,    setNewName]    = useState("");
  const [newEmail,   setNewEmail]   = useState("");
  const [newRole,    setNewRole]    = useState("school_admin");
  const [created,    setCreated]    = useState(null);

  const me = String(currentUserId ?? "");

  const loadAdmins = useCallback(async () => {
    try {
      const data = await fetchAdmins(schoolId, { status: "all" });
      setAdmins(data);
    } catch (err) {
      Alert.alert(t("settingsMore.common.loadFailed"), needsInternetFailureText(t, err, "settingsMore.common.somethingWrong"));
    } finally {
      setLoading(false);
    }
  }, [schoolId, t]);

  useEffect(() => { loadAdmins(); }, [loadAdmins]);

  const failed = (err) =>
    Alert.alert(t("settingsMore.common.failed"), needsInternetFailureText(t, err, "settingsMore.common.somethingWrong"));

  const confirm = (message, destructive = false, title = t("settingsMore.common.confirm"), confirmLabel = t("settingsMore.common.confirm")) =>
    new Promise((resolve) => {
      Alert.alert(title, message, [
        { text: t("settingsMore.common.cancel"), style: "cancel", onPress: () => resolve(false) },
        { text: confirmLabel, style: destructive ? "destructive" : "default", onPress: () => resolve(true) },
      ], { cancelable: true, onDismiss: () => resolve(false) });
    });

  const handleCreate = async () => {
    if (!newName.trim() || !newEmail.trim()) {
      Alert.alert(t("settingsMore.admins.nameEmailRequired"));
      return;
    }
    setCreating(true);
    try {
      const res = await createAdmin({ name: newName.trim(), email: newEmail.trim(), role: newRole, schoolId });
      // Reloaded, not prepended: the request may have restored a removed row.
      await loadAdmins();
      setCreated({
        name:         res?.admin?.name  ?? newName.trim(),
        email:        res?.admin?.email ?? newEmail.trim(),
        role:         res?.admin?.role  ?? newRole,
        tempPassword: res?.tempPassword ?? "",
        emailSent:    res?.emailSent === true,
        restored:     res?.restored === true,
      });
      setNewName(""); setNewEmail(""); setNewRole("school_admin");
    } catch (err) {
      failed(err);
    } finally {
      setCreating(false);
    }
  };

  // Offered for everybody, yourself included: unlike removal it cannot lock
  // the school out (web :1653).
  const handleReset = async (a) => {
    if (!(await confirm(t("settingsMore.admins.resetPasswordConfirm", { name: a.name })))) return;
    try {
      const res = await resetAdminPassword(a._id, schoolId);
      setCreated({
        name: a.name, email: a.email, role: a.role,
        tempPassword: res?.tempPassword ?? "",
        emailSent:    res?.emailSent === true,
        restored:     false,
      });
      setShowModal(true);
    } catch (err) {
      failed(err);
    }
  };

  // The same create endpoint, which reactivates the removed row (web :1536).
  const handleRestore = async (a) => {
    if (!(await confirm(t("settingsMore.admins.restoreConfirm", { name: a.name })))) return;
    try {
      const res = await createAdmin({ name: a.name, email: a.email, role: a.role, schoolId });
      await loadAdmins();
      setCreated({
        name: a.name, email: a.email, role: a.role,
        tempPassword: res?.tempPassword ?? "",
        emailSent:    res?.emailSent === true,
        restored:     res?.restored !== false,
      });
      setShowModal(true);
    } catch (err) {
      failed(err);
    }
  };

  // Never yourself: refused here as on web (:1575) and by the server (admin.routes.js:3686).
  const handleRemove = async (a) => {
    if (String(a._id) === me) {
      Alert.alert(t("settingsMore.admins.cannotRemoveSelf"));
      return;
    }
    const ok = await confirm(
      t("settingsMore.admins.removeAdminConfirm", { name: a.name }),
      true,
      t("settingsMore.common.remove"),
      t("settingsMore.common.remove")
    );
    if (!ok) return;
    try {
      await removeAdmin(a._id);
      setAdmins((prev) => prev.filter((x) => x._id !== a._id));
      Alert.alert(t("settingsMore.admins.adminRemoved"));
    } catch (err) {
      failed(err);
    }
  };

  const closeModal = () => {
    setShowModal(false);
    setCreated(null);
  };

  if (loading) {
    return <View style={styles.centered}><ActivityIndicator color={ACCENT.indigo.solid} /></View>;
  }

  let modalTitle = t("settingsMore.admins.addAdmin");
  if (created) {
    modalTitle = created.restored
      ? t("settingsMore.admins.accountRestored")
      : t("settingsMore.admins.credentials");
  }

  return (
    <View>
      <Card>
        <View style={styles.cardTitleRow}>
          <CardTitle icon="shield" accent={roleAccent("admin")} style={styles.cardTitleRowItem}>
            {t("settingsMore.admins.adminUsers", { count: admins.length })}
          </CardTitle>
          <TouchableOpacity style={styles.addBtn} onPress={() => setShowModal(true)}>
            <Ionicons name="add" size={18} color={ACCENT.indigo.deep} />
            <Text style={styles.addBtnText}>{t("settingsMore.admins.addAdmin")}</Text>
          </TouchableOpacity>
        </View>
        {admins.map((a) => {
          const removed = a.isActive === false;
          const isMe    = String(a._id) === me;
          const badge   = roleBadge(removed ? "slate" : a.role);
          return (
            <View
              key={a._id}
              style={[
                styles.adminRow,
                { borderLeftColor: ACCENT[removed ? "slate" : roleAccent(a.role || "admin")].base },
                removed && { opacity: 0.6 },
              ]}
            >
              <View style={styles.adminInfo}>
                <Text style={styles.adminName}>
                  {a.name} {isMe && t("settingsMore.admins.you")}
                </Text>
                <Text style={styles.adminEmail}>{a.email}</Text>
                <View style={styles.adminBadges}>
                  {removed && (
                    <View style={[styles.roleBadge, { backgroundColor: accentBadge("slate").bg, borderColor: accentBadge("slate").border }]}>
                      <Text style={[styles.roleText, { color: accentBadge("slate").text }]}>{t("settingsMore.admins.removed")}</Text>
                    </View>
                  )}
                  <View style={[styles.roleBadge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                    <Text style={[styles.roleText, { color: badge.text }]}>{officeRoleLabel(t, a.role)}</Text>
                  </View>
                </View>
              </View>
              {removed ? (
                <TouchableOpacity style={styles.rowBtn} onPress={() => handleRestore(a)}>
                  <Text style={styles.rowBtnText}>{t("settingsMore.admins.restore")}</Text>
                </TouchableOpacity>
              ) : (
                <View style={{ flexDirection: "row", gap: 4 }}>
                  <TouchableOpacity
                    style={styles.iconBtn}
                    onPress={() => handleReset(a)}
                    accessibilityLabel={t("settingsMore.admins.resetPassword")}
                  >
                    <Ionicons name="key-outline" size={18} color={ACCENT.indigo.solid} />
                  </TouchableOpacity>
                  {!isMe && (
                    <TouchableOpacity
                      style={styles.iconBtn}
                      onPress={() => handleRemove(a)}
                      accessibilityLabel={t("settingsMore.admins.removeAccount")}
                    >
                      <Ionicons name="close" size={18} color={COLORS.danger} />
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </View>
          );
        })}
        {admins.length === 0 && (
          <Text style={[styles.adminEmail, { textAlign: "center", paddingVertical: 16 }]}>
            {t("settingsMore.admins.noAdmins")}
          </Text>
        )}
      </Card>

      <Modal visible={showModal} transparent animationType="slide" onRequestClose={closeModal}>
        <View style={styles.modalOverlay}>
          <ScrollView style={[styles.modalContent, { maxHeight: "88%" }]} keyboardShouldPersistTaps="handled">
            <View style={styles.cardTitleRow}>
              <Text style={[styles.cardTitle, { marginBottom: 0 }]}>{modalTitle}</Text>
              <TouchableOpacity onPress={closeModal} accessibilityLabel={t("settingsMore.common.cancel")}>
                <Ionicons name="close" size={22} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>

            {created ? (
              <CredentialsPanel
                created={created}
                onAddAnother={() => setCreated(null)}
                onDone={closeModal}
              />
            ) : (
              <View>
                <Text style={styles.settingLabel}>{t("settingsMore.common.fullName")}</Text>
                <TextInput
                  style={styles.input}
                  placeholder={t("settingsMore.admins.adminName")}
                  placeholderTextColor={COLORS.textMuted}
                  value={newName}
                  onChangeText={setNewName}
                />
                <Text style={[styles.settingLabel, { marginTop: 10 }]}>{t("settingsMore.common.email")}</Text>
                <TextInput
                  style={styles.input}
                  placeholder={t("settingsMore.admins.adminEmailPh")}
                  placeholderTextColor={COLORS.textMuted}
                  value={newEmail}
                  onChangeText={setNewEmail}
                  keyboardType="email-address"
                  autoCapitalize="none"
                />
                <Text style={[styles.settingLabel, { marginTop: 10 }]}>{t("settingsMore.common.role")}</Text>
                <View style={styles.segmented}>
                  {OFFICE_ROLE_OPTIONS.map((r) => (
                    <TouchableOpacity
                      key={r}
                      style={[styles.segment, newRole === r && styles.segmentActive]}
                      onPress={() => setNewRole(r)}
                    >
                      <Text style={[styles.segmentText, newRole === r && styles.segmentTextActive]}>
                        {r === "bursar" ? t("settingsMore.admins.roleBursar") : t("settingsMore.admins.schoolAdmin")}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                {/* What each role can reach, said before choosing (web :1855). */}
                <Text style={[styles.settingHint, { marginTop: 6 }]}>
                  {newRole === "bursar"
                    ? t("settingsMore.admins.roleBursarHint")
                    : t("settingsMore.admins.roleAdminHint")}
                </Text>
                <View style={styles.modalActions}>
                  <TouchableOpacity style={[styles.btn, styles.btnOutline, { flex: 1 }]} onPress={closeModal}>
                    <Text style={styles.btnOutlineText}>{t("settingsMore.common.cancel")}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.btn, styles.btnPrimary, { flex: 1 }, creating && styles.btnDisabled]}
                    onPress={handleCreate}
                    disabled={creating}
                  >
                    {creating && <ActivityIndicator color={COLORS.onPrimary} size="small" />}
                    <Text style={styles.btnText}>
                      {creating ? t("settingsMore.admins.creating") : t("settingsMore.admins.createAdmin")}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
            <View style={{ height: 24 }} />
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
};

// ─────────────────────────────────────────────────────────
// ANALYTICS SECTION
// ─────────────────────────────────────────────────────────

const AnalyticsSection = ({ schoolId }) => {
  const { t } = useTranslation();
  const [analytics, setAnalytics] = useState(null);
  const [loading,   setLoading]   = useState(true);

  useEffect(() => { loadAnalytics(); }, [schoolId]);

  const loadAnalytics = async () => {
    try {
      setLoading(true);
      const data = await fetchAnalytics(schoolId);
      setAnalytics(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return <View style={styles.centered}><ActivityIndicator color={ACCENT.slate.solid} /></View>;
  }
  if (!analytics) return null;

  return (
    <View>
      <Card>
        <CardTitle icon="bar-chart" accent="slate">{t("adminSettings.schoolSummary")}</CardTitle>
        <View style={styles.analyticsGrid}>
          <View style={[styles.analyticsCard, { backgroundColor: ACCENT.violet.wash, borderTopColor: ACCENT.violet.base }]}>
            <Text style={[styles.analyticsNumber, { color: ACCENT.violet.deep }]}>{analytics.summary?.totalTeachers ?? 0}</Text>
            <Text style={styles.analyticsLabel}>{t("adminSettings.teachers")}</Text>
          </View>
          <View style={[styles.analyticsCard, { backgroundColor: ACCENT.indigo.wash, borderTopColor: ACCENT.indigo.base }]}>
            <Text style={[styles.analyticsNumber, { color: ACCENT.indigo.deep }]}>{analytics.summary?.totalClasses ?? 0}</Text>
            <Text style={styles.analyticsLabel}>{t("adminSettings.classes")}</Text>
          </View>
        </View>
      </Card>
    </View>
  );
};

// ─────────────────────────────────────────────────────────
// MAIN COMPONENT
// ─────────────────────────────────────────────────────────

export default function AdminSettings() {
  const { t }      = useTranslation();
  const router     = useRouter();
  const user       = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);

  const [activeSection, setActiveSection] = useState("school");
  const [profile,       setProfile]       = useState(null);
  const [loading,       setLoading]       = useState(true);

  const schoolId   = user?.schoolId;
  const currentUser = profile || user;

  useEffect(() => { loadProfile(); }, []);

  const loadProfile = async () => {
    try {
      setLoading(true);
      const data = await fetchProfile();
      setProfile(data);
    } catch {
      setProfile(user);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.fullCentered}>
        <ActivityIndicator size="large" color={ACCENT.slate.solid} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor={COLORS.surface} />

      {/* ── Header ── */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={22} color={COLORS.text} />
        </TouchableOpacity>
        <HeaderIcon style={styles.headerIcon} />
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>{t("adminSettings.title")}</Text>
          <Text style={styles.headerSub}>
            {currentUser?.name || t("adminSettings.adminFallback")}
          </Text>
        </View>
      </View>

      {/* ── Section Tabs ── */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabsScroll}
        contentContainerStyle={styles.tabsContent}
      >
        {visibleSections().map((s) => (
          <SectionTab
            key={s.id}
            section={s}
            active={activeSection === s.id}
            onPress={() => setActiveSection(s.id)}
          />
        ))}
      </ScrollView>

      {/* ── Content ── */}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {activeSection === "school" && (
          <SchoolSection schoolId={schoolId} />
        )}
        {activeSection === "profile" && (
          <ProfileSection
            user={currentUser}
            onProfileUpdated={(upd) => { setProfile(upd); updateUser?.(upd); }}
          />
        )}
        {activeSection === "grading" && (
          <GradingSection schoolId={schoolId} />
        )}
        {activeSection === "academicStructure" && (
          <AcademicStructureSection schoolId={schoolId} />
        )}
        {activeSection === "calculationRules" && (
          <CalculationRulesSection schoolId={schoolId} />
        )}
        {activeSection === "reportLayout" && (
          <ReportLayoutSection schoolId={schoolId} />
        )}
        {activeSection === "admins" && (
          <AdminsSection
            schoolId={schoolId}
            currentUserId={currentUser?._id || currentUser?.id}
          />
        )}
        {activeSection === "permissions" && (
          <PermissionsSection schoolId={schoolId} />
        )}
        {activeSection === "approvals" && (
          <ApprovalsSection schoolId={schoolId} />
        )}
        {activeSection === "idcards" && (
          <IdCardSection schoolId={schoolId} />
        )}
        {activeSection === "analytics" && (
          <AnalyticsSection schoolId={schoolId} />
        )}
        <View style={{ height: 40 }} />
      </ScrollView>
    </View>
  );
}

// ─────────────────────────────────────────────────────────
// STYLES
// ─────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container:       { flex: 1, backgroundColor: COLORS.page },
  fullCentered:    { flex: 1, justifyContent: "center", alignItems: "center" },
  centered:        { paddingVertical: 32, alignItems: "center" },
  header:          { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 56, paddingBottom: 14, backgroundColor: COLORS.surface, borderBottomWidth: 1, borderBottomColor: COLORS.border, gap: 12 },
  backBtn:         { width: 36, height: 36, borderRadius: 10, backgroundColor: COLORS.border, alignItems: "center", justifyContent: "center" },
  headerIcon:      { marginRight: 0 },
  headerTitle:     { fontSize: 20, fontWeight: "700", color: COLORS.text },
  headerSub:       { fontSize: 13, color: COLORS.textSecondary },
  /*
   * No fixed height on the tab strip.
   *
   * maxHeight: 52 clipped it: the tab is paddingVertical 8 plus a 13pt label,
   * and "Grading System" wrapped, so the third tab read "Grading Syst..." with
   * its descenders cut. A cap tuned to fit English clips a longer translation
   * for free — the French is "Système de notation".
   */
  tabsScroll:      { backgroundColor: COLORS.surface },

  gradeHint:  { fontSize: 12, color: COLORS.textSecondary, marginBottom: 10, marginTop: -4 },
  gradeRow: {
    flexDirection:     "row",
    alignItems:        "center",
    paddingVertical:   9,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap:               8,
  },
  gradeRowLast: { borderBottomWidth: 0 },
  gradeHead:    { borderBottomColor: ACCENT.amber.base },
  gradeHeadText: {
    fontSize:      10,
    fontWeight:    "700",
    color:         ACCENT.amber.deep,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  gradeCell:        { fontSize: 13, color: COLORS.textSecondary },
  // Flex rather than fixed widths: a remark is "Above Average" in English and
  // "Au-dessus de la moyenne" in French, and a fixed column truncates one of
  // the two whatever number is chosen.
  gradeCellGrade:   { width: 38, fontWeight: "700" },
  gradeCellRange:   { width: 62, fontVariant: ["tabular-nums"] },
  gradeCellRemark:  { flex: 1 },
  gradeCellPoints:  { width: 40, textAlign: "right", fontVariant: ["tabular-nums"] },
  gradeGrade:       { color: ACCENT.amber.deep },
  bandRow:          { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  bandHead:         { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  bandGrade:        { fontSize: 16, fontWeight: "700" },
  bandNums:         { flexDirection: "row", gap: 10, marginBottom: 8 },
  tabsContent:     { paddingHorizontal: 12, gap: 4, alignItems: "center" },
  tab:             { flexDirection: "row", alignItems: "center", paddingVertical: 8, paddingHorizontal: 14, borderRadius: 20, gap: 6 },
  tabActive:       { backgroundColor: ACCENT.slate.wash },
  tabLabel:        { fontSize: 13, color: COLORS.textSecondary },
  tabLabelActive:  { color: ACCENT.slate.deep, fontWeight: "600" },
  content:         { padding: 16 },
  // A settings panel: white, with a slate top edge.
  card:            { backgroundColor: COLORS.surface, borderRadius: 14, padding: 16, borderWidth: 1, borderColor: COLORS.border, borderTopWidth: 3, borderTopColor: ACCENT.slate.base },
  cardTitle:       { fontSize: 15, fontWeight: "700", marginBottom: 14, color: COLORS.text },
  cardTitleRow:    { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 14 },
  cardTitleIconRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 14 },
  cardTitleInRow:  { marginBottom: 0, flexShrink: 1 },
  cardTitleRowItem: { marginBottom: 0, flexShrink: 1 },
  settingRow:      { marginBottom: 14 },
  settingLabel:    { fontSize: 13, color: COLORS.textSecondary, marginBottom: 6 },
  settingHint:     { fontSize: 11, color: COLORS.textSubtle },
  // The CA/Test split: a hint under the two fields, red when the two do
  // not add up, because that is a save the server will refuse.
  caHint:          { fontSize: 11, color: COLORS.textSubtle, marginBottom: 14 },
  caError:         { fontSize: 11, color: SEMANTIC.error.text, marginBottom: 14 },
  input:           { backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.border, borderRadius: 10, padding: 10, fontSize: 14 },
  inputSmall:      { width: 100 },
  btn:             { paddingVertical: 13, borderRadius: 12, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6 },
  btnPrimary:      { backgroundColor: COLORS.primary },
  btnText:         { color: COLORS.onPrimary, fontWeight: "700" },
  btnDisabled:     { opacity: 0.6 },
  linkText:        { color: COLORS.primary, fontSize: 13 },
  roleBadge:       { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, alignSelf: "flex-start", borderWidth: 1 },
  roleText:        { fontSize: 12, fontWeight: "600" },
  segmented:       { flexDirection: "row", backgroundColor: ACCENT.slate.wash, borderRadius: 10, padding: 3 },
  segment:         { flex: 1, paddingVertical: 7, alignItems: "center", borderRadius: 8 },
  segmentActive:   { backgroundColor: ACCENT.teal.wash },
  segmentText:     { fontSize: 13, color: COLORS.textSecondary },
  segmentTextActive: { color: ACCENT.teal.deep, fontWeight: "600" },
  // A person row: a 3px edge in the person's role colour (set inline).
  adminRow:        { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10, paddingLeft: 10, borderBottomWidth: 1, borderBottomColor: COLORS.border, borderLeftWidth: 3 },
  adminBadges:     { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  rowBtn:          { borderWidth: 1, borderColor: COLORS.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  rowBtnText:      { fontSize: 12, fontWeight: "600", color: COLORS.textSecondary },
  iconBtn:         { padding: 6, borderRadius: 8 },
  btnOutline:      { borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  btnOutlineText:  { color: COLORS.text, fontWeight: "600" },
  // The sign-in details shown after an account is created, restored or reset.
  credBody:        { fontSize: 13, color: COLORS.textSecondary, lineHeight: 19, marginBottom: 12 },
  credBox:         { borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.page, borderRadius: 12, padding: 12, marginBottom: 10 },
  credLabel:       { fontSize: 11, fontWeight: "700", color: COLORS.textSubtle, textTransform: "uppercase", letterSpacing: 0.5 },
  credValue:       { fontSize: 15, color: COLORS.text, marginTop: 2, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
  credHint:        { fontSize: 11, color: COLORS.textSecondary, marginTop: 4 },
  copyBtn:         { borderWidth: 1, borderColor: COLORS.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: COLORS.surface },
  copyBtnText:     { fontSize: 12, fontWeight: "600", color: COLORS.textSecondary },
  credMail:        { flexDirection: "row", gap: 8, alignItems: "flex-start", borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: 6 },
  credMailOk:      { borderColor: SEMANTIC.success.box, backgroundColor: SEMANTIC.success.bg },
  credMailWarn:    { borderColor: SEMANTIC.warning.box, backgroundColor: SEMANTIC.warning.bg },
  credMailText:    { flex: 1, fontSize: 12, lineHeight: 17 },
  adminInfo:       { flex: 1 },
  adminName:       { fontSize: 14, fontWeight: "600", color: COLORS.text },
  adminEmail:      { fontSize: 12, color: COLORS.textSecondary },
  modalOverlay:    { flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "flex-end" },
  modalContent:    { backgroundColor: COLORS.surface, padding: 20, borderTopLeftRadius: 20, borderTopRightRadius: 20 },
  modalActions:    { flexDirection: "row", gap: 10, marginTop: 10 },
  analyticsGrid:   { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  analyticsCard:   { flex: 1, minWidth: "45%", padding: 16, borderRadius: 12, alignItems: "center", borderWidth: 1, borderColor: COLORS.border, borderTopWidth: 3 },
  analyticsNumber: { fontSize: 22, fontWeight: "700" },
  analyticsLabel:  { color: COLORS.textSecondary },
  addBtn:          { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: ACCENT.indigo.wash, padding: 6, borderRadius: 8 },
  addBtnText:      { color: ACCENT.indigo.deep, fontSize: 13 },
  pwField:         { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
  eyeBtn:          { padding: 5 },
});