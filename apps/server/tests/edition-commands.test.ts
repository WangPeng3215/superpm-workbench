import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("edition command configuration", () => {
  it("forwards backup flags through npm to the Lite CLI", () => {
    const home = mkdtempSync(join(tmpdir(), "superpm-edition-command-"));
    try {
      const result = spawnSync(
        process.execPath,
        [
          resolve("scripts/run-edition.mjs"),
          "lite",
          "backup",
          "list",
          "--json",
        ],
        {
          encoding: "utf8",
          timeout: 20000,
          env: {
            ...process.env,
            SUPERPM_HOME: home,
            SUPERPM_CONFIG_DIR: join(home, "config"),
          },
        },
      );
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1)!)).toEqual({
        ok: true,
        backups: [],
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  it("keeps server and Vite aligned when only the API port is overridden", () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      SUPERPM_API_PORT: "14002",
    };
    delete env.PORT;
    const result = spawnSync(
      process.execPath,
      [resolve("scripts/run-edition.mjs"), "lite", "config"],
      { encoding: "utf8", env },
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).port).toBe("14002");
  });
  it.each([
    ["full", "@superpm/server", "13317", "5175"],
    ["lite", "@superpm/server-lite", "3002", "5174"],
  ])(
    "isolates %s development ports and backend",
    (edition, workspace, port, webPort) => {
      const env = { ...process.env };
      delete env.PORT;
      delete env.SUPERPM_WEB_PORT;
      delete env.SUPERPM_API_PORT;
      const result = spawnSync(
        process.execPath,
        [resolve("scripts/run-edition.mjs"), edition, "config"],
        { encoding: "utf8", env },
      );
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        edition,
        workspace,
        port,
        webPort,
      });
    },
  );
  it("rejects unrecognized editions before running npm", () => {
    const result = spawnSync(
      process.execPath,
      [resolve("scripts/run-edition.mjs"), "other", "config"],
      { encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("full or lite");
  });
});
