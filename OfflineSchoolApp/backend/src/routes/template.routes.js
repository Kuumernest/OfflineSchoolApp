// backend/src/routes/template.routes.js
"use strict";

const express        = require("express");
const router         = express.Router();
const { v4: uuidv4 } = require("uuid");

const ReportTemplate  = require("../db/models/ReportTemplate");
const GeneratedReport = require("../db/models/GeneratedReport");
const {
  DEFAULT_TEMPLATE_HTML,
  DEFAULT_TEMPLATE_CSS,
} = require("../print/defaultReportTemplate");
const {
  knownTokens,
  unknownTokens,
} = require("../../engine/placeholder.engine");

const { requirePermission } = require("../../middleware/permissions");
const {
  readIfMatch,
  filterForVersion,
  versionedUpdate,
  versionedOptions,
  sendVersionConflict,
  sendInvalidIfMatch,
} = require("../utils/optimisticWrite");

/**
 * Report-card configuration. Admin only, whole router.
 *
 * Like periods, this had no authorisation beyond being signed in — any account
 * could rewrite the template every report card in the school is rendered from,
 * or delete it. The only clients are the admin template screens on web and
 * mobile, so closing the whole router costs nothing and shuts the hole.
 *
 * The bursar is out for the reason the spec gives: a report card is the
 * school's academic statement about a child, and the person collecting the
 * fees does not get to shape what it says.
 */
router.use(requirePermission("reports.manage"));

const tenant = require("../utils/tenant");

/**
 * Every template, preview and issued-card list here is one school's. A request
 * that resolves to no school is refused before any handler runs (docs/39
 * §17.2, Phase 2e) — same 400 the layout routes below already gave.
 *
 * The two vocabularies are the same for every school and hold no school's
 * data, so they stay readable without one.
 */
const SCHOOL_FREE = new Set(["GET /tokens", "GET /sections"]);
const requireSchool = tenant.requireSchool();
router.use((req, res, next) =>
  SCHOOL_FREE.has(`${req.method} ${req.path}`) ? next() : requireSchool(req, res, next));

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// The canonical rule, so a handler and the guard above agree on the school.
const resolveSchoolId = (req, provided) => tenant.resolveSchoolId(req, provided || undefined);

const scanVariables = (html) => {
  const found = new Set();
  const re    = /\{\{[\w\s./]+\}\}/g;
  let   match;
  while ((match = re.exec(html)) !== null) {
    found.add(match[0].trim());
  }
  return [...found];
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/templates
// ─────────────────────────────────────────────────────────────────────────────

router.get("/", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  if (!schoolId) {
    return res.status(400).json({ success: false, error: "schoolId is required" });
  }

  const templates = await ReportTemplate.find({
    schoolId,
    deletedAt: null,
  })
    .sort({ isDefault: -1, updatedAt: -1 })
    .lean();

  return res.json({ success: true, count: templates.length, templates });
}));

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/templates/default
// Must be BEFORE /:id
// ─────────────────────────────────────────────────────────────────────────────

router.get("/default", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  if (!schoolId) {
    return res.status(400).json({ success: false, error: "schoolId is required" });
  }

  const template = await ReportTemplate.findOne({
    schoolId,
    isDefault: true,
    deletedAt: null,
  }).lean();

  if (!template) {
    return res.status(404).json({
      success: false,
      error:   "No default template found for this school",
    });
  }

  return res.json({ success: true, template });
}));

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/templates/tokens
// The vocabulary the builder validates against. Must be BEFORE /:id.
// ─────────────────────────────────────────────────────────────────────────────

router.get("/tokens", asyncHandler(async (_req, res) => {
  return res.json({ success: true, tokens: knownTokens() });
}));

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/templates/seed-default
// Write the built-in layout into an editable ReportTemplate row so a school
// has something to fork. Must be BEFORE /:id-shaped routes.
//
// Idempotent: a school that already has a seeded template gets that one back
// rather than accumulating copies each time the button is pressed.
// ─────────────────────────────────────────────────────────────────────────────

const SEED_TEMPLATE_NAME = "Default Report Card";

