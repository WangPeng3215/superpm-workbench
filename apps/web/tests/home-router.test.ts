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
        // 本组只验证真实路由匹配与守卫，不加载各业务页面。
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

beforeEach(async () => {
  setAuthUser({
    id: 1,
    username: "user",
    displayName: "用户",
    isAdmin: false,
  });
  await router.replace("/tasks");
});

afterEach(() => {
  authStore.user = null;
  authStore.ready = true;
});

describe("首页路由", () => {
  it("注册需登录的懒加载首页", () => {
    const home = declared.routes.find((route) => route.path === "/home");
    expect(home).toMatchObject({ path: "/home", meta: { title: "首页" } });
    expect(home?.meta?.public).not.toBe(true);
    expect(home && "component" in home && typeof home.component).toBe(
      "function",
    );
  });

  it.each(["/", "/missing-page", "/unknown/nested/path"])(
    "%s 默认进入首页",
    async (path) => {
      await router.push(path);
      expect(router.currentRoute.value.path).toBe("/home");
    },
  );

  it("已登录访问登录页时回首页", async () => {
    await router.push("/login");
    expect(router.currentRoute.value.path).toBe("/home");
  });

  it("未登录访问首页时记住首页目的地", async () => {
    authStore.user = null;
    await router.push("/home");
    expect(router.currentRoute.value.path).toBe("/login");
    expect(router.currentRoute.value.query.redirect).toBe("/home");
  });

  it("明确业务深链接保持原路径与查询参数", async () => {
    await router.push("/requirements/42?stage=design");
    expect(router.currentRoute.value.fullPath).toBe(
      "/requirements/42?stage=design",
    );
  });

  it("未登录业务深链接仍保留回跳地址", async () => {
    authStore.user = null;
    await router.push("/projects/7?tab=tasks");
    expect(router.currentRoute.value.path).toBe("/login");
    expect(router.currentRoute.value.query.redirect).toBe(
      "/projects/7?tab=tasks",
    );
  });
});
