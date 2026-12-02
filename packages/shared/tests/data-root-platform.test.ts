import { describe, expect, it, vi } from "vitest";

// Exercise an explicit Windows platform with a POSIX host path resolver.
vi.mock("node:path", async (importOriginal) => {
  const path = await importOriginal<typeof import("node:path")>();
  return { ...path, resolve: path.posix.resolve };
});

import { resolveDataRoot } from "../src/data-root.js";

describe("数据根跨平台路径解析", () => {
  it("POSIX 宿主仍保留显式 Windows UNC 路径与网络警告", () => {
    const home = "\\\\nas\\share\\superPM";
    const resolution = resolveDataRoot({
      env: { SUPERPM_HOME: home, SUPERPM_CONFIG_DIR: "/tmp/superpm-config" },
      packaged: true,
      developmentRoot: "/tmp/superpm-dev",
      platform: "win32",
    });
    expect(resolution.home).toBe(home);
    expect(resolution.warning).toMatch(/网络路径/);
  });

  it("POSIX 宿主不把显式 Windows 盘符路径拼接到工作目录", () => {
    const resolution = resolveDataRoot({
      env: { SUPERPM_CONFIG_DIR: "/tmp/superpm-config" },
      overrideHome: "D:\\data\\superPM",
      packaged: true,
      developmentRoot: "/tmp/superpm-dev",
      platform: "win32",
    });
    expect(resolution.home).toBe("D:\\data\\superPM");
    expect(resolution.warning).toBeUndefined();
  });
});
