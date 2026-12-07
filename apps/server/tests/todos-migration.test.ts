import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync, copyFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/migrate.js";
import { SCOPED_TABLES } from "../src/db/scope.js";

const roots: string[] = [];
const withNoteVersions = (rows: unknown[]) =>
  rows.map((row) => ({ ...(row as Record<string, unknown>), version: 1 }));
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("personal list migration", () => {
  it("adds indexed private tables without changing legacy notes and is repeatable", () => {
    const previous = mkdtempSync(join(tmpdir(), "superpm-todo-migrations-"));
    roots.push(previous);
    for (const file of readdirSync("apps/server/drizzle").filter(
      (name) => name.endsWith(".sql") && Number(name.split("_")[0]) < 30,
    ))
      copyFileSync(join("apps/server/drizzle", file), join(previous, file));
    const db = new Database(":memory:");
    try {
      migrate(db, previous);
      db.prepare(
        "INSERT INTO notes(title,content,created_at,updated_at,user_id) VALUES (?,?,?,?,?)",
      ).run("旧便签", "原样保留\n正文", "before", "before", 7);
      const before = db.prepare("SELECT * FROM notes").all();
      migrate(db);
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as { name: string }[];
      expect(tables.map((row) => row.name)).toEqual(
        expect.arrayContaining(["todo_lists", "todo_items"]),
      );
      expect(SCOPED_TABLES.has("todo_lists")).toBe(true);
      expect(SCOPED_TABLES.has("todo_items")).toBe(true);
      expect(db.prepare("SELECT * FROM notes").all()).toEqual(
        withNoteVersions(before),
      );
      migrate(db);
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM schema_migrations WHERE version=30",
          )
          .get(),
      ).toEqual({ count: 1 });
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("adds Markdown storage without altering notes or former list/item records", () => {
    const previous = mkdtempSync(
      join(tmpdir(), "superpm-markdown-todo-migrations-"),
    );
    roots.push(previous);
    for (const file of readdirSync("apps/server/drizzle").filter(
      (name) => name.endsWith(".sql") && Number(name.split("_")[0]) < 31,
    ))
      copyFileSync(join("apps/server/drizzle", file), join(previous, file));
    const db = new Database(":memory:");
    try {
      migrate(db, previous);
      db.prepare(
        "INSERT INTO notes(title,content,created_at,updated_at,user_id) VALUES (?,?,?,?,?)",
      ).run("旧便签", "原正文", "before", "before", 7);
      db.prepare(
        "INSERT INTO todo_lists(user_id,title,created_at,updated_at) VALUES (?,?,?,?)",
      ).run(7, "旧清单", "before", "before");
      db.prepare(
        "INSERT INTO todo_items(user_id,list_id,title,notes,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      ).run(7, 1, "旧事项", "旧备注", "before", "before");
      const tables = ["notes", "todo_lists", "todo_items"];
      const before = tables.map((table) =>
        db.prepare(`SELECT * FROM ${table}`).all(),
      );
      migrate(db);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='todo_documents'",
          )
          .get(),
      ).toEqual({ name: "todo_documents" });
      expect(SCOPED_TABLES.has("todo_documents")).toBe(true);
      expect(
        tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all()),
      ).toEqual(
        before.map((rows, index) =>
          index === 0 ? withNoteVersions(rows) : rows,
        ),
      );
      expect(db.prepare("SELECT * FROM todo_documents").all()).toEqual([]);
      migrate(db);
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM schema_migrations WHERE version=31",
          )
          .get(),
      ).toEqual({ count: 1 });
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });
  it("migrates each nonempty old Markdown document as one intact entry without changing source data", () => {
    const previous = mkdtempSync(
      join(tmpdir(), "superpm-todo-entry-migrations-"),
    );
    roots.push(previous);
    for (const file of readdirSync("apps/server/drizzle").filter(
      (name) => name.endsWith(".sql") && Number(name.split("_")[0]) < 32,
    ))
      copyFileSync(join("apps/server/drizzle", file), join(previous, file));
    const db = new Database(":memory:");
    try {
      migrate(db, previous);
      const content =
        "# 原文\n- [ ] 第一项 [需求](/requirements/123)\n- [x] 第二项\n";
      const whitespace = " \n\t";
      const timestamp = "2026-12-06T01:00:00.000Z";
      db.prepare(
        "INSERT INTO notes(title,content,created_at,updated_at,user_id) VALUES (?,?,?,?,?)",
      ).run("旧便签", "原正文", timestamp, timestamp, 7);
      const insert = db.prepare(
        "INSERT INTO todo_documents(user_id,content,version,updated_at) VALUES (?,?,?,?)",
      );
      insert.run(7, content, 4, timestamp);
      insert.run(8, "", 1, timestamp);
      insert.run(9, whitespace, 2, timestamp);
      const beforeNotes = db.prepare("SELECT * FROM notes").all();
      const beforeDocuments = db
        .prepare("SELECT * FROM todo_documents ORDER BY user_id")
        .all();
      migrate(db);
      expect(SCOPED_TABLES.has("todo_entries")).toBe(true);
      expect(
        db
          .prepare(
            "SELECT user_id,content,is_completed,version,created_at,updated_at FROM todo_entries ORDER BY user_id",
          )
          .all(),
      ).toEqual([
        {
          user_id: 7,
          content,
          is_completed: 0,
          version: 1,
          created_at: timestamp,
          updated_at: timestamp,
        },
        {
          user_id: 9,
          content: whitespace,
          is_completed: 0,
          version: 1,
          created_at: timestamp,
          updated_at: timestamp,
        },
      ]);
      expect(db.prepare("SELECT * FROM notes").all()).toEqual(
        withNoteVersions(beforeNotes),
      );
      expect(
        db.prepare("SELECT * FROM todo_documents ORDER BY user_id").all(),
      ).toEqual(beforeDocuments);
      migrate(db);
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM todo_entries").get(),
      ).toEqual({ count: 2 });
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM schema_migrations WHERE version=32",
          )
          .get(),
      ).toEqual({ count: 1 });
    } finally {
      db.close();
    }
  });
});
