import { afterEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../src/stores/auth";
import {
  clearTabs,
  closeTab,
  closeOtherTabsWithPolicy,
  restoreTabs,
  setTabLabel,
  syncRoute,
  tabsStore,
  togglePinned,
} from "../src/stores/tabs";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  clear() {
    this.values.clear();
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  setItem(key: string, value: string) {
    this.values.set(key, String(value));
  }
}

const storage = new MemoryStorage();

afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
  tabsStore.tabs = [];
  tabsStore.activePath = "";
  authStore.user = null;
  authStore.ready = true;
});

describe("页签布局持久化", () => {
  it("历史便签页签恢复后使用待办事项的新名称", () => {
    vi.stubGlobal("localStorage", storage);
    authStore.user = {
      id: 31,
      username: "test",
      displayName: "测试",
      isAdmin: false,
    };
    storage.setItem(
      "superpm.workbench.tab-layout.v1.31",
      JSON.stringify({
        paths: ["/notes"],
        labels: { "/notes": "便签" },
        order: ["/notes"],
        pinned: [],
      }),
    );
    restoreTabs();
    expect(tabsStore.tabs[0]?.label).toBe("待办事项");
  });
  it("项目详情识别实体并保留独立编号标题", () => {
    vi.stubGlobal("localStorage", storage);
    authStore.user = {
      id: 1,
      username: "user",
      displayName: "用户",
      isAdmin: false,
    };
    syncRoute("/projects");
    syncRoute("/projects/7");
    setTabLabel("/projects/7", "PRJ-0007 · 项目");
    clearTabs(true);
    restoreTabs();
    expect(tabsStore.tabs[0].label).toBe("项目管理");
    expect(tabsStore.tabs[1]).toMatchObject({
      projectId: 7,
      label: "PRJ-0007 · 项目",
    });
  });
  it("按账号隔离布局并持久化详情页签文案", () => {
    vi.stubGlobal("localStorage", storage);
    authStore.user = {
      id: 11,
      username: "alice",
      displayName: "Alice",
      isAdmin: false,
    };
    syncRoute("/requirements/42");
    setTabLabel("/requirements/42", "REQ-0042 · Alice 的需求");
    clearTabs(true);

    authStore.user = {
      id: 12,
      username: "bob",
      displayName: "Bob",
      isAdmin: false,
    };
    restoreTabs();
    expect(tabsStore.tabs).toEqual([]);

    authStore.user = {
      id: 11,
      username: "alice",
      displayName: "Alice",
      isAdmin: false,
    };
    restoreTabs();
    expect(tabsStore.tabs).toHaveLength(1);
    expect(tabsStore.tabs[0].label).toBe("REQ-0042 · Alice 的需求");
  });
});

describe("首页与工作页签", () => {
  it("访问首页只激活入口，不创建工作页签", () => {
    syncRoute("/home");
    expect(tabsStore.activePath).toBe("/home");
    expect(tabsStore.tabs).toEqual([]);

    syncRoute("/tasks");
    syncRoute("/home");
    expect(tabsStore.tabs.map((tab) => tab.path)).toEqual(["/tasks"]);
    expect(tabsStore.activePath).toBe("/home");
  });

  it("关闭最后一个激活的工作页签后回首页", () => {
    syncRoute("/requirements");
    expect(closeTab("/requirements")).toBe("/home");
    expect(tabsStore.activePath).toBe("/home");
    expect(tabsStore.tabs).toEqual([]);
    syncRoute("/home");
    expect(tabsStore.tabs).toEqual([]);
  });

  it("仍优先选择相邻工作页签，关闭后台页签不离开首页", () => {
    syncRoute("/requirements");
    syncRoute("/tasks");
    expect(closeTab("/tasks")).toBe("/requirements");
    syncRoute("/home");
    expect(closeTab("/requirements")).toBeNull();
    expect(tabsStore.activePath).toBe("/home");
  });

  it("首页关闭其他工作页签时沿用固定页签保留策略", () => {
    syncRoute("/tasks");
    togglePinned("/tasks");
    syncRoute("/requirements");
    syncRoute("/home");
    closeOtherTabsWithPolicy("/home", true);
    expect(tabsStore.tabs.map((tab) => tab.path)).toEqual(["/tasks"]);
    expect(tabsStore.activePath).toBe("/home");
    closeOtherTabsWithPolicy("/home", false);
    expect(tabsStore.tabs).toEqual([]);
    expect(tabsStore.activePath).toBe("/home");
  });
});
