import { afterEach, expect, it, vi } from "vitest";
import { todoApi } from "../src/api/todos";
afterEach(() => vi.unstubAllGlobals());
it("独立待办记录通过专属CRUD端点传完整正文和版本", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  vi.stubGlobal("fetch", fetcher);
  await todoApi.list({ q: "中文 & 查询" });
  const url = new URL(fetcher.mock.calls[0]![0], "http://local");
  expect(url.pathname).toBe("/api/todo");
  expect(url.searchParams.get("q")).toBe("中文 & 查询");
  await todoApi.create({ content: "# 正文\n两行一条记录" });
  expect(fetcher.mock.calls[1]![1].method).toBe("POST");
  expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({
    content: "# 正文\n两行一条记录",
  });
  await todoApi.get(7);
  expect(fetcher.mock.calls[2]![0]).toBe("/api/todo/7");
  await todoApi.update(7, { expectedVersion: 2, isCompleted: true });
  expect(fetcher.mock.calls[3]![0]).toBe("/api/todo/7");
  expect(JSON.parse(fetcher.mock.calls[3]![1].body)).toEqual({
    expectedVersion: 2,
    isCompleted: true,
  });
});
