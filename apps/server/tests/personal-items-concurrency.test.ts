import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/migrate.js";
import { runAsUser } from "../src/db/scope.js";
import { PersonalItemService } from "../src/services/personal-items.js";

describe("unified personal item concurrent editors", () => {
  it("prevents stale note and todo writes across connections and never recreates deleted rows", () => {
    const directory = mkdtempSync(
      join(tmpdir(), "superpm-personal-item-concurrent-"),
    );
    const firstDb = new Database(join(directory, "test.sqlite"));
    const secondDb = new Database(join(directory, "test.sqlite"));
    try {
      migrate(firstDb);
      const first = new PersonalItemService(firstDb),
        second = new PersonalItemService(secondDb);
      runAsUser({ userId: 11, isAdmin: false }, () => {
        for (const kind of ["note", "todo"] as const) {
          const item = first.create({ kind, content: "初稿" });
          const stale = second.get(kind, item.id);
          const updated = first.update(kind, item.id, {
            content: "新稿",
            expectedVersion: 1,
          });
          expect(() =>
            second.update(kind, item.id, {
              content: "迟到正文",
              expectedVersion: stale.version,
            }),
          ).toThrowError(expect.objectContaining({ status: 409 }));
          expect(second.get(kind, item.id)).toEqual(updated);
          first.remove(kind, item.id);
          expect(() =>
            second.update(kind, item.id, {
              content: "删除后迟到正文",
              expectedVersion: updated.version,
            }),
          ).toThrowError(expect.objectContaining({ status: 404 }));
          expect(second.list()).toEqual([]);
        }
      });
    } finally {
      secondDb.close();
      firstDb.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
