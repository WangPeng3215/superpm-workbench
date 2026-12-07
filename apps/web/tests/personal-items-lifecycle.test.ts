import { readFileSync } from "node:fs";
import { compileScript, parse } from "@vue/compiler-sfc";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import * as vue from "vue";
import * as shared from "@superpm/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  usePersonalItems,
  personalItemKey,
} from "../src/features/personal-lists/usePersonalItems";
import { entryPreview } from "../src/features/personal-lists/todo-markdown";

const renderer = vue.createRenderer<any, any>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  insert: () => {},
  remove: () => {},
  setText: () => {},
  setElementText: () => {},
  parentNode: () => null,
  nextSibling: () => null,
  patchProp: () => {},
});
const disposers: Array<() => void> = [];
const activate: Array<() => void> = [],
  deactivate: Array<() => void> = [];
const guards: Array<() => boolean> = [];
const sessions = new Map<string, { flush: () => Promise<boolean> }>();
const route = vue.reactive({
  path: "/notes",
  query: {} as Record<string, string>,
});
const replace = vi.fn(),
  push = vi.fn(),
  confirm = vi.fn(),
  requirementSearch = vi.fn();
const note = {
  id: 1,
  kind: "note" as const,
  title: "旧标题",
  content: "# 完整正文",
  status: null,
  version: 1,
  createdAt: "2026-12-07",
  updatedAt: "2026-12-07",
};
const mixedItems = [
  { ...note, preview: note.content },
  {
    ...note,
    id: 2,
    kind: "todo" as const,
    title: "方案评审",
    preview: "方案已确认",
    status: "completed" as const,
  },
  {
    ...note,
    id: 3,
    kind: "todo" as const,
    title: "跟进反馈",
    preview: "等待回复",
    status: "in_progress" as const,
  },
  {
    ...note,
    id: 4,
    title: "方案草稿",
    preview: "记录方案思路",
  },
];
const api = {
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
};

function mountSource(file: string, props: Record<string, unknown> = {}) {
  const path = new URL("../src/" + file, import.meta.url);
  const { descriptor } = parse(readFileSync(path, "utf8"));
  const compiled = compileScript(descriptor, { id: file });
  const code = transpileModule(compiled.content, {
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} as { default: any } };
  const require = (name: string): unknown => {
    if (name === "vue")
      return {
        ...vue,
        onActivated: (hook: () => void) => activate.push(hook),
        onDeactivated: (hook: () => void) => deactivate.push(hook),
      };
    if (name === "vue-router")
      return {
        useRouter: () => ({ replace, push }),
        useRoute: () => route,
        onBeforeRouteLeave: (guard: () => boolean) => guards.push(guard),
      };
    if (name === "element-plus")
      return {
        ElMessage: { warning: vi.fn(), success: vi.fn() },
        ElMessageBox: { confirm },
      };
    if (name === "@superpm/shared") return shared;
    if (name.endsWith("/usePersonalItems"))
      return {
        usePersonalItems: () => usePersonalItems({ api }),
        personalItemKey,
      };
    if (name.endsWith("/todo-markdown")) return { entryPreview };
    if (name.endsWith("/doc-markdown"))
      return {
        documentToEditorHtml: (value: string) => value,
        htmlToMarkdown: (value: string) => value,
      };
    if (name.endsWith("/stores/editing-sessions"))
      return {
        registerEditingSession: (path: string, session: any) => {
          sessions.set(path, session);
          return () => sessions.delete(path);
        },
      };
    if (name.endsWith("/stores/auth"))
      return { authStore: { user: { id: 1 } } };
    if (name.endsWith("/decorativeIcon")) return { decorative: () => ({}) };
    if (name.endsWith("/requirement-options"))
      return { searchRequirementOptions: requirementSearch };
    if (name.endsWith("/api/client"))
      return { errorMessage: (error: Error) => error.message };
    return {};
  };
  new Function("require", "module", "exports", code)(
    require,
    module,
    module.exports,
  );
  const component = module.exports.default,
    setup = component.setup;
  let state: any;
  component.setup = (values: any, context: any) => {
    state = setup(values, context);
    return state;
  };
  component.render = () => null;
  const values = vue.shallowRef(props),
    root = {};
  const emits: Array<[string, ...unknown[]]> = [];
  renderer.render(
    vue.h({
      render: () =>
        vue.h(component, {
          ...values.value,
          "onUpdate:modelValue": (value: boolean) =>
            emits.push(["update:modelValue", value]),
        }),
    }),
    root,
  );
  disposers.push(() => renderer.render(null, root));
  return {
    state,
    emits,
    async setProps(next: Record<string, unknown>) {
      values.value = { ...values.value, ...next };
      await vue.nextTick();
    },
  };
}

beforeEach(() => {
  activate.length = deactivate.length = guards.length = 0;
  sessions.clear();
  route.path = "/notes";
  route.query = {};
  vi.clearAllMocks();
  api.list.mockResolvedValue([{ ...note, preview: note.content }]);
  api.get.mockResolvedValue(note);
  requirementSearch.mockResolvedValue([
    { id: 4, requirementNo: "REQ-4", name: "原选项" },
  ]);
  vi.stubGlobal("window", {
    setTimeout,
    clearTimeout,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getSelection: () => null,
  });
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
});

