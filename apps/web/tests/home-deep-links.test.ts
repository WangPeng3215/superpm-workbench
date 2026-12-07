import { readFileSync } from "node:fs";
import { compileScript, parse } from "@vue/compiler-sfc";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import * as vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
let route: any;
let table: any;
const replace = vi.fn();
const create = vi.fn();
const noteList = vi.fn();
const recoverNoteDrafts = vi.fn();
const projectGet = vi.fn();
const projectTaskGet = vi.fn();
const saverFlush = vi.fn();
const warning = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function mountSource(file: string, props: Record<string, unknown> = {}) {
  const { descriptor } = parse(
    readFileSync(new URL("../src/" + file, import.meta.url), "utf8"),
  );
  const code = transpileModule(
    compileScript(descriptor, { id: file }).content,
    {
      compilerOptions: {
        module: ModuleKind.CommonJS,
        target: ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const module = { exports: {} as { default: any } };
  const require = (name: string): unknown => {
    if (name === "vue") return vue;
    if (name === "vue-router")
      return {
        useRoute: () => route,
        useRouter: () => ({ replace, push: vi.fn() }),
        onBeforeRouteLeave: () => {},
      };
    if (name === "element-plus")
      return {
        ElMessage: { warning, error: warning },
        ElMessageBox: { confirm: vi.fn() },
      };
    if (name.endsWith("/useEditableTable"))
      return { useEditableTable: () => table };
    if (name.endsWith("/api/notes")) return { noteApi: { list: noteList } };
    if (name.endsWith("/note-draft")) return { recoverNoteDrafts };
    if (name.endsWith("/api/projects"))
      return {
        projectApi: { get: projectGet, list: async () => ({ items: [] }) },
      };
    if (name.endsWith("/api/project-tasks"))
      return {
        projectTaskApi: {
          get: projectTaskGet,
          list: async () => ({ items: [], total: 0, canCreate: false }),
        },
      };
    if (name.endsWith("/api/client"))
      return { errorMessage: (error: Error) => error.message, ApiError: Error };
    if (name.endsWith("/stores/auth"))
      return { authStore: { user: { id: 1 } } };
    if (name.endsWith("/stores/tabs")) return { setTabLabel: vi.fn() };
    if (name.endsWith("/stores/editing-sessions"))
      return {
        registerEditingSession: () => () => {},
        invalidateProjectSessions: vi.fn(),
      };
    if (name.endsWith("/versioned-autosave"))
      return {
        createVersionedAutoSave: () => ({
          flush: saverFlush,
          schedule: vi.fn(),
          dispose: vi.fn(),
          invalidate: vi.fn(),
        }),
      };
    if (name === "@superpm/shared")
      return {
        noteTypes: [],
        priorities: [],
        dateFields: [],
        projectCreateSchema: {
          safeParse: (value: unknown) => ({ success: true, data: value }),
        },
      };
    if (name.endsWith("/components/decorativeIcon"))
      return { decorative: () => ({}) };
    return {};
  };
  new Function("require", "module", "exports", code)(
    require,
    module,
    module.exports,
  );
  const component = module.exports.default;
  const setup = component.setup;
  let state: any;
  component.setup = (props: any, context: any) => {
    state = setup(props, context);
    return state;
  };
  component.render = () => null;
  const root = {};
  renderer.render(vue.h(component, props), root);
  disposers.push(() => renderer.render(null, root));
  return state;
}

async function settle() {
  for (let count = 0; count < 12; count++) await vue.nextTick();
}

beforeEach(() => {
  vi.clearAllMocks();
  route = vue.reactive({ path: "/requirements", params: {}, query: {} });
  replace.mockImplementation(async (target) => {
    route.query = target.query;
  });
  table = {
    loading: vue.ref(true),
    loadError: vue.ref(""),
    editing: vue.ref(false),
    editingId: vue.ref(null),
    filters: vue.reactive({}),
    visibleColumns: vue.ref([]),
    create,
  };
  create.mockResolvedValue(undefined);
  noteList.mockResolvedValue([]);
  recoverNoteDrafts.mockReturnValue([]);
  saverFlush.mockResolvedValue(true);
  projectGet.mockResolvedValue({
    project: { id: 7, projectNo: "PRJ-0007", name: "项目", version: 1 },
    capabilities: { canEditProject: true },
    members: [],
  });
  vi.stubGlobal("sessionStorage", { getItem: () => null, removeItem: vi.fn() });
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    scrollTo: vi.fn(),
  });
  vi.stubGlobal("document", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    querySelector: () => null,
  });
});

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
});

