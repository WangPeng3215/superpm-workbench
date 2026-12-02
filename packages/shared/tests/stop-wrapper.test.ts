import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
const children: ChildProcess[] = [];
const liteProduct = {
  name: "superpm-workbench-lite",
  edition: "lite",
  databaseEngine: "sqlite",
};
const fullProduct = {
  name: "superpm-workbench",
  edition: "full",
  databaseEngine: "mysql",
};
const systemDirectory = join(
  process.env.SystemRoot || "C:/Windows",
  "System32",
);
const powershell = join(
  systemDirectory,
  "WindowsPowerShell/v1.0/powershell.exe",
);

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function createFixture(product = liteProduct) {
  const root = mkdtempSync(join(tmpdir(), "superpm stop wrapper "));
  roots.push(root);
  const install = join(root, "install");
  const home = join(root, "home");
  const config = join(root, "config");
  mkdirSync(join(install, "app/apps/server/dist"), { recursive: true });
  mkdirSync(join(home, "runtime"), { recursive: true });
  mkdirSync(config);
  for (const name of ["Stop.cmd", "Stop.ps1"])
    copyFileSync(resolve("scripts/install", name), join(install, name));
  writeFileSync(
    join(install, "app/package.json"),
    JSON.stringify({ ...product, type: "commonjs", version: "1.4.0" }),
  );
  writeFileSync(join(install, "install.json"), JSON.stringify(product));
  writeFileSync(join(home, ".superpm-product.json"), JSON.stringify(product));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SUPERPM_HOME: home,
    SUPERPM_CONFIG_DIR: config,
    SUPERPM_NO_PAUSE: "1",
  };
  return { root, install, home, config, env };
}

function withoutPath(env: NodeJS.ProcessEnv) {
  const isolated = Object.fromEntries(
    Object.entries(env).filter(([key]) => key.toLowerCase() !== "path"),
  );
  isolated.PATH = join(tmpdir(), "superpm-nonexistent-command-path");
  return isolated;
}

function runStop(
  fixture: ReturnType<typeof createFixture>,
  options: { cmd?: boolean; restrictedPath?: boolean; args?: string[] } = {},
) {
  const args = options.args || [];
  return spawnSync(
    options.cmd ? join(systemDirectory, "cmd.exe") : powershell,
    options.cmd
      ? [
          "/d",
          "/s",
          "/c",
          `""${join(fixture.install, "Stop.cmd")}" ${args.map((arg) => `"${arg}"`).join(" ")}"`,
        ]
      : [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          join(fixture.install, "Stop.ps1"),
          ...args,
        ],
    {
      env: options.restrictedPath ? withoutPath(fixture.env) : fixture.env,
      cwd: fixture.root,
      encoding: "utf8",
      timeout: 20000,
      windowsHide: true,
      windowsVerbatimArguments: Boolean(options.cmd),
    },
  );
}

function processIdentityDiagnostic(
  fixture: ReturnType<typeof createFixture>,
  processId: number,
) {
  return [false, true]
    .map((restrictedPath) => {
      const result = spawnSync(
        powershell,
        [
          "-NoProfile",
          "-Command",
          `$ErrorActionPreference = 'Stop'; try {
  $processInfo = Get-CimInstance Win32_Process -Filter 'ProcessId = ${processId}'
  @{ commandLine = $processInfo.CommandLine; executablePath = $processInfo.ExecutablePath; modulePath = (Get-Command Get-CimInstance).Module.Path } | ConvertTo-Json -Compress
} catch { $_ | Out-String; exit 1 }`,
        ],
        {
          env: restrictedPath ? withoutPath(fixture.env) : fixture.env,
          encoding: "utf8",
          timeout: 10000,
          windowsHide: true,
        },
      );
      return JSON.stringify({
        restrictedPath,
        expectedEntry: join(fixture.install, "app/apps/server/dist/index.js"),
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        error: result.error?.message,
      });
    })
    .join("\n");
}

