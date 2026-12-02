import { readFileSync } from "node:fs";
import { parse, compileScript } from "@vue/compiler-sfc";
import { renderToString } from "@vue/server-renderer";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import * as vue from "vue";
import { describe, expect, it, vi } from "vitest";
import {
  canAccessProductRoute,
  productForEdition,
  type AppEdition,
} from "../src/product";

const slotContainer = vue.defineComponent({
  setup(_props, { slots, attrs }) {
    return () =>
      vue.h(
        "div",
        attrs,
        Object.values(slots).flatMap((slot) => slot?.({}) ?? []),
      );
  },
});

function evaluate(source: string, require: (name: string) => unknown) {
  const code = transpileModule(source, {
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", code)(
    require,
    module,
    module.exports,
  );
  return module.exports;
}

async function renderProductComponent(
  file: string,
  edition: AppEdition,
  props = {},
) {
  const { descriptor } = parse(
    readFileSync(new URL("../src/" + file, import.meta.url), "utf8"),
  );
  const compiled = compileScript(descriptor, {
    id: file,
    inlineTemplate: true,
  });
  const product = productForEdition(edition);
  const component = evaluate(compiled.content, (name) => {
    if (name === "vue") return vue;
    if (name.endsWith("/product"))
      return {
        appEdition: edition,
        appProduct: product,
        productCapabilities: product.capabilities,
      };
    if (name.endsWith("/stores/auth"))
      return {
        authStore: {
          user: {
            id: 7,
            displayName: "本机用户",
            isAdmin: true,
            teamRole: "team_admin",
          },
        },
      };
    if (name === "@ant-design/icons-vue")
      return { SettingOutlined: slotContainer, TeamOutlined: slotContainer };
    if (name.endsWith("/api/project-tasks"))
      return { projectTaskApi: { requirements: async () => ({ items: [] }) } };
    return {};
  }).default;
  const app = vue.createSSRApp(component, props);
  app.component("RouterLink", slotContainer);
  app.directive("loading", {});
  for (const name of [
    "el-icon",
    "el-tag",
    "el-alert",
    "el-progress",
    "el-checkbox",
    "el-dialog",
    "el-form",
    "el-form-item",
    "el-input",
    "el-button",
    "el-select",
    "el-option",
    "el-date-picker",
  ])
    app.component(name, slotContainer);
  return renderToString(app);
}

describe("产品界面边界", () => {
  it("即使本机账号有管理员身份，Lite 也不渲染团队入口", async () => {
    const full = await renderProductComponent(
      "components/layout/AppSidebar.vue",
      "full",
      { items: [] },
    );
    const lite = await renderProductComponent(
      "components/layout/AppSidebar.vue",
      "lite",
      { items: [] },
    );
    expect(full).toContain("团队管理");
    expect(lite).not.toContain("团队管理");
    expect(lite).toContain("workbench-lite");
    expect(lite).toContain("系统设置");
  });

  it("Lite 项目任务表单保留任务字段，不渲染成员分配表单", async () => {
    const props = { modelValue: true, projectId: 1, members: [] };
    const full = await renderProductComponent(
      "features/projects/ProjectTaskFormDialog.vue",
      "full",
      props,
    );
    const lite = await renderProductComponent(
      "features/projects/ProjectTaskFormDialog.vue",
      "lite",
      props,
    );
    expect(full).toContain('label="执行人"');
    expect(full).toContain('label="确认人"');
    expect(lite).not.toContain('label="执行人"');
    expect(lite).not.toContain('label="确认人"');
    expect(lite).toContain('label="任务名称"');
    expect(lite).toContain("保存任务");
  });

  it("更新说明按 MySQL 手动维护与 SQLite 自动备份区分", async () => {
    const full = await renderProductComponent(
      "features/settings/UpdatePanel.vue",
      "full",
    );
    const lite = await renderProductComponent(
      "features/settings/UpdatePanel.vue",
      "lite",
    );
    expect(full).toContain("请先执行服务端备份，再停机替换部署包");
    expect(full).not.toContain("更新前自动备份数据库与工作区");
    expect(lite).toContain("更新前自动备份数据库与工作区");
  });

  it("实际路由守卫在请求认证前拒绝 Lite 团队深链，保留项目页面", async () => {
    let guard: (route: any) => Promise<unknown> = async () => false;
    let routes: Array<{ path: string }> = [];
    const ensureAuth = vi.fn(async () => ({ isAdmin: true }));
    const source = readFileSync(
      new URL("../src/router/index.ts", import.meta.url),
      "utf8",
    );
    evaluate(source, (name) => {
      if (name === "vue-router")
        return {
          createWebHistory: () => ({}),
          createRouter: (options: { routes: typeof routes }) => {
            routes = options.routes;
            return {
              beforeEach: (value: typeof guard) => {
                guard = value;
              },
            };
          },
        };
      if (name.endsWith("/stores/auth")) return { ensureAuth };
      if (name.endsWith("/product"))
        return {
          appEdition: "lite",
          canAccessProductRoute: (path: string) =>
            canAccessProductRoute(path, "lite"),
        };
      return {};
    });
    expect(routes.some((route) => route.path === "/team")).toBe(false);
    expect(routes.some((route) => route.path === "/permissions")).toBe(false);
    expect(routes.some((route) => route.path === "/projects/:id")).toBe(true);
    expect(await guard({ path: "/team", meta: {} })).toEqual({
      path: "/requirements",
    });
    expect(await guard({ path: "/permissions", meta: {} })).toEqual({
      path: "/requirements",
    });
    expect(ensureAuth).not.toHaveBeenCalled();
    expect(await guard({ path: "/projects/1", meta: {} })).toBe(true);
    expect(ensureAuth).toHaveBeenCalledOnce();
  });
});
