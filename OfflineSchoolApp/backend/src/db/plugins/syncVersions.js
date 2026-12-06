// backend/src/db/plugins/syncVersions.js
"use strict";

/**
 * Every version-checked row a write request changed, in its answer.
 *
 *   schema.plugin(syncVersions, { entity: "examSubject" });   // the model
 *   app.use("/api", syncVersions.middleware);                 // server.js
 *
 * The desktop queues updates to these rows with If-Match: the updatedAt it last
 * saw (docs/11-conflict-resolution.md). Many writes change OTHER such rows as a
 * side effect — marks update their exam subject's status, a coefficient change
 * updates every exam subject of the subject, a new default template clears the
 * old one, approval thresholds are stored on the school. A later queued edit to
 * one of those rows still carries the version from before, so this machine's own
 * edit came back 412 VERSION_CONFLICT and held the outbox.
 *
 * So the request is tracked (AsyncLocalStorage), every row of a model with this
 * plugin whose updatedAt MOVED during it is recorded, and a successful JSON
 * answer to a write carries them:
 *
 *   syncVersions: [{ collection, _id, updatedAt }]
 *
 * which desktop/src/main/sync/engine.js rebases its queued edits onto. Only rows
 * whose version actually moved are listed: one the update matched but did not
 * change keeps its old version, so a real conflict from another machine is not
 * hidden.
 *
 * Covered: save(), updateOne, updateMany, findOneAndUpdate (findByIdAndUpdate),
 * replaceOne. Not covered: Model.collection (the raw driver) and bulkWrite.
 * Outside a request (scripts, boot jobs) nothing is recorded.
 *
 * `entity` is the model's DESKTOP COLLECTION name (config/syncFeed.js).
 */

const { AsyncLocalStorage } = require("async_hooks");

const als = new AsyncLocalStorage();

/** Most rows one answer lists; a cascade past this is rare and still correct, just not rebased. */
const MAX_LISTED = 1000;

const iso = (value) => {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

function record(entity, rows, before = null) {
  const store = als.getStore();
  if (!store) return;
  for (const row of rows) {
    if (!row?._id) continue;
    const updatedAt = iso(row.updatedAt);
    if (!updatedAt) continue;
    const id = String(row._id);
    if (before && before.get(id) === updatedAt) continue;   // matched, not changed
    store.set(`${entity}:${id}`, { collection: entity, _id: id, updatedAt });
  }
}

const UPDATES = ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne"];

function syncVersions(schema, { entity } = {}) {
  if (!entity) throw new Error("syncVersions: entity is required");

  schema.pre(UPDATES, { document: false, query: true }, async function () {
    if (!als.getStore()) return;
    const single = this.op !== "updateMany";
    const session = this.getOptions()?.session ?? null;
    const q = this.model.find(this.getFilter()).select("_id updatedAt").lean();
    if (session) q.session(session);
    if (single) q.sort(this.getOptions()?.sort || {}).limit(1);
    const rows = await q;
    this._syncVersionsBefore = new Map(rows.map((r) => [String(r._id), iso(r.updatedAt)]));
  });

  schema.post(UPDATES, { document: false, query: true }, async function (result) {
    const before = this._syncVersionsBefore;
    if (!before || !als.getStore()) return;
    const ids = [...before.keys()];
    if (result?.upsertedId) ids.push(String(result.upsertedId));
    if (result && result._id && !ids.includes(String(result._id))) ids.push(String(result._id));
    if (!ids.length) return;
    const session = this.getOptions()?.session ?? null;
    const q = this.model.find({ _id: { $in: ids } }).select("_id updatedAt").lean();
    if (session) q.session(session);
    record(entity, await q, before);
  });

  // A save that changed nothing keeps the old version: not listed.
  schema.pre("save", function () {
    this.$locals.syncVersionsChanged = this.isNew || this.isModified();
  });
  schema.post("save", function (doc) {
    if (doc.$locals?.syncVersionsChanged) record(entity, [doc]);
  });
}

/**
 * Track one write request, and add what it changed to its JSON answer.
 * Mounted after middleware/idempotency, so this wrapper runs first and a
 * replayed answer carries the versions too.
 */
syncVersions.middleware = (req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  const store = new Map();
  const send = res.json.bind(res);
  res.json = (body) => {
    const ok = (res.statusCode || 200) < 400;
    if (ok && store.size && body && typeof body === "object" && !Array.isArray(body) && !body.syncVersions) {
      body = { ...body, syncVersions: [...store.values()].slice(0, MAX_LISTED) };
    }
    return send(body);
  };
  return als.run(store, next);
};

syncVersions.MAX_LISTED = MAX_LISTED;
module.exports = syncVersions;