router.post("/seed-default", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);

  if (!schoolId) {
    return res.status(400).json({ success: false, error: "schoolId is required" });
  }

  const existing = await ReportTemplate.findOne({
    schoolId,
    name:      SEED_TEMPLATE_NAME,
    deletedAt: null,
  }).lean();

  if (existing) {
    return res.json({ success: true, created: false, template: existing });
  }

  // Only claim the default slot if the school has not already chosen one.
  const hasDefault = await ReportTemplate.exists({
    schoolId,
    isDefault: true,
    deletedAt: null,
  });

  const template = await ReportTemplate.create({
    _id:       uuidv4(),
    schoolId,
    name:      SEED_TEMPLATE_NAME,
    html:      DEFAULT_TEMPLATE_HTML,
    css:       DEFAULT_TEMPLATE_CSS,
    isDefault: !hasDefault,
    version:   1,
    variables: scanVariables(DEFAULT_TEMPLATE_HTML),
    createdBy: req.user?._id || null,
    updatedBy: req.user?._id || null,
  });

  console.log(
    `⭐ Seeded default template for school ${schoolId} [${template._id}]`
  );

  return res.status(201).json({
    success:  true,
    created:  true,
    template: template.toObject(),
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// READY-MADE LAYOUTS (C12) — print/reportPresets.js
//
//   GET  /api/templates/presets           the three layouts, and which is in use
//   POST /api/templates/presets/:id/use   make it the school's default template
//
// "Use" creates the preset's template once (by its name) and promotes it the
// same way PATCH /:id/default does: every OTHER template loses the flag.
// ─────────────────────────────────────────────────────────────────────────────

const { PRESETS, presetById, PRESET_HTML } = require("../print/reportPresets");

router.get("/presets", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  if (!schoolId) return res.status(400).json({ success: false, error: "schoolId is required" });
  const current = await ReportTemplate.findOne({ schoolId, isDefault: true, deletedAt: null })
    .select("name").lean();
  res.json({
    success: true,
    presets: PRESETS.map(({ id, name, description }) => ({
      id, name, description, inUse: current?.name === name,
    })),
    // No default template: cards print with the built-in layout.
    custom: current && !PRESETS.some((p) => p.name === current.name) ? current.name : null,
  });
}));

router.post("/presets/:id/use", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  if (!schoolId) return res.status(400).json({ success: false, error: "schoolId is required" });
  const preset = presetById(req.params.id);
  if (!preset) return res.status(404).json({ success: false, error: "No such layout" });

  let template = await ReportTemplate.findOne({ schoolId, name: preset.name, deletedAt: null });
  if (!template) {
    template = await ReportTemplate.create({
      _id: uuidv4(), schoolId, name: preset.name,
      html: PRESET_HTML, css: preset.css, isDefault: false, version: 1,
      variables: scanVariables(PRESET_HTML),
      createdBy: req.user?._id || null, updatedBy: req.user?._id || null,
    });
  }
  await ReportTemplate.updateMany(
    { schoolId, deletedAt: null, _id: { $ne: template._id } },
    { $set: { isDefault: false } }
  );
  template.isDefault = true;
  await template.save();
  return res.json({ success: true, template: { _id: template._id, name: template.name, isDefault: true } });
}));

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/templates/:id
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// REPORT-CARD LAYOUT — which sections this school's cards print
// (docs/39 §10, Phase 2d; services/reportLayout.service.js)
//
//   GET  /api/templates/sections                 the supported sections
//   GET  /api/templates/layout                   the school's current layout
//   PUT  /api/templates/layout                   { sections: { id: bool } } → version n+1
//   GET  /api/templates/layout/versions          every version, newest first
//   GET  /api/templates/layout/versions/:version one version
//
// reports.manage, like every route here (ADMIN roles). The school is the
// canonical resolver's (utils/tenant) — the caller's own, or the one a
// super_admin names — and a request with no school is refused outright
// rather than answered for no school or for every school. A write that
// names another school is refused, not redirected.
//
// Presentation only: a layout decides which blocks a card PRINTS. It changes
// no mark, result, rank, decision or intelligence evidence.
// ─────────────────────────────────────────────────────────────────────────────