async function startServer(
  fixture: ReturnType<typeof createFixture>,
  options: {
    health?: Record<string, unknown>;
    anotherInstall?: boolean;
    shortEntry?: boolean;
    extraArgs?: string[];
  } = {},
) {
  const entry = options.anotherInstall
    ? join(fixture.root, "other-install/app/apps/server/dist/index.js")
    : join(fixture.install, "app/apps/server/dist/index.js");
  mkdirSync(dirname(entry), { recursive: true });
  const ready = join(fixture.root, "ready.json");
  const shutdown = join(fixture.root, "shutdown-requested");
  const state = join(fixture.home, "runtime/server.json");
  writeFileSync(
    entry,
    `const fs = require("node:fs");
const http = require("node:http");
const ready = ${JSON.stringify(ready)};
const state = ${JSON.stringify(state)};
const health = ${JSON.stringify(options.health || null)};
if (!health) {
  fs.writeFileSync(ready, JSON.stringify({ port: 1 }));
  setInterval(() => {}, 1000);
} else {
  const server = http.createServer((req, res) => {
    if (req.url === "/api/health") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ pid: process.pid, ...health }));
    } else if (req.url === "/api/shutdown") {
      fs.writeFileSync(${JSON.stringify(shutdown)}, "requested");
      fs.rmSync(state, { force: true });
      res.writeHead(202);
      res.end("{}", () => process.exit(0));
    } else { res.writeHead(404); res.end(); }
  });
  server.listen(0, "127.0.0.1", () => {
    fs.writeFileSync(ready, JSON.stringify({ port: server.address().port }));
  });
}
`,
  );
  let launchEntry = entry;
  if (options.shortEntry) {
    const shortPath = spawnSync(
      powershell,
      [
        "-NoProfile",
        "-Command",
        "$ErrorActionPreference = 'Stop'; (New-Object -ComObject Scripting.FileSystemObject).GetFile($env:SUPERPM_STOP_TEST_ENTRY).ShortPath",
      ],
      {
        env: { ...fixture.env, SUPERPM_STOP_TEST_ENTRY: entry },
        encoding: "utf8",
        windowsHide: true,
        timeout: 10000,
      },
    );
    if (shortPath.status !== 0)
      throw new Error(shortPath.stdout + shortPath.stderr);
    launchEntry = shortPath.stdout.trim();
  }
  const child = spawn(
    process.execPath,
    [launchEntry, ...(options.extraArgs || [])],
    {
      stdio: "ignore",
      windowsHide: true,
    },
  );
  children.push(child);
  const deadline = Date.now() + 5000;
  while (!existsSync(ready)) {
    if (Date.now() > deadline || child.exitCode !== null)
      throw new Error("Stop fixture server did not start");
    await new Promise((done) => setTimeout(done, 20));
  }
  const { port } = JSON.parse(readFileSync(ready, "utf8"));
  writeFileSync(
    state,
    JSON.stringify({
      pid: child.pid,
      port,
      shutdownToken: "fixture-stop-token",
    }),
  );
  return { child, shutdown, state, entry, launchEntry };
}

