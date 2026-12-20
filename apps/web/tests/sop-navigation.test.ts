import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RouteRecordRaw } from "vue-router";

const declared = vi.hoisted(() => ({ routes: [] as RouteRecordRaw[] }));
vi.mock("vue-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue-router")>();
  return {
    ...actual,
    createWebHistory: actual.createMemoryHistory,
    createRouter(options: Parameters<typeof actual.createRouter>[0]) {
      declared.routes = options.routes;
      return actual.createRouter({
        ...options,
        routes: options.routes.map((route) =>
          "component" in route
            ? { ...route, component: { render: () => null } }
            : route,
        ),
      });
    },
  };
});
import { router } from "../src/router";
import { authStore, setAuthUser } from "../src/stores/auth";
import { clearTabs, syncRoute, tabsStore } from "../src/stores/tabs";
beforeEach(() =>
  setAuthUser({ id: 1, username: "user", displayName: "用户", isAdmin: false }),
);
afterEach(() => {
  clearTabs();
  authStore.user = null;
  authStore.ready = true;
});

describe("SOP standalone navigation", () => {
  it("connects requirement detail to the account's SOP runs and back", async () => {
    const detail = readFileSync(
      new URL("../src/pages/RequirementDetailPage.vue", import.meta.url),
      "utf8",
    );
    expect(detail).toContain("SopRequirementRuns");
    expect(detail).toContain(':requirement-id="item.id"');
    await router.push("/requirements/42");
    expect(router.currentRoute.value.params.id).toBe("42");
    await router.push("/sop?run=7");
    expect(router.currentRoute.value.query).toEqual({ run: "7" });
    await router.push("/requirements/42");
    expect(router.currentRoute.value.fullPath).toBe("/requirements/42");
  });

  it("registers a lazy protected SOP page and sidebar entry", () => {
    const app = readFileSync(
      new URL("../src/App.vue", import.meta.url),
      "utf8",
    );
    const route = declared.routes.find((item) => item.path === "/sop");
    expect(route?.meta).toEqual({ title: "SOP 试验室" });
    expect(route && "component" in route && typeof route.component).toBe(
      "function",
    );
    expect(app).toMatch(/path: "\/sop", label: "SOP 试验室"/);
  });

  it("preserves run deep links and requires an account", async () => {
    await router.push("/sop?run=7");
    expect(router.currentRoute.value.fullPath).toBe("/sop?run=7");
    authStore.user = null;
    await router.push("/sop?run=8");
    expect(router.currentRoute.value.path).toBe("/login");
    expect(router.currentRoute.value.query.redirect).toBe("/sop?run=8");
  });

  it("preserves independent workflow and run identifiers in a deep link", async () => {
    await router.push("/sop?workflowId=workflow-a&run=7");
    expect(router.currentRoute.value.query).toEqual({
      workflowId: "workflow-a",
      run: "7",
    });
  });

  it("opens a named workbench tab", () => {
    clearTabs();
    syncRoute("/sop");
    expect(tabsStore.tabs).toContainEqual({
      key: "/sop",
      path: "/sop",
      label: "SOP 试验室",
    });
    clearTabs();
  });
});
