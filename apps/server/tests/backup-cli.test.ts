import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const cliPath = fileURLToPath(new URL("../src/backup-cli.ts", import.meta.url));

describe("Full refuses SQLite backup operations", () => {
  it.each(["create", "list", "verify", "restore"])("rejects %s even without server mode and leaves files untouched", command => {
    const home = mkdtempSync(join(tmpdir(), "superpm-full-cli-guard-"));
    const result = spawnSync(process.execPath, ["--import", "tsx", cliPath, command, "--json"], {
      encoding: "utf8", timeout: 10000,
      env: { ...process.env, SUPERPM_MODE: "", SUPERPM_HOME: home },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("server:backup");
    expect(result.stderr).toContain("server:restore");
    expect(readdirSync(home)).toEqual([]);
  });
});
