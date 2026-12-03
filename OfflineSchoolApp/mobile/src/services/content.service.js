// src/services/content.service.js
"use strict";

import api          from "./api";
import { getDatabase } from "../db/database";
import NetInfo      from "@react-native-community/netinfo";
import { generateUUID } from "../utils/idHelpers";
import { getCurrentAuth } from "../utils/authHelpers";
import { fetchTeacherScope } from "./teacherScope.service";

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const CONTENT_TYPES = [
  "syllabus", "notes", "video", "audio", "document", "image",
];

const SUMMARY_DEFAULTS = {
  total: 0, syllabus: 0, notes: 0, video: 0, audio: 0, document: 0, image: 0,
};

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const generateId = () => {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const nowStr = () => new Date().toISOString();

// ─────────────────────────────────────────────────────────────────────────────
// NORMALISER
// ─────────────────────────────────────────────────────────────────────────────

const normaliseContentItem = (item) => {
  if (!item || typeof item !== "object") return null;

  const subjectId   = item.subjectId?._id  || item.subjectId  || null;
  const subjectName = item.subjectId?.name || item.subjectName || null;
  const classId     = item.classId?._id    || item.classId    || null;
  const className   = item.classId?.name   || item.className  || null;

  const classIds = Array.isArray(item.classIds) && item.classIds.length
    ? item.classIds.map(String)
    : classId ? [String(classId)] : [];

  const classNames = Array.isArray(item.classNames) && item.classNames.length
    ? item.classNames.map(String)
    : className ? [String(className)] : [];

  const fileUrl = item.fileUrl || item.url || null;

  return {
    _id:           String(item._id || item.id || ""),
    id:            String(item._id || item.id || ""),
    title:         item.title               || "Untitled",
    description:   item.description         || "",
    type:          item.type?.toLowerCase() || "document",
    fileUrl,
    fileName:      item.fileName            || item.title || null,
    fileSize:      Number(item.fileSize     || item.size  || 0),
    mimeType:      item.mimeType            || null,
    thumbnail:     item.thumbnail           || null,
    subjectId:     subjectId  ? String(subjectId)  : null,
    subjectName:   subjectName              || null,
    classIds,
    classNames,
    teacherId:     String(item.teacherId    || ""),
    status:        item.status              || "active",
    viewCount:     Number(item.viewCount    || 0),
    downloadCount: Number(item.downloadCount|| 0),
    createdAt:     item.createdAt           || null,
    updatedAt:     item.updatedAt           || null,
    // Queue-specific fields
    _queued:       item._queued             || false,
    _queueId:      item._queueId            || null,
    _queueStatus:  item._queueStatus        || null,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// SUMMARY BUILDER
// ─────────────────────────────────────────────────────────────────────────────

const buildSummaryFromItems = (items = []) => {
  const summary = { ...SUMMARY_DEFAULTS };
  summary.total = items.length;
  items.forEach((item) => {
    const t = item.type?.toLowerCase();
    if (t && Object.hasOwn(summary, t)) summary[t]++;
  });
  return summary;
};

// ─────────────────────────────────────────────────────────────────────────────
// VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

const validateUploadFields = ({ title, subjectId, classId, contentType }) => {
  const errors = [];
  if (!title?.trim())       errors.push("title is required");
  if (!subjectId?.trim())   errors.push("subjectId is required");
  if (!classId?.trim())     errors.push("classId is required");
  if (!contentType?.trim()) errors.push("contentType (type) is required");
  if (contentType && !CONTENT_TYPES.includes(contentType.toLowerCase()))
    errors.push(`contentType must be one of: ${CONTENT_TYPES.join(", ")}`);
  return errors;
};

// ─────────────────────────────────────────────────────────────────────────────
// SQLITE — ensure upload_queue table exists
// ─────────────────────────────────────────────────────────────────────────────

const ensureUploadQueue = async (db) => {
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS upload_queue (
      id            TEXT PRIMARY KEY,
      type          TEXT NOT NULL DEFAULT 'content',
      status        TEXT NOT NULL DEFAULT 'pending',
      attempts      INTEGER NOT NULL DEFAULT 0,
      max_attempts  INTEGER NOT NULL DEFAULT 5,
      last_error    TEXT,
      payload       TEXT NOT NULL,
      file_uri      TEXT,
      file_name     TEXT,
      file_size     INTEGER,
      mime_type     TEXT,
      created_at    TEXT NOT NULL,
      updated_at    TEXT,
      synced_at     TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_uq_status
      ON upload_queue(status);
    CREATE INDEX IF NOT EXISTS idx_uq_type_status
      ON upload_queue(type, status);
  `).catch(() => {});
  // The status of a definitive refusal (4xx), and the Idempotency-Key a retry
  // sends when it is not the row id (retryFailedUpload).
  await db.execAsync(`ALTER TABLE upload_queue ADD COLUMN last_status INTEGER`).catch(() => {});
  await db.execAsync(`ALTER TABLE upload_queue ADD COLUMN idem_key TEXT`).catch(() => {});
};

// ─────────────────────────────────────────────────────────────────────────────
// QUEUE — save a pending upload to SQLite
// ─────────────────────────────────────────────────────────────────────────────

const queueUpload = async ({
  title,
  description,
  subjectId,
  subjectName,
  classId,
  className,
  classIds,
  classNames,
  contentType,
  teacherId,
  url,
  file,
}) => {
  const db = await getDatabase();
  await ensureUploadQueue(db);

  const id  = generateId();
  const now = nowStr();

  const payload = JSON.stringify({
    title,
    description,
    subjectId,
    subjectName,
    classId,
    className,
    classIds,
    classNames,
    contentType,
    teacherId,
    url: url || null,
  });

  await db.runAsync(
    `INSERT INTO upload_queue
       (id, type, status, attempts, max_attempts,
        payload, file_uri, file_name, file_size, mime_type,
        created_at, updated_at)
     VALUES (?, 'content', 'pending', 0, 5,
             ?, ?, ?, ?, ?,
             ?, ?)`,
    [
      id,
      payload,
      file?.uri      || null,
      file?.name     || title || null,
      file?.size     || null,
      file?.mimeType || null,
      now,
      now,
    ]
  );

  console.log(`[uploadQueue] queued upload id=${id} title="${title}"`);

  return {
    _queueId:     id,
    _queued:      true,
    _queueStatus: "pending",
    id,
    title,
    description:  description || "",
    type:         contentType?.toLowerCase() || "document",
    subjectId,
    subjectName:  subjectName || null,
    classId,
    className:    className   || null,
    classIds:     classIds    || [classId],
    classNames:   classNames  || [],
    teacherId,
    status:       "draft",   // draft until synced
    fileUrl:      file?.uri  || url || null,
    fileName:     file?.name || null,
    fileSize:     file?.size || 0,
    mimeType:     file?.mimeType || null,
    createdAt:    now,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// QUEUE — get all pending uploads
// ─────────────────────────────────────────────────────────────────────────────

// An upload left 'uploading' longer than any upload may take (the request
// times out at 180s) was cut off — the app was killed or the phone restarted
// mid-send. It was never selected again (only pending/failed are), could not
// be retried (retry wants 'failed') and could not be cancelled (cancel skips
// 'uploading'): stuck for good. It goes back to 'pending'. Sending it again is
// safe: every upload carries Idempotency-Key = its row id, so if the server
// had already stored it, the retry gets that answer instead of a second copy.
const STALE_UPLOADING_MS = 10 * 60 * 1000;

export const recoverStaleUploads = async (db, now = Date.now()) => {
  const cutoff = new Date(now - STALE_UPLOADING_MS).toISOString();
  const result = await db.runAsync(
    `UPDATE upload_queue
     SET status = 'pending', updated_at = ?,
         last_error = 'Interrupted while sending; queued again'
     WHERE status = 'uploading' AND (updated_at IS NULL OR updated_at < ?)`,
    [new Date(now).toISOString(), cutoff]
  ).catch(() => null);
  return result?.changes ?? 0;
};

export const getPendingUploads = async () => {
  try {
    const db = await getDatabase();
    await ensureUploadQueue(db);
    await recoverStaleUploads(db);

    const rows = await db.getAllAsync(
      `SELECT * FROM upload_queue
       WHERE type = 'content'
         AND status IN ('pending', 'failed')
         AND attempts < max_attempts
       ORDER BY created_at ASC`
    ).catch(() => []);

    return rows.map((r) => ({
      ...r,
      payload: JSON.parse(r.payload || "{}"),
    }));
  } catch (err) {
    console.warn("[getPendingUploads] failed:", err.message);
    return [];
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// QUEUE — get queue status counts
// ─────────────────────────────────────────────────────────────────────────────

export const getUploadQueueStats = async () => {
  try {
    const db = await getDatabase();
    await ensureUploadQueue(db);

    const rows = await db.getAllAsync(
      `SELECT status, COUNT(*) AS count
       FROM upload_queue
       WHERE type = 'content'
       GROUP BY status`
    ).catch(() => []);

    const stats = { pending: 0, uploading: 0, failed: 0, done: 0, total: 0 };
    rows.forEach((r) => {
      const s = r.status?.toLowerCase();
      if (s in stats) stats[s] = r.count;
      stats.total += r.count;
    });
    return stats;
  } catch {
    return { pending: 0, uploading: 0, failed: 0, done: 0, total: 0 };
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// QUEUE — process one queued upload
// ─────────────────────────────────────────────────────────────────────────────

const processQueuedUpload = async (row, onProgress) => {
  const db  = await getDatabase();
  const now = nowStr();

  // Mark as uploading
  await db.runAsync(
    `UPDATE upload_queue
     SET status = 'uploading', attempts = attempts + 1, updated_at = ?
     WHERE id = ?`,
    [now, row.id]
  );

  const payload = typeof row.payload === "string"
    ? JSON.parse(row.payload)
    : row.payload;

  const {
    title, description, subjectId, classId, contentType,
    teacherId, url,
  } = payload;

  const type = (contentType || "document").toLowerCase();

  try {
    let response;

    if (row.file_uri) {
      // ── File upload ─────────────────────────────────────────────────────
      const formData = new FormData();
      formData.append("file", {
        uri:  row.file_uri,
        name: row.file_name     || `upload_${Date.now()}`,
        type: row.mime_type     || "application/octet-stream",
      });
      formData.append("type",        type);
      formData.append("title",       title.trim());
      formData.append("description", (description || "").trim());
      formData.append("subjectId",   subjectId.trim());
      formData.append("classId",     classId.trim());
      if (row.file_name) formData.append("fileName", row.file_name);
      if (row.file_size) formData.append("fileSize", String(row.file_size));
      if (row.mime_type) formData.append("mimeType", row.mime_type);

      // Idempotency-Key = the queue row: a retry after a timeout that the
      // server had in fact stored gets the stored answer, not a second copy.
      response = await api.post("/teacher/content", formData, {
        headers: { "Content-Type": "multipart/form-data", "Idempotency-Key": String(row.idem_key || row.id) },
        onUploadProgress: (evt) => {
          if (onProgress && evt.total) {
            onProgress(row.id, Math.round((evt.loaded * 100) / evt.total));
          }
        },
        timeout: 180_000,
      });
    } else {
      // ── Link / metadata only ─────────────────────────────────────────────
      response = await api.post("/teacher/content", {
        title:       title.trim(),
        description: (description || "").trim(),
        type,
        subjectId:   subjectId.trim(),
        classId:     classId.trim(),
        url:         url || null,
      }, { headers: { "Idempotency-Key": String(row.idem_key || row.id) } });
    }

    // ── Success ───────────────────────────────────────────────────────────
    await db.runAsync(
      `UPDATE upload_queue
       SET status = 'done', synced_at = ?, updated_at = ?, last_error = NULL
       WHERE id = ?`,
      [now, now, row.id]
    );

    console.log(`[processQueuedUpload] ✅ id=${row.id} title="${title}"`);
    return { success: true, queueId: row.id, data: response.data };

  } catch (err) {
    const message = err.response?.data?.error
      || err.response?.data?.message
      || err.message
      || "Upload failed";

    // ── Check if permanently failed ────────────────────────────────────────
    const newAttempts = (row.attempts || 0) + 1;
    const maxAttempts = row.max_attempts || 5;
    const isFinal     = newAttempts >= maxAttempts;

    await db.runAsync(
      `UPDATE upload_queue
       SET status      = ?,
           last_error  = ?,
           last_status = ?,
           updated_at  = ?
       WHERE id = ?`,
      [isFinal ? "failed" : "pending", message, err.response?.status ?? null, now, row.id]
    );

    console.warn(
      `[processQueuedUpload] ❌ id=${row.id} attempt=${newAttempts}/${maxAttempts}:`,
      message
    );

    return { success: false, queueId: row.id, error: message, isFinal };
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// QUEUE — process ALL pending uploads
// Call this when the app comes online or on app resume
// ─────────────────────────────────────────────────────────────────────────────

export const processPendingUploads = async ({
  onProgress,
  onItemSuccess,
  onItemError,
  onComplete,
} = {}) => {
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    console.log("[processPendingUploads] offline — skipping");
    return { processed: 0, succeeded: 0, failed: 0 };
  }

  const pending = await getPendingUploads();

  if (pending.length === 0) {
    console.log("[processPendingUploads] queue empty");
    return { processed: 0, succeeded: 0, failed: 0 };
  }

  console.log(`[processPendingUploads] processing ${pending.length} item(s)…`);

  let succeeded = 0;
  let failed    = 0;

  for (const row of pending) {
    const result = await processQueuedUpload(row, onProgress);

    if (result.success) {
      succeeded++;
      onItemSuccess?.(result);
    } else {
      failed++;
      onItemError?.(result);
    }
  }

  const summary = { processed: pending.length, succeeded, failed };
  console.log(`[processPendingUploads] done:`, summary);
  onComplete?.(summary);
  return summary;
};

// ─────────────────────────────────────────────────────────────────────────────
// QUEUE — delete a queued item (user cancels it)
// ─────────────────────────────────────────────────────────────────────────────

export const cancelQueuedUpload = async (queueId) => {
  try {
    const db = await getDatabase();
    await db.runAsync(
      `DELETE FROM upload_queue WHERE id = ? AND status != 'uploading'`,
      [queueId]
    );
    console.log(`[cancelQueuedUpload] cancelled id=${queueId}`);
    return true;
  } catch (err) {
    console.warn("[cancelQueuedUpload] failed:", err.message);
    return false;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// QUEUE — retry a failed item
// ─────────────────────────────────────────────────────────────────────────────

export const retryFailedUpload = async (queueId) => {
  try {
    const db = await getDatabase();
    await ensureUploadQueue(db);
    // A refused upload (4xx) goes out under a NEW key: the server replays a
    // stored refusal for the old one for 45 days, so it would never be looked
    // at again. One that failed for want of an answer keeps its key — the
    // server may have stored it. (mutationQueue retry() says the same.)
    await db.runAsync(
      `UPDATE upload_queue
       SET status = 'pending', attempts = 0, last_error = NULL, updated_at = ?,
           idem_key = CASE WHEN last_status BETWEEN 400 AND 499 THEN ? ELSE idem_key END,
           last_status = NULL
       WHERE id = ? AND status = 'failed'`,
      [nowStr(), generateUUID(), queueId]
    );
    console.log(`[retryFailedUpload] reset id=${queueId}`);
    return true;
  } catch (err) {
    console.warn("[retryFailedUpload] failed:", err.message);
    return false;
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// SQLITE READ — load teacher's content from local cache
// ─────────────────────────────────────────────────────────────────────────────

const loadTeacherContentFromSQLite = async (teacherId, filters = {}) => {
  if (!teacherId) return [];

  try {
    const db       = await getDatabase();
    const tables   = await db
      .getAllAsync(`SELECT name FROM sqlite_master WHERE type='table'`)
      .catch(() => []);
    const tableSet = new Set(tables.map((t) => t.name));

    const tableName =
      tableSet.has("contents") ? "contents" :
      tableSet.has("content")  ? "content"  : null;

    if (!tableName) return [];

    const cols   = await db.getAllAsync(`PRAGMA table_info(${tableName})`).catch(() => []);
    const colSet = new Set(cols.map((c) => c.name));

    const teacherCol =
      colSet.has("teacherId")  ? "teacherId"  :
      colSet.has("teacher_id") ? "teacher_id" : null;

    if (!teacherCol) return [];

    const subjectCol  =
      colSet.has("subjectId")  ? "subjectId"  :
      colSet.has("subject_id") ? "subject_id" : null;
    const classCol    =
      colSet.has("classId")    ? "classId"    :
      colSet.has("class_id")   ? "class_id"   : null;
    const urlCol      =
      colSet.has("fileUrl")    ? "fileUrl"    :
      colSet.has("file_url")   ? "file_url"   :
      colSet.has("url")        ? "url"        : null;
    const fileNameCol =
      colSet.has("fileName")   ? "fileName"   :
      colSet.has("file_name")  ? "file_name"  : null;
    const fileSizeCol =
      colSet.has("fileSize")   ? "fileSize"   :
      colSet.has("file_size")  ? "file_size"  : null;
    const mimeCol     =
      colSet.has("mimeType")   ? "mimeType"   :
      colSet.has("mime_type")  ? "mime_type"  : null;
    const createdCol  =
      colSet.has("createdAt")  ? "createdAt"  :
      colSet.has("created_at") ? "created_at" : null;
    const deletedCol  =
      colSet.has("deletedAt")  ? "deletedAt"  :
      colSet.has("deleted_at") ? "deleted_at" : null;

    const deletedFilter = deletedCol
      ? `AND (${deletedCol} IS NULL OR ${deletedCol} = '')`
      : "";

    let q    = `SELECT * FROM ${tableName}
                WHERE (${teacherCol} = ? OR ${teacherCol} = ?)
                  ${deletedFilter}`;
    const args = [teacherId, String(teacherId)];

    if (filters.type && filters.type !== "all") {
      q += ` AND type = ?`;
      args.push(filters.type.toLowerCase());
    }
    if (filters.subject && subjectCol) {
      q += ` AND ${subjectCol} = ?`;
      args.push(filters.subject);
    }
    if (filters.classId && classCol) {
      q += ` AND ${classCol} = ?`;
      args.push(filters.classId);
    }

    q += ` ORDER BY ${createdCol || "rowid"} DESC`;

    let rows = await db.getAllAsync(q, args).catch(() => []);

    if (filters.search?.trim()) {
      const sq = filters.search.toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.title       || "").toLowerCase().includes(sq) ||
          (r.description || "").toLowerCase().includes(sq)
      );
    }

    return rows.map((r) => normaliseContentItem({
      _id:         r.id || r._id,
      id:          r.id || r._id,
      title:       r.title,
      description: r.description,
      type:        r.type,
      fileUrl:     urlCol      ? r[urlCol]      : null,
      fileName:    fileNameCol ? r[fileNameCol] : null,
      fileSize:    fileSizeCol ? r[fileSizeCol] : 0,
      mimeType:    mimeCol     ? r[mimeCol]     : null,
      subjectId:   subjectCol  ? r[subjectCol]  : null,
      subjectName: r.subjectName || r.subject_name || null,
      classId:     classCol    ? r[classCol]    : null,
      className:   r.className || r.class_name  || null,
      teacherId,
      status:      r.status    || "active",
      createdAt:   createdCol  ? r[createdCol]  : null,
    })).filter(Boolean);

  } catch (err) {
    console.warn("[loadTeacherContentFromSQLite] failed:", err.message);
    return [];
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET TEACHER CONTENT  —  API first, SQLite fallback
// ─────────────────────────────────────────────────────────────────────────────

export const getTeacherContent = async (teacherId = null, filters = {}) => {
  try {
    const params = new URLSearchParams();
    if (teacherId)
      params.append("teacherId", teacherId);
    if (filters.type && filters.type !== "all")
      params.append("type",      filters.type.toLowerCase());
    if (filters.subject)
      params.append("subjectId", filters.subject);
    if (filters.classId)
      params.append("classId",   filters.classId);
    if (filters.search?.trim())
      params.append("search",    filters.search.trim());

    const query    = params.toString() ? `?${params.toString()}` : "";
    const response = await api.get(`/teacher/my-content${query}`);
    const data     = response.data ?? {};

    const rawItems = data.items || data.content || [];
    const summary  = data.summary
      ? { ...SUMMARY_DEFAULTS, ...data.summary }
      : buildSummaryFromItems(rawItems);

    const items = rawItems.map(normaliseContentItem).filter(Boolean);
    return { success: true, summary, items, source: "api" };

  } catch (err) {
    const status  = err.response?.status;
    const message = err.response?.data?.error
      || err.response?.data?.message
      || err.message
      || "Unknown error";

    console.warn(`[getTeacherContent] ${status ?? "NETWORK"} — ${message}`);

    // ── SQLite fallback ────────────────────────────────────────────────────
    try {
      // Load synced content from server
      const syncedItems = await loadTeacherContentFromSQLite(teacherId, filters);

      // Also merge in any queued (pending/failed) uploads so teacher
      // can see what's waiting to be uploaded
      const db         = await getDatabase();
      await ensureUploadQueue(db);

      const queuedRows = await db.getAllAsync(
        `SELECT * FROM upload_queue
         WHERE type = 'content'
           AND status IN ('pending', 'failed', 'uploading')
         ORDER BY created_at DESC`
      ).catch(() => []);

      const queuedItems = queuedRows.map((r) => {
        const p = JSON.parse(r.payload || "{}");
        return normaliseContentItem({
          _id:          r.id,
          id:           r.id,
          title:        p.title,
          description:  p.description,
          type:         p.contentType?.toLowerCase() || "document",
          fileUrl:      r.file_uri || p.url || null,
          fileName:     r.file_name,
          fileSize:     r.file_size,
          mimeType:     r.mime_type,
          subjectId:    p.subjectId,
          subjectName:  p.subjectName,
          classId:      p.classId,
          className:    p.className,
          teacherId:    p.teacherId,
          status:       "draft",
          createdAt:    r.created_at,
          _queued:      true,
          _queueId:     r.id,
          _queueStatus: r.status,
          _lastError:   r.last_error,
          _attempts:    r.attempts,
        });
      }).filter(Boolean);

      // Queued items appear at the top
      const allItems = [...queuedItems, ...syncedItems];
      const summary  = buildSummaryFromItems(syncedItems); // summary from synced only

      console.info(
        `[getTeacherContent] SQLite fallback → ` +
        `${syncedItems.length} synced + ${queuedItems.length} queued`
      );

      return {
        success: true,
        summary,
        items:   allItems,
        source:  "sqlite",
        offline: true,
      };
    } catch (sqlErr) {
      console.warn("[getTeacherContent] SQLite fallback failed:", sqlErr.message);
    }

    return {
      success: false,
      summary: { ...SUMMARY_DEFAULTS },
      items:   [],
      source:  "none",
      error:   message,
    };
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET TEACHER SUBJECTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The teacher's subjects (each with the classes it is taught in), in the shape
 * the content screens use: [{ subjectId, subjectName, classes: [{classId, className}] }].
 *
 * Online, the server answers. When both routes fail (offline), the answer
 * comes from the phone: teacherScope's cached copy of /teacher/my-subjects,
 * then the mirror's own teacher_assignments join — the same place the quiz,
 * homework and attendance pickers read, so a teacher who can work offline
 * there can also pick a subject for notes here.
 *
 * @returns {Promise<{subjects: Array, source: string, neverLoaded: boolean}>}
 *   neverLoaded: the phone has never held this teacher's subjects, so the
 *   screen must say "connect once", not "no subjects assigned".
 */
export const loadTeacherSubjectsForContent = async (teacherId = null) => {
  try {
    const response = await api.get("/teacher/subjects-classes");
    const data     = response.data;
    if (Array.isArray(data)) return { subjects: data, source: "api", neverLoaded: false };
    throw new Error("Unexpected response shape from /teacher/subjects-classes");
  } catch (primaryErr) {
    console.warn(
      "[getTeacherSubjectsForContent] primary route failed — trying fallback:",
      primaryErr.message
    );
  }

  try {
    const response        = await api.get("/teacher/my-subjects?grouped=true");
    const subjectsByClass = response.data?.subjectsByClass ?? [];
    const subjectMap      = new Map();

    subjectsByClass.forEach((group) => {
      const { classId, className, subjects = [] } = group;
      subjects.forEach((sub) => {
        const subId = String(sub._id || sub.subjectId || "");
        if (!subId) return;
        if (!subjectMap.has(subId)) {
          subjectMap.set(subId, {
            subjectId:   subId,
            subjectName: sub.name || sub.subjectName || "Unknown",
            classes:     [],
          });
        }
        if (classId) {
          const entry  = subjectMap.get(subId);
          const exists = entry.classes.some((c) => c.classId === String(classId));
          if (!exists) {
            entry.classes.push({
              classId:   String(classId),
              className: className || "Unknown Class",
            });
          }
        }
      });
    });

    return { subjects: Array.from(subjectMap.values()), source: "api", neverLoaded: false };
  } catch (fallbackErr) {
    console.warn(
      "[getTeacherSubjectsForContent] fallback also failed — reading the phone:",
      fallbackErr.message
    );
  }

  return loadTeacherSubjectsForContentLocal(teacherId);
};

/** The phone's own answer — see loadTeacherSubjectsForContent. */
export const loadTeacherSubjectsForContentLocal = async (teacherId = null) => {
  const auth = getCurrentAuth() ?? {};
  const tid  = teacherId || auth.user?._id || auth.user?.id || null;
  if (!tid) return { subjects: [], source: "none", neverLoaded: true };

  let scope;
  try {
    scope = await fetchTeacherScope({ teacherId: tid, schoolId: auth.schoolId ?? null });
  } catch (err) {
    console.warn("[getTeacherSubjectsForContent] local scope failed:", err.message);
    return { subjects: [], source: "none", neverLoaded: true };
  }

  const subjectMap = new Map();
  for (const cls of scope.classes ?? []) {
    for (const sub of scope.subjectsByClassId?.[cls.id] ?? []) {
      if (!subjectMap.has(sub.id)) {
        subjectMap.set(sub.id, { subjectId: sub.id, subjectName: sub.name || "", classes: [] });
      }
      subjectMap.get(sub.id).classes.push({ classId: cls.id, className: cls.name || "" });
    }
  }
  const subjects = [...subjectMap.values()]
    .sort((a, b) => a.subjectName.localeCompare(b.subjectName));

  // An empty cached server answer is a real "nothing assigned". An empty
  // mirror join (source "local") only means nothing was ever downloaded.
  const neverLoaded =
    subjects.length === 0 && scope.source !== "api" && scope.source !== "cache";
  return { subjects, source: scope.source ?? "none", neverLoaded };
};

export const getTeacherSubjectsForContent = async (teacherId = null) =>
  (await loadTeacherSubjectsForContent(teacherId)).subjects;

export const getTeacherSubjectsForUpload = getTeacherSubjectsForContent;

// ─────────────────────────────────────────────────────────────────────────────
// UPLOAD CONTENT  —  online: direct upload | offline: queue it
//
// One upload per picked class. POST /teacher/content takes ONE classId and
// checks the teacher's assignment to that class and the subject
// (backend/src/routes/teacher.routes.js:1816, storing classIds: [classId] at
// :1896). This used to send the first of the picked classes only, so a note
// meant for 5A and 5B reached 5A alone while the screen said "2 classes".
// Each class is now sent on its own — the server checks each — and the
// answer says, per class, whether it was uploaded, queued or refused.
// Offline, or when the connection drops part-way, each class still to send
// gets its own upload_queue row (its own Idempotency-Key), so the queue
// behaves exactly as it did for a single class.
// ─────────────────────────────────────────────────────────────────────────────

/** True when the request never got an answer (offline, timeout). */
const isNetworkFailure = (err) => !err?.response || err?.code === "ECONNABORTED";

/** The server's reason, or the request's. */
const failureMessage = (err) =>
  err?.response?.data?.error || err?.response?.data?.message || err?.message || "Upload failed";

/** One POST /teacher/content for one class. Network errors propagate. */
const sendContentForClass = async ({ file, title, description, subjectId, classId, type, url, onProgress }) => {
  if (file?.uri) {
    const formData = new FormData();
    formData.append("file", {
      uri:  file.uri,
      name: file.name     || `upload_${Date.now()}`,
      type: file.mimeType || "application/octet-stream",
    });
    formData.append("type",        type);
    formData.append("title",       title.trim());
    formData.append("description", description.trim());
    formData.append("subjectId",   subjectId.trim());
    formData.append("classId",     classId.trim());
    if (file.name)     formData.append("fileName", file.name);
    if (file.size)     formData.append("fileSize", String(file.size));
    if (file.mimeType) formData.append("mimeType", file.mimeType);

    const response = await api.post("/teacher/content", formData, {
      headers: { "Content-Type": "multipart/form-data" },
      onUploadProgress: (evt) => {
        if (onProgress && evt.total) onProgress(Math.round((evt.loaded * 100) / evt.total));
      },
      timeout: 180_000,
    });
    return response.data ?? {};
  }

  // Link / metadata only
  const response = await api.post("/teacher/content", {
    title:       title.trim(),
    description: description.trim(),
    type,
    subjectId:   subjectId.trim(),
    classId:     classId.trim(),
    url:         url || file?.url || null,
  });
  return response.data ?? {};
};

/**
 * @returns {Promise<{
 *   success: boolean, queued: boolean, offline: boolean,
 *   content: object|null, data: object|null,
 *   results: Array<{ classId: string, className: string,
 *                    status: "uploaded"|"queued"|"failed", error?: string }>
 * }>}
 * Throws when nothing was uploaded or queued (every class refused); the error
 * carries `results` so the screen can say which class failed and why.
 */
export const uploadContent = async ({
  file,
  title,
  description  = "",
  subjectId,
  subjectName  = "",
  classIds,
  classNames   = [],
  contentType,
  teacherId,
  url          = "",
  onProgress,
}) => {
  const ids   = (Array.isArray(classIds) ? classIds : [classIds])
    .map((c) => String(c ?? "").trim());
  const names = Array.isArray(classNames) ? classNames : [classNames];
  // One entry per distinct class, in the order picked.
  const classes = [];
  ids.forEach((classId, i) => {
    if (classId && !classes.some((c) => c.classId === classId)) {
      classes.push({ classId, className: String(names[i] || "") });
    }
  });

  // ── Validate ───────────────────────────────────────────────────────────────
  const errors = validateUploadFields({ title, subjectId, classId: classes[0]?.classId || "", contentType });
  if (errors.length) {
    throw new Error(`Validation failed: ${errors.join("; ")}`);
  }

  const type = contentType.toLowerCase();

  const queueFor = (cls, withFile) => queueUpload({
    title, description, subjectId, subjectName,
    classId:    cls.classId,
    className:  cls.className,
    classIds:   [cls.classId],
    classNames: [cls.className],
    contentType: type, teacherId, url,
    file: withFile ? file : null,
  });

  const results = [];
  let firstContent = null, firstData = null, firstQueued = null;

  // ── Check connectivity ─────────────────────────────────────────────────────
  const net = await NetInfo.fetch();

  if (!net.isConnected) {
    // ── OFFLINE — queue one upload per class ─────────────────────────────────
    console.log(`[uploadContent] offline — queuing "${title}" for ${classes.length} class(es)`);
    for (const cls of classes) {
      const queued = await queueFor(cls, true);
      firstQueued = firstQueued || queued;
      results.push({ ...cls, status: "queued" });
    }
    return {
      success:  true,
      queued:   true,
      offline:  true,
      message:  "Upload queued — will upload automatically when online.",
      content:  firstQueued,
      data:     firstQueued,
      results,
    };
  }

  // ── ONLINE — one upload per class ──────────────────────────────────────────
  for (let i = 0; i < classes.length; i++) {
    const cls = classes[i];
    try {
      const data = await sendContentForClass({
        file, title, description, subjectId, classId: cls.classId, type, url,
        onProgress: (pct) => onProgress?.(Math.round(((i * 100) + pct) / classes.length)),
      });
      firstContent = firstContent || (data.content ? normaliseContentItem(data.content) : null);
      firstData    = firstData    || (data.data    ? normaliseContentItem(data.data)    : null);
      results.push({ ...cls, status: "uploaded" });
      onProgress?.(Math.round(((i + 1) * 100) / classes.length));
    } catch (err) {
      if (isNetworkFailure(err)) {
        // The connection went: this class and every one after it are queued
        // (a link-only upload queues without a file, as before).
        console.warn(`[uploadContent] network lost — queuing "${title}" for ${classes.length - i} class(es)`);
        for (const rest of classes.slice(i)) {
          const queued = await queueFor(rest, !!file?.uri);
          firstQueued = firstQueued || queued;
          results.push({ ...rest, status: "queued" });
        }
        break;
      }
      // A refusal for this class (not assigned, bad file…): reported, and the
      // other classes still go.
      const message = failureMessage(err);
      console.error(`[uploadContent] ${err.response?.status} for class ${cls.classId} — ${message}`);
      results.push({ ...cls, status: "failed", error: message });
    }
  }

  const uploaded = results.filter((r) => r.status === "uploaded").length;
  const queued   = results.filter((r) => r.status === "queued").length;

  if (!uploaded && !queued) {
    const err = new Error(results[0]?.error || "Upload failed");
    err.results = results;
    throw err;
  }

  return {
    success:  true,
    queued:   queued > 0,
    offline:  queued > 0,
    ...(queued > 0 ? { message: "Network lost — upload queued and will retry when online." } : {}),
    content:  firstContent || firstQueued,
    data:     firstData    || firstQueued,
    results,
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// DELETE CONTENT
// ─────────────────────────────────────────────────────────────────────────────

export const deleteContent = async (contentId) => {
  if (!contentId) throw new Error("contentId is required");

  // ── If it's a queued item (not yet on server) — remove from queue ──────────
  if (contentId.includes("-") && contentId.length < 40) {
    try {
      const db = await getDatabase();
      const queued = await db.getFirstAsync(
        `SELECT id FROM upload_queue WHERE id = ?`, [contentId]
      ).catch(() => null);

      if (queued) {
        await db.runAsync(
          `DELETE FROM upload_queue WHERE id = ?`, [contentId]
        );
        console.log(`[deleteContent] removed from queue: ${contentId}`);
        return { success: true, queued: true };
      }
    } catch { /* fall through to API */ }
  }

  // A delete is a plain JSON mutation, so it belongs on the shared outbox —
  // not in upload_queue, which exists for binary bodies. Queuing it here
  // means it inherits the outbox's idempotency key, backoff and the
  // pending-changes UI instead of needing its own drain loop.
  const queueDelete = async (reason) => {
    const { MutationQueue } = require("./mutationQueue.service");
    await MutationQueue.enqueue({
      entityKey: `content:${contentId}`,
      method: "DELETE",
      endpoint: `/teacher/content/${contentId}`,
      payload: { id: contentId },
    });
    console.log(`[deleteContent] ${reason} — queued delete for ${contentId}`);
    return { success: true, queued: true, offline: true };
  };

  // ── Check connectivity — queue delete when offline ─────────────────────────
  const net = await NetInfo.fetch();
  if (!net.isConnected) {
    try {
      return await queueDelete("offline");
    } catch (queueErr) {
      console.warn("[deleteContent] queue failed:", queueErr.message);
    }
  }

  try {
    const response = await api.delete(`/teacher/content/${contentId}`);
    return response.data;
  } catch (err) {
    const status  = err.response?.status;
    const message = err.response?.data?.error
      || err.response?.data?.message
      || err.message
      || "Delete failed";

    // ── Queue on network failure ─────────────────────────────────────────────
    if (!err.response || err.code === "ECONNABORTED") {
      try {
        return await queueDelete("network lost");
      } catch (queueErr) {
        console.warn("[deleteContent] queue failed:", queueErr.message);
      }
    }

    console.error(`[deleteContent] ${status ?? "NETWORK"} — ${message}`);
    throw new Error(message);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// UPDATE STATUS
// ─────────────────────────────────────────────────────────────────────────────

export const updateContentStatus = async (contentId, status) => {
  if (!contentId) throw new Error("contentId is required");

  const ALLOWED = ["active", "draft", "archived"];
  if (!ALLOWED.includes(status)) {
    throw new Error(`Invalid status "${status}". Must be one of: ${ALLOWED.join(", ")}`);
  }

  try {
    const response = await api.patch(`/teacher/content/${contentId}/status`, { status });
    return response.data;
  } catch (err) {
    const errStatus = err.response?.status;
    const message   = err.response?.data?.error
      || err.response?.data?.message
      || err.message
      || "Status update failed";
    console.error(`[updateContentStatus] ${errStatus ?? "NETWORK"} — ${message}`);
    throw new Error(message);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// DEFAULT EXPORT
// ─────────────────────────────────────────────────────────────────────────────

export default {
  getTeacherContent,
  getTeacherSubjectsForContent,
  getTeacherSubjectsForUpload,
  loadTeacherSubjectsForContent,
  loadTeacherSubjectsForContentLocal,
  uploadContent,
  deleteContent,
  updateContentStatus,
  getPendingUploads,
  getUploadQueueStats,
  processPendingUploads,
  cancelQueuedUpload,
  retryFailedUpload,
  normaliseContentItem,
  buildSummaryFromItems,
};