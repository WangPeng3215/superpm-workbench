import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { TodoService } from "../src/services/todos.js";

const own = <T>(fn: () => T) => runAsUser({ userId: 11, isAdmin: false }, fn);
const other = <T>(fn: () => T) => runAsUser({ userId: 22, isAdmin: false }, fn);
const admin = <T>(fn: () => T) => runAsUser({ userId: 33, isAdmin: true }, fn);

describe("independent Markdown todos", () => {
  let db: Database.Database;
  let service: TodoService;
  beforeEach(() => {
    db = new Database(":memory:");
    migrate(db);
    service = new TodoService(db);
  });
  afterEach(() => db.close());

  it("creates independent entries, returns compact previews and edits/deletes only the selected entry", () =>
    own(() => {
      expect(service.list()).toEqual([]);
      const content =
        "  # 待办\n- [ ] 跟进 [需求](/requirements/123)\n" + "文".repeat(1000);
      const first = service.create({ content });
      const second = service.create({ content: "另一条" });
      expect(first).toMatchObject({
        content,
        isCompleted: false,
        version: 1,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
      const summary = service.list().find((row) => row.id === first.id)!;
      expect(summary).toMatchObject({
        id: first.id,
        preview: content.slice(0, 500),
        isCompleted: false,
        version: 1,
      });
      expect(summary).not.toHaveProperty("content");
      expect(service.get(first.id)).toEqual(first);
      const updated = service.update(first.id, {
        expectedVersion: 1,
        content: "新的正文",
        isCompleted: true,
      });
      expect(updated).toMatchObject({
        id: first.id,
        content: "新的正文",
        isCompleted: true,
        version: 2,
        createdAt: first.createdAt,
      });
      expect(service.get(second.id)).toEqual(second);
      service.remove(first.id);
      expect(service.list().map((row) => row.id)).toEqual([second.id]);
      for (const operation of [
        () => service.get(first.id),
        () =>
          service.update(first.id, { expectedVersion: 2, content: "不存在" }),
        () => service.remove(first.id),
      ])
        expect(operation).toThrowError(
          expect.objectContaining({ status: 404 }),
        );
    }));

  it("searches content by literal substring and orders by update timestamp then descending id", () =>
    own(() => {
      const a = service.create({ content: "50%_完成\\文件" });
      const b = service.create({ content: "5000完成/文件" });
      const c = service.create({ content: "第三条" });
      db.prepare("UPDATE todo_entries SET updated_at=? WHERE user_id=?").run(
        "2026-01-01T00:00:00.000Z",
        11,
      );
      expect(service.list().map((row) => row.id)).toEqual([c.id, b.id, a.id]);
      expect(service.list({ q: "  %_  " }).map((row) => row.id)).toEqual([
        a.id,
      ]);
      expect(service.list({ q: "\\文件" }).map((row) => row.id)).toEqual([
        a.id,
      ]);
      expect(service.list({ q: "/文件" }).map((row) => row.id)).toEqual([b.id]);
      expect(service.list({ q: "没有" })).toEqual([]);
      service.update(a.id, { expectedVersion: 1, isCompleted: true });
      expect(service.list().map((row) => row.id)).toEqual([a.id, c.id, b.id]);
    }));

  it("keeps entries strictly private including admin and hides foreign ids", () => {
    const theirs = other(() => service.create({ content: "其他人的待办" }));
    for (const as of [own, admin])
      as(() => {
        expect(service.list()).toEqual([]);
        expect(service.list({ q: "其他人" })).toEqual([]);
        for (const operation of [
          () => service.get(theirs.id),
          () =>
            service.update(theirs.id, { expectedVersion: 1, content: "窃取" }),
          () => service.remove(theirs.id),
        ])
          expect(operation).toThrowError(
            expect.objectContaining({ status: 404 }),
          );
        const mine = service.create({ content: "本人内容" });
        expect(service.list().map((row) => row.id)).toEqual([mine.id]);
      });
    expect(other(() => service.get(theirs.id))).toEqual(theirs);
  });

  it("requires a trusted positive owner for every operation", () => {
    for (const operation of [
      () => service.list(),
      () => service.create({ content: "正文" }),
      () => service.get(1),
      () => service.update(1, { expectedVersion: 1, content: "正文" }),
      () => service.remove(1),
    ]) {
      expect(operation).toThrowError(expect.objectContaining({ status: 401 }));
      for (const userId of [0, -1, 1.5, Number.NaN])
        expect(() =>
          runAsUser({ userId, isAdmin: true }, operation),
        ).toThrowError(expect.objectContaining({ status: 401 }));
    }
  });

  it("rejects stale versions without overwriting the latest content or completion", () =>
    own(() => {
      const entry = service.create({ content: "初稿" });
      const updated = service.update(entry.id, {
        expectedVersion: 1,
        content: "最新正文",
        isCompleted: true,
      });
      expect(() =>
        service.update(entry.id, {
          expectedVersion: 1,
          content: "旧稿",
          isCompleted: false,
        }),
      ).toThrowError(expect.objectContaining({ status: 409 }));
      expect(service.get(entry.id)).toEqual(updated);
      expect(
        service.update(entry.id, { expectedVersion: 2, isCompleted: false }),
      ).toMatchObject({ isCompleted: false, version: 3, content: "最新正文" });
    }));

  it("preserves content whitespace, accepts the limit and rejects empty/oversized/extra fields", () =>
    own(() => {
      const saved = service.create({ content: "文".repeat(100000) });
      expect(service.get(saved.id).content).toHaveLength(100000);
      for (const input of [
        { content: "" },
        { content: " \n\t" },
        { content: "文".repeat(100001) },
        { content: "正文", userId: 22 },
      ])
        expect(() => service.create(input)).toThrow();
      for (const input of [
        { expectedVersion: 1 },
        { content: "正文" },
        { content: "正文", expectedVersion: 0 },
        { content: "", expectedVersion: 1 },
        { isCompleted: "true", expectedVersion: 1 },
        { content: "正文", expectedVersion: 1, userId: 22 },
      ])
        expect(() => service.update(saved.id, input)).toThrow();
      for (const query of [{ q: "长".repeat(201) }, { q: "", unknown: 1 }])
        expect(() => service.list(query)).toThrow();
      expect(service.get(saved.id)).toEqual(saved);
    }));
});
