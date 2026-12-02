import { describe, expect, it } from "vitest";
import { canAccessProductRoute, productForEdition } from "../src/product";

describe("产品版本能力", () => {
  it("Lite 保留个人项目和日常工作模块，拒绝团队及权限路由", () => {
    const lite = productForEdition("lite");
    expect(lite.name).toBe("superPM-workbench-lite");
    expect(lite.databaseEngine).toBe("sqlite");
    expect(lite.capabilities.collaboration).toBe(false);
    for (const path of [
      "/projects",
      "/projects/4",
      "/requirements/8",
      "/tasks",
      "/meetings",
      "/notes",
      "/settings",
    ])
      expect(canAccessProductRoute(path, "lite"), path).toBe(true);
    for (const path of [
      "/team",
      "/team/roles",
      "/permissions",
      "/permissions/4",
    ])
      expect(canAccessProductRoute(path, "lite"), path).toBe(false);
  });

  it("Full 保留团队协作与项目管理", () => {
    const full = productForEdition("full");
    expect(full.name).toBe("superPM-workbench");
    expect(full.databaseEngine).toBe("mysql");
    expect(full.capabilities.collaboration).toBe(true);
    expect(canAccessProductRoute("/team", "full")).toBe(true);
    expect(canAccessProductRoute("/permissions", "full")).toBe(true);
    expect(canAccessProductRoute("/projects/4", "full")).toBe(true);
  });

  it("只匹配完整协作路径，避免拦截普通项目页面", () => {
    expect(canAccessProductRoute("/team-notes", "lite")).toBe(true);
    expect(canAccessProductRoute("/projects/4?tab=members", "lite")).toBe(true);
  });
});
