import { describe, expect, it } from "vitest";
import { migrateMysql, MYSQL_SCHEMA_VERSION } from "../src/db/mysql-migrate.js";
import { acquireRuntimeLease } from "../src/db/maintenance.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectRoot } from "../src/config/index.js";

describe.skipIf(!mysqlTestEnabled)("MySQL schema migrations", () => {
  it("initializes every business table and verifies migration checksums", async () => {
    const db = await createMysqlTestDatabase();
    try {
      await migrateMysql(db);
      const tables = await db
        .prepare(
          "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()",
        )
        .all<{ name: string }>();
      expect(tables.map((x) => x.name)).toEqual(
        expect.arrayContaining([
          "requirements",
          "projects",
          "deliveries",
          "project_documents",
          "teams",
          "team_members",
          "team_admin_audit",
        ]),
      );
      const row = await db
        .prepare(
          "SELECT status,checksum FROM mysql_schema_migrations WHERE version=1",
        )
        .get<{ status: string; checksum: string }>();
      expect(row?.status).toBe("applied");
      expect(row?.checksum).toHaveLength(64);
      await db
        .prepare(
          "UPDATE mysql_schema_migrations SET checksum=? WHERE version=1",
        )
        .run("invalid");
      await expect(migrateMysql(db)).rejects.toThrow(/checksum/i);
    } finally {
      await db.close();
    }
  });
  it("keeps partial uniqueness, foreign keys and immutable history enforceable", async () => {
    const db = await createMysqlTestDatabase();
    try {
      const now = new Date().toISOString();
      const user = (
        await db
          .prepare(
            "INSERT INTO users(username,display_name,password_hash,password_salt,created_at,updated_at) VALUES ('fixture','Fixture','hash','salt',?,?)",
          )
          .run(now, now)
      ).lastInsertRowid;
      const project = (
        await db
          .prepare(
            "INSERT INTO projects(project_no,name,owner_user_id,product_owner_user_id,created_by,created_at,updated_at) VALUES ('PRJ-0001','Project',?,?,?,?,?)",
          )
          .run(user, user, user, now, now)
      ).lastInsertRowid;
      const delivery = (
        await db
          .prepare(
            "INSERT INTO deliveries(project_id,name,is_default,created_by,created_at,updated_at) VALUES (?,'Default',1,?,?,?)",
          )
          .run(project, user, now, now)
      ).lastInsertRowid;
      expect(
        await db
          .prepare("SELECT acceptance_owner_user_id FROM deliveries WHERE id=?")
          .get(delivery),
      ).toEqual({ acceptance_owner_user_id: user });
      await expect(
        db
          .prepare(
            "INSERT INTO deliveries(project_id,name,is_default,created_by,created_at,updated_at) VALUES (?,'Duplicate',1,?,?,?)",
          )
          .run(project, user, now, now),
      ).rejects.toMatchObject({ code: "ER_DUP_ENTRY" });
      await db
        .prepare(
          "INSERT INTO deliveries(project_id,name,is_default,created_by,created_at,updated_at) VALUES (?,'Another',0,?,?,?)",
        )
        .run(project, user, now, now);
      await expect(
        db
          .prepare(
            "INSERT INTO project_members(project_id,user_id,joined_at) VALUES (?,999999,?)",
          )
          .run(project, now),
      ).rejects.toMatchObject({ code: "ER_NO_REFERENCED_ROW_2" });
      const task = (
        await db
          .prepare(
            "INSERT INTO daily_tasks(title,plan_date,estimated_minutes,created_at,updated_at,user_id) VALUES ('Timer','2026-11-21',30,?,?,?)",
          )
          .run(now, now, user)
      ).lastInsertRowid;
      const active = (
        await db
          .prepare(
            "INSERT INTO daily_time_entries(task_id,started_at,created_at,updated_at,user_id) VALUES (?,?,?,?,?)",
          )
          .run(task, now, now, now, user)
      ).lastInsertRowid;
      await expect(
        db
          .prepare(
            "INSERT INTO daily_time_entries(task_id,started_at,created_at,updated_at,user_id) VALUES (?,?,?,?,?)",
          )
          .run(task, now, now, now, user),
      ).rejects.toMatchObject({ code: "ER_DUP_ENTRY" });
      await db
        .prepare(
          "UPDATE daily_time_entries SET status='completed',ended_at=? WHERE id=?",
        )
        .run(now, active);
      await db
        .prepare(
          "INSERT INTO daily_time_entries(task_id,started_at,created_at,updated_at,user_id) VALUES (?,?,?,?,?)",
        )
        .run(task, now, now, now, user);
      const scope = (
        await db
          .prepare(
            "INSERT INTO delivery_scope_versions(delivery_id,scope_version,confirmed_by,confirmed_at) VALUES (?,1,?,?)",
          )
          .run(delivery, user, now)
      ).lastInsertRowid;
      await expect(
        db
          .prepare(
            "UPDATE delivery_scope_versions SET scope_version=2 WHERE id=?",
          )
          .run(scope),
      ).rejects.toMatchObject({ code: "ER_SIGNAL_EXCEPTION" });
      const round = (
        await db
          .prepare(
            "INSERT INTO delivery_acceptance_rounds(delivery_id,scope_version_id,round_no,delivery_version,status,submitted_by,submitted_at) VALUES (?,?,1,1,'pending',?,?)",
          )
          .run(delivery, scope, user, now)
      ).lastInsertRowid;
      await expect(
        db
          .prepare(
            "INSERT INTO delivery_acceptance_rounds(delivery_id,scope_version_id,round_no,delivery_version,status,submitted_by,submitted_at) VALUES (?,?,2,1,'pending',?,?)",
          )
          .run(delivery, scope, user, now),
      ).rejects.toMatchObject({ code: "ER_DUP_ENTRY" });
      await expect(
        db
          .prepare("DELETE FROM delivery_acceptance_rounds WHERE id=?")
          .run(round),
      ).rejects.toMatchObject({ code: "ER_SIGNAL_EXCEPTION" });
    } finally {
      await db.close();
    }
  });
  it("records a failed DDL migration and refuses to silently resume it", async () => {
    const db = await createMysqlTestDatabase({ migrate: false });
    const root = mkdtempSync(join(tmpdir(), "superpm-bad-migration-"));
    writeFileSync(
      join(root, "0001_bad.sql"),
      "CREATE TABLE partial_ddl(id INT PRIMARY KEY); -- statement-breakpoint INVALID MYSQL STATEMENT;",
    );
    try {
      await expect(migrateMysql(db, root)).rejects.toThrow(/statement 2/);
      expect(
        await db
          .prepare("SELECT status FROM mysql_schema_migrations WHERE version=1")
          .get(),
      ).toEqual({ status: "failed" });
      expect(
        await db.prepare("SELECT COUNT(*) AS n FROM partial_ddl").get(),
      ).toEqual({ n: 0 });
      await expect(migrateMysql(db, root)).rejects.toThrow(/repair/);
    } finally {
      await db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("permits concurrent runtime starts but rejects pending migrations until every runtime stops", async () => {
    const db = await createMysqlTestDatabase();
    const root = mkdtempSync(join(tmpdir(), "superpm-offline-migration-"));
    for (const file of readdirSync(
      join(projectRoot, "apps/server/drizzle-mysql"),
    ))
      copyFileSync(
        join(projectRoot, "apps/server/drizzle-mysql", file),
        join(root, file),
      );
    writeFileSync(
      join(
        root,
        `${String(MYSQL_SCHEMA_VERSION + 1).padStart(4, "0")}_offline_test.sql`,
      ),
      "CREATE TABLE offline_migration_probe(id INT PRIMARY KEY);",
    );
    let first: undefined | (() => Promise<void>);
    let second: undefined | (() => Promise<void>);
    try {
      first = await acquireRuntimeLease(db);
      second = await acquireRuntimeLease(db);
      await migrateMysql(db);
      await expect(migrateMysql(db, root)).rejects.toThrow(/stopping every/);
      expect(
        await db
          .prepare(
            "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='offline_migration_probe'",
          )
          .get(),
      ).toBeUndefined();
      await first();
      first = undefined;
      await expect(migrateMysql(db, root)).rejects.toThrow(/stopping every/);
      await second();
      second = undefined;
      await migrateMysql(db, root);
      expect(
        await db
          .prepare("SELECT status FROM mysql_schema_migrations WHERE version=?")
          .get(MYSQL_SCHEMA_VERSION + 1),
      ).toEqual({ status: "applied" });
    } finally {
      await first?.();
      await second?.();
      await db.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 60000);
});
