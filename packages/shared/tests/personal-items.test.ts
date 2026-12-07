import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";

describe("unified Markdown notes and todos", () => {
  it("creates explicit note or todo and preserves complete Markdown", () => {
    const content = "  # 评审记录\r\n\r\n- [ ] 整理范围  \r\n";
    for (const kind of ["note", "todo"]) {
      expect(
        contracts.personalItemCreateSchema.parse({ kind, content }),
      ).toEqual({ kind, content });
    }
    for (const invalid of [
      { content: "正文" },
      { kind: "memo", content: "正文" },
      { kind: "note", content: "  \n\t" },
      { kind: "todo", content: "字".repeat(100001) },
      { kind: "note", content: "正文", userId: 2 },
    ])
      expect(
        contracts.personalItemCreateSchema.safeParse(invalid).success,
      ).toBe(false);
    expect(
      contracts.personalItemCreateSchema.safeParse({
        kind: "note",
        content: "字".repeat(100000),
      }).success,
    ).toBe(true);
  });

  it("updates Markdown or a supported todo status with a positive version", () => {
    for (const status of ["in_progress", "completed"]) {
      expect(
        contracts.personalItemUpdateSchema.parse({
          expectedVersion: 1,
          status,
        }),
      ).toEqual({ expectedVersion: 1, status });
    }
    expect(
      contracts.personalItemUpdateSchema.parse({
        expectedVersion: 4,
        content: "# 修订",
      }),
    ).toEqual({ expectedVersion: 4, content: "# 修订" });
    for (const invalid of [
      { expectedVersion: 1 },
      { content: "正文" },
      { expectedVersion: 0, status: "completed" },
      { expectedVersion: 1, status: "archived" },
      { expectedVersion: 1, status: null },
      { expectedVersion: 1, kind: "todo" },
      { expectedVersion: 1, content: " " },
      { expectedVersion: 1, content: "正文", isArchived: true },
    ])
      expect(
        contracts.personalItemUpdateSchema.safeParse(invalid).success,
      ).toBe(false);
  });

  it("bounds and trims search while rejecting caller ownership and archive filters", () => {
    expect(contracts.personalItemQuerySchema.parse({})).toEqual({ q: "" });
    expect(
      contracts.personalItemQuerySchema.parse({ q: "  100% _ \\ 全文  " }),
    ).toEqual({ q: "100% _ \\ 全文" });
    for (const invalid of [
      { q: "字".repeat(201) },
      { userId: 2 },
      { archived: true },
    ]) {
      expect(contracts.personalItemQuerySchema.safeParse(invalid).success).toBe(
        false,
      );
    }
    expect(contracts.personalItemKinds).toEqual(["note", "todo"]);
    expect(contracts.personalItemStatuses).toEqual([
      "in_progress",
      "completed",
    ]);
  });
});
