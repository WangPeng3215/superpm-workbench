import { afterEach, expect, it, vi } from "vitest";
import { personalItemApi } from "../src/api/personal-items";

afterEach(() => vi.unstubAllGlobals());

it("统一记录按类型与ID访问，携带完整Markdown、版本并物理删除", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  vi.stubGlobal("fetch", fetcher);
  await personalItemApi.list({ q: "想法 & 待办" });
  const url = new URL(fetcher.mock.calls[0]![0], "http://local");
  expect(url.pathname).toBe("/api/personal-items");
  expect(url.searchParams.get("q")).toBe("想法 & 待办");
  await personalItemApi.create({ kind: "note", content: "# 想法\n- [ ] 正文" });
  expect(fetcher.mock.calls[1]![1].method).toBe("POST");
  expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({
    kind: "note",
    content: "# 想法\n- [ ] 正文",
  });
  await personalItemApi.get("note", 7);
  expect(fetcher.mock.calls[2]![0]).toBe("/api/personal-items/note/7");
  await personalItemApi.update("todo", 7, {
    expectedVersion: 3,
    status: "completed",
  });
  expect(fetcher.mock.calls[3]![0]).toBe("/api/personal-items/todo/7");
  expect(JSON.parse(fetcher.mock.calls[3]![1].body)).toEqual({
    expectedVersion: 3,
    status: "completed",
  });
  fetcher.mockResolvedValueOnce({ ok: true, status: 204 });
  await expect(personalItemApi.remove("note", 7)).resolves.toBeUndefined();
  expect(fetcher.mock.calls[4]![0]).toBe("/api/personal-items/note/7");
  expect(fetcher.mock.calls[4]![1].method).toBe("DELETE");
});
