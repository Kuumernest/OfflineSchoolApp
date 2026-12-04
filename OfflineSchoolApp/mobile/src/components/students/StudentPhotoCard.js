// mobile/src/components/students/StudentPhotoCard.js
//
// The photo printed on the pupil's ID card, set from the office — the phone's
// counterpart of PhotoCard in web/src/pages/students/StudentDetailPage.tsx
// (532-636). Most pupils cannot set their own: a young child has no account
// they use, and the picture is taken at the desk during enrolment.
//
// Online only: the photo is a file on the server (documents.routes.js:519).
// Same endpoint, same payload (base64), same formats (JPEG, PNG, WebP —
// StudentDetailPage.tsx:616) and the server's own 5 MB limit
// (backend/src/storage/imageResize.js:24).

import { useState } from "react";
import { View, Text, TouchableOpacity, ActivityIndicator, Alert, StyleSheet } from "react-native";
import * as ImagePicker from "expo-image-picker";

import StudentPhoto from "../StudentPhoto";
import { useTranslation } from "../../i18n/useTranslation";
import { requireOnline, needsInternetFailureText } from "../../hooks/useNeedsInternet";
import {
  uploadStudentPhoto, deleteStudentPhoto,
  MAX_PHOTO_BYTES, PHOTO_MIME_TYPES, base64Bytes,
} from "../../services/studentDocuments.service";
import { COLORS, ACCENT } from "../../theme/colors";
import { IconSquare } from "../Tinted";

export default function StudentPhotoCard({ studentId, schoolId, name, photoUrl, onChanged }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  // What the server answered to the last upload or delete, shown at once —
  // keyed to the photoUrl it replaced, so a reload with a newer value wins
  // (as web: StudentDetailPage.tsx:548-549).
  const [local, setLocal] = useState(null);
  const current = local && local.was === (photoUrl ?? null) ? local.now : (photoUrl ?? null);

  const pick = async () => {
    if (busy || !(await requireOnline(t))) return;
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(t("studentMore.photoPermTitle"), t("studentMore.photoPermBody"));
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        // Passport proportions, as the pupil's own photo screen crops them.
        aspect: [3, 4],
        quality: 0.7,
        base64: true,
      });
      const asset = result.canceled ? null : result.assets?.[0];
      if (!asset?.base64) return;

      if (asset.mimeType && !PHOTO_MIME_TYPES.includes(String(asset.mimeType).toLowerCase())) {
        Alert.alert(t("studentMore.photoFailed"), t("studentMore.photoWrongType"));
        return;
      }
      if (base64Bytes(asset.base64) > MAX_PHOTO_BYTES) {
        Alert.alert(t("studentMore.photoFailed"), t("studentMore.photoTooLarge"));
        return;
      }

      setBusy(true);
      const saved = await uploadStudentPhoto(studentId, schoolId, asset.base64);
      if (saved) setLocal({ was: photoUrl ?? null, now: saved });
      Alert.alert(t("studentMore.photoSaved"));
      onChanged?.(saved ?? null);
    } catch (err) {
      // The server's sentence names the real problem (too large, not an image).
      Alert.alert(t("studentMore.photoFailed"), needsInternetFailureText(t, err, "studentMore.tryAgain"));
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    Alert.alert(t("studentMore.photoRemoveTitle"), t("studentMore.photoRemoveBody"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.delete"),
        style: "destructive",
        onPress: async () => {
          if (!(await requireOnline(t))) return;
          setBusy(true);
          try {
            await deleteStudentPhoto(studentId, schoolId);
            setLocal({ was: photoUrl ?? null, now: null });
            onChanged?.(null);
          } catch (err) {
            Alert.alert(t("studentMore.photoFailed"), needsInternetFailureText(t, err, "studentMore.tryAgain"));
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  return (
    <View style={styles.card}>
      <StudentPhoto photoUrl={current} name={name} size="lg" shape="card" style={styles.photo} />
      <View style={styles.body}>
        <View style={styles.head}>
          <IconSquare icon="id-card" accent="blue" size={28} />
          <Text style={styles.title}>{t("studentMore.photoTitle")}</Text>
        </View>
        <Text style={styles.hint}>{t("studentMore.photoHint")}</Text>
        <View style={styles.row}>
          <TouchableOpacity
            onPress={pick}
            disabled={busy}
            style={[styles.primary, busy && styles.off]}
            accessibilityRole="button"
          >
            {busy
              ? <ActivityIndicator size="small" color={COLORS.onPrimary} />
              : <Text style={styles.primaryText}>{current ? t("studentMore.photoChange") : t("studentMore.photoAdd")}</Text>}
          </TouchableOpacity>
          {current && !busy ? (
            <TouchableOpacity onPress={remove} style={styles.secondary} accessibilityRole="button">
              <Text style={styles.secondaryText}>{t("common.delete")}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row", gap: 14, alignItems: "flex-start",
    backgroundColor: COLORS.surface, borderRadius: 16, borderWidth: 1, borderColor: COLORS.border,
    borderTopWidth: 3, borderTopColor: ACCENT.blue.base, padding: 16,
  },
  photo:   { borderWidth: 2, borderColor: ACCENT.blue.base },
  body:    { flex: 1, minWidth: 0 },
  head:    { flexDirection: "row", alignItems: "center", gap: 8 },
  title:   { flex: 1, fontSize: 14, fontWeight: "800", color: COLORS.text },
  hint:    { fontSize: 12, color: COLORS.textSecondary, lineHeight: 17, marginTop: 6 },
  row:     { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  primary: {
    backgroundColor: COLORS.primary, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9,
    minWidth: 110, alignItems: "center", justifyContent: "center",
  },
  primaryText:   { color: COLORS.onPrimary, fontSize: 13, fontWeight: "700" },
  secondary:     {
    borderRadius: 10, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface,
    paddingHorizontal: 14, paddingVertical: 9,
  },
  secondaryText: { color: COLORS.text, fontSize: 13, fontWeight: "700" },
  off:           { opacity: 0.6 },
});
