import { readFileSync } from "node:fs";
import { compileScript, parse } from "@vue/compiler-sfc";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import * as vue from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as auth from "../src/stores/auth";
import * as tabs from "../src/stores/tabs";
import { closeEditingSessions } from "../src/features/editing/close-editing-sessions";
import {
  clearEditingSessions,
  registerEditingSession,
} from "../src/stores/editing-sessions";

const route = vue.reactive({ path: "/home", query: {} });
const push = vi.fn(async (path: string): Promise<unknown> => {
  route.path = path;
  tabs.syncRoute(path);
});
const login = vi.fn();
const register = vi.fn();
const disposers: Array<() => void> = [];

function mountSource(
  file: string,
  props: Record<string, unknown> = {},
  render = false,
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
  const require = (name: string): unknown => {
    if (name === "vue") return vue;
    if (name === "vue-router")
      return { useRoute: () => route, useRouter: () => ({ push }) };
    if (name.endsWith("/stores/auth")) return auth;
    if (name.endsWith("/stores/tabs")) return tabs;
    if (name.endsWith("/close-editing-sessions"))
      return { closeEditingSessions };
    if (name.endsWith("/api/auth"))
      return {
        login,
        register,
        fetchAuthConfig: async () => ({ registrationEnabled: false }),
      };
    if (name.endsWith("/api/notifications"))
      return {
        fetchNotificationUnreadCount: async () => ({ unreadCount: 0 }),
        notificationChangedEvent: "notification-changed",
      };
    if (name.endsWith("/api/client"))
      return { errorMessage: (error: Error) => error.message };
    if (name === "@ant-design/icons-vue")
      return {
        HomeOutlined: { render: () => null },
        SettingOutlined: { render: () => null },
      };
    return {};
  };
  new Function("require", "module", "exports", code)(
    require,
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
  const elements: Array<{ tag: string; props: Record<string, unknown> }> = [];
  const renderer = vue.createRenderer<any, any>({
    createElement: (tag) => {
      const element = { tag, props: {} };
      elements.push(element);
      return element;
    },
    createText: () => ({}),
    createComment: () => ({}),
    insert: () => {},
    remove: () => {},
    setText: () => {},
    setElementText: () => {},
    parentNode: () => null,
    nextSibling: () => null,
    patchProp: (element, key, _previous, value) => {
      element.props[key] = value;
    },
  });
  const app = renderer.createApp(component, props);
  app.component("RouterLink", {
    props: ["to"],
    setup:
      (values, { slots }) =>
      () =>
        vue.h("a", { to: values.to }, slots.default?.()),
  });
  app.component("el-icon", {
    setup:
      (_props, { slots }) =>
      () =>
        vue.h("i", {}, slots.default?.()),
  });
  app.mount({});
  disposers.push(() => app.unmount());
  return { state, elements };
}

beforeEach(() => {
  route.path = "/home";
  route.query = {};
  push.mockClear();
  push.mockImplementation(async (path: string) => {
    route.path = path;
    tabs.syncRoute(path);
  });
  login.mockResolvedValue({
    id: 1,
    username: "user",
    displayName: "用户",
    isAdmin: false,
  });
  register.mockImplementation(login);
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setInterval: vi.fn(() => 1),
    clearInterval: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  clearEditingSessions();
  tabs.clearTabs();
  auth.authStore.user = null;
  auth.authStore.ready = true;
  vi.unstubAllGlobals();
});

describe("首页导航入口", () => {
  it("侧栏品牌和独立首页入口都进入首页", () => {
    const { elements } = mountSource(
      "components/layout/AppSidebar.vue",
      {
        items: [
          {
            path: "/requirements",
            label: "需求列表",
            icon: { render: () => null },
          },
        ],
      },
      true,
    );
    const links = elements.filter((element) => element.tag === "a");
    expect(links.find((link) => link.props.class === "brand")?.props.to).toBe(
      "/home",
    );
    expect(
      links.find((link) => link.props.title === "首页")?.props,
    ).toMatchObject({
      to: "/home",
      class: "nav-item",
    });
    expect(
      links.find((link) => link.props.title === "需求列表")?.props.to,
    ).toBe("/requirements");
  });

  it.each([undefined, "https://example.com", "//example.com"])(
    "成功登录且无有效回跳地址 %s 时进入首页",
    async (redirect) => {
      route.query = { redirect };
      const { state } = mountSource("pages/LoginPage.vue");
      await state.handleSubmit({ username: "user", password: "password" });
      expect(push).toHaveBeenCalledWith("/home");
    },
  );

  it("登录后仍回跳明确业务地址", async () => {
    route.query = { redirect: "/projects/7?tab=tasks" };
    const { state } = mountSource("pages/LoginPage.vue");
    await state.handleSubmit({ username: "user", password: "password" });
    expect(push).toHaveBeenCalledWith("/projects/7?tab=tasks");
  });
});

describe("关闭工作页签回首页", () => {
  function openTopbar(...paths: string[]) {
    paths.forEach(tabs.syncRoute);
    route.path = paths.at(-1) ?? "/home";
    return mountSource("components/layout/AppTopbar.vue", { connected: true })
      .state;
  }

  it("关闭最后工作页签后回首页且不自动创建页签", async () => {
    const state = openTopbar("/requirements");
    await state.onCloseTab(tabs.tabsStore.tabs[0]);
    expect(push).toHaveBeenCalledWith("/home");
    expect(tabs.tabsStore.tabs).toEqual([]);
    expect(tabs.tabsStore.activePath).toBe("/home");
  });

  it("关闭所有页签后回首页并清除固定页签", async () => {
    const state = openTopbar("/requirements", "/tasks");
    tabs.togglePinned("/requirements");
    await state.closeAllTabs();
    expect(push).toHaveBeenCalledWith("/home");
    expect(tabs.tabsStore.tabs).toEqual([]);
    expect(tabs.tabsStore.activePath).toBe("/home");
  });

  it("最后页签保存失败时保留布局和编辑会话", async () => {
    const state = openTopbar("/notes");
    const dispose = vi.fn();
    registerEditingSession("/notes", { flush: async () => false, dispose });
    await state.onCloseTab(tabs.tabsStore.tabs[0]);
    expect(push).not.toHaveBeenCalled();
    expect(tabs.tabsStore.tabs.map((tab) => tab.path)).toEqual(["/notes"]);
    expect(tabs.tabsStore.activePath).toBe("/notes");
    expect(dispose).not.toHaveBeenCalled();
  });

  it("回首页导航被取消时保留最后页签和编辑会话", async () => {
    const state = openTopbar("/notes");
    const dispose = vi.fn();
    registerEditingSession("/notes", { flush: async () => true, dispose });
    push.mockResolvedValueOnce(new Error("navigation cancelled"));
    await state.onCloseTab(tabs.tabsStore.tabs[0]);
    expect(tabs.tabsStore.tabs.map((tab) => tab.path)).toEqual(["/notes"]);
    expect(tabs.tabsStore.activePath).toBe("/notes");
    expect(dispose).not.toHaveBeenCalled();
  });

  it("关闭全部签遇到后台保存失败时保留整批页签", async () => {
    const state = openTopbar("/notes", "/tasks");
    const dispose = vi.fn();
    registerEditingSession("/notes", { flush: async () => false, dispose });
    await state.closeAllTabs();
    expect(push).not.toHaveBeenCalled();
    expect(tabs.tabsStore.tabs.map((tab) => tab.path)).toEqual([
      "/notes",
      "/tasks",
    ]);
    expect(dispose).not.toHaveBeenCalled();
  });

  it("关闭全部签遇到导航取消时保留布局", async () => {
    const state = openTopbar("/notes", "/tasks");
    push.mockResolvedValueOnce(new Error("navigation cancelled"));
    await state.closeAllTabs();
    expect(tabs.tabsStore.tabs.map((tab) => tab.path)).toEqual([
      "/notes",
      "/tasks",
    ]);
    expect(tabs.tabsStore.activePath).toBe("/tasks");
  });
});