const reportLayout = require("../services/reportLayout.service");
const { SECTIONS: REPORT_SECTIONS } = require("../../../shared/reportSections");

/** The school a layout request is for, or a 400 already sent. */
const layoutSchool = (req, res) => {
  const schoolId = tenant.resolveSchoolId(req);
  if (!schoolId) {
    res.status(400).json({ success: false, code: "SCHOOL_REQUIRED", error: "A school must be selected" });
    return null;
  }
  return schoolId;
};

const layoutError = (res, err) => {
  if (err?.status && err.status < 500) {
    return res.status(err.status).json({
      success: false, code: err.code, error: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
  }
  throw err;
};

/** The school's default token template, for the "cannot hide" warning. */
const defaultTemplateOf = (schoolId) =>
  ReportTemplate.findOne({ schoolId, isDefault: true, deletedAt: null }).select("_id html").lean();

router.get("/sections", asyncHandler(async (_req, res) => {
  res.json({
    success: true,
    sections: REPORT_SECTIONS.map(({ id, label, description }) => ({ id, label, description, default: true })),
  });
}));

router.get("/layout", asyncHandler(async (req, res) => {
  const schoolId = layoutSchool(req, res);
  if (!schoolId) return;
  const [layout, template] = await Promise.all([reportLayout.currentLayout(schoolId), defaultTemplateOf(schoolId)]);
  res.json({
    success: true,
    layout,
    // Sections switched off that the school's default token template prints
    // unconditionally — they will still print until the template gates them.
    sectionsNotHiddenByTemplate: reportLayout.templateCompatibility(template, layout),
  });
}));

router.put("/layout", asyncHandler(async (req, res) => {
  if (tenant.namedAnotherSchool(req, req.body?.schoolId ?? req.query?.schoolId)) {
    return res.status(403).json({ success: false, code: "SCHOOL_ACCESS_DENIED", error: "Not your school" });
  }
  const schoolId = layoutSchool(req, res);
  if (!schoolId) return;
  try {
    const { changed, layout } = await reportLayout.updateLayout({
      schoolId, body: req.body, userId: req.user?._id ?? null,
    });
    const template = await defaultTemplateOf(schoolId);
    res.status(changed ? 201 : 200).json({
      success: true, changed, layout,
      sectionsNotHiddenByTemplate: reportLayout.templateCompatibility(template, layout),
    });
  } catch (err) {
    return layoutError(res, err);
  }
}));

router.get("/layout/versions", asyncHandler(async (req, res) => {
  const schoolId = layoutSchool(req, res);
  if (!schoolId) return;
  res.json({ success: true, versions: await reportLayout.listVersions(schoolId) });
}));

router.get("/layout/versions/:version", asyncHandler(async (req, res) => {
  const schoolId = layoutSchool(req, res);
  if (!schoolId) return;
  const version = await reportLayout.getVersion(schoolId, req.params.version);
  if (!version) return res.status(404).json({ success: false, code: "LAYOUT_VERSION_NOT_FOUND", error: "No such layout version" });
  res.json({ success: true, version });
}));

router.get("/:id", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  const template = await ReportTemplate.findOne({
    _id:      req.params.id,
    schoolId,
    deletedAt: null,
  }).lean();

  if (!template) {
    return res.status(404).json({ success: false, error: "Template not found" });
  }

  return res.json({ success: true, template });
}));

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/templates
// ─────────────────────────────────────────────────────────────────────────────

