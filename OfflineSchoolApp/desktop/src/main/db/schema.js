// desktop/src/main/db/schema.js
"use strict";

/**
 * The local database, and how it gets from one version to the next.
 *
 * ── Why one table instead of sixty ────────────────────────────────────────
 *
 * The server has around sixty Mongoose models. Mirroring each as a SQLite table
 * would mean sixty schemas kept in step with sixty others by hand, and every
 * backend field addition becoming a desktop migration — a maintenance debt that
 * comes due on the day somebody forgets, which is silently, as a missing column
 * in one screen.
 *
 * So documents are stored as they arrive: JSON, keyed by (collection, id), with
 * the handful of fields the app FILTERS by lifted into real columns and
 * expression indexes for the rest. SQLite's JSON1 functions query inside the
 * payload, so a new backend field needs no migration here at all — it simply
 * arrives and is readable.
 *
 * The cost is honest: no foreign keys between documents, and no column-level
 * type checking. Neither is a loss, because the server owns validation and this
 * database is a MIRROR — it must be able to hold whatever the server sends,
 * including shapes written by a newer version of the server than this desktop
 * build knows about. A stricter local schema would reject exactly that, and
 * refusing to store a record you have been given is a worse failure than
 * storing one you do not fully understand.
 *
 * ── Why these pragmas ────────────────────────────────────────────────────
 *
 * WAL, so a long read (an arrears report over the whole school) does not block
 * a write (the bursar taking the next payment at the counter).
 *
 * synchronous=FULL, which is slower than the usual advice and correct here.
 * With WAL and synchronous=NORMAL, SQLite may not have flushed the last commits
 * when the machine loses power — and the machine losing power is not a rare
 * event in the schools this is for. FULL means a payment the bursar was told was
 * recorded is on the disk before they are told. The cost is a few milliseconds
 * per transaction, against a receipt the school cannot reproduce.
 */

const PRAGMAS = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA synchronous  = FULL",
  "PRAGMA foreign_keys = ON",
  // A blocked write waits rather than throwing SQLITE_BUSY at the UI. Five
  // seconds is far longer than any transaction here takes, so hitting it means
  // something is genuinely wrong rather than merely contended.
  "PRAGMA busy_timeout = 5000",
];

/**
 * Migrations, in order. Append only; never edit one that has shipped.
 *
 * Each is applied inside a transaction and recorded, so a half-applied
 * migration cannot exist — the school's data is not somewhere to discover that
 * a schema change stopped halfway.
 */
const MIGRATIONS = [
  {
    version: 1,
    name:    "documents, sync cursors and the outbox",
    up: `
      -- ── The mirror ────────────────────────────────────────────────────────
      CREATE TABLE docs (
        collection  TEXT NOT NULL,
        id          TEXT NOT NULL,

        -- Lifted out of the JSON because they are what sync and every query
        -- filter on, and because an index on a real column is cheaper to reason
        -- about than one on an expression.
        school_id   TEXT,
        updated_at  TEXT,          -- ISO 8601, as the server sends it
        deleted_at  TEXT,          -- soft delete, matching the server's model

        -- What the server sent, unaltered. The reason a newer server can add a
        -- field without this build needing to change.
        json        TEXT NOT NULL,

        -- Set when this row was written locally and has not yet been confirmed
        -- by the server. The UI shows these as pending rather than settled.
        pending     INTEGER NOT NULL DEFAULT 0,

        PRIMARY KEY (collection, id)
      );

      CREATE INDEX idx_docs_school   ON docs(collection, school_id) WHERE deleted_at IS NULL;
      CREATE INDEX idx_docs_updated  ON docs(collection, updated_at);
      CREATE INDEX idx_docs_pending  ON docs(pending) WHERE pending = 1;

      -- ── Where each collection has been synced up to ───────────────────────
      --
      -- Per collection rather than one global cursor: they are pulled
      -- independently, a large one may be interrupted, and a single cursor
      -- would either re-pull everything or skip what it never received.
      CREATE TABLE sync_state (
        collection   TEXT PRIMARY KEY,
        cursor       TEXT,            -- highest updated_at successfully stored
        last_pull_at TEXT,
        last_error   TEXT
      );

      -- ── Writes waiting to reach the server ────────────────────────────────
      --
      -- Queued HTTP REQUESTS, not a bespoke mutation format. That is the load
      -- bearing decision in this whole design: replaying the exact request the
      -- UI made means every server-side guard, validation rule, capability
      -- check and approval threshold runs the same way it would have online.
      -- A custom mutation format would need its own server endpoint, and that
      -- endpoint would be a second, weaker door into the same data.
      CREATE TABLE outbox (
        -- Preserves the user's operation order. A payment that references a
        -- student created moments earlier has to arrive after it; a permanent
        -- refusal may be passed only by writes with no matching dependency.
        seq         INTEGER PRIMARY KEY AUTOINCREMENT,

        -- Sent as Idempotency-Key, so backend/middleware/idempotency.js answers
        -- a repeat with the response it already gave rather than acting twice.
        --
        -- It identifies ONE OPERATION, not one document. Storing the document id
        -- here — which this did at first — breaks both halves of the job: the
        -- server scopes stored responses by (key, userId) and ignores the path,
        -- so an edit would receive the CREATE's stored response; and the unique
        -- constraint below made a second write to the same document look like a
        -- duplicate and get dropped. See add() in outbox.js.
        idem_key    TEXT NOT NULL UNIQUE,

        method      TEXT NOT NULL,
        path        TEXT NOT NULL,
        body        TEXT,

        -- Which document this request created or changed, so the mirror row can
        -- be reconciled with the server's answer when it lands.
        collection  TEXT,
        doc_id      TEXT,

        created_at  TEXT NOT NULL,
        attempts    INTEGER NOT NULL DEFAULT 0,
        next_try_at TEXT,
        last_error  TEXT,
        last_status INTEGER,

        -- pending  → waiting its turn
        -- blocked  → the server refused it in a way retrying will not fix.
        --            Dependent writes stay held; unrelated writes may pass.
        status      TEXT NOT NULL DEFAULT 'pending'
      );

      CREATE INDEX idx_outbox_status ON outbox(status, seq);

      -- ── This installation ─────────────────────────────────────────────────
      CREATE TABLE meta (
        key   TEXT PRIMARY KEY,
        value TEXT
      );
    `,
  },
];

