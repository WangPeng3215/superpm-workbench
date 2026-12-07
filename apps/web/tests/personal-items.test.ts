import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/client";
import { usePersonalItems } from "../src/features/personal-lists/usePersonalItems";

const entry = (
  kind: "note" | "todo" = "todo",
  id = 1,
  content = "# 完整正文",
  version = 1,
) => ({
  kind,
  id,
  content,
  version,
  title: "",
  status: kind === "todo" ? ("in_progress" as const) : null,
  createdAt: "2026-12-07T00:00:00Z",
  updatedAt: "2026-12-07T00:00:00Z",
});
const summary = (kind: "note" | "todo" = "todo", id = 1) => {
  const { content, ...rest } = entry(kind, id);
  return { ...rest, preview: content.slice(0, 500) };
};
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function setup() {
  const api = {
    list: vi.fn().mockResolvedValue([summary("note"), summary("todo")]),
    get: vi.fn().mockImplementation(async (kind, id) => entry(kind, id)),
    create: vi
      .fn()
      .mockImplementation(async (value) => entry(value.kind, 2, value.content)),
    update: vi.fn().mockImplementation(async (kind, id, value) => ({
      ...entry(
        kind,
        id,
        value.content ?? "# 完整正文",
        value.expectedVersion + 1,
      ),
      ...(value.status ? { status: value.status } : {}),
    })),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  return { api, state: usePersonalItems({ api }) };
}

describe("便签与Todo统一记录", () => {
  it("超限正文保留完整本地草稿且保存被拒绝，缩短后才能保存", async () => {
    const { api, state } = setup();
    state.newEntry("note");
    const large = "文".repeat(100001);
    expect(state.setContent(large)).toBe(false);
    expect(state.content.value).toBe(large);
    expect(state.dirty.value).toBe(true);
    expect(await state.flush()).toBe(false);
    expect(api.create).not.toHaveBeenCalled();
    state.setContent("缩短后的正文");
    expect(await state.flush()).toBe(true);
    expect(api.create).toHaveBeenCalledWith({
      kind: "note",
      content: "缩短后的正文",
    });
  });
  it("保存创建请求期间不能切换记录类型", async () => {
    const { api, state } = setup();
    const pending = deferred<ReturnType<typeof entry>>();
    api.create.mockReturnValueOnce(pending.promise);
    state.newEntry("note");
    state.setContent("想法");
    const saving = state.flush();
    state.setKind("todo");
    expect(state.kind.value).toBe("note");
    pending.resolve(entry("note", 2, "想法"));
    expect(await saving).toBe(true);
    expect(state.selected.value?.kind).toBe("note");
  });
  it("相同数字ID的便签与Todo各自保留身份，详情读取全文", async () => {
    const { api, state } = setup();
    await state.loadEntries();
    expect(state.items.value).toHaveLength(2);
    await state.openEntry("note", 1);
    expect(api.get).toHaveBeenCalledWith("note", 1);
    expect(state.content.value).toBe("# 完整正文");
    expect(state.items.value).toHaveLength(2);
  });
  it("创建时选择类型，每份Markdown只创建一条记录", async () => {
    const { api, state } = setup();
    state.newEntry("note");
    state.setContent("## 想法\n- [ ] 甲\n- [ ] 乙");
    expect(await state.flush()).toBe(true);
    expect(api.create).toHaveBeenCalledWith({
      kind: "note",
      content: "## 想法\n- [ ] 甲\n- [ ] 乙",
    });
    expect(state.selected.value?.kind).toBe("note");
    state.newEntry("todo");
    state.setContent("另一件事");
    await state.flush();
    expect(api.create).toHaveBeenLastCalledWith({
      kind: "todo",
      content: "另一件事",
    });
  });
  it("Todo在进行中和已完成之间切换，便签不提交状态", async () => {
    const { api, state } = setup();
    await state.loadEntries();
    expect(await state.setStatus("note", 1, "completed")).toBe(false);
    expect(await state.setStatus("todo", 1, "completed")).toBe(true);
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(api.update).toHaveBeenCalledWith("todo", 1, {
      expectedVersion: 1,
      status: "completed",
    });
    expect(state.items.value.find((item) => item.kind === "todo")?.status).toBe(
      "completed",
    );
    expect(
      state.items.value.find((item) => item.kind === "note")?.status,
    ).toBeNull();
  });
  it("物理删除只移除对应kind的记录，打开的详情同步关闭", async () => {
    const { api, state } = setup();
    await state.loadEntries();
    await state.openEntry("note", 1);
    expect(await state.removeEntry("note", 1)).toBe(true);
    expect(api.remove).toHaveBeenCalledWith("note", 1);
    expect(state.items.value.map((item) => item.kind)).toEqual(["todo"]);
    expect(state.selected.value).toBeNull();
  });
  it("删除失败保留记录与本地编辑内容", async () => {
    const { api, state } = setup();
    await state.loadEntries();
    await state.openEntry("note", 1);
    state.setContent("未保存内容");
    api.remove.mockRejectedValueOnce(new Error("删除失败"));
    expect(await state.removeEntry("note", 1)).toBe(false);
    expect(state.items.value).toHaveLength(2);
    expect(state.content.value).toBe("未保存内容");
  });
  it("删除后迟到的列表和详情都不能让记录复活", async () => {
    const { api, state } = setup();
    await state.loadEntries();
    const pendingList = deferred<ReturnType<typeof summary>[]>();
    const pendingDetail = deferred<ReturnType<typeof entry>>();
    api.list
      .mockReturnValueOnce(pendingList.promise)
      .mockResolvedValueOnce([summary("todo")]);
    api.get.mockReturnValueOnce(pendingDetail.promise);
    const loading = state.loadEntries();
    const opening = state.openEntry("note", 1);
    await state.removeEntry("note", 1);
    pendingList.resolve([summary("note"), summary("todo")]);
    pendingDetail.resolve(entry("note"));
    await Promise.all([loading, opening]);
    expect(state.items.value.map((item) => item.kind)).toEqual(["todo"]);
    expect(state.selected.value).toBeNull();
  });
  it("版本冲突保留正文且阻止关闭页签时覆盖远端", async () => {
    const { api, state } = setup();
    await state.openEntry("todo", 1);
    state.setContent("本地仍需保留");
    api.update.mockRejectedValueOnce(
      new ApiError("冲突", "VERSION_CONFLICT", 409),
    );
    expect(await state.flush()).toBe(false);
    expect(state.content.value).toBe("本地仍需保留");
    expect(state.conflict.value).toBe(true);
    expect(await state.flush()).toBe(false);
    expect(api.update).toHaveBeenCalledTimes(1);
  });
  it("搜索只采用最后一次结果", async () => {
    const { api, state } = setup();
    const old = deferred<ReturnType<typeof summary>[]>();
    api.list
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce([summary("note", 2)]);
    const first = state.loadEntries("旧查询");
    await state.loadEntries("新查询");
    old.resolve([summary("todo")]);
    await first;
    expect(state.items.value[0]?.kind).toBe("note");
    expect(state.items.value[0]?.id).toBe(2);
  });
  it("账号重置后迟到保存不泄露记录", async () => {
    const { api, state } = setup();
    state.newEntry("note");
    state.setContent("旧账号草稿");
    const pending = deferred<ReturnType<typeof entry>>();
    api.create.mockReturnValueOnce(pending.promise);
    const saving = state.flush();
    state.reset();
    pending.resolve(entry("note", 2, "旧账号草稿"));
    expect(await saving).toBe(false);
    expect(state.items.value).toEqual([]);
    expect(state.content.value).toBe("");
  });
});