describe("统一记录的缓存生命周期", () => {
  it("切换应用页签不保存、不重查、不重置弹窗模式与正文", async () => {
    const { state } = mountSource("pages/PersonalListsPage.vue");
    await vue.nextTick();
    await state.openExisting(note);
    state.editEntry();
    state.updateContent("未保存的正文和光标所在内容");
    const session = state.editorSession.value;
    api.list.mockClear();
    api.get.mockClear();
    expect(guards).toHaveLength(1);
    expect(guards[0]!()).toBe(true);
    deactivate.forEach((hook) => hook());
    expect(state.pageActive.value).toBe(false);
    route.path = "/home";
    await vue.nextTick();
    route.path = "/notes";
    activate.forEach((hook) => hook());
    await vue.nextTick();
    expect(state.pageActive.value).toBe(true);
    expect(state.dialogOpen.value).toBe(true);
    expect(state.dialogMode.value).toBe("edit");
    expect(state.editorSession.value).toBe(session);
    expect(state.editorHtml.value).toBe("未保存的正文和光标所在内容");
    expect(state.content.value).toBe("未保存的正文和光标所在内容");
    expect(api.list).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
  });
  it("快捷新建参数不覆盖已打开的便签草稿，只消费URL参数", async () => {
    const { state } = mountSource("pages/PersonalListsPage.vue");
    state.openCreate("note");
    state.updateContent("正在写的想法");
    route.query = { create: "1" };
    await vue.nextTick();
    expect(state.kind.value).toBe("note");
    expect(state.content.value).toBe("正在写的想法");
    expect(state.dialogMode.value).toBe("create");
    expect(replace).toHaveBeenCalledWith({ path: "/notes", query: {} });
    expect(api.create).not.toHaveBeenCalled();
  });
  it("保存失败时关闭页签的编辑会话被阻止，正文仍保留", async () => {
    const { state } = mountSource("pages/PersonalListsPage.vue");
    state.openCreate("todo");
    state.updateContent("本地草稿");
    api.create.mockRejectedValueOnce(new Error("服务未连接"));
    expect(await sessions.get("/notes")!.flush()).toBe(false);
    expect(state.dialogOpen.value).toBe(true);
    expect(state.content.value).toBe("本地草稿");
  });
});

