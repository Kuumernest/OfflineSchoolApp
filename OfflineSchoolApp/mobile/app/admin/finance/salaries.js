// app/admin/finance/salaries.js
//
// What each staff member is owed — the phone's copy of
// web/src/pages/finance/salaries.tsx.
//
// A salary is published, not overwritten: setting a new one closes the old row
// at effectiveFrom − 1 ms (finance.routes.js:451+), so a payslip issued in
// March still reproduces March's figures after a June raise. "Correct" edits
// the row in force, and only until a payslip has been paid against it — the
// server refuses otherwise (STRUCTURE_IN_USE / STRUCTURE_SUPERSEDED,
// finance.routes.js:550+), and its sentence is shown as it is, because it
// names the thing to do instead.
//
// Reading needs payroll.view (the bursar reads a salary to pay it); setting or
// correcting needs payroll.setSalary, which is an administrator's and cannot
// be delegated (permissions.js:128-130). Without it the button is disabled
// with the reason said, as on the web (salaries.tsx:232-249).
//
// Online-only, like the web page: there is no local copy of salary history.

import React, { useState, useEffect, useCallback } from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput,
  ActivityIndicator, RefreshControl, StatusBar, Alert,
} from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import PayrollService     from "../../../src/services/payroll.service";
import { useTranslation } from "../../../src/i18n/useTranslation";
import { formatMoney, formatDateShort } from "../../../src/i18n/format";
import { useAuthStore }   from "../../../src/store/auth.store";
import { hasPermission }  from "../../../src/utils/authHelpers";
import { useNeedsInternet } from "../../../src/hooks/useNeedsInternet";
import { NeedsInternetNote } from "../../../src/components/NeedsInternetNote";
import DateField          from "../../../src/components/DateField";
import { COLORS, ACCENT, SEMANTIC } from "../../../src/theme/colors";
import { HeaderIcon, EmptyState, Badge } from "../../../src/components/Tinted";
import { Sheet, Field, Btn, Chip, Notice, AmountRows, StaffPicker, ui, FC }
  from "../../../src/components/finance/FinanceUi";

/** Who holds payroll.setSalary by default (permissions.js:128, ADMIN_ROLES). */
const ADMIN = ["super_admin", "school_admin"];

/** Today as YYYY-MM-DD (salaries.tsx:37). */
const todayISO = () => new Date().toISOString().slice(0, 10);

const blankForm = () => ({
  userId: "", payType: "monthly", baseAmount: "",
  allowances: [], deductions: [], effectiveFrom: todayISO(),
});

const total = (rows) => (rows ?? []).reduce((s, c) => s + (Number(c.amount) || 0), 0);

function SalaryRow({ s, name, canEdit, onEdit }) {
  const { t } = useTranslation();
  const a = total(s.allowances);
  const d = total(s.deductions);
  const hourly = (s.payType ?? "monthly") === "hourly";
  return (
    <View style={styles.row}>
      <View style={styles.rowHead}>
        <Text style={styles.name} numberOfLines={2}>{name}</Text>
        <Text style={styles.net}>{formatMoney(s.baseAmount + a - d)}</Text>
      </View>
      <View style={styles.badges}>
        <Badge
          accent="teal"
          label={hourly ? t("financeMore.salaries.payTypeHourly") : t("financeMore.salaries.payTypeMonthly")}
        />
        <Text style={styles.meta}>
          {t("financeMore.salaries.effectiveOn", { date: formatDateShort(s.effectiveFrom) })}
        </Text>
      </View>
      <Text style={styles.meta}>
        {t("financeMore.salaries.base")} {formatMoney(s.baseAmount)}
        {hourly ? t("financeMore.salaries.perHour") : ""}
        {a ? ` · ${t("financeMore.salaries.allowances")} ${formatMoney(a)}` : ""}
        {d ? ` · ${t("financeMore.salaries.deductions")} ${formatMoney(d)}` : ""}
      </Text>
      {/* Only on the row in force: a superseded structure is closed history
          and the server refuses to edit it (salaries.tsx:296-299). */}
      {canEdit && !s.effectiveTo && (
        <Btn small tone="secondary" icon="create-outline" label={t("common.edit")}
          style={{ alignSelf: "flex-start", marginTop: 6 }} onPress={() => onEdit(s)} />
      )}
    </View>
  );
}