MIGRATIONS.push({
  version: 2,
  name:    "separate replay identity from double-submit identity",
  /**
   * ── Why a second column ──────────────────────────────────────────────────
   *
   * idem_key was doing two incompatible jobs. It was set to the document id, and
   * being UNIQUE it also served as the guard against a form submitted twice.
   *
   * Both jobs were done wrongly by one value. A queued edit to a document that
   * already had a queued create hit the unique constraint, was reported as a
   * duplicate and was DISCARDED — somebody's change disappeared with the UI
   * showing it applied. And had it reached the server, the idempotency
   * middleware scopes stored responses by (key, userId) without the path, so the
   * edit would have been answered with the create's response.
   *
   * So: idem_key identifies an operation and is unique per queued request, while
   * dedupe_key identifies an INTENT and is supplied only where resubmitting the
   * same intent should be ignored — a create from a double-clicked button. It is
   * checked against entries still queued, so the same intent is legitimately
   * repeatable later.
   */
  up: `
    ALTER TABLE outbox ADD COLUMN dedupe_key TEXT;

    -- Not unique: the same intent may recur once the earlier one has drained,
    -- which is a person doing the same thing twice on purpose.
    CREATE INDEX IF NOT EXISTS outbox_dedupe ON outbox(dedupe_key)
      WHERE dedupe_key IS NOT NULL;
  `,
});

MIGRATIONS.push({
  version: 3,
  name:    "one request may have changed more than one row",
  /**
   * ── Why the queue has to know ────────────────────────────────────────────
   *
   * Most writes change one document, and the outbox recorded exactly that: a
   * collection and a doc_id, which the engine settles when the server accepts
   * the request.
   *
   * Reversing a payment changes two. It appends a row with the opposite sign AND
   * stamps the original with reversedById, because that stamp is what stops the
   * same payment being reversed a second time — the endpoint answers 409
   * ALREADY_REVERSED, and a 409 stops this queue and waits for a person.
   *
   * Writing the second row without recording it here would leave it pending for
   * ever. Nothing would settle it, and a pending row is deliberately never
   * overwritten by the server — that rule is what stops a sync erasing what
   * somebody typed. So the original payment would sit in the mirror, marked
   * unsent, disagreeing with the server forever, and the disagreement would be
   * reported on the sync screen as a document held back.
   *
   * Hence this column: the rows BESIDES the primary that this request wrote, so
   * every one of them is settled together when it lands.
   */
  up: `
    ALTER TABLE outbox ADD COLUMN extra_docs TEXT;
  `,
});

MIGRATIONS.push({
  version: 4,
  name:    "the outbox remembers who queued each request",
  /**
   * The queue replays requests with whatever token the renderer holds NOW. It
   * held no record of who had queued them, so a bursar who signed out with
   * three payments waiting, and a colleague who then signed in on the same
   * machine, would have those payments sent under the colleague's account —
   * the server would take them as the colleague's, and if the colleague's
   * capabilities differed, refuse them as the colleague's.
   *
   * The engine now sends only the signed-in account's rows and leaves the
   * rest exactly where they are until that account is back. NULL is a row
   * from before this column existed; it is sent as it always was.
   */
  up: `
    ALTER TABLE outbox ADD COLUMN user_id TEXT;
  `,
});