describe.skipIf(process.platform !== "win32")(
  "Windows 停止入口与产品隔离",
  () => {
    it("PATH 不含 PowerShell 时仍能运行带空格安装路径的 Stop.cmd", () => {
      const fixture = createFixture();
      const result = runStop(fixture, { cmd: true, restrictedPath: true });
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain("服务未运行");
    });

    it("PATH 不含 taskkill 时仍能强制停止本安装的测试进程", async () => {
      const fixture = createFixture();
      const { child, state } = await startServer(fixture);
      const result = runStop(fixture, {
        restrictedPath: true,
        args: ["-Force"],
      });
      const diagnostic =
        result.status === 0
          ? ""
          : processIdentityDiagnostic(fixture, child.pid!);
      expect(result.status, result.stdout + result.stderr + diagnostic).toBe(0);
      expect(result.stdout).toContain("服务已强制停止");
      expect(existsSync(state)).toBe(false);
    }, 30000);

    it("Force 支持同一入口文件的 Windows 8.3 短路径", async ({ skip }) => {
      const fixture = createFixture();
      const { child, state, entry, launchEntry } = await startServer(fixture, {
        shortEntry: true,
      });
      if (launchEntry.toLowerCase() === entry.toLowerCase())
        skip("当前文件系统未提供 8.3 短路径别名");
      const result = runStop(fixture, {
        restrictedPath: true,
        args: ["-Force"],
      });
      const diagnostic =
        result.status === 0
          ? ""
          : processIdentityDiagnostic(fixture, child.pid!);
      expect(result.status, result.stdout + result.stderr + diagnostic).toBe(0);
      expect(result.stdout).toContain("服务已强制停止");
      expect(existsSync(state)).toBe(false);
    }, 30000);

    it.each(["environment", "argument", "config"])(
      "拒绝通过 %s 选择另一产品的数据根",
      (source) => {
        const fixture = createFixture();
        writeFileSync(
          join(fixture.home, ".superpm-product.json"),
          JSON.stringify(fullProduct),
        );
        const lock = join(fixture.home, "runtime/update.lock");
        writeFileSync(lock, JSON.stringify({ pid: 2147483647 }));
        if (source !== "environment") delete fixture.env.SUPERPM_HOME;
        if (source === "config")
          writeFileSync(
            join(fixture.config, "config.json"),
            JSON.stringify({ home: fixture.home }),
          );
        const result = runStop(fixture, {
          cmd: source === "argument",
          args: source === "argument" ? ["-Home", fixture.home] : [],
        });
        expect(result.status, result.stdout + result.stderr).toBe(1);
        expect(result.stdout).toContain("数据根产品身份");
        expect(existsSync(lock)).toBe(true);
      },
    );

    it.each(["missing", "invalid"])("拒绝 %s 产品标记的现有数据根", (kind) => {
      const fixture = createFixture();
      const marker = join(fixture.home, ".superpm-product.json");
      if (kind === "missing") rmSync(marker);
      else writeFileSync(marker, "invalid-json");
      const result = runStop(fixture);
      expect(result.status, result.stdout + result.stderr).toBe(1);
      expect(result.stdout).toContain("数据根产品身份");
    });

    it("拒绝 app 与 install.json 产品身份不一致", () => {
      const fixture = createFixture();
      writeFileSync(
        join(fixture.install, "install.json"),
        JSON.stringify(fullProduct),
      );
      const result = runStop(fixture);
      expect(result.status, result.stdout + result.stderr).toBe(1);
      expect(result.stdout).toContain("安装目录与程序产品身份");
    });

    it.each([fullProduct, {}])(
      "health 产品身份不匹配时即使 Force 也不发停止请求",
      async (health) => {
        const fixture = createFixture();
        const { child, shutdown, state } = await startServer(fixture, {
          health,
        });
        const result = runStop(fixture, { args: ["-Force"] });
        expect(result.status, result.stdout + result.stderr).toBe(1);
        expect(result.stdout).toContain("健康检查产品身份");
        expect(existsSync(shutdown)).toBe(false);
        expect(existsSync(state)).toBe(true);
        expect(() => process.kill(child.pid!, 0)).not.toThrow();
      },
      30000,
    );

    it.each([liteProduct, fullProduct])(
      "正常停止 $edition 产品的匹配服务",
      async (product) => {
        const fixture = createFixture(product);
        const { shutdown, state } = await startServer(fixture, {
          health: product,
        });
        const result = runStop(fixture, { cmd: true, restrictedPath: true });
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.stdout).toContain("服务已停止");
        expect(existsSync(shutdown)).toBe(true);
        expect(existsSync(state)).toBe(false);
      },
      30000,
    );

    it("Force 不结束另一安装目录中的服务进程", async () => {
      const fixture = createFixture();
      const expectedEntry = join(
        fixture.install,
        "app/apps/server/dist/index.js",
      );
      writeFileSync(expectedEntry, "// expected installation entry");
      const { child, state } = await startServer(fixture, {
        anotherInstall: true,
        extraArgs: [expectedEntry],
      });
      const result = runStop(fixture, { args: ["-Force"] });
      expect(result.status, result.stdout + result.stderr).toBe(1);
      expect(result.stdout).toContain("当前安装目录");
      expect(existsSync(state)).toBe(true);
      expect(() => process.kill(child.pid!, 0)).not.toThrow();
    }, 30000);
  },
);
