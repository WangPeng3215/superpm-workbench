import { readFileSync } from "node:fs";
import { compileScript, parse } from "@vue/compiler-sfc";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import * as vue from "vue";
import * as shared from "@superpm/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryPreview } from "../src/features/personal-lists/todo-markdown";
import { dateParts, formatEstimate } from "../src/features/daily-tasks/format";

interface Node {
  tag: string;
  props: Record<string, unknown>;
  text: string;
  children: Node[];
  parent: Node | null;
}
const node = (tag = "", text = ""): Node => ({
  tag,
  props: {},
  text,
  children: [],
  parent: null,
});
const renderer = vue.createRenderer<Node, Node>({
  createElement: node,
  createText: (text) => node("#text", text),
  createComment: () => node("#comment"),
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
  setText: (element, text) => {
    element.text = text;
  },
  setElementText: (element, text) => {
    element.text = text;
    element.children = [];
  },
  parentNode: (child) => child.parent,
  nextSibling: (child) =>
    child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null,
  patchProp: (element, key, _old, value) => {
    element.props[key] = value;
  },
});
const disposers: Array<() => void> = [];
const empty = { render: () => null };
const overview = vi.fn();
const todo = (id = 1) => ({
  key: "todo:" + id,
  id,
  kind: "todo",
  title: "确认发布范围",
  preview: "# 确认发布范围\n整理本次迭代内容",
  link: "/notes?kind=todo&item=" + id,
  status: "in_progress",
  statusLabel: "进行中",
  context: null,
  date: null,
  plannedStartAt: null,
  plannedEndAt: null,
  updatedAt: "2026-12-07T09:00:00Z",
  reason: null,
});
const home = () => ({
  date: "2026-12-07",
  todayDate: "2026-12-07",
  timezone: "Asia/Shanghai",
  today: { items: [], total: 0, completedCount: 0, estimatedMinutes: 0 },
  dueSoon: { items: [], total: 0 },
  inProgress: { items: [], total: 0 },
  todos: { items: [todo()], total: 8 },
});
const descendants = (root: Node): Node[] => [
  root,
  ...root.children.flatMap(descendants),
];
const textContent = (root: Node): string =>
  root.text + root.children.map(textContent).join("");
async function settle() {
  for (let index = 0; index < 4; index++) await vue.nextTick();
}

function mountSource(
  file: string,
  props: Record<string, unknown> = {},
  render = true,
) {
  const { descriptor } = parse(
    readFileSync(new URL("../src/" + file, import.meta.url), "utf8"),
  );
  const compiled = compileScript(descriptor, {
    id: file,
    inlineTemplate: render,
  });
  const code = transpileModule(compiled.content, {
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} as { default: any } };
  const imports = (name: string): unknown => {
    if (name === "vue") return vue;
    if (name === "@superpm/shared") return shared;
    if (name === "@ant-design/icons-vue")
      return new Proxy({}, { get: () => empty });
    if (name.endsWith("/todo-markdown")) return { entryPreview };
    if (name.endsWith("/daily-tasks/format"))
      return { dateParts, formatEstimate };
    if (name.endsWith("/api/home")) return { homeApi: { overview } };
    if (name.endsWith("/api/client"))
      return { errorMessage: (error: Error) => error.message };
    if (name.endsWith(".vue")) return { default: empty };
    throw new Error("Unexpected import: " + name);
  };
  new Function("require", "module", "exports", code)(
    imports,
    module,
    module.exports,
  );
  const component = module.exports.default;
  let state: any;
  if (!render) {
    const setup = component.setup;
    component.setup = (values: any, context: any) => {
      state = setup(values, context);
      return state;
    };
    component.render = () => null;
  }
  const app = renderer.createApp(component, props);
  app.config.warnHandler = () => {};
  app.component("RouterLink", {
    props: ["to"],
    setup:
      (values, { slots }) =>
      () =>
        vue.h("a", { href: values.to }, slots.default?.()),
  });
  const root = node("root");
  app.mount(root);
  disposers.push(() => app.unmount());
  return { root, state };
}

beforeEach(() => {
  overview.mockReset().mockResolvedValue(home());
  vi.stubGlobal("document", {
    hidden: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
});

describe("首页未完成Todo", () => {
  it("清单只展示未完成Todo，标题摘要不按HTML执行，并使用服务端详情链接", () => {
    const { root } = mountSource("features/home/HomeTodoList.vue", {
      items: [
        todo(),
        { ...todo(2), kind: "note" },
        { ...todo(3), status: "completed" },
        {
          ...todo(4),
          title: "<img src=x onerror=alert(1)>",
          preview: "# 标题\n正文内容",
        },
      ],
    });
    const links = descendants(root).filter((element) => element.tag === "a");
    expect(links.map((link) => link.props.href)).toEqual([
      "/notes?kind=todo&item=1",
      "/notes?kind=todo&item=4",
    ]);
    expect(textContent(root)).toContain("确认发布范围");
    expect(textContent(root)).toContain("整理本次迭代内容");
    expect(textContent(root)).toContain("<img src=x onerror=alert(1)>");
    expect(
      descendants(root).filter((element) => element.tag === "img"),
    ).toHaveLength(0);
  });

  it("空列表不生成伪造记录或详情链接", () => {
    const { root } = mountSource("features/home/HomeTodoList.vue", {
      items: [],
    });
    expect(
      descendants(root).filter((element) => element.tag === "a"),
    ).toHaveLength(0);
    expect(
      descendants(root).filter((element) => element.tag === "li"),
    ).toHaveLength(0);
  });

  it("首页加载与刷新只复用聚合请求，保留服务端Todo集合和总数", async () => {
    const { state } = mountSource("pages/HomePage.vue", {}, false);
    await settle();
    expect(state.overview.value.todos).toEqual(home().todos);
    expect(overview).toHaveBeenCalledTimes(1);
    overview.mockResolvedValueOnce({
      ...home(),
      todos: { items: [], total: 0 },
    });
    await state.load();
    expect(state.overview.value.todos).toEqual({ items: [], total: 0 });
    expect(overview).toHaveBeenCalledTimes(2);
  });

  it("页面包含Todo面板、服务端总数和分类入口，不影响已有三个工作区", async () => {
    const { root } = mountSource("pages/HomePage.vue");
    await settle();
    const sections = descendants(root).filter(
      (element) => element.tag === "section",
    );
    expect(sections.map((section) => section.props["aria-labelledby"])).toEqual(
      expect.arrayContaining([
        "home-today-title",
        "home-todos-title",
        "home-due-title",
        "home-requirements-title",
      ]),
    );
    const panel = sections.find(
      (section) => section.props["aria-labelledby"] === "home-todos-title",
    )!;
    expect(textContent(panel)).toContain("Todo List");
    expect(textContent(panel)).toContain("8");
    expect(
      descendants(panel).find((element) => element.tag === "a")?.props.href,
    ).toBe("/notes?kind=todo");
  });
});