describe("统一记录的分类筛选", () => {
  it("默认展示混合列表，便签与Todo筛选只改变可见行及完成数", async () => {
    api.list.mockResolvedValueOnce(mixedItems);
    const { state } = mountSource("pages/PersonalListsPage.vue");
    await vue.nextTick();
    expect(state.kindFilter?.value).toBe("all");
    expect(
      state.rows.value.map((item: any) => item.kind + ":" + item.id),
    ).toEqual(["note:1", "todo:2", "todo:3", "note:4"]);
    expect(state.completedCount.value).toBe(1);
    api.list.mockClear();

    state.kindFilter.value = "note";
    expect(state.rows.value.map((item: any) => item.id)).toEqual([1, 4]);
    expect(state.completedCount.value).toBe(0);
    state.kindFilter.value = "todo";
    expect(state.rows.value.map((item: any) => item.id)).toEqual([2, 3]);
    expect(state.completedCount.value).toBe(1);
    state.kindFilter.value = "all";
    expect(state.rows.value).toHaveLength(4);
    expect(state.items.value).toHaveLength(4);
    expect(api.list).not.toHaveBeenCalled();
  });

  it("分类筛选叠加服务端搜索结果，切换分类不会另发搜索请求", async () => {
    api.list
      .mockResolvedValueOnce(mixedItems)
      .mockResolvedValueOnce([mixedItems[1], mixedItems[3]]);
    const { state } = mountSource("pages/PersonalListsPage.vue");
    await vue.nextTick();
    expect(state.kindFilter?.value).toBe("all");
    state.kindFilter.value = "note";
    state.searchText.value = "方案";
    state.search();
    await vue.nextTick();

    expect(api.list).toHaveBeenLastCalledWith({ q: "方案" });
    expect(state.rows.value.map((item: any) => item.id)).toEqual([4]);
    expect(state.completedCount.value).toBe(0);
    state.kindFilter.value = "todo";
    expect(state.rows.value.map((item: any) => item.id)).toEqual([2]);
    expect(state.completedCount.value).toBe(1);
    state.kindFilter.value = "all";
    expect(state.rows.value.map((item: any) => item.id)).toEqual([2, 4]);
    expect(state.items.value).toHaveLength(2);
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it("新建默认类型跟随分类，显式传入类型始终优先", async () => {
    const { state } = mountSource("pages/PersonalListsPage.vue");
    expect(state.kindFilter?.value).toBe("all");
    state.openCreate();
    expect(state.kind.value).toBe("todo");
    await state.closeDialog();

    state.kindFilter.value = "note";
    state.openCreate();
    expect(state.kind.value).toBe("note");
    await state.closeDialog();
    state.openCreate("todo");
    expect(state.kind.value).toBe("todo");
    await state.closeDialog();

    state.kindFilter.value = "todo";
    state.openCreate();
    expect(state.kind.value).toBe("todo");
    await state.closeDialog();
    state.openCreate("note");
    expect(state.kind.value).toBe("note");
  });

  it("切换列表便签视图与应用页签保留分类及当前编辑会话，且不重新加载", async () => {
    api.list.mockResolvedValueOnce(mixedItems);
    const { state } = mountSource("pages/PersonalListsPage.vue");
    await vue.nextTick();
    expect(state.kindFilter?.value).toBe("all");
    state.kindFilter.value = "note";
    await state.openExisting(note);
    state.editEntry();
    state.updateContent("分类切换前未保存的便签内容");
    const session = state.editorSession.value;
    const editorHtml = state.editorHtml.value;
    api.list.mockClear();
    api.get.mockClear();

    state.displayView.value = "notes";
    await vue.nextTick();
    expect(state.kindFilter.value).toBe("note");
    state.displayView.value = "list";
    expect(guards[0]!()).toBe(true);
    deactivate.forEach((hook) => hook());
    route.path = "/home";
    await vue.nextTick();
    route.path = "/notes";
    activate.forEach((hook) => hook());
    await vue.nextTick();

    expect(state.kindFilter.value).toBe("note");
    expect(state.displayView.value).toBe("list");
    expect(state.rows.value.every((item: any) => item.kind === "note")).toBe(
      true,
    );
    expect(state.dialogOpen.value).toBe(true);
    expect(state.dialogMode.value).toBe("edit");
    expect(state.editorSession.value).toBe(session);
    expect(state.editorHtml.value).toBe(editorHtml);
    expect(state.content.value).toBe("分类切换前未保存的便签内容");
    expect(api.list).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
  });
});

describe("首页 Todo 定位与草稿保护", () => {
  it("首页链接按类型和ID打开完整详情，消费参数但保留其他query", async () => {
    route.query = { kind: "todo", item: "42", source: "home" };
    api.get.mockResolvedValueOnce({
      ...note,
      kind: "todo",
      id: 42,
      title: "",
      status: "in_progress",
      content: "# 首页定位的Todo\n\n完整正文",
    });
    const { state } = mountSource("pages/PersonalListsPage.vue");
    await vue.nextTick();
    await vue.nextTick();
    expect(state.kindFilter.value).toBe("todo");
    expect(api.get).toHaveBeenCalledWith("todo", 42);
    expect(state.dialogOpen.value).toBe(true);
    expect(state.dialogMode.value).toBe("view");
    expect(state.selectedId.value).toBe(42);
    expect(state.content.value).toContain("完整正文");
    expect(replace).toHaveBeenCalledWith({
      path: "/notes",
      query: { source: "home" },
    });
  });

  it("首页查看全部只切换分类，非法记录ID不触发详情请求", async () => {
    route.query = { kind: "todo" };
    const { state } = mountSource("pages/PersonalListsPage.vue");
    await vue.nextTick();
    expect(state.kindFilter.value).toBe("todo");
    expect(state.dialogOpen.value).toBe(false);
    for (const id of ["-1", "0", "1.5", "1e3", "9007199254740992"]) {
      route.query = { kind: "todo", item: id };
      await vue.nextTick();
    }
    expect(api.get).not.toHaveBeenCalled();
  });

  it("缓存弹窗有未保存正文时，首页定位链接不会重置原实例和草稿", async () => {
    const { state } = mountSource("pages/PersonalListsPage.vue");
    await vue.nextTick();
    state.openCreate("note");
    state.updateContent("原来的未保存便签");
    const session = state.editorSession.value;
    route.query = { kind: "todo", item: "42" };
    await vue.nextTick();
    expect(state.dialogMode.value).toBe("create");
    expect(state.kind.value).toBe("note");
    expect(state.content.value).toBe("原来的未保存便签");
    expect(state.editorSession.value).toBe(session);
    expect(api.get).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith({ path: "/notes", query: {} });
  });
});

describe("需求引用浮层的缓存可见性", () => {
  it("默认保持原来的弹窗交互，active失活后隐藏且回来不重复搜索或重置", async () => {
    const { state, emits, setProps } = mountSource(
      "features/requirements/RequirementReferenceDialog.vue",
      { modelValue: false },
    );
    await setProps({ modelValue: true });
    await vue.nextTick();
    expect(state.visible.value).toBe(true);
    expect(requirementSearch).toHaveBeenCalledTimes(1);
    state.keyword.value = "保留搜索词";
    const options = state.options.value;
    await setProps({ active: false });
    expect(state.visible.value).toBe(false);
    state.updateVisible(false);
    expect(emits).toHaveLength(0);
    await setProps({ active: true });
    expect(state.visible.value).toBe(true);
    expect(state.keyword.value).toBe("保留搜索词");
    expect(state.options.value).toBe(options);
    expect(requirementSearch).toHaveBeenCalledTimes(1);
    state.updateVisible(false);
    expect(emits).toEqual([["update:modelValue", false]]);
  });
});
