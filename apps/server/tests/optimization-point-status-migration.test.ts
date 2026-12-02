import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectRoot } from "../src/config/index.js";
import { migrate } from "../src/db/migrate.js";
import { migrate as migrateLite } from "../../server-lite/src/db/migrate.js";
import { migrateMysql, MYSQL_SCHEMA_VERSION } from "../src/db/mysql-migrate.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

const legacyStatuses = [
  "pending",
  "evaluating",
  "postponed",
  "rejected",
  "converted",
];
const expectedStatuses = [
  "pending",
  "in_progress",
  "postponed",
  "rejected",
  "in_progress",
];
const editableStatuses = [
  "pending",
  "rejected",
  "in_progress",
  "completed",
  "postponed",
];
const created = "2026-01-02T03:04:05.678Z";
const updated = "2026-02-03T04:05:06.789Z";

describe.each([
  { edition: "server", migrate },
  { edition: "server-lite", migrate: migrateLite },
])(
  "$edition optimization point status migration",
  ({ edition, migrate: upgrade }) => {
    it("maps legacy statuses conservatively while preserving rows, indexes, links and sequence", () => {
      const db = new Database(":memory:");
      const migrationsDir = join(projectRoot, "apps", edition, "drizzle");
      try {
        db.pragma("foreign_keys = ON");
        for (const file of readdirSync(migrationsDir)
          .filter(
            (file) =>
              /^\d+_.*[.]sql$/.test(file) && Number(file.split("_")[0]) <= 27,
          )
          .sort()) {
          db.exec(readFileSync(join(migrationsDir, file), "utf8"));
          db.prepare(
            "INSERT INTO schema_migrations(version,applied_at) VALUES (?,?)",
          ).run(Number(file.split("_")[0]), created);
        }
        db.prepare(
          "INSERT INTO requirements(id,requirement_no,name,type,priority,status,current_stage,proposed_at,created_at,updated_at,user_id) VALUES (41,'REQ-0041','linked','improvement','P2','not_started','analysis','2026-01-02',?,?,7)",
        ).run(created, updated);
        for (let index = 0; index < legacyStatuses.length; index++) {
          db.prepare(
            "INSERT INTO optimization_points(id,name,module,description,description_html,remark,status,requirement_id,created_at,updated_at,user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          ).run(
            51 + index,
            `point ${index}`,
            "模块",
            `body ${index}\n第二行`,
            `<p>HTML ${index}</p>`,
            `remark ${index}`,
            legacyStatuses[index],
            index === 4 ? 41 : null,
            created,
            updated,
            7,
          );
        }
        db.prepare(
          "UPDATE sqlite_sequence SET seq=500 WHERE name='optimization_points'",
        ).run();
        const before = db
          .prepare("SELECT * FROM optimization_points ORDER BY id")
          .all() as Record<string, unknown>[];
        const indexes = db
          .prepare(
            "SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='optimization_points' ORDER BY name",
          )
          .all();
        const foreignKeys = db
          .prepare("PRAGMA foreign_key_list(optimization_points)")
          .all();
        upgrade(db, migrationsDir);
        const after = db
          .prepare("SELECT * FROM optimization_points ORDER BY id")
          .all();
        expect(after).toEqual(
          before.map((row, index) => ({
            ...row,
            status: expectedStatuses[index],
          })),
        );
        expect(
          db
            .prepare(
              "SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name='optimization_points' ORDER BY name",
            )
            .all(),
        ).toEqual(indexes);
        expect(
          db.prepare("PRAGMA foreign_key_list(optimization_points)").all(),
        ).toEqual(foreignKeys);
        expect(db.pragma("foreign_key_check")).toEqual([]);
        expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(
          db
            .prepare("SELECT MAX(version) AS version FROM schema_migrations")
            .get(),
        ).toEqual({ version: 28 });
        upgrade(db, migrationsDir);
        expect(
          db.prepare("SELECT * FROM optimization_points ORDER BY id").all(),
        ).toEqual(after);
        expect(
          db
            .prepare(
              "SELECT seq FROM sqlite_sequence WHERE name='optimization_points'",
            )
            .get(),
        ).toEqual({ seq: 500 });
        for (const status of editableStatuses)
          expect(() =>
            db
              .prepare("UPDATE optimization_points SET status=? WHERE id=51")
              .run(status),
          ).not.toThrow();
        for (const status of ["evaluating", "converted", "invalid"])
          expect(() =>
            db
              .prepare("UPDATE optimization_points SET status=? WHERE id=51")
              .run(status),
          ).toThrow(/CHECK/);
        db.prepare("DELETE FROM requirements WHERE id=41").run();
        expect(
          db
            .prepare(
              "SELECT requirement_id,status FROM optimization_points WHERE id=55",
            )
            .get(),
        ).toEqual({ requirement_id: null, status: "in_progress" });
      } finally {
        db.close();
      }
    });
  },
);

