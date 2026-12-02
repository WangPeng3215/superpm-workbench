import { describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertDataRootAvailable,
  defaultDataHome,
  ensureProductDataRoot,
  resolveConfigDir,
} from "../src/data-root.js";
import { updateManifestSchema } from "../src/update-contract.js";

describe("产品隔离", () => {
  it("首次声明产品归属后另一版不能覆盖且同版可重启", () => {
    const home = mkdtempSync(join(tmpdir(), "superpm-product-claim-"));
    try {
      const path = ensureProductDataRoot(home, { SUPERPM_EDITION: "lite" });
      expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
        name: "superpm-workbench-lite",
        edition: "lite",
        databaseEngine: "sqlite",
      });
      expect(ensureProductDataRoot(home, { SUPERPM_EDITION: "lite" })).toBe(
        path,
      );
      expect(() =>
        ensureProductDataRoot(home, { SUPERPM_EDITION: "full" }),
      ).toThrow(/产品/);
      expect(JSON.parse(readFileSync(path, "utf8")).edition).toBe("lite");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  it.each(["env", "config", "default"] as const)(
    "%s 指向另一产品数据根时拒绝启动",
    (source) => {
      const home = mkdtempSync(join(tmpdir(), "superpm-product-home-"));
      try {
        writeFileSync(
          join(home, ".superpm-product.json"),
          JSON.stringify({
            name: "superpm-workbench",
            edition: "full",
            databaseEngine: "mysql",
          }),
        );
        expect(() =>
          assertDataRootAvailable(
            {
              home,
              source,
              configDir: home,
              configPath: join(home, "config.json"),
              markerPath: join(home, ".superpm-home.json"),
            },
            { SUPERPM_EDITION: "lite" },
          ),
        ).toThrow(/产品/);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it("MySQL 完整版不能复用已有 SQLite 数据根", () => {
    const home = mkdtempSync(join(tmpdir(), "superpm-old-sqlite-"));
    try {
      mkdirSync(join(home, "data"));
      writeFileSync(join(home, "data/superpm.sqlite"), "fixture");
      expect(() =>
        assertDataRootAvailable(
          {
            home,
            source: "env",
            configDir: home,
            configPath: join(home, "config.json"),
            markerPath: join(home, ".superpm-home.json"),
          },
          { SUPERPM_EDITION: "full" },
        ),
      ).toThrow(/SQLite/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  it.each(["win32", "linux", "darwin"] as const)(
    "%s 的两个产品使用独立默认数据和配置目录",
    (platform) => {
      const full = { SUPERPM_EDITION: "full" };
      const lite = { SUPERPM_EDITION: "lite" };
      expect(defaultDataHome(full, platform)).not.toBe(
        defaultDataHome(lite, platform),
      );
      expect(resolveConfigDir(full, platform)).not.toBe(
        resolveConfigDir(lite, platform),
      );
      expect(defaultDataHome(full, platform)).toContain("workbench");
      expect(defaultDataHome(lite, platform)).toContain("workbench-lite");
    },
  );

  it("允许带明确产品身份的 Lite 更新清单", () => {
    expect(
      updateManifestSchema.safeParse({
        manifestVersion: 1,
        name: "superpm-workbench-lite",
        edition: "lite",
        databaseEngine: "sqlite",
        version: "1.4.0",
        platform: "win32-x64",
        releasedAt: "2026-12-02T00:00:00Z",
        schemaVersion: 27,
        update: {
          file: "lite.zip",
          url: "https://github.com/test/lite.zip",
          sha256: "a".repeat(64),
          size: 1,
        },
      }).success,
    ).toBe(true);
  });

  it("拒绝产品与数据库身份矛盾的清单", () => {
    expect(
      updateManifestSchema.safeParse({
        manifestVersion: 1,
        name: "superpm-workbench-lite",
        edition: "full",
        databaseEngine: "mysql",
        version: "1.4.0",
        platform: "win32-x64",
        releasedAt: "2026-12-02T00:00:00Z",
        schemaVersion: 27,
        update: {
          file: "lite.zip",
          url: "https://github.com/test/lite.zip",
          sha256: "a".repeat(64),
          size: 1,
        },
      }).success,
    ).toBe(false);
  });
});