export default function SalariesScreen() {
  const router   = useRouter();
  const { t }    = useTranslation();
  const schoolId = useAuthStore((s) => s.user?.schoolId ?? "");
  const role     = useAuthStore((s) => s.user?.role);
  const { isOnline, requireOnline, failureText } = useNeedsInternet();

  // What is offered; POST/PATCH check payroll.setSalary for themselves.
  const canSetSalary = Boolean(role) && hasPermission("payroll.setSalary", ADMIN);

  const [staff, setStaff]           = useState([]);
  const [structures, setStructures] = useState([]);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefresh]    = useState(false);
  const [failed, setFailed]         = useState(false);
  const [notice, setNotice]         = useState(null);

  const [open, setOpen]       = useState(false);
  // The structure being corrected, or null when setting a new one.
  const [editing, setEditing] = useState(null);
  const [form, setForm]       = useState(blankForm);
  const [saving, setSaving]   = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const [rows, people] = await Promise.all([
        PayrollService.fetchSalaries({ schoolId }),
        PayrollService.fetchStaff({ schoolId }).catch(() => []),
      ]);
      setStructures(rows);
      setStaff(people);
    } catch {
      setFailed(true);
    }
  }, [schoolId]);

  useEffect(() => {
    (async () => {
      try { await load(); } finally { setLoading(false); }
    })();
  }, [load]);

  const refresh = useCallback(async () => {
    setRefresh(true);
    try { await load(); } finally { setRefresh(false); }
  }, [load]);

  const openNew = () => {
    setEditing(null);
    setForm(blankForm());
    setNotice(null);
    setOpen(true);
  };

  /**
   * Open on an existing salary, filled in — the request carries only what is
   * on the form, so an empty one would replace the whole salary
   * (salaries.tsx:85-103).
   */
  const openEdit = (s) => {
    setEditing(s);
    setForm({
      userId:        s.userId,
      payType:       s.payType ?? "monthly",
      baseAmount:    String(s.baseAmount),
      allowances:    (s.allowances ?? []).map((c) => ({ ...c, amount: String(c.amount) })),
      deductions:    (s.deductions ?? []).map((c) => ({ ...c, amount: String(c.amount) })),
      effectiveFrom: String(s.effectiveFrom).slice(0, 10),
    });
    setNotice(null);
    setOpen(true);
  };

  const closeForm = () => { setOpen(false); setEditing(null); };

  const base       = Number(form.baseAmount) || 0;
  const allowTotal = total(form.allowances);
  const dedTotal   = total(form.deductions);
  const gross      = base + allowTotal;
  const net        = gross - dedTotal;
  // As on the web: a positive whole number (salaries.tsx:162).
  const baseValid  = Number.isInteger(Number(form.baseAmount)) && Number(form.baseAmount) > 0;
  const canSave    = Boolean(form.userId) && baseValid && Boolean(form.effectiveFrom);

  const save = async () => {
    if (!canSave) return;
    const title = editing ? t("financeMore.salaries.editSalary") : t("financeMore.salaries.setSalary");
    if (!(await requireOnline({ title }))) return;

    // Blank rows are the residue of "add row"; dropped rather than refused
    // (salaries.tsx:107-110). The server needs a code and a label on each.
    const clean = (rows) => rows
      .filter((c) => String(c.code ?? "").trim() && String(c.label ?? "").trim())
      .map((c) => ({ ...c, code: String(c.code).trim(), label: String(c.label).trim(), amount: Number(c.amount) || 0 }));
    const allowances = clean(form.allowances);
    const deductions = clean(form.deductions);

    setSaving(true);
    try {
      if (editing) {
        await PayrollService.updateSalary(editing._id, {
          schoolId,
          payType:       form.payType,
          baseAmount:    Number(form.baseAmount),
          allowances,
          deductions,
          effectiveFrom: form.effectiveFrom,
        });
      } else {
        await PayrollService.createSalary({
          schoolId,
          userId:        form.userId,
          payType:       form.payType,
          baseAmount:    Number(form.baseAmount),
          allowances,
          deductions,
          effectiveFrom: form.effectiveFrom,
        });
      }
      closeForm();
      setForm(blankForm());
      setNotice(t("financeMore.salaries.saved"));
      await load();
    } catch (err) {
      // The server's sentence explains its refusals (already paid, superseded).
      Alert.alert(title, failureText(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={FC.primary} />
      </View>
    );
  }

  const staffById = new Map(staff.map((s) => [String(s._id), s]));

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />

      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t("common.back")}
        >
          <Ionicons name="chevron-back" size={22} color={FC.ink} />
        </TouchableOpacity>
        <HeaderIcon style={styles.headerIcon} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{t("financeMore.salaries.title")}</Text>
          <Text style={styles.subtitle} numberOfLines={2}>{t("financeMore.salaries.blurb")}</Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={FC.primary} />
        }
      >
        <NeedsInternetNote online={isOnline} />
        {!!notice && <Notice tone="success" icon="checkmark-circle-outline" text={notice} />}

        <Btn
          icon="wallet-outline"
          label={t("financeMore.salaries.setSalary")}
          disabled={staff.length === 0 || !canSetSalary || !isOnline}
          onPress={openNew}
        />
        {!canSetSalary && <Notice tone="info" text={t("financeMore.salaries.readOnlyNote")} />}

        {failed ? (
          <Notice tone="warning" icon="cloud-offline-outline" text={t("financeMore.salaries.failed")} />
        ) : structures.length === 0 ? (
          <EmptyState
            icon="wallet-outline"
            accent="teal"
            title={t("financeMore.salaries.none")}
            message={t("financeMore.salaries.noneHint")}
          />
        ) : (
          structures.map((s) => (
            <SalaryRow
              key={s._id}
              s={s}
              name={s.staff?.name ?? staffById.get(String(s.userId))?.name ?? s.userId}
              canEdit={canSetSalary && isOnline}
              onEdit={openEdit}
            />
          ))
        )}
      </ScrollView>

      <Sheet
        open={open}
        title={editing ? t("financeMore.salaries.editSalary") : t("financeMore.salaries.setSalary")}
        onClose={closeForm}
        footer={
          <>
            <Btn tone="secondary" label={t("common.cancel")} onPress={closeForm} />
            <Btn label={t("common.save")} onPress={save} disabled={!canSave} busy={saving} />
          </>
        }
      >
        <Field label={t("financeMore.salaries.staff")} required>
          {/* Locked while correcting: the endpoint takes no userId
              (salaries.tsx:338-341). */}
          <StaffPicker
            staff={staff}
            value={form.userId}
            onChange={(id) => setForm((f) => ({ ...f, userId: id }))}
            disabled={Boolean(editing)}
          />
        </Field>

        <DateField
          label={t("financeMore.salaries.effectiveFrom")}
          required
          value={form.effectiveFrom}
          onChange={(v) => setForm((f) => ({ ...f, effectiveFrom: v }))}
          hint={editing ? t("financeMore.salaries.editHint") : t("financeMore.salaries.replaceWarning")}
        />

        <Field label={t("financeMore.salaries.payType")} required>
          <View style={ui.chips}>
            <Chip
              label={t("financeMore.salaries.payTypeMonthly")}
              selected={form.payType === "monthly"}
              onPress={() => setForm((f) => ({ ...f, payType: "monthly" }))}
            />
            <Chip
              label={t("financeMore.salaries.payTypeHourly")}
              selected={form.payType === "hourly"}
              onPress={() => setForm((f) => ({ ...f, payType: "hourly" }))}
            />
          </View>
        </Field>

        <Field
          label={form.payType === "hourly" ? t("financeMore.salaries.baseHourly") : t("financeMore.salaries.baseMonthly")}
          required
          hint={form.payType === "hourly" ? t("financeMore.salaries.hourlyHint") : t("financeMore.salaries.amountHint")}
        >
          <TextInput
            style={[ui.input, form.baseAmount !== "" && !baseValid && styles.invalid]}
            value={form.baseAmount}
            onChangeText={(v) => setForm((f) => ({ ...f, baseAmount: v }))}
            keyboardType="number-pad"
            accessibilityLabel={form.payType === "hourly" ? t("financeMore.salaries.baseHourly") : t("financeMore.salaries.baseMonthly")}
          />
        </Field>

        <Field label={t("financeMore.salaries.allowances")}>
          <AmountRows
            withCode
            rows={form.allowances}
            onChange={(rows) => setForm((f) => ({ ...f, allowances: rows }))}
            addLabel={t("financeMore.salaries.addAllowance")}
          />
        </Field>
        <Field label={t("financeMore.salaries.deductions")}>
          <AmountRows
            withCode
            rows={form.deductions}
            onChange={(rows) => setForm((f) => ({ ...f, deductions: rows }))}
            addLabel={t("financeMore.salaries.addDeduction")}
          />
        </Field>

        {/* The figure that will actually be paid, before it is saved. */}
        <View style={ui.totals}>
          <View>
            <Text style={ui.totalLabel}>{t("financeMore.salaries.gross")}</Text>
            <Text style={ui.totalValue}>{formatMoney(gross)}</Text>
          </View>
          <View>
            <Text style={ui.totalLabel}>{t("financeMore.salaries.deductions")}</Text>
            <Text style={[ui.totalValue, { color: ACCENT.red.deep }]}>{formatMoney(dedTotal)}</Text>
          </View>
          <View>
            <Text style={ui.totalLabel}>{t("financeMore.salaries.net")}</Text>
            <Text style={ui.totalValue}>{formatMoney(net)}</Text>
          </View>
        </View>
        {form.payType === "hourly" && (
          <Text style={ui.hint}>{t("financeMore.salaries.hourlyPreviewNote")}</Text>
        )}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: FC.canvas },
  centre: { flex: 1, alignItems: "center", justifyContent: "center" },

  header: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10,
    backgroundColor: FC.surface, borderBottomWidth: 1, borderBottomColor: FC.line,
  },
  title:      { fontSize: 16, fontWeight: "700", color: FC.ink },
  subtitle:   { marginTop: 1, fontSize: 11, color: FC.inkMuted },
  headerIcon: { marginRight: 0 },

  body: { padding: 16, gap: 12, paddingBottom: 40 },

  row: {
    backgroundColor: ACCENT.teal.wash, borderRadius: 12, gap: 4,
    borderWidth: 1, borderColor: COLORS.border, padding: 12,
    borderLeftWidth: 3, borderLeftColor: ACCENT.teal.base,
  },
  rowHead: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  name:    { flex: 1, fontSize: 14, fontWeight: "700", color: FC.ink },
  net:     { fontSize: 14, fontWeight: "700", color: ACCENT.teal.deep, fontVariant: ["tabular-nums"] },
  badges:  { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  meta:    { fontSize: 11, color: FC.inkMuted, fontVariant: ["tabular-nums"] },
  invalid: { borderColor: SEMANTIC.error.text },
});
