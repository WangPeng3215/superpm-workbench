import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/migrate.js";
import { AuthService } from "../src/services/auth.js";

describe("SOP Harness grant migration constraints", () => {
  let db: Database.Database | undefined;

  afterEach(() => db?.close());

  it("keeps resume idempotency records owner-bound, unique and immutable", () => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    migrate(db);
    const auth = new AuthService(db);
    auth.ensureSeed();
    auth.register({
      username: "second",
      password: "secret123",
      displayName: "第二账号",
    });
    const bindingId = Number(
      db
        .prepare(
          "INSERT INTO sop_harness_bindings(user_id,name,scope,token_hash,created_at,expires_at) VALUES (1,'Harness','sop:execute','resume-hash','now','2099-01-01')",
        )
        .run().lastInsertRowid,
    );
    const insertRun = db.prepare(
      "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (?,1,'paused','{}','now','now')",
    );
    const ownRunId = Number(insertRun.run(1).lastInsertRowid);
    const otherRunId = Number(insertRun.run(2).lastInsertRowid);
    const insert = db.prepare(
      "INSERT INTO sop_harness_resume_idempotency(binding_id,user_id,idempotency_key,request_hash,run_id,created_at) VALUES (?,?,?,'request-hash',?,'now')",
    );
    expect(() =>
      insert.run(bindingId, 2, "wrong-binding-owner", otherRunId),
    ).toThrow(/FOREIGN KEY constraint failed/);
    expect(() =>
      insert.run(bindingId, 1, "wrong-run-owner", otherRunId),
    ).toThrow(/FOREIGN KEY constraint failed/);
    insert.run(bindingId, 1, "resume-record-001", ownRunId);
    expect(() =>
      insert.run(bindingId, 1, "resume-record-001", ownRunId),
    ).toThrow(/UNIQUE constraint failed/);
    expect(() =>
      db!
        .prepare(
          "UPDATE sop_harness_resume_idempotency SET request_hash='changed'",
        )
        .run(),
    ).toThrow(/idempotency records are immutable/);
    expect(() =>
      db!.prepare("DELETE FROM sop_harness_resume_idempotency").run(),
    ).toThrow(/idempotency records are immutable/);
  });

  it("adds independent binding permissions and owner-bound memory sync operations", () => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    const priorMigrations = mkdtempSync(
      join(tmpdir(), "superpm-sop-schema41-"),
    );
    try {
      const migrationSource = fileURLToPath(
        new URL("../drizzle/", import.meta.url),
      );
      for (const file of readdirSync(migrationSource))
        if (/^\d+_.*\.sql$/.test(file) && Number(file.split("_")[0]) <= 41)
          copyFileSync(
            join(migrationSource, file),
            join(priorMigrations, file),
          );
      migrate(db, priorMigrations);
      const auth = new AuthService(db);
      auth.ensureSeed();
      auth.register({
        username: "second",
        password: "secret123",
        displayName: "第二账号",
      });
      const bindingId = Number(
        db
          .prepare(
            "INSERT INTO sop_harness_bindings(user_id,name,scope,token_hash,created_at,expires_at) VALUES (1,'Harness','sop:execute','sync-hash','now','2099-01-01')",
          )
          .run().lastInsertRowid,
      );
      const runId = Number(
        db
          .prepare(
            `INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at)
             VALUES (1,1,'active','{\"legacy\":true}','now','now')`,
          )
          .run().lastInsertRowid,
      );
      db.prepare(
        "INSERT INTO sop_harness_start_idempotency(binding_id,user_id,idempotency_key,request_hash,run_id,created_at) VALUES (?,1,'legacy-start-001','legacy-hash',?,'now')",
      ).run(bindingId, runId);

      migrate(db);
      const binding = db
        .prepare(
          "SELECT can_execute,can_read_requirements,can_sync_memory FROM sop_harness_bindings WHERE id=?",
        )
        .get(bindingId) as Record<string, number>;
      expect(binding).toEqual({
        can_execute: 1,
        can_read_requirements: 0,
        can_sync_memory: 0,
      });
      expect(
        db.prepare("SELECT document_json FROM sop_runs WHERE id=?").get(runId),
      ).toEqual({ document_json: '{"legacy":true}' });
      expect(
        db
          .prepare(
            "SELECT request_hash,run_id FROM sop_harness_start_idempotency WHERE idempotency_key='legacy-start-001'",
          )
          .get(),
      ).toEqual({ request_hash: "legacy-hash", run_id: runId });

      const insert = db.prepare(
        `INSERT INTO sop_requirement_sync_operations(
          operation_id,user_id,run_id,binding_id,requirement_id,target_hash,node_id,revision,
          append_block,append_block_hash,expected_memory_version,status,
          idempotency_key,expires_at,created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      const add = (
        op: string,
        key: string,
        run = runId,
        binding = bindingId,
        block: string | null = "append block",
      ) =>
        insert.run(
          op,
          1,
          run,
          binding,
          42,
          "target-hash",
          "intake",
          2,
          block,
          "hash",
          null,
          "pending",
          key,
          "2099-01-01",
          "now",
        );
      add("op-2026-001", "sync-2026-001");
      expect(() => add("op-2026-002", "sync-2026-001")).toThrow(
        /UNIQUE constraint failed/,
      );
      expect(() => add("op-2026-001", "sync-2026-002")).toThrow(
        /UNIQUE constraint failed/,
      );
      const otherRun = Number(
        db
          .prepare(
            "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (2,1,'active','{}','now','now')",
          )
          .run().lastInsertRowid,
      );
      const otherBinding = Number(
        db
          .prepare(
            "INSERT INTO sop_harness_bindings(user_id,name,scope,token_hash,created_at,expires_at) VALUES (2,'Other','sop:execute','other-hash','now','2099-01-01')",
          )
          .run().lastInsertRowid,
      );
      expect(() => add("op-2026-002", "sync-2026-002", otherRun)).toThrow(
        /FOREIGN KEY constraint failed/,
      );
      expect(() =>
        add("op-2026-002", "sync-2026-002", runId, otherBinding),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() =>
        add("op-2026-002", "sync-2026-002", runId, bindingId, null),
      ).toThrow(/CHECK constraint failed/);
      const finish = db.prepare(
        "UPDATE sop_requirement_sync_operations SET status=? WHERE user_id=1",
      );
      for (const status of ["completed", "expired", "conflict"])
        expect(() => finish.run(status)).toThrow(/CHECK constraint failed/);
      db.prepare(
        "UPDATE sop_requirement_sync_operations SET status='completed',append_block=NULL WHERE user_id=1",
      ).run();
      expect(
        db
          .prepare(
            "SELECT append_block,append_block_hash FROM sop_requirement_sync_operations",
          )
          .get(),
      ).toEqual({ append_block: null, append_block_hash: "hash" });
    } finally {
      db.close();
      db = undefined;
      rmSync(priorMigrations, { recursive: true, force: true });
    }
  });

  it("rejects a child execution grant whose owner differs from its binding", () => {
    db = new Database(":memory:");
    migrate(db);
    const auth = new AuthService(db);
    auth.ensureSeed();
    auth.register({
      username: "second",
      password: "secret123",
      displayName: "第二账号",
    });
    const bindingId = Number(
      db
        .prepare(
          "INSERT INTO sop_harness_bindings(user_id,name,scope,token_hash,created_at,expires_at) VALUES (1,'Harness','sop:execute','hash-one','now','2099-01-01')",
        )
        .run().lastInsertRowid,
    );
    const runId = Number(
      db
        .prepare(
          "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (2,1,'active','{}','now','now')",
        )
        .run().lastInsertRowid,
    );

    expect(() =>
      db!
        .prepare(
          "INSERT INTO sop_execution_grants(token_hash,run_id,user_id,expires_at,created_at,harness_binding_id) VALUES ('hash-two',?,?, '2099-01-01','now',?)",
        )
        .run(runId, 2, bindingId),
    ).toThrow(/SOP Harness grant owner mismatch/);

    const ownRunId = Number(
      db
        .prepare(
          "INSERT INTO sop_runs(user_id,version,status,document_json,created_at,updated_at) VALUES (1,1,'active','{}','now','now')",
        )
        .run().lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO sop_execution_grants(token_hash,run_id,user_id,expires_at,created_at,harness_binding_id) VALUES ('hash-owner',?,1,'2099-01-01','now',?)",
    ).run(ownRunId, bindingId);
    expect(() =>
      db!
        .prepare(
          "UPDATE sop_execution_grants SET run_id=?,user_id=2 WHERE token_hash='hash-owner'",
        )
        .run(runId),
    ).toThrow(/SOP Harness grant owner mismatch/);
  });
});
