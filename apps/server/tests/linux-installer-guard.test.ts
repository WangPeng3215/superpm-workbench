import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const script = readFileSync(
  resolve("scripts/linux/install-superpm.sh"),
  "utf8",
);
const bash = spawnSync("bash", ["--version"], { encoding: "utf8" });

describe("historical Linux installer boundary", () => {
  it("rejects execution before reaching the historical account, filesystem or service commands", () => {
    const executable = script
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    const refusal = executable.indexOf("exit 1");
    expect(refusal).toBeGreaterThan(0);
    const prefix = executable.slice(0, refusal + 1).join("\n");
    expect(prefix).toContain("MySQL");
    expect(prefix).toContain("docs/deploy-server.md");
    expect(prefix).not.toMatch(
      /\b(?:id|useradd|mkdir|chown|git|runuser|systemctl|npm|curl|sed)\b/,
    );
  });

  it.skipIf(bash.status !== 0)(
    "refuses with deployment guidance even when external commands are unavailable",
    () => {
      const result = spawnSync("bash", ["--noprofile", "--norc", "-s"], {
        input: "PATH=''\n" + script,
        encoding: "utf8",
        timeout: 5000,
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("MySQL");
      expect(result.stderr).toContain("docs/deploy-server.md");
      expect(result.stderr).not.toContain("command not found");
    },
  );
});
