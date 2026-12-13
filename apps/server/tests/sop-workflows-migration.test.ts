import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectRoot } from "../src/config/index.js";
import { migrate } from "../src/db/migrate.js";
import {
  createScopedDatabase,
  runAsUser,
  SCOPED_TABLES,
} from "../src/db/scope.js";

const sourceMigrations = join(projectRoot, "apps/server/drizzle");
const workflowMigration = join(sourceMigrations, "0039_sop_workflows.sql");
const firstPublication = "2026-10-01T01:02:03.004Z";
const latestPublication = "2026-11-02T03:04:05.006Z";
const draftJson = '  { "name": "未发布修改", "nodes": [] }\n';
const draftOnlyJson = '{\n  "name": "仅草稿", "nodes": []\n}';
const firstDefinition = ' { "name": "第一版", "nodes": [] } ';
const latestDefinition = '{\n "name": "历史流程", "nodes": []\n}';
const publishedJson = ` { "version": 7, "publishedAt": "${latestPublication}", "definition": ${latestDefinition} }\n`;

interface WorkflowRow {
  id: string;
  user_id: number;
  status: string;
  version: number;
  draft_json: string;
  published_json: string | null;
  created_at: string;
  updated_at: string;
}

function seedLegacyData(db: Database.Database) {
  const insertUser = db.prepare(
    `INSERT INTO users(id,username,display_name,password_hash,password_salt,created_at,updated_at)
     VALUES (?, ?, ?, 'fixture-hash', 'fixture-salt', ?, ?)`,
  );
  for (const id of [1, 2, 3])
    insertUser.run(
      id,
      `owner-${id}`,
      `账号 ${id}`,
      firstPublication,
      firstPublication,
    );
  const insertTemplate = db.prepare(
    "INSERT INTO sop_templates(user_id,version,draft_json,published_json) VALUES (?,?,?,?)",
  );
  // The editable revision is independent of the last published revision.
  insertTemplate.run(1, 12, draftJson, publishedJson);
  insertTemplate.run(2, 4, draftOnlyJson, null);
  const insertHistory = db.prepare(
    "INSERT INTO sop_template_versions(user_id,version,published_at,definition_json) VALUES (?,?,?,?)",
  );
  insertHistory.run(1, 2, firstPublication, firstDefinition);
  insertHistory.run(1, 7, latestPublication, latestDefinition);
  // A history row need not have a template in the old schema.
  insertHistory.run(
    3,
    1,
    firstPublication,
    '{ "name": "孤立历史", "nodes": [] }',
  );

  const insertRun = db.prepare(
    `INSERT INTO sop_runs(id,user_id,version,status,document_json,created_at,updated_at)
     VALUES (?,1,? ,?, ?, ?, ?)`,
  );
  insertRun.run(
    11,
    5,
    "paused",
    ' { "id": 11, "definition": { "nodes": [] }, "legacy": true }\n',
    firstPublication,
    latestPublication,
  );
  insertRun.run(
    12,
    9,
    "completed",
    '{\n "id": 12, "events": [{ "reason": "保留原快照" }]\n}',
    latestPublication,
    latestPublication,
  );
  db.prepare(
    `INSERT INTO sop_submissions
     (run_id,user_id,node_id,revision,content,request_hash,idempotency_key,submission_json,response_json,created_at)
     VALUES (11,1,'scope',1,'原始成果','request-hash','submit-key',' { "raw": true } ','{ "response": 11 }',?)`,
  ).run(latestPublication);
  db.prepare(
    `INSERT INTO sop_feedback
     (user_id,run_id,sop_version,node_id,type,reason,context,source_event_type,source_event_reason,source_event_created_at,created_at)
     VALUES (1,11,2,'scope','repeat','原始反馈','历史上下文','return','返回原因',?,?)`,
  ).run(firstPublication, latestPublication);
  db.prepare(
    `INSERT INTO sop_harness_bindings
     (id,user_id,name,scope,token_hash,created_at,expires_at,last_used_at)
     VALUES (21,1,'历史 Harness','sop:execute','binding-hash',?,'2099-01-01T00:00:00.000Z',?)`,
  ).run(firstPublication, latestPublication);
  const insertGrant = db.prepare(
    `INSERT INTO sop_execution_grants
     (token_hash,run_id,user_id,expires_at,revoked_at,created_at,harness_binding_id)
     VALUES (?,11,1,'2099-01-01T00:00:00.000Z',?,?,?)`,
  );
  insertGrant.run("web-grant-hash", firstPublication, firstPublication, null);
  insertGrant.run("harness-grant-hash", null, latestPublication, 21);
  for (const table of [
    "sop_harness_start_idempotency",
    "sop_harness_resume_idempotency",
  ])
    db.prepare(
      `INSERT INTO ${table}(binding_id,user_id,idempotency_key,request_hash,run_id,created_at)
       VALUES (21,1,?,'idempotent-request-hash',11,?)`,
    ).run(`legacy-${table}`, latestPublication);
}