describe("首页一次性新建入口", () => {
  it("个人清单内消费新建便签参数后保留文字便签视图", async () => {
    route.path = "/notes";
    route.query = { create: "1", source: "home" };
    const state = mountSource("pages/NotesPage.vue", { embedded: true });
    await settle();
    expect(state.notes.value).toHaveLength(1);
    expect(route.query).toEqual({ source: "home", view: "notes" });
  });
  it("需求新建等待列表及草稿恢复完成，并仅消费自己的参数", async () => {
    route.query = { create: "1", q: "保留筛选" };
    mountSource("features/requirements/RequirementTable.vue");
    await settle();
    expect(create).not.toHaveBeenCalled();
    table.loading.value = false;
    await settle();
    expect(create).toHaveBeenCalledTimes(1);
    expect(route.query).toEqual({ q: "保留筛选" });
    await settle();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("需求列表再次收到创建参数时仍调用已有草稿保护入口", async () => {
    table.loading.value = false;
    table.editing.value = true;
    mountSource("features/requirements/RequirementTable.vue");
    await settle();
    route.query = { create: "1" };
    await settle();
    expect(create).toHaveBeenCalledTimes(1);
    expect(table.editing.value).toBe(true);
    expect(route.query).toEqual({});
  });

  it("便签新建等待初始列表完成，保留路由其他参数且不重复添加草稿", async () => {
    route.path = "/notes";
    route.query = { create: "1", source: "home" };
    const initial = deferred<any[]>();
    noteList.mockReturnValueOnce(initial.promise);
    const state = mountSource("pages/NotesPage.vue");
    await settle();
    expect(state.notes.value).toEqual([]);
    initial.resolve([]);
    await settle();
    expect(state.notes.value).toHaveLength(1);
    expect(state.notes.value[0].id).toBeLessThan(0);
    expect(route.query).toEqual({ source: "home" });
    await settle();
    expect(state.notes.value).toHaveLength(1);
  });

  it("恢复的便签保存被阻止时保留原草稿，不增加新的空便签", async () => {
    route.path = "/notes";
    route.query = { create: "1" };
    const initial = deferred<any[]>();
    noteList.mockReturnValueOnce(initial.promise);
    const recovered = { id: -71, title: "恢复标题", content: "未保存内容" };
    recoverNoteDrafts.mockReturnValue([recovered]);
    const state = mountSource("pages/NotesPage.vue");
    const flush = vi.fn(async () => false);
    vue.watch(
      state.notes,
      () => {
        state.cardRefs.value = [{ flush }];
      },
      { flush: "sync" },
    );
    initial.resolve([]);
    await settle();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(state.notes.value).toEqual([expect.objectContaining(recovered)]);
    expect(route.query).toEqual({});
  });

  it("便签列表加载失败时保留创建请求，成功重试后才添加草稿", async () => {
    route.path = "/notes";
    route.query = { create: "1" };
    noteList.mockRejectedValueOnce(new Error("暂不可用"));
    const state = mountSource("pages/NotesPage.vue");
    await settle();
    expect(state.notes.value).toEqual([]);
    expect(route.query).toEqual({ create: "1" });
    await state.load();
    await settle();
    expect(state.notes.value).toHaveLength(1);
    expect(route.query).toEqual({});
  });

  it("已卸载便签页的迟到响应不消费重新进入页面的新建参数", async () => {
    route.path = "/notes";
    route.query = { create: "1" };
    const initial = deferred<any[]>();
    noteList.mockReturnValueOnce(initial.promise);
    const state = mountSource("pages/NotesPage.vue");
    disposers.pop()?.();
    initial.resolve([]);
    await settle();
    expect(state.notes.value).toEqual([]);
    expect(route.query).toEqual({ create: "1" });
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("首页项目深链接", () => {
  beforeEach(() => {
    route.path = "/projects/7";
    route.params = { id: "7" };
  });

  it("等待项目加载后通过已有导航打开指定项目任务", async () => {
    route.query = { tab: "tasks", task: "42", source: "home" };
    const initial = deferred<any>();
    projectGet.mockReturnValueOnce(initial.promise);
    const state = mountSource("pages/ProjectDetailPage.vue");
    const openTaskById = vi.fn(async () => true);
    state.tasks.value = { openTaskById };
    await settle();
    expect(openTaskById).not.toHaveBeenCalled();
    initial.resolve({
      project: { id: 7, projectNo: "PRJ-0007", name: "项目", version: 1 },
      capabilities: { canEditProject: true },
      members: [],
    });
    await settle();
    expect(state.activeTab.value).toBe("tasks");
    expect(openTaskById).toHaveBeenCalledWith(42);
    expect(route.query).toEqual({ source: "home" });
  });

  it("缓存项目页接收无任务ID的页签切换并遵守未保存保护", async () => {
    const state = mountSource("pages/ProjectDetailPage.vue");
    await settle();
    route.query = { tab: "tasks" };
    await settle();
    expect(state.activeTab.value).toBe("tasks");
    saverFlush.mockResolvedValueOnce(false);
    route.query = { tab: "overview" };
    await settle();
    expect(state.activeTab.value).toBe("tasks");
    expect(route.query).toEqual({});
    route.query = { tab: "overview" };
    await settle();
    expect(state.activeTab.value).toBe("overview");
  });

  it("不把非法任务ID或其他项目的query作为任务定位执行", async () => {
    route.query = { tab: "tasks", task: "1.5" };
    const state = mountSource("pages/ProjectDetailPage.vue");
    const openTaskById = vi.fn();
    state.tasks.value = { openTaskById };
    await settle();
    expect(openTaskById).not.toHaveBeenCalled();
    route.path = "/projects/8";
    route.params = { id: "8" };
    route.query = { tab: "tasks", task: "42" };
    await settle();
    expect(openTaskById).not.toHaveBeenCalled();
  });

  it("等待保存时收到更新的任务链接，不会清除或遗漏后续目标", async () => {
    const state = mountSource("pages/ProjectDetailPage.vue");
    const openTaskById = vi.fn(async () => true);
    state.tasks.value = { openTaskById };
    await settle();
    const saving = deferred<boolean>();
    saverFlush.mockReturnValueOnce(saving.promise);
    route.query = { tab: "tasks", task: "41" };
    await settle();
    route.query = { tab: "tasks", task: "42" };
    await settle();
    saving.resolve(true);
    await settle();
    expect(openTaskById).toHaveBeenLastCalledWith(42);
    expect(openTaskById).toHaveBeenCalledTimes(1);
    expect(route.query).toEqual({});
  });

  it("交付待处理链接映射到交付页签并打开指定记录", async () => {
    route.query = { tab: "deliveries", delivery: "18" };
    const state = mountSource("pages/ProjectDetailPage.vue");
    const openDeliveryById = vi.fn(async () => true);
    state.delivery.value = { openDeliveryById };
    await settle();
    expect(state.activeTab.value).toBe("delivery");
    expect(openDeliveryById).toHaveBeenCalledWith(18);
    expect(route.query).toEqual({});
  });
});

describe("项目任务定位的范围保护", () => {
  it("跨项目任务不会显示在当前项目详情内", async () => {
    projectTaskGet.mockResolvedValueOnce({ id: 42, projectId: 8 });
    const state = mountSource("features/projects/ProjectTasksPanel.vue", {
      projectId: 7,
      members: [],
    });
    expect(await state.openTaskById(42)).toBe(false);
    expect(state.selected.value).toBeUndefined();
    expect(state.detailOpen.value).toBe(false);
  });

  it("当前项目任务仍复用既有详情打开逻辑", async () => {
    projectTaskGet.mockResolvedValueOnce({ id: 42, projectId: 7 });
    const state = mountSource("features/projects/ProjectTasksPanel.vue", {
      projectId: 7,
      members: [],
    });
    expect(await state.openTaskById(42)).toBe(true);
    expect(state.selected.value.id).toBe(42);
    expect(state.detailOpen.value).toBe(true);
  });
});