MIGRATIONS.push({
  version: 5,
  name:    "a pending row remembers the server's version under it",
  /**
   * Discarding a refused EDIT used to delete the row. For a record that
   * already existed that is wrong twice over: the record vanishes from every
   * screen, and the pull never brings it back, because the cursor is already
   * past the server's copy. Only a refused CREATE should leave nothing behind.
   *
   * So when a row goes pending, the version it replaced is kept beside it:
   *
   *   base_state NULL  unknown — a row written pending before this migration
   *              0     there was no server copy: a local create
   *              1     base_json is the last version the server confirmed
   *
   * A discard puts base_json back (or removes a create). A write the server
   * accepts while a later one for the same row is still queued updates
   * base_json to the server's answer, so the version restored is the newest
   * the server holds, not the one from before the first edit.
   */
  up: `
    ALTER TABLE docs ADD COLUMN base_json TEXT;
    ALTER TABLE docs ADD COLUMN base_state INTEGER;
  `,
});

MIGRATIONS.push({
  version: 6,
  name:    "retain outbox failure codes for conflict handling",
  up: `
    ALTER TABLE outbox ADD COLUMN last_code TEXT;
  `,
});

MIGRATIONS.push({
  version: 7,
  name:    "retain the server version expected by queued updates",
  up: `
    ALTER TABLE outbox ADD COLUMN if_match TEXT;

    UPDATE outbox
    SET if_match = (
      SELECT json_extract(d.base_json, '$.updatedAt')
      FROM docs d
      WHERE d.collection = outbox.collection
        AND d.id = outbox.doc_id
        AND d.pending = 1
        AND d.base_state = 1
    )
    WHERE method IN ('PUT', 'PATCH', 'DELETE')
      AND collection IS NOT NULL
      AND doc_id IS NOT NULL
      AND (
        (method = 'PUT' AND path IN (
          '/api/admin/school-info',
          '/api/admin/settings/grading',
          '/api/admin/settings/id-card'
        ))
        OR (method = 'PUT' AND (
          path LIKE '/api/admin/classes/%'
          OR path LIKE '/api/admin/subjects/%'
        ))
        OR (method = 'PUT' AND path LIKE '/api/academic-structure/%/%')
        OR (method IN ('PUT', 'DELETE')
          AND path LIKE '/api/exams/%'
          AND path NOT LIKE '/api/exams/%/%')
        OR (method = 'PATCH' AND path LIKE '/api/exams/%/status')
        OR (method = 'PUT' AND path LIKE '/api/exams/%/subjects/%')
        OR (method = 'PATCH' AND (
          path LIKE '/api/fees/structures/%/activate'
          OR path LIKE '/api/fees/structures/%/deactivate'
        ))
        OR (method = 'PUT' AND path LIKE '/api/templates/%'
          AND path NOT LIKE '/api/templates/%/%'
          AND path <> '/api/templates/layout')
        OR (method = 'PATCH' AND path LIKE '/api/templates/%/default')
        OR (method = 'DELETE' AND path LIKE '/api/templates/%'
          AND path NOT LIKE '/api/templates/%/%')
        OR (method IN ('PUT', 'DELETE') AND path LIKE '/api/admin/timetable/%'
          AND path NOT LIKE '/api/admin/timetable/%/%')
      )
      AND EXISTS (
        SELECT 1
        FROM docs d
        WHERE d.collection = outbox.collection
          AND d.id = outbox.doc_id
          AND d.pending = 1
          AND d.base_state = 1
          AND json_extract(d.base_json, '$.updatedAt') IS NOT NULL
      );
  `,
});

MIGRATIONS.push({
  version: 8,
  name:    "isolate the local mirror by server",
  up: `
    ALTER TABLE docs RENAME TO docs_before_server_scope;

    CREATE TABLE docs_store (
      server_url  TEXT NOT NULL,
      collection  TEXT NOT NULL,
      id          TEXT NOT NULL,
      school_id   TEXT,
      updated_at  TEXT,
      deleted_at  TEXT,
      json        TEXT NOT NULL,
      pending     INTEGER NOT NULL DEFAULT 0,
      base_json   TEXT,
      base_state  INTEGER,
      PRIMARY KEY (server_url, collection, id)
    );

    INSERT INTO docs_store
      (server_url, collection, id, school_id, updated_at, deleted_at, json, pending, base_json, base_state)
    SELECT
      COALESCE((SELECT value FROM meta WHERE key = 'serverUrl'), ''),
      collection, id, school_id, updated_at, deleted_at, json, pending, base_json, base_state
    FROM docs_before_server_scope;

    DROP TABLE docs_before_server_scope;

    CREATE INDEX idx_docs_school ON docs_store(collection, school_id) WHERE deleted_at IS NULL;
    CREATE INDEX idx_docs_updated ON docs_store(collection, updated_at);
    CREATE INDEX idx_docs_pending ON docs_store(pending) WHERE pending = 1;
  `,
});

MIGRATIONS.push({
  version: 9,
  name:    "pin queued requests to their server",
  up: `
    ALTER TABLE outbox ADD COLUMN server_url TEXT;

    UPDATE outbox
    SET server_url = (SELECT value FROM meta WHERE key = 'serverUrl')
    WHERE server_url IS NULL
      AND EXISTS (SELECT 1 FROM meta WHERE key = 'serverUrl');
  `,
});

const SCHEMA_VERSION =MIGRATIONS[MIGRATIONS.length - 1].version;

module.exports = { PRAGMAS, MIGRATIONS, SCHEMA_VERSION };
