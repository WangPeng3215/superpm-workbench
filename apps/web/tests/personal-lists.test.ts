import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/client";
import {
  appendRequirementLink,
  entryPreview,
  isSafeTodoLink,
} from "../src/features/personal-lists/todo-markdown";
import {
  personalListsQueryNeedsFlush,
  useTodoEntries,
} from "../src/features/personal-lists/useTodoEntries";

const entry = (id = 1, content = "# 第一件事\n完整正文", version = 1) => ({
  id,
  content,
  version,
  isCompleted: false,
  createdAt: "2026-12-06T00:00:00Z",
  updatedAt: "2026-12-06T00:00:00Z",
});
const summary = (id = 1) => {
  const { content, ...value } = entry(id);
  return { ...value, preview: content.slice(0, 500) };
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function setup() {
  const api = {
    list: vi.fn().mockResolvedValue([summary()]),
    get: vi.fn().mockImplementation(async (id) => entry(id)),
    create: vi
      .fn()
      .mockImplementation(async (value) => entry(2, value.content)),
    update: vi.fn().mockImplementation(async (id, value) => ({
      ...entry(
        id,
        value.content ?? entry(id).content,
        value.expectedVersion + 1,
      ),
      ...value,
      version: value.expectedVersion + 1,
    })),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  return { api, state: useTodoEntries({ api }) };
}

describe("独立Markdown待办记录", () => {
  it("列表只读摘要，详情请求完整正文，绝不以preview作为编辑初值", async () => {
    const { api, state } = setup();
    api.list.mockResolvedValue([{ ...summary(), preview: "截断摘要" }]);
    await state.loadEntries();
    expect(state.items.value[0]?.preview).toBe("截断摘要");
    expect(await state.openEntry(1)).toBe(true);
    expect(api.get).toHaveBeenCalledWith(1);
    expect(state.content.value).toBe("# 第一件事\n完整正文");
  });
  it("每次新建只创建一条独立记录，整个Markdown正文不拆行", async () => {
    const { api, state } = setup();
    state.newEntry();
    state.setContent("## 正文\n- [ ] 甲\n- [ ] 乙");
    expect(await state.flush()).toBe(true);
    expect(api.create).toHaveBeenCalledWith({
      content: "## 正文\n- [ ] 甲\n- [ ] 乙",
    });
    expect(state.items.value).toHaveLength(1);
    expect(state.selected.value?.id).toBe(2);
    state.closeEntry();
    state.newEntry();
    state.setContent("另一条");
    await state.flush();
    expect(api.create).toHaveBeenCalledTimes(2);
  });
  it("编辑后只PATCH该条正文并携带正版本", async () => {
    const { api, state } = setup();
    await state.openEntry(1);
    state.setContent("编辑后\r\n保留换行");
    expect(await state.flush()).toBe(true);
    expect(api.update).toHaveBeenCalledWith(1, {
      content: "编辑后\r\n保留换行",
      expectedVersion: 1,
    });
    expect(state.dirty.value).toBe(false);
  });
  it("保存中继续输入会用最新版本再保存，保留输入", async () => {
    const { api, state } = setup();
    await state.openEntry(1);
    const pending = deferred<ReturnType<typeof entry>>();
    api.update.mockReturnValueOnce(pending.promise);
    state.setContent("第一版");
    const saving = state.flush();
    state.setContent("第二版");
    pending.resolve(entry(1, "第一版", 2));
    expect(await saving).toBe(true);
    expect(api.update).toHaveBeenLastCalledWith(1, {
      content: "第二版",
      expectedVersion: 2,
    });
    expect(state.content.value).toBe("第二版");
  });
  it("创建中输入不会重复POST，后续输入PATCH新记录", async () => {
    const { api, state } = setup();
    const pending = deferred<ReturnType<typeof entry>>();
    api.create.mockReturnValueOnce(pending.promise);
    state.newEntry();
    state.setContent("初始");
    const saving = state.flush();
    state.setContent("继续编辑");
    pending.resolve(entry(9, "初始"));
    expect(await saving).toBe(true);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.update).toHaveBeenLastCalledWith(9, {
      content: "继续编辑",
      expectedVersion: 1,
    });
  });
  it("失败和409均保留输入，409不会自动重试覆盖", async () => {
    const { api, state } = setup();
    await state.openEntry(1);
    state.setContent("未保存");
    api.update.mockRejectedValueOnce(new Error("网络失败"));
    expect(await state.flush()).toBe(false);
    expect(state.content.value).toBe("未保存");
    api.update.mockRejectedValueOnce(new ApiError("冲突", "CONFLICT", 409));
    expect(await state.flush()).toBe(false);
    expect(state.conflict.value).toBe(true);
    expect(await state.flush()).toBe(false);
    expect(api.update).toHaveBeenCalledTimes(2);
    expect(state.content.value).toBe("未保存");
  });
  it("完成状态属于记录而非Markdown，并使用列表版本", async () => {
    const { api, state } = setup();
    await state.loadEntries();
    expect(await state.setCompleted(1, true)).toBe(true);
    expect(api.update).toHaveBeenCalledWith(1, {
      isCompleted: true,
      expectedVersion: 1,
    });
    expect(state.items.value[0]?.isCompleted).toBe(true);
  });
  it("完成保存等待期间标忙，失败后保留服务器状态并解除忙碌", async () => {
    const { api, state } = setup();
    await state.loadEntries();
    const pending = deferred<ReturnType<typeof entry>>();
    api.update.mockReturnValueOnce(pending.promise);
    const saving = state.setCompleted(1, true);
    expect(state.busyIds.has(1)).toBe(true);
    expect(state.items.value[0]?.isCompleted).toBe(false);
    expect(await state.setCompleted(1, false)).toBe(false);
    expect(api.update).toHaveBeenCalledTimes(1);
    pending.reject(new Error("完成保存失败"));
    expect(await saving).toBe(false);
    expect(state.busyIds.has(1)).toBe(false);
    expect(state.items.value[0]?.isCompleted).toBe(false);
    expect(state.loadError.value).toBe("完成保存失败");
  });
  it("模糊搜索只接受最后一次返回结果", async () => {
    const { api, state } = setup();
    const old = deferred<ReturnType<typeof summary>[]>();
    api.list.mockReturnValueOnce(old.promise);
    const first = state.loadEntries("旧查询");
    api.list.mockResolvedValue([summary(2)]);
    await state.loadEntries("新查询");
    old.resolve([summary(1)]);
    expect(await first).toBe(false);
    expect(state.items.value[0]?.id).toBe(2);
    expect(api.list).toHaveBeenLastCalledWith({ q: "新查询" });
  });
  it("迟到详情响应不能覆盖之后打开的另一条记录", async () => {
    const { api, state } = setup();
    const old = deferred<ReturnType<typeof entry>>();
    api.get.mockReturnValueOnce(old.promise);
    const first = state.openEntry(1);
    await state.openEntry(2);
    old.resolve(entry(1));
    expect(await first).toBe(false);
    expect(state.selected.value?.id).toBe(2);
  });
  it("初始列表未返回时新增会重取完整列表，不遗失原有记录", async () => {
    const { api, state } = setup();
    const pending = deferred<ReturnType<typeof summary>[]>();
    api.list
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue([summary(2), summary(1)]);
    const initial = state.loadEntries();
    state.newEntry();
    state.setContent("新记录");
    await state.flush();
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    pending.resolve([summary(1)]);
    expect(await initial).toBe(false);
    expect(state.items.value.map((item) => item.id)).toEqual([2, 1]);
  });
  it("搜索中修改旧行会重取当前查询，不能残留上一查询的行", async () => {
    const { api, state } = setup();
    api.list.mockResolvedValueOnce([summary(1), summary(2)]);
    await state.loadEntries();
    const pending = deferred<ReturnType<typeof summary>[]>();
    api.list
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue([summary(3)]);
    const searching = state.loadEntries("仅此查询");
    await state.setCompleted(1, true);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    pending.resolve([summary(4)]);
    expect(await searching).toBe(false);
    expect(state.items.value.map((item) => item.id)).toEqual([3]);
    expect(api.list).toHaveBeenLastCalledWith({ q: "仅此查询" });
  });
  it("账号切换使旧保存失效，不能继续后续写入或改新账号状态", async () => {
    const { api, state } = setup();
    await state.openEntry(1);
    const old = deferred<ReturnType<typeof entry>>();
    api.update.mockReturnValueOnce(old.promise);
    state.setContent("账号一");
    const saving = state.flush();
    state.setContent("账号一后续");
    state.reset();
    await state.openEntry(2);
    old.resolve(entry(1, "账号一", 2));
    expect(await saving).toBe(false);
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(state.selected.value?.id).toBe(2);
  });
});

describe("Markdown正文与摘要小工具", () => {
  it("标题与摘要由原文派生，不需要额外标题字段", () => {
    expect(entryPreview("# 处理发布\n记录正文")).toEqual({
      title: "处理发布",
      excerpt: "记录正文",
    });
    expect(entryPreview("")).toEqual({ title: "未命名待办", excerpt: "" });
  });
  it("关联仅追加一个需求链接段落，原文和转义示例逐字保留", () => {
    const source = "正文\r\n\\[示例](/requirements/1)\r\n";
    expect(
      appendRequirementLink(source, {
        id: 7,
        requirementNo: "REQ-7",
        name: "需求 [新版]",
      }),
    ).toBe(source + "\r\n[#REQ-7 需求 \\[新版\\]](/requirements/7)");
  });
  it("未闭合围栏不能把新关联误存为代码", () => {
    expect(
      appendRequirementLink("~~~md\n代码", {
        id: 7,
        requirementNo: "REQ-7",
        name: "需求",
      }),
    ).toBe(null);
  });
  it("不接受危险链接协议", () => {
    for (const link of [
      "javascript:alert(1)",
      "data:text/html,evil",
      "//evil.test",
      "/\\evil.test",
      "file:///tmp/a",
    ])
      expect(isSafeTodoLink(link)).toBe(false);
    expect(isSafeTodoLink("/requirements/7")).toBe(true);
  });
});

it("便签消费create不flush，真实视图切换和新建仍flush", () => {
  expect(personalListsQueryNeedsFlush({ create: "1" }, { view: "notes" })).toBe(
    false,
  );
  expect(personalListsQueryNeedsFlush({}, { view: "notes" })).toBe(true);
  expect(personalListsQueryNeedsFlush({ view: "notes" }, {})).toBe(true);
  expect(
    personalListsQueryNeedsFlush(
      { view: "notes" },
      { view: "notes", create: "1" },
    ),
  ).toBe(true);
});
