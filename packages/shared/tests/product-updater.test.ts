import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

let directory: string;
let updater: string;
beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "superpm-product-updater-"));
  updater = join(directory, "updater.mjs");
  await build({
    entryPoints: [resolve("scripts/install/updater.mjs")],
    outfile: updater,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    banner: {
      js: 'import{createRequire as __createRequire}from"node:module";const require=__createRequire(import.meta.url);',
    },
  });
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function runFixture(
  edition: "full" | "lite",
  manifestEdition: "full" | "lite",
) {
  const root = join(directory, `${edition}-${manifestEdition}`);
  const install = join(root, "install");
  const home = join(root, "home");
  mkdirSync(join(install, "app/apps/server/drizzle"), { recursive: true });
  writeFileSync(
    join(install, "app/apps/server/drizzle/0001_test.sql"),
    "-- fixture",
  );
  const product = {
    name: edition === "lite" ? "superpm-workbench-lite" : "superpm-workbench",
    edition,
    databaseEngine: edition === "lite" ? "sqlite" : "mysql",
    version: "1.4.0",
  };
  writeFileSync(join(install, "app/package.json"), JSON.stringify(product));
  writeFileSync(join(install, "install.json"), JSON.stringify(product));
  const manifest = join(root, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      name:
        manifestEdition === "lite"
          ? "superpm-workbench-lite"
          : "superpm-workbench",
      edition: manifestEdition,
      databaseEngine: manifestEdition === "lite" ? "sqlite" : "mysql",
      version: "1.5.0",
      platform: `${process.platform}-${process.arch}`,
      schemaVersion: 1,
      update: { file: "never-download.zip", sha256: "0".repeat(64), size: 1 },
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      updater,
      "--install-root",
      install,
      "--home",
      home,
      "--manifest",
      manifest,
      "--no-relocate",
      "--no-restart",
      "--json",
    ],
    {
      encoding: "utf8",
      timeout: 20000,
      env: {
        ...process.env,
        SUPERPM_HOME: home,
        SUPERPM_CONFIG_DIR: join(root, "config"),
      },
    },
  );
  return { result, home, install };
}

describe("安装版更新器产品边界", () => {
  it("Lite 拒绝 Full 更新且不开始停服、下载或备份", () => {
    const { result, home, install } = runFixture("lite", "full");
    expect(result.status).toBe(1);
    const outcome = JSON.parse(
      readFileSync(join(home, "updates/last-update.json"), "utf8"),
    );
    expect(outcome.error).toContain("产品不匹配");
    expect(outcome.logs).not.toContain("服务与 MCP 已停止");
    expect(existsSync(join(home, "backups"))).toBe(false);
    expect(
      JSON.parse(readFileSync(join(install, "app/package.json"), "utf8"))
        .edition,
    ).toBe("lite");
  });

  it("Full 禁止 SQLite 文件式自动更新与回滚", () => {
    const { result, home } = runFixture("full", "full");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("MySQL 完整版不支持 SQLite 文件式自动更新");
    expect(existsSync(join(home, "runtime/update.lock"))).toBe(false);
  });
});