function snapshotLegacyDatabase(db: Database.Database) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name",
    )
    .all() as { name: string }[];
  return {
    rows: Object.fromEntries(
      tables.map(({ name }) => [
        name,
        db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all(),
      ]),
    ),
    schema: db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND tbl_name <> 'schema_migrations' ORDER BY type,name",
      )
      .all(),
  };
}

describe("SOP account-scoped workflow migration", () => {
  let directory: string;
  let migrationsDir: string;
  let db: Database.Database;
  let legacy: ReturnType<typeof snapshotLegacyDatabase>;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "superpm-sop-workflows-migration-"));
    const oldMigrations = join(directory, "migrations");
    migrationsDir = oldMigrations;
    mkdirSync(oldMigrations);
    for (const file of readdirSync(sourceMigrations).filter(
      (name) => /^\d+_.*\.sql$/.test(name) && Number(name.split("_")[0]) <= 38,
    ))
      copyFileSync(join(sourceMigrations, file), join(oldMigrations, file));
    db = new Database(join(directory, "pre-0039.sqlite"));
    migrate(db, oldMigrations);
    expect(
      db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get(),
    ).toEqual({ version: 38 });
    seedLegacyData(db);
    legacy = snapshotLegacyDatabase(db);
  });

  afterEach(() => {
    db?.close();
    if (directory)
      rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  function upgrade() {
    // Keep this historical migration test pinned to 0039 as later schemas are added.
    copyFileSync(
      workflowMigration,
      join(migrationsDir, "0039_sop_workflows.sql"),
    );
    migrate(db, migrationsDir);
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('sop_workflows','sop_workflow_versions') ORDER BY name",
        )
        .all(),
    ).toEqual([{ name: "sop_workflow_versions" }, { name: "sop_workflows" }]);
  }

  function expectLegacyUnchanged() {
    for (const [table, rows] of Object.entries(legacy.rows))
      expect(
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
        table,
      ).toEqual(rows);
    const oldSchema = db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND tbl_name <> 'schema_migrations' AND tbl_name NOT IN ('sop_workflows','sop_workflow_versions') ORDER BY type,name",
      )
      .all();
    expect(oldSchema).toEqual(legacy.schema);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  }

  it("backfills only template owners, preserves revisions and JSON verbatim, and leaves every legacy row and schema unchanged", () => {
    const startedAt = Date.now();
    upgrade();
    const finishedAt = Date.now();
    const workflows = db
      .prepare("SELECT * FROM sop_workflows ORDER BY user_id")
      .all() as WorkflowRow[];
    expect(workflows).toHaveLength(2);
    expect(workflows[0]).toEqual({
      id: "legacy-1",
      user_id: 1,
      status: "active",
      version: 12,
      draft_json: draftJson,
      published_json: publishedJson,
      created_at: latestPublication,
      updated_at: latestPublication,
    });
    expect(workflows[1]).toMatchObject({
      id: "legacy-2",
      user_id: 2,
      status: "active",
      version: 4,
      draft_json: draftOnlyJson,
      published_json: null,
    });
    expect(workflows[1].created_at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
    expect(workflows[1].updated_at).toBe(workflows[1].created_at);
    expect(Date.parse(workflows[1].created_at)).toBeGreaterThanOrEqual(
      startedAt,
    );
    expect(Date.parse(workflows[1].created_at)).toBeLessThanOrEqual(finishedAt);
    expect(
      db
        .prepare("SELECT * FROM sop_workflow_versions ORDER BY user_id,version")
        .all(),
    ).toEqual([
      {
        user_id: 1,
        workflow_id: "legacy-1",
        version: 2,
        published_at: firstPublication,
        definition_json: firstDefinition,
      },
      {
        user_id: 1,
        workflow_id: "legacy-1",
        version: 7,
        published_at: latestPublication,
        definition_json: latestDefinition,
      },
    ]);
    expectLegacyUnchanged();
  });

  it("replays raw SQL twice without overwriting destination edits or duplicating legacy history", () => {
    upgrade();
    db.prepare(
      "UPDATE sop_workflows SET draft_json=?,published_json=?,status='inactive',version=20,updated_at=? WHERE id='legacy-1'",
    ).run(
      ' { "name": "迁移后的编辑", "nodes": [] } ',
      '{ "version": 19 }',
      "2026-12-12T12:00:00.000Z",
    );
    db.prepare(
      "INSERT INTO sop_workflows(id,user_id,status,version,draft_json,published_json,created_at,updated_at) VALUES (?,3,'active',1,'{}',NULL,?,?)",
    ).run(randomUUID(), latestPublication, latestPublication);
    const destination = db
      .prepare("SELECT * FROM sop_workflows ORDER BY id")
      .all();
    const history = db
      .prepare(
        "SELECT * FROM sop_workflow_versions ORDER BY user_id,workflow_id,version",
      )
      .all();
    const sql = readFileSync(workflowMigration, "utf8");
    db.exec(sql);
    db.exec(sql);
    migrate(db, migrationsDir);
    expect(db.prepare("SELECT * FROM sop_workflows ORDER BY id").all()).toEqual(
      destination,
    );
    expect(
      db
        .prepare(
          "SELECT * FROM sop_workflow_versions ORDER BY user_id,workflow_id,version",
        )
        .all(),
    ).toEqual(history);
    expect(
      db.prepare("SELECT id FROM sop_workflows WHERE id='legacy-3'").get(),
    ).toBeUndefined();
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM schema_migrations WHERE version=39",
        )
        .get(),
    ).toEqual({ count: 1 });
    expectLegacyUnchanged();
  });

  it("requires an owner, valid status, positive draft revision, and valid JSON while accepting UUID workflow IDs", () => {
    upgrade();
    const insert = db.prepare(
      "INSERT INTO sop_workflows(id,user_id,status,version,draft_json,published_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    );
    const values: unknown[] = [
      randomUUID(),
      3,
      "active",
      1,
      "{}",
      null,
      latestPublication,
      latestPublication,
    ];
    insert.run(...values);
    const invalid = (column: number, value: unknown) => {
      const row = [...values];
      row[0] = randomUUID();
      row[column] = value;
      return () => insert.run(...row);
    };
    expect(invalid(0, null)).toThrow(/NOT NULL constraint failed/);
    expect(invalid(1, null)).toThrow(/NOT NULL constraint failed/);
    expect(invalid(1, 999)).toThrow(/FOREIGN KEY constraint failed/);
    expect(invalid(2, "deleted")).toThrow(/CHECK constraint failed/);
    expect(invalid(3, 0)).toThrow(/CHECK constraint failed/);
    expect(invalid(4, null)).toThrow(/NOT NULL constraint failed/);
    expect(invalid(4, "invalid JSON")).toThrow(/CHECK constraint failed/);
    expect(invalid(5, "invalid JSON")).toThrow(/CHECK constraint failed/);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("binds history to the workflow owner and rejects invalid, duplicate, updated or deleted snapshots", () => {
    upgrade();
    const insert = db.prepare(
      "INSERT INTO sop_workflow_versions(user_id,workflow_id,version,published_at,definition_json) VALUES (?,?,?,?,?)",
    );
    expect(() => insert.run(2, "legacy-1", 1, latestPublication, "{}")).toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(() => insert.run(1, "missing", 1, latestPublication, "{}")).toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(() => insert.run(2, "legacy-2", 0, latestPublication, "{}")).toThrow(
      /CHECK constraint failed/,
    );
    expect(() =>
      insert.run(2, "legacy-2", 1, latestPublication, "invalid JSON"),
    ).toThrow(/CHECK constraint failed/);
    insert.run(2, "legacy-2", 1, latestPublication, "{}");
    expect(() => insert.run(2, "legacy-2", 1, latestPublication, "{}")).toThrow(
      /UNIQUE constraint failed/,
    );
    const history = db
      .prepare("SELECT * FROM sop_workflow_versions ORDER BY user_id,version")
      .all();
    expect(() =>
      db.prepare("UPDATE sop_workflow_versions SET definition_json='{}'").run(),
    ).toThrow(/workflow versions are immutable/);
    expect(() =>
      db.prepare("UPDATE sop_workflow_versions SET version=version+1").run(),
    ).toThrow(/workflow versions are immutable/);
    expect(() => db.prepare("DELETE FROM sop_workflow_versions").run()).toThrow(
      /workflow versions are immutable/,
    );
    expect(
      db
        .prepare("SELECT * FROM sop_workflow_versions ORDER BY user_id,version")
        .all(),
    ).toEqual(history);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("scopes both new tables to the current account for reads and draft writes", () => {
    upgrade();
    expect(SCOPED_TABLES.has("sop_workflows")).toBe(true);
    expect(SCOPED_TABLES.has("sop_workflow_versions")).toBe(true);
    const scoped = createScopedDatabase(db);
    for (const userId of [1, 2, 3])
      runAsUser({ userId, isAdmin: false }, () => {
        expect(scoped.prepare("SELECT id FROM sop_workflows").all()).toEqual(
          userId === 3 ? [] : [{ id: `legacy-${userId}` }],
        );
        expect(
          scoped
            .prepare(
              "SELECT workflow_id,version FROM sop_workflow_versions ORDER BY version",
            )
            .all(),
        ).toEqual(
          userId === 1
            ? [
                { workflow_id: "legacy-1", version: 2 },
                { workflow_id: "legacy-1", version: 7 },
              ]
            : [],
        );
      });
    runAsUser({ userId: 2, isAdmin: false }, () => {
      expect(
        scoped
          .prepare("UPDATE sop_workflows SET version=version+1 WHERE id=?")
          .run("legacy-1").changes,
      ).toBe(0);
      scoped
        .prepare(
          "INSERT INTO sop_workflows(id,status,version,draft_json,created_at,updated_at) VALUES (?,'active',1,'{}',?,?)",
        )
        .run("new-owner-2", latestPublication, latestPublication);
    });
    expect(
      db
        .prepare("SELECT user_id FROM sop_workflows WHERE id='new-owner-2'")
        .get(),
    ).toEqual({ user_id: 2 });
    expectLegacyUnchanged();
  });

  it("skips history when a preexisting legacy destination ID belongs to another owner", () => {
    db.exec(`CREATE TABLE sop_workflows (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL, version INTEGER NOT NULL, draft_json TEXT NOT NULL,
      published_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(id,user_id)
    )`);
    db.prepare(
      "INSERT INTO sop_workflows VALUES ('legacy-1',2,'inactive',99,'{}',NULL,?,?)",
    ).run(firstPublication, firstPublication);
    upgrade();
    expect(
      db
        .prepare(
          "SELECT user_id,version,status FROM sop_workflows WHERE id='legacy-1'",
        )
        .get(),
    ).toEqual({ user_id: 2, version: 99, status: "inactive" });
    expect(db.prepare("SELECT * FROM sop_workflow_versions").all()).toEqual([]);
    expectLegacyUnchanged();
  });

  it.each(["initial migration", "raw SQL replay"])(
    "skips orphan history without a source template during %s even with a matching destination",
    (stage) => {
      if (stage === "initial migration")
        db.exec(`CREATE TABLE sop_workflows (
          id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
          status TEXT NOT NULL, version INTEGER NOT NULL, draft_json TEXT NOT NULL,
          published_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          UNIQUE(id,user_id)
        )`);
      else upgrade();
      db.prepare(
        "INSERT INTO sop_workflows VALUES ('legacy-3',3,'inactive',55,'{}',NULL,?,?)",
      ).run(firstPublication, firstPublication);
      const destination = db
        .prepare("SELECT * FROM sop_workflows WHERE id='legacy-3'")
        .get();

      if (stage === "initial migration") upgrade();
      else {
        const sql = readFileSync(workflowMigration, "utf8");
        db.exec(sql);
        db.exec(sql);
      }

      expect(
        db.prepare("SELECT * FROM sop_workflow_versions WHERE user_id=3").all(),
      ).toEqual([]);
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM sop_workflow_versions").get(),
      ).toEqual({ count: 2 });
      expect(
        db.prepare("SELECT * FROM sop_workflows WHERE id='legacy-3'").get(),
      ).toEqual(destination);
      expectLegacyUnchanged();
    },
  );
});
