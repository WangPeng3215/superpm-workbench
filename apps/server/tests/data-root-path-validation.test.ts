import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

vi.mock("node:path", async (importOriginal) => {
  const path = await importOriginal<typeof import("node:path")>();
  return {
    ...path,
    isAbsolute: (value: string) =>
      value.startsWith("\\\\")
        ? path.posix.isAbsolute(value)
        : path.isAbsolute(value),
  };
});

// Windows tolerates rm(force) below a file; POSIX reports ENOTDIR.
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    rmSync(
      path: Parameters<typeof fs.rmSync>[0],
      options: Parameters<typeof fs.rmSync>[1],
    ) {
      const parent = dirname(String(path));
      if (
        String(path).includes(".superpm-write-probe-") &&
        fs.existsSync(parent) &&
        fs.statSync(parent).isFile()
      )
        throw Object.assign(new Error("not a directory"), { code: "ENOTDIR" });
      return fs.rmSync(path, options);
    },
  };
});

import { targetHomeForParent } from "@superpm/shared/data-root";
import { createDataRootService as createFullService } from "../src/services/data-root.js";
import { createDataRootService as createLiteService } from "../../server-lite/src/services/data-root.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture(
  createService: typeof createFullService | typeof createLiteService,
) {
  const root = mkdtempSync(join(tmpdir(), "superpm-root-path-"));
  roots.push(root);
  const home = join(root, "home");
  const targetParent = join(root, "target");
  mkdirSync(home);
  mkdirSync(targetParent);
  const service = createService({
    home,
    homeSource: "config",
    configDir: join(root, "config"),
    installRoot: join(root, "install"),
    appRoot: join(root, "install", "app"),
    isPackaged: true,
    databasePath: ":memory:",
    workspacePath: join(home, "workspace"),
    env: {},
    platform: "linux",
    probeNetworkDrive: () => false,
  });
  return { service, targetParent };
}

describe.each([
  ["Full", createFullService],
  ["Lite", createLiteService],
] as const)("%s 数据根路径校验", (_name, createService) => {
  it("在绝对路径校验前明确拒绝 UNC", () => {
    const { service } = fixture(createService);
    expect(service.validate("\\\\server\\share").blockedReasons).toContain(
      "不支持 UNC 网络路径，请选择已映射的本地盘符",
    );
  });

  it("目标是文件时返回阻断原因，不因清理未创建的探针抛 ENOTDIR", () => {
    const { service, targetParent } = fixture(createService);
    writeFileSync(targetHomeForParent(targetParent), "existing file");
    const result = service.validate(targetParent);
    expect(result.blockedReasons).toContain("目标路径已存在同名文件");
    expect(result.writable).toBe(false);
  });

  it("探针名称已存在时不删除不属于本次检查的文件", () => {
    const { service, targetParent } = fixture(createService);
    const stamp = 1796191802501;
    vi.spyOn(Date, "now").mockReturnValue(stamp);
    const probe = join(
      targetParent,
      ".superpm-write-probe-" + process.pid + "-" + stamp,
    );
    writeFileSync(probe, "keep this file");
    expect(service.validate(targetParent).writable).toBe(false);
    expect(readFileSync(probe, "utf8")).toBe("keep this file");
  });
});
