import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync, copyFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/migrate.js";

describe("unified note version migration", () => {
  it("adds versions without copying Markdown or altering legacy fields and remains repeatable", () => {
    const previous = mkdtempSync(
      join(tmpdir(), "superpm-personal-item-migration-"),
    );
    const db = new Database(":memory:");
    try {
      for (const file of readdirSync("apps/server/drizzle").filter(
        (name) => name.endsWith(".sql") && Number(name.split("_")[0]) < 33,
      ))
        copyFileSync(join("apps/server/drizzle", file), join(previous, file));
      migrate(db, previous);
      db.prepare(
        "INSERT INTO notes(title,content,is_archived,created_at,updated_at,user_id) VALUES (?,?,?,?,?,?)",
      ).run("原标题", "  # 原Markdown\n", 1, "before", "before", 7);
      const before = db.prepare("SELECT * FROM notes").get() as object;
      migrate(db);
      expect(db.prepare("SELECT * FROM notes").get()).toEqual({
        ...before,
        version: 1,
      });
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM todo_entries").get(),
      ).toEqual({ count: 0 });
      db.prepare("UPDATE notes SET content=? WHERE id=?").run("旧接口修改", 1);
      expect(db.prepare("SELECT version FROM notes WHERE id=1").get()).toEqual({
        version: 2,
      });
      db.prepare("UPDATE notes SET content=?,version=version+1 WHERE id=?").run(
        "统一接口修改",
        1,
      );
      expect(db.prepare("SELECT version FROM notes WHERE id=1").get()).toEqual({
        version: 3,
      });
      migrate(db);
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM schema_migrations WHERE version=33",
          )
          .get(),
      ).toEqual({ count: 1 });
      expect(db.prepare("SELECT COUNT(*) AS count FROM notes").get()).toEqual({
        count: 1,
      });
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
      rmSync(previous, { recursive: true, force: true });
    }
  });
});
