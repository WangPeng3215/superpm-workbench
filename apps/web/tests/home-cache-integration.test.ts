import { readFileSync } from "node:fs";
import { compileScript, parse } from "@vue/compiler-sfc";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import * as vue from "vue";
import * as vueRouter from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";

interface Node {
  tag: string;
  props: Record<string, unknown>;
  children: Node[];
  parent: Node | null;
}
const node = (tag = ""): Node => ({
  tag,
  props: {},
  children: [],
  parent: null,
});
const renderer = vue.createRenderer<Node, Node>({
  createElement: node,
  createText: () => node(),
  createComment: () => node(),
  insert(child, parent, anchor) {
    if (child.parent)
      child.parent.children.splice(child.parent.children.indexOf(child), 1);
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    parent.children.splice(
      index < 0 ? parent.children.length : index,
      0,
      child,
    );
  },
  remove(child) {
    child.parent?.children.splice(child.parent.children.indexOf(child), 1);
    child.parent = null;
  },
  setText: () => {},
  setElementText: () => {},
  parentNode: (child) => child.parent,
  nextSibling: (child) =>
    child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null,
  patchProp: (element, key, _previous, value) => {
    element.props[key] = value;
  },
});
const disposers: Array<() => void> = [];

function compileSource(file: string, imports: Record<string, unknown>) {
  const { descriptor } = parse(
    readFileSync(new URL("../src/" + file, import.meta.url), "utf8"),
  );
  const compiled = compileScript(descriptor, {
    id: file,
    inlineTemplate: true,
  });
  const code = transpileModule(compiled.content, {
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} as { default: vue.Component } };
  new Function("require", "module", "exports", code)(
    (name: string) => imports[name] ?? {},
    module,
    module.exports,
  );
  return module.exports.default;
}

const empty = { render: () => null };
const passthrough = {
  setup:
    (_props: unknown, { slots }: vue.SetupContext) =>
    () =>
      vue.h("section", slots.default?.()),
};

async function mountWorkbench(query: string) {
  const projectGet = vi.fn(async () => ({
    project: { id: 7, projectNo: "PRJ-0007", name: "项目", version: 1 },
    capabilities: { canEditProject: true },
    members: [],
  }));
  const opened: number[] = [];
  const taskPanel = {
    setup(_props: unknown, { expose }: vue.SetupContext) {
      const task = vue.ref<number>();
      expose({
        openTaskById: async (id: number) => {
          task.value = id;
          opened.push(id);
          return true;
        },
      });
      return () =>
        task.value
          ? vue.h("div", { role: "dialog", "data-task": task.value })
          : null;
    },
  };
  const project = compileSource("pages/ProjectDetailPage.vue", {
    vue,
    "vue-router": vueRouter,
    "element-plus": { ElMessage: { warning: vi.fn() } },
    "@superpm/shared": {
      projectStatusLabels: {},
      projectCreateSchema: {
        safeParse: (value: unknown) => ({ success: true, data: value }),
      },
    },
    "../api/projects": { projectApi: { get: projectGet } },
    "../api/client": {
      ApiError: Error,
      errorMessage: (error: Error) => error.message,
    },
    "../stores/auth": { authStore: { user: { id: 1 } } },
    "../stores/tabs": { setTabLabel: vi.fn() },
    "../stores/editing-sessions": { registerEditingSession: () => () => {} },
    "../features/editing/versioned-autosave": {
      createVersionedAutoSave: () => ({
        flush: async () => true,
        dispose: vi.fn(),
      }),
    },
    "../components/decorativeIcon": { decorative: () => empty },
    ...Object.fromEntries(
      [
        "ProjectMembersDialog",
        "ProjectRequirementsPanel",
        "ProjectWorklogPanel",
        "ProjectDeliveryPanel",
        "ProjectOverviewPanel",
        "ProjectActivityPanel",
        "ProjectDocumentsPanel",
      ].map((name) => [
        "../features/projects/" + name + ".vue",
        { default: empty },
      ]),
    ),
    "../features/projects/ProjectRequirementsPanel.vue": {
      default: {
        setup(_props: unknown, { expose }: vue.SetupContext) {
          expose({ flush: async () => true });
          return () => null;
        },
      },
    },
    "../features/projects/ProjectTasksPanel.vue": { default: taskPanel },
  });
  const tabsStore = vue.reactive({
    tabs: [{ key: "/projects/7", path: "/projects/7" }],
  });
  const appComponent = compileSource("App.vue", {
    vue,
    "vue-router": vueRouter,
    "./api/client": { request: async () => ({}) },
    "./stores/tabs": { tabsStore, restoreTabs: () => {}, syncRoute: () => {} },
    ...Object.fromEntries(
      [
        "./components/layout/AppSidebar.vue",
        "./components/layout/AppTopbar.vue",
        "./features/online-tools/GlobalToolbox.vue",
        "./features/settings/PendingCleanupActions.vue",
      ].map((name) => [name, { default: empty }]),
    ),
  });
  const router = vueRouter.createRouter({
    history: vueRouter.createMemoryHistory(),
    routes: [
      { path: "/projects/:id", component: project, meta: { keepAlive: true } },
    ],
  });
  await router.push("/projects/7" + query);
  const app = renderer.createApp(appComponent);
  app.use(router);
  app.config.warnHandler = () => {};
  app.directive("loading", {});
  for (const name of [
    "el-alert",
    "el-button",
    "el-tag",
    "el-tabs",
    "el-tab-pane",
    "el-form",
    "el-form-item",
    "el-input",
    "el-date-picker",
  ])
    app.component(name, passthrough);
  app.component("el-dialog", {
    props: ["modelValue"],
    setup: () => () => null,
  });
  const root = node("root");
  app.mount(root);
  disposers.push(() => app.unmount());
  return { router, root, projectGet, opened };
}

async function settle() {
  for (let index = 0; index < 30; index++) await vue.nextTick();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  for (let index = 0; index < 30; index++) await vue.nextTick();
}
function findDialog(root: Node): Node | undefined {
  if (root.props.role === "dialog") return root;
  return root.children.map(findDialog).find(Boolean);
}

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
});

describe("首页深链接与真实工作区缓存集成", () => {
  it("清除query后保持项目实例和打开的详情，再次定位仍复用该实例", async () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      removeItem: vi.fn(),
    });
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const { router, root, projectGet, opened } =
      await mountWorkbench("?tab=tasks&task=42");
    await settle();
    expect(router.currentRoute.value.query).toEqual({});
    expect(projectGet).toHaveBeenCalledTimes(1);
    expect(findDialog(root)?.props["data-task"]).toBe(42);
    await router.push("/projects/7?tab=tasks&task=43");
    await settle();
    expect(router.currentRoute.value.query).toEqual({});
    expect(projectGet).toHaveBeenCalledTimes(1);
    expect(findDialog(root)?.props["data-task"]).toBe(43);
    expect(opened).toEqual([42, 43]);
  });
});
