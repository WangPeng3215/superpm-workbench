import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrate } from "../src/db/migrate.js";
import { createScopedDatabase, runAsUser } from "../src/db/scope.js";
import { PersonalItemService } from "../src/services/personal-items.js";
import { NoteService } from "../src/services/notes.js";
import { DailyTaskService } from "../src/services/daily-tasks.js";
import { TodoService } from "../src/services/todos.js";

const own = <T>(fn: () => T) => runAsUser({ userId: 11, isAdmin: false }, fn);
const other = <T>(fn: () => T) => runAsUser({ userId: 22, isAdmin: false }, fn);
const admin = <T>(fn: () => T) => runAsUser({ userId: 33, isAdmin: true }, fn);

describe("unified Markdown notes and todos", () => {
  let db: Database.Database;
  let service: PersonalItemService;
  let notes: NoteService;
  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    service = new PersonalItemService(db);
    const scoped = createScopedDatabase(db);
    notes = new NoteService(scoped, new DailyTaskService(scoped));
  });
  afterEach(() => db.close());

  it("uses kind plus id, shares original note rows including archives and preserves legacy titles", () =>
    own(() => {
      const legacy = notes.create({ title: "原有标题", content: "原有正文" });
      notes.update(legacy.id, { isArchived: true });
      const todo = service.create({ kind: "todo", content: "独立Todo" });
      expect(todo.id).toBe(legacy.id);
      expect(service.list()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "note",
            id: legacy.id,
            title: "原有标题",
            preview: "原有正文",
            status: null,
            version: 2,
          }),
          expect.objectContaining({
            kind: "todo",
            id: todo.id,
            title: "",
            preview: "独立Todo",
            status: "in_progress",
            version: 1,
          }),
        ]),
      );
      expect(service.get("note", legacy.id)).toMatchObject({
        content: "原有正文",
        title: "原有标题",
      });
      service.update("note", legacy.id, {
        content: "新Markdown正文",
        expectedVersion: 2,
      });
      expect(notes.get(legacy.id)).toMatchObject({
        title: "原有标题",
        content: "新Markdown正文",
        isArchived: true,
      });
      service.remove("note", legacy.id);
      expect(() => notes.get(legacy.id)).toThrowError(
        expect.objectContaining({ status: 404 }),
      );
      expect(service.get("todo", todo.id).content).toBe("独立Todo");
      expect(db.prepare("SELECT COUNT(*) AS count FROM notes").get()).toEqual({
        count: 0,
      });
      migrate(db);
      expect(service.list()).toHaveLength(1);
    }));

  it("creates raw Markdown notes without extra titles and returns full text only in details", () =>
    own(() => {
      const content = "  # Markdown\r\n" + "文".repeat(99980) + "\n";
      const item = service.create({ kind: "note", content });
      expect(item).toMatchObject({
        kind: "note",
        content,
        title: "",
        status: null,
        version: 1,
      });
      expect(notes.get(item.id).content).toBe(content);
      expect(service.list()[0]).toMatchObject({
        preview: content.slice(0, 500),
      });
      expect(service.list()[0]).not.toHaveProperty("content");
    }));

  it("searches the entire Markdown or legacy title with literal wildcards and stable ordering", () =>
    own(() => {
      const legacy = notes.create({ title: "标题%_字面\\", content: "原正文" });
      const note = service.create({
        kind: "note",
        content: "文".repeat(600) + "正文关键词",
      });
      const todo = service.create({ kind: "todo", content: "另一条关键词" });
      db.prepare("UPDATE notes SET updated_at=? WHERE user_id=?").run(
        "2020-01-01T00:00:00.000Z",
        11,
      );
      db.prepare("UPDATE todo_entries SET updated_at=? WHERE user_id=?").run(
        "2020-01-01T00:00:00.000Z",
        11,
      );
      expect(
        service
          .list({ q: "关键词" })
          .map((item) => item.kind + item.id)
          .sort(),
      ).toEqual(["note" + note.id, "todo" + todo.id].sort());
      expect(service.list({ q: " %_ " })).toEqual([
        expect.objectContaining({ kind: "note", id: legacy.id }),
      ]);
      expect(service.list({ q: "\\" })).toEqual([
        expect.objectContaining({ kind: "note", id: legacy.id }),
      ]);
      expect(service.list({ q: "不存在" })).toEqual([]);
      expect(service.list().map((item) => item.id)).toEqual([
        note.id,
        legacy.id,
        todo.id,
      ]);
    }));

  it("keeps both kinds private even from administrators and rejects untrusted identity", () => {
    for (const kind of ["note", "todo"] as const) {
      const foreign = other(() =>
        service.create({ kind, content: "别人内容" }),
      );
      for (const as of [own, admin])
        as(() => {
          expect(service.list()).toEqual([]);
          expect(service.list({ q: "别人" })).toEqual([]);
          for (const fn of [
            () => service.get(kind, foreign.id),
            () =>
              service.update(kind, foreign.id, {
                content: "偷改",
                expectedVersion: 1,
              }),
            () => service.remove(kind, foreign.id),
          ])
            expect(fn).toThrowError(expect.objectContaining({ status: 404 }));
        });
    }
    for (const fn of [
      () => service.list(),
      () => service.create({ kind: "note", content: "正文" }),
      () => service.get("note", 1),
      () => service.update("note", 1, { content: "正文", expectedVersion: 1 }),
      () => service.remove("note", 1),
    ]) {
      expect(fn).toThrowError(expect.objectContaining({ status: 401 }));
      for (const userId of [0, -1, 1.5, Number.NaN])
        expect(() => runAsUser({ userId, isAdmin: true }, fn)).toThrowError(
          expect.objectContaining({ status: 401 }),
        );
    }
  });

  it("uses versions for both kinds and observes legacy note and todo writes", () =>
    own(() => {
      const note = service.create({ kind: "note", content: "初稿" });
      notes.update(note.id, { content: "旧接口更新" });
      expect(service.get("note", note.id)).toMatchObject({
        content: "旧接口更新",
        version: 2,
      });
      expect(() =>
        service.update("note", note.id, {
          content: "旧草稿",
          expectedVersion: 1,
        }),
      ).toThrowError(expect.objectContaining({ status: 409 }));
      expect(
        service.update("note", note.id, {
          content: "新稿",
          expectedVersion: 2,
        }),
      ).toMatchObject({ content: "新稿", version: 3 });
      expect(() =>
        service.update("note", note.id, {
          status: "completed",
          expectedVersion: 3,
        }),
      ).toThrowError(expect.objectContaining({ status: 400 }));
      const todo = service.create({ kind: "todo", content: "Todo正文" });
      new TodoService(db).update(todo.id, {
        expectedVersion: 1,
        isCompleted: true,
      });
      expect(service.get("todo", todo.id)).toMatchObject({
        content: "Todo正文",
        status: "completed",
        version: 2,
      });
      expect(() =>
        service.update("todo", todo.id, {
          status: "in_progress",
          expectedVersion: 1,
        }),
      ).toThrowError(expect.objectContaining({ status: 409 }));
      expect(
        service.update("todo", todo.id, {
          status: "in_progress",
          expectedVersion: 2,
        }),
      ).toMatchObject({
        content: "Todo正文",
        status: "in_progress",
        version: 3,
      });
      service.remove("todo", todo.id);
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM todo_entries").get(),
      ).toEqual({ count: 0 });
    }));
});