router.post("/", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  const { name, html, css, isDefault } = req.body;

  if (!schoolId) {
    return res.status(400).json({ success: false, error: "schoolId is required" });
  }
  if (!name?.trim()) {
    return res.status(400).json({ success: false, error: "name is required" });
  }
  if (!html?.trim()) {
    return res.status(400).json({ success: false, error: "html is required" });
  }

  // The desktop queues this request with the id it stored the template under
  // and retries it until it hears back, exactly as for POST /:id/duplicate
  // below. A repeat of an id this school already holds answers with that
  // template; an id another school holds is refused.
  const templateId = req.body._id ? String(req.body._id).trim() : uuidv4();
  const prior = req.body._id ? await ReportTemplate.findById(templateId).lean() : null;
  if (prior) {
    if (String(prior.schoolId) !== String(schoolId)) {
      return res.status(409).json({ success: false, code: "TEMPLATE_ID_TAKEN", error: "That template id already belongs to another school" });
    }
    return res.status(200).json({ success: true, replay: true, template: prior });
  }

  if (isDefault) {
    await ReportTemplate.updateMany(
      { schoolId, deletedAt: null },
      { $set: { isDefault: false } }
    );
  }

  const template = await ReportTemplate.create({
    _id:       templateId,
    schoolId,
    name:      name.trim(),
    html,
    css:       css       || "",
    isDefault: !!isDefault,
    version:   1,
    variables: scanVariables(html),
    createdBy: req.user?._id || null,
    updatedBy: req.user?._id || null,
  });

  console.log(`✅ Template created: "${template.name}" [${template._id}]`);

  // Saved either way — a typo should not block the admin's work — but the
  // builder is told, because an unknown token prints literal braces onto a
  // parent's report card.
  const unknown = unknownTokens(html);

  return res.status(201).json({
    success:  true,
    template: template.toObject(),
    ...(unknown.length ? { unknownTokens: unknown } : {}),
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// PUT /api/templates/:id
// ─────────────────────────────────────────────────────────────────────────────

router.put("/:id", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  const { name, html, css, isDefault } = req.body;
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);

  const template = await ReportTemplate.findOne({
    _id:      req.params.id,
    schoolId,
    deletedAt: null,
  });

  if (!template) {
    if (precondition.provided) return sendVersionConflict(res, null);
    return res.status(404).json({ success: false, error: "Template not found" });
  }

  if (precondition.provided &&
      new Date(template.updatedAt).getTime() !== precondition.updatedAt.getTime()) {
    return sendVersionConflict(res, template.toObject());
  }

  const updates = { updatedBy: req.user?._id || null };
  if (!precondition.provided && isDefault && !template.isDefault) {
    await ReportTemplate.updateMany(
      { schoolId, _id: { $ne: template._id }, deletedAt: null },
      { $set: { isDefault: false } }
    );
  }
  if (name !== undefined) updates.name = name.trim();
  if (html !== undefined) {
    updates.html = html;
    updates.variables = scanVariables(html);
  }
  if (css       !== undefined) updates.css = css;
  if (isDefault !== undefined) updates.isDefault = !!isDefault;

  const updated = await ReportTemplate.findOneAndUpdate(
    filterForVersion({
      _id: req.params.id,
      schoolId,
      deletedAt: null,
    }, precondition),
    versionedUpdate({ $set: updates, $inc: { version: 1 } }, precondition),
    versionedOptions({ returnDocument: "after", runValidators: true }, precondition)
  );
  if (!updated) {
    if (precondition.provided) {
      return sendVersionConflict(res, await ReportTemplate.findOne({
        _id: req.params.id, schoolId, deletedAt: null,
      }).lean());
    }
    return res.status(404).json({ success: false, error: "Template not found" });
  }

  if (precondition.provided && isDefault && !template.isDefault) {
    await ReportTemplate.updateMany(
      { schoolId, _id: { $ne: template._id }, deletedAt: null },
      { $set: { isDefault: false } }
    );
  }

  console.log(
    `✅ Template updated: "${updated.name}" v${updated.version} [${updated._id}]`
  );

  const unknown = unknownTokens(updated.html);

  return res.json({
    success:  true,
    template: updated.toObject(),
    ...(unknown.length ? { unknownTokens: unknown } : {}),
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /api/templates/:id
// ─────────────────────────────────────────────────────────────────────────────

router.delete("/:id", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);

  const template = await ReportTemplate.findOne({
    _id:      req.params.id,
    schoolId,
    deletedAt: null,
  });

  if (!template) {
    if (precondition.provided) return sendVersionConflict(res, null);
    return res.status(404).json({ success: false, error: "Template not found" });
  }
  if (precondition.provided &&
      new Date(template.updatedAt).getTime() !== precondition.updatedAt.getTime()) {
    return sendVersionConflict(res, template.toObject());
  }

  if (template.isDefault) {
    return res.status(400).json({
      success: false,
      error:   "Cannot delete the default template. Set another template as default first.",
    });
  }

  if (precondition.provided) {
    const updated = await ReportTemplate.findOneAndUpdate(
      filterForVersion({
        _id: req.params.id, schoolId, deletedAt: null,
      }, precondition),
      versionedUpdate({ $set: { deletedAt: new Date() } }, precondition),
      versionedOptions({ returnDocument: "after", runValidators: true }, precondition)
    );
    if (!updated) {
      return sendVersionConflict(res, await ReportTemplate.findOne({
        _id: req.params.id, schoolId, deletedAt: null,
      }).lean());
    }
  } else {
    template.deletedAt = new Date();
    await template.save();
  }

  console.log(`🗑️  Template deleted: "${template.name}" [${template._id}]`);

  return res.json({ success: true, message: "Template deleted" });
}));

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/templates/:id/preview
// Returns raw HTML with placeholders when no student data is provided.
// Returns filled HTML when examId + studentId are provided.
// ─────────────────────────────────────────────────────────────────────────────

router.post("/:id/preview", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);
  const { examId, studentId } = req.body;

  const template = await ReportTemplate.findOne({
    _id:      req.params.id,
    schoolId,
    deletedAt: null,
  }).lean();

  if (!template) {
    return res.status(404).json({ success: false, error: "Template not found" });
  }

  // ── Raw layout preview ────────────────────────────────────────────────────
  if (!examId || !studentId) {
    return res.json({
      success:      true,
      isRaw:        true,
      templateName: template.name,
      renderedHtml: `<style>${template.css || ""}</style>${template.html}`,
    });
  }

  // ── Live preview with real student data ───────────────────────────────────
  const StudentScore  = require("../db/models/StudentScore");
  const ResultSummary = require("../db/models/ResultSummary");
  const ExamSubject   = require("../db/models/ExamSubject");
  const Exam          = require("../db/models/Exam");

  // Tenancy: the exam is this school's, or the preview has nothing to show.
  // The old Exam.findById plus unscoped { examId, studentId } reads rendered
  // another school's pupil into this school's template.
  const exam = await Exam.findOne({ _id: String(examId), schoolId }).lean();
  if (!exam) {
    return res.status(404).json({
      success: false,
      error:   "No result data found for this student in this exam",
    });
  }
  const [scores, examSubjects, summary] = await Promise.all([
    StudentScore.find({ examId, studentId, schoolId, deletedAt: null }).lean(),
    ExamSubject.find({  examId, schoolId, deletedAt: null  }).lean(),
    ResultSummary.findOne({ examId, studentId, schoolId }).lean(),
  ]);

  if (!scores.length && !summary) {
    return res.status(404).json({
      success: false,
      error:   "No result data found for this student in this exam",
    });
  }

  const subjectMap = new Map(
    examSubjects.map((es) => [String(es.subjectId), es])
  );

  // Same weight semantics as the report card renderer: ExamSubject.weight is
  // percentage-style (100 = coefficient 1). The preview shows real
  // coefficients so an admin designing a template sees what will print.
  const resolveCoeff = (es) => {
    if (!es || es.weight == null) return 1;
    const c = Math.round((Number(es.weight) / 100) * 100) / 100;
    return c > 0 ? c : 1;
  };

  const subjects = scores.map((score) => {
    const es       = subjectMap.get(String(score.subjectId)) || {};
    const maxScore = score.maxScore || es.maxScore || 100;
    const coeff    = resolveCoeff(es);

    const normalizedMark =
      score.score != null && !score.isAbsent && !score.isExempt
        ? Math.round((score.score / maxScore) * 20 * 100) / 100
        : null;

    return {
      subjectName: es.subjectName  || String(score.subjectId),
      caScore:     null,
      examScore:   score.score,
      total:       score.score,
      maxScore,
      coefficient: coeff,
      normalizedMark,
      grade:       score.grade    || null,
      remark:      score.remark   || null,
      isPassing:   score.isPassing || false,
      isAbsent:    score.isAbsent  || false,
      isExempt:    score.isExempt  || false,
    };
  });

  // The school's real letterhead and the pupil's real photo, resolved as the
  // cards resolve them. Both were hard-coded null, so a head designing a
  // template could never see where the logo or the photo would land.
  const { loadSchoolForCard, absoluteLogoUrl } = require("../services/reportCardData.service");
  const [{ school: letterhead }, pupil] = await Promise.all([
    loadSchoolForCard(schoolId, req),
    require("../db/models/Student").findOne({ _id: String(studentId), schoolId })
      .select("photoUrl gender dateOfBirth").lean().catch(() => null),
  ]);

  const data = {
    student: {
      fullName:        summary?.studentName || "",
      admissionNumber: summary?.admissionNo || "",
      gender:          pupil?.gender || "",
      dateOfBirth:     pupil?.dateOfBirth || null,
      photoUrl:        absoluteLogoUrl(pupil?.photoUrl, req),
      photoBase64:     null,
    },
    school: {
      name:          letterhead.name    || "",
      motto:         letterhead.motto   || "",
      address:       letterhead.address || "",
      phone:         letterhead.phone   || "",
      principalName: "",
      logoUrl:       letterhead.logo,
      logoBase64:    null,
    },
    className:    summary?.className   || "",
    stream:       "",
    term:         exam?.term           || "",
    academicYear: exam?.academicYear   || "",
    attendance: {
      daysPresent: 0,
      daysAbsent:  0,
      daysOpen:    0,
    },
    performance: {
      average:         summary?.average         || 0,
      position:        summary?.classPosition   || null,
      totalStudents:   summary?.totalInClass    || null,
      grade:           summary?.overallGrade    || "",
      remark:          summary?.overallRemark   || "",
      promotionStatus: summary?.promotionStatus || "",
    },
    subjects,
    classTeacher:     "",
    teacherComment:   summary?.overallRemark || "",
    principalComment: "",
    nextTermDate:     null,
  };

  const { resolvePlaceholders } = require("../../engine/placeholder.engine");
  // The preview shows the school's current layout, the one its next card
  // will print with (docs/39 §10).
  data.sections = (await reportLayout.currentLayout(schoolId)).sections;
  const resolvedHtml = resolvePlaceholders(template.html, data);
  const fullHtml     = `<style>${template.css || ""}</style>${resolvedHtml}`;

  const unknown = unknownTokens(template.html);

  return res.json({
    success:      true,
    isRaw:        false,
    templateName: template.name,
    renderedHtml: fullHtml,
    ...(unknown.length ? { unknownTokens: unknown } : {}),
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/templates/:id/duplicate
// ─────────────────────────────────────────────────────────────────────────────

router.post("/:id/duplicate", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId);

  /**
   * ── The copy's id, and why it is looked up first ─────────────────────────
   *
   * A supplied _id is kept, so a machine that duplicated a template with no
   * connection can replay the request without producing a second copy — the
   * reply would otherwise describe a row it has never heard of while the one it
   * wrote sat orphaned.
   *
   * The lookup comes BEFORE the original's 404 deliberately. If the original
   * were deleted after the copy was made, a replay would take that 404 and stop
   * the offline queue on work that had already succeeded.
   */
  const copyId = req.body._id || uuidv4();

  const priorCopy = await ReportTemplate.findById(copyId).lean();
  if (priorCopy) {
    if (String(priorCopy.schoolId) !== String(schoolId)) {
      return res.status(409).json({
        success: false, code: "TEMPLATE_ID_TAKEN",
        error: "That template id already belongs to another school",
      });
    }
    return res.status(200).json({ success: true, replay: true, template: priorCopy });
  }

  const original = await ReportTemplate.findOne({
    _id:      req.params.id,
    schoolId,
    deletedAt: null,
  }).lean();

  if (!original) {
    return res.status(404).json({ success: false, error: "Template not found" });
  }

  const copy = await ReportTemplate.create({
    _id:       copyId,
    schoolId,
    name:      `${original.name} (Copy)`,
    html:      original.html,
    css:       original.css  || "",
    isDefault: false,
    version:   1,
    variables: original.variables || [],
    createdBy: req.user?._id || null,
    updatedBy: req.user?._id || null,
  });

  console.log(`📋 Template duplicated: "${copy.name}" [${copy._id}]`);

  return res.status(201).json({ success: true, template: copy.toObject() });
}));

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/templates/:id/default
// ─────────────────────────────────────────────────────────────────────────────

router.patch("/:id/default", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.body.schoolId || req.query.schoolId);
  const precondition = readIfMatch(req);
  if (precondition.invalid) return sendInvalidIfMatch(res);

  const template = await ReportTemplate.findOne({
    _id:      req.params.id,
    schoolId,
    deletedAt: null,
  });

  if (!template) {
    if (precondition.provided) return sendVersionConflict(res, null);
    return res.status(404).json({ success: false, error: "Template not found" });
  }
  if (precondition.provided &&
      new Date(template.updatedAt).getTime() !== precondition.updatedAt.getTime()) {
    return sendVersionConflict(res, template.toObject());
  }

  /**
   * ── Every OTHER template, not every template ─────────────────────────────
   *
   * This cleared the flag on all of them, this one included, and then relied on
   * save() to put it back. That works when a DIFFERENT template is being
   * promoted, and silently fails when the current default is re-confirmed:
   * mongoose sends only modified paths, and assigning true to a field that is
   * already true modifies nothing. modifiedPaths() is [] and save() issues no
   * $set, so the clear stands.
   *
   * The result was a school with NO default template — from the most innocuous
   * action available, pressing "set as default" on the row already marked
   * default. GET /api/templates/default then answers 404 and report cards lose
   * their template until somebody notices and sets one again.
   *
   * Excluding the target removes the dependency on dirty tracking altogether:
   * the row keeps isDefault true whether save() writes anything or not.
   */
  if (precondition.provided) {
    const updated = await ReportTemplate.findOneAndUpdate(
      filterForVersion({
        _id: req.params.id, schoolId, deletedAt: null,
      }, precondition),
      versionedUpdate(
        { $set: { isDefault: true, updatedBy: req.user?._id || null }, $inc: { version: 1 } },
        precondition
      ),
      versionedOptions({ returnDocument: "after", runValidators: true }, precondition)
    );
    if (!updated) {
      return sendVersionConflict(res, await ReportTemplate.findOne({
        _id: req.params.id, schoolId, deletedAt: null,
      }).lean());
    }
  }

  /*
   * Clear the flag only where it is set. Clearing it on every other template
   * bumped every template's updatedAt (mongoose timestamps), so any edit the
   * desktop had queued to ANY other template came back 412 VERSION_CONFLICT.
   * Only the old default actually changes now, and its new version is sent
   * back (`cleared`) so a queued edit to it can carry it.
   */
  const clearFilter = { schoolId, deletedAt: null, isDefault: true, _id: { $ne: template._id } };
  const clearedIds = (await ReportTemplate.find(clearFilter).select("_id").lean()).map((t) => t._id);
  if (clearedIds.length) {
    await ReportTemplate.updateMany({ ...clearFilter, _id: { $in: clearedIds } }, { $set: { isDefault: false } });
  }
  if (!precondition.provided) {
    template.isDefault = true;
    await template.save();
  }

  console.log(`⭐ Default template set: "${template.name}" [${template._id}]`);

  // The template's and the cleared rows' new versions: the desktop rebases the
  // edits it still has queued onto them (sync/engine.js).
  const [current, cleared] = await Promise.all([
    ReportTemplate.findById(template._id).lean(),
    clearedIds.length
      ? ReportTemplate.find({ _id: { $in: clearedIds } }).select("_id isDefault updatedAt").lean()
      : [],
  ]);
  return res.json({
    success: true,
    message: "Default template updated",
    template: current,
    cleared,
  });
}));

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/templates/:id/generated
// ─────────────────────────────────────────────────────────────────────────────

router.get("/:id/generated", asyncHandler(async (req, res) => {
  const schoolId = resolveSchoolId(req, req.query.schoolId);

  const reports = await GeneratedReport.find({
    templateId: req.params.id,
    schoolId,
    deletedAt:  null,
  })
    .sort({ createdAt: -1 })
    .lean();

  return res.json({ success: true, count: reports.length, reports });
}));

module.exports = router;