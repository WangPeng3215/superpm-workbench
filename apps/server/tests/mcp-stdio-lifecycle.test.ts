import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { withOfflineMaintenance } from "../src/db/maintenance.js";
import {
  createMysqlTestDatabase,
  mysqlTestEnabled,
} from "./mysql-test-helper.js";

async function waitFor(check: () => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await delay(50);
  }
  return check();
}

function exited(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode !== null;
}

describe.skipIf(!mysqlTestEnabled)("MySQL MCP stdio lifecycle", () => {
  it("closes the runtime and releases its database lease on stdin EOF", async () => {
    const db = await createMysqlTestDatabase();
    const home = mkdtempSync(join(tmpdir(), "superpm-mcp-eof-"));
    const url = new URL(process.env.SUPERPM_TEST_MYSQL_URL!);
    url.pathname = `/${db.databaseName}`;
    let child: ChildProcess | undefined;
    let stdout = "";
    let stderr = "";
    try {
      child = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          fileURLToPath(new URL("../src/mcp/stdio.ts", import.meta.url)),
        ],
        {
          env: {
            ...process.env,
            SUPERPM_EDITION: "full",
            SUPERPM_MODE: "server",
            SUPERPM_HOME: home,
            SUPERPM_HOME_SOURCE: "env",
            SUPERPM_CONFIG_DIR: join(home, "config"),
            SUPERPM_WORKSPACE_DIR: "workspace",
            SUPERPM_DATABASE_URL: url.toString(),
            SUPERPM_ADMIN_PASSWORD: "MCP-lifecycle-test",
            SUPERPM_MCP_WRITE: "0",
          },
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        },
      );
      child.stdout!.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr!.on("data", (chunk) => {
        stderr += chunk;
      });
      child.stdin!.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "lifecycle-test", version: "1.0.0" },
          },
        })}\n`,
      );
      const initialized = await waitFor(
        () =>
          stdout.split("\n").some((line) => {
            try {
              return (
                JSON.parse(line).result?.serverInfo?.name ===
                "superpm-workbench"
              );
            } catch {
              return false;
            }
          }),
        8000,
      );
      expect(initialized, `MCP initialize did not finish: ${stderr}`).toBe(
        true,
      );
      const registration = join(home, "runtime", "mcp", `${child.pid}.json`);
      expect(existsSync(registration)).toBe(true);
      child.stdin!.end();
      const stopped = await waitFor(() => exited(child!), 4000);
      expect(stopped, `MCP remained alive after stdin EOF: ${stderr}`).toBe(
        true,
      );
      expect(child.exitCode).toBe(0);
      expect(stderr).toContain("正在关闭（客户端输入结束）");
      expect(existsSync(registration)).toBe(false);
      expect(await withOfflineMaintenance(db, async () => true)).toBe(true);
    } finally {
      if (child && !exited(child)) {
        const stopping = new Promise<void>((resolveExit) =>
          child!.once("exit", () => resolveExit()),
        );
        child.kill("SIGKILL");
        await stopping;
      }
      await db.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 20000);
});
