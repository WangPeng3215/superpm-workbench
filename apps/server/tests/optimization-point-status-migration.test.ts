import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "../src/config/index.js";
import { migrate, SCHEMA_VERSION } from "../src/db/migrate.js";

const migrationsDir = join(projectRoot, "apps/server/drizzle");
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

function createLegacyDatabase(): Database.Database {
  const db = new Database(":memory:");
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
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function expectCurrentVersion(db: Database.Database) {
  expect(
    db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get(),
  ).toEqual({ version: SCHEMA_VERSION });
}

describe("SQLite optimization point status migration", () => {
  it("maps legacy statuses while preserving rows, indexes, links and sequence", () => {
    const db = createLegacyDatabase();
    try {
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

      migrate(db, migrationsDir);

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
      expectCurrentVersion(db);

      migrate(db, migrationsDir);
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
      const inserted = db
        .prepare(
          "INSERT INTO optimization_points(name,created_at,updated_at) VALUES ('next point',?,?)",
        )
        .run(created, updated);
      expect(Number(inserted.lastInsertRowid)).toBe(501);
    } finally {
      db.close();
    }
  });

  it("preserves the sequence high-water mark when all points were deleted", () => {
    const db = createLegacyDatabase();
    try {
      db.prepare(
        "INSERT INTO optimization_points(id,name,created_at,updated_at) VALUES (500,'deleted point',?,?)",
      ).run(created, updated);
      db.prepare("DELETE FROM optimization_points").run();

      migrate(db, migrationsDir);

      expectCurrentVersion(db);
      expect(db.prepare("SELECT * FROM optimization_points").all()).toEqual([]);
      expect(
        db
          .prepare(
            "SELECT seq FROM sqlite_sequence WHERE name='optimization_points'",
          )
          .get(),
      ).toEqual({ seq: 500 });
      const inserted = db
        .prepare(
          "INSERT INTO optimization_points(name,created_at,updated_at) VALUES ('new point',?,?)",
        )
        .run(created, updated);
      expect(Number(inserted.lastInsertRowid)).toBe(501);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      db.close();
    }
  });
});