describe.skipIf(!mysqlTestEnabled)(
  "MySQL optimization point status migration",
  () => {
    it("upgrades an applied schema without changing content, keys, timestamps or migration checksums", async () => {
      const directory = mkdtempSync(
        join(tmpdir(), "superpm-optimization-migration-"),
      );
      const db = await createMysqlTestDatabase({ migrate: false });
      try {
        for (const file of readdirSync(
          join(projectRoot, "apps/server/drizzle-mysql"),
        ).filter((file) => /^000[12]_.*[.]sql$/.test(file)))
          copyFileSync(
            join(projectRoot, "apps/server/drizzle-mysql", file),
            join(directory, file),
          );
        await migrateMysql(db, directory);
        await db
          .prepare(
            "INSERT INTO requirements(id,requirement_no,name,type,priority,status,current_stage,proposed_at,created_at,updated_at,user_id) VALUES (41,'REQ-0041','linked','improvement','P2','not_started','analysis','2026-01-02',?,?,7)",
          )
          .run(created, updated);
        for (let index = 0; index < legacyStatuses.length; index++)
          await db
            .prepare(
              "INSERT INTO optimization_points(id,name,module,description,description_html,remark,status,requirement_id,created_at,updated_at,user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            )
            .run(
              51 + index,
              `point ${index}`,
              "模块",
              `body ${index}\n第二行`,
              `<p>HTML ${index}</p>`,
              `remark ${index}`,
              legacyStatuses[index],
              index === 4 ? 41 : null,
              created,
              updated,
              7,
            );
        const before = await db
          .prepare("SELECT * FROM optimization_points ORDER BY id")
          .all<Record<string, unknown>>();
        const artifacts = await db
          .prepare(
            "SELECT version,checksum,status,applied_at FROM mysql_schema_migrations WHERE version<=2 ORDER BY version",
          )
          .all();
        const indexes = await db
          .prepare("SHOW INDEX FROM optimization_points")
          .all<Record<string, unknown>>();
        const foreignKeys = await db
          .prepare(
            "SELECT CONSTRAINT_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='optimization_points' AND REFERENCED_TABLE_NAME IS NOT NULL",
          )
          .all();
        await migrateMysql(db);
        const after = await db
          .prepare("SELECT * FROM optimization_points ORDER BY id")
          .all();
        expect(after).toEqual(
          before.map((row, index) => ({
            ...row,
            status: expectedStatuses[index],
          })),
        );
        expect(MYSQL_SCHEMA_VERSION).toBe(3);
        expect(
          await db
            .prepare(
              "SELECT MAX(version) AS version FROM mysql_schema_migrations WHERE status='applied'",
            )
            .get(),
        ).toEqual({ version: 3 });
        expect(
          await db
            .prepare(
              "SELECT version,checksum,status,applied_at FROM mysql_schema_migrations WHERE version<=2 ORDER BY version",
            )
            .all(),
        ).toEqual(artifacts);
        expect(
          (
            await db
              .prepare("SHOW INDEX FROM optimization_points")
              .all<Record<string, unknown>>()
          ).map(({ Cardinality: _unused, ...index }) => index),
        ).toEqual(indexes.map(({ Cardinality: _unused, ...index }) => index));
        expect(
          await db
            .prepare(
              "SELECT CONSTRAINT_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='optimization_points' AND REFERENCED_TABLE_NAME IS NOT NULL",
            )
            .all(),
        ).toEqual(foreignKeys);
        await migrateMysql(db);
        expect(
          await db
            .prepare("SELECT * FROM optimization_points ORDER BY id")
            .all(),
        ).toEqual(after);
        for (const status of editableStatuses)
          await expect(
            db
              .prepare("UPDATE optimization_points SET status=? WHERE id=51")
              .run(status),
          ).resolves.toMatchObject({ changes: 1 });
        for (const status of ["evaluating", "converted", "invalid"])
          await expect(
            db
              .prepare("UPDATE optimization_points SET status=? WHERE id=51")
              .run(status),
          ).rejects.toMatchObject({ code: "ER_CHECK_CONSTRAINT_VIOLATED" });
        await db.prepare("DELETE FROM requirements WHERE id=41").run();
        expect(
          await db
            .prepare(
              "SELECT requirement_id,status FROM optimization_points WHERE id=55",
            )
            .get(),
        ).toEqual({ requirement_id: null, status: "in_progress" });
      } finally {
        await db.close();
        rmSync(directory, { recursive: true, force: true });
      }
    });
  },
);
