import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { TodoService } from "../src/services/todos.js";

describe("Markdown todo concurrent editors", () => {
  it("prevents stale entry updates across database connections without coupling different entries", () => {
    const directory = mkdtempSync(join(tmpdir(), "superpm-todo-concurrent-"));
    const firstDb = new Database(join(directory, "test.sqlite"));
    const secondDb = new Database(join(directory, "test.sqlite"));
    try {
      migrate(firstDb);
      const first = new TodoService(firstDb);
      const second = new TodoService(secondDb);
      runAsUser({ userId: 11, isAdmin: false }, () => {
        const entry = first.create({ content: "初稿" });
        const separate = second.create({ content: "另一条" });
        const stale = second.get(entry.id);
        const current = first.update(entry.id, {
          content: "最新正文",
          expectedVersion: 1,
        });
        expect(() =>
          second.update(entry.id, {
            content: "旧草稿",
            expectedVersion: stale.version,
          }),
        ).toThrowError(expect.objectContaining({ status: 409 }));
        expect(second.get(entry.id)).toEqual(current);
        expect(
          second.update(separate.id, { expectedVersion: 1, isCompleted: true }),
        ).toMatchObject({ content: "另一条", isCompleted: true, version: 2 });
      });
    } finally {
      secondDb.close();
      firstDb.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
