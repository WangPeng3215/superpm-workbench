import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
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
