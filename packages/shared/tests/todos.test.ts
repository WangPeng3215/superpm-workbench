import { describe, expect, it } from "vitest";
import {
  todoEntryCreateSchema,
  todoEntryQuerySchema,
  todoEntryUpdateSchema,
} from "../src/todos.js";

describe("independent Markdown todo entry contracts", () => {
  it("creates one entry from complete Markdown without trimming", () => {
    const content =
      "  # 评审准备\r\n\r\n- [ ] 确认范围\r\n- [ ] 整理意见  \r\n";
    expect(todoEntryCreateSchema.parse({ content })).toEqual({ content });
    for (const invalid of ["", "  \n\t", "字".repeat(100001)])
      expect(
        todoEntryCreateSchema.safeParse({ content: invalid }).success,
      ).toBe(false);
    expect(
      todoEntryCreateSchema.safeParse({ content: "字".repeat(100000) }).success,
    ).toBe(true);
  });

  it("updates individual content or completion with an explicit positive version", () => {
    expect(
      todoEntryUpdateSchema.parse({ expectedVersion: 1, content: "# 更新" }),
    ).toEqual({ expectedVersion: 1, content: "# 更新" });
    expect(
      todoEntryUpdateSchema.parse({ expectedVersion: 4, isCompleted: true }),
    ).toEqual({ expectedVersion: 4, isCompleted: true });
    for (const invalid of [
      { content: "缺版本" },
      { expectedVersion: 0, content: "正文" },
      { expectedVersion: 1 },
      { expectedVersion: 1, content: " " },
      { expectedVersion: 1.5, isCompleted: true },
    ])
      expect(todoEntryUpdateSchema.safeParse(invalid).success).toBe(false);
  });

  it("rejects caller ownership and removed workflow fields", () => {
    for (const extra of [
      { userId: 2 },
      { listId: 1 },
      { dueDate: "2026-12-06" },
      { isImportant: true },
    ]) {
      expect(
        todoEntryCreateSchema.safeParse({ content: "待办", ...extra }).success,
      ).toBe(false);
      expect(
        todoEntryUpdateSchema.safeParse({
          content: "待办",
          expectedVersion: 1,
          ...extra,
        }).success,
      ).toBe(false);
    }
  });

  it("accepts optional bounded text search without extra filters", () => {
    expect(todoEntryQuerySchema.parse({})).toEqual({ q: "" });
    expect(todoEntryQuerySchema.parse({ q: "  评审  " })).toEqual({
      q: "评审",
    });
    expect(todoEntryQuerySchema.parse({ q: "100% _ 进度" })).toEqual({
      q: "100% _ 进度",
    });
    expect(
      todoEntryQuerySchema.safeParse({ q: "字".repeat(201) }).success,
    ).toBe(false);
    expect(todoEntryQuerySchema.safeParse({ userId: 1 }).success).toBe(false);
  });
});
