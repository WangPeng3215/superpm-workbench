import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const product = {
  name: "superpm-workbench-lite",
  edition: "lite",
  databaseEngine: "sqlite",
};
const roots: string[] = [];
let bundleRoot: string;
let bundle: string;

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), "superpm desktop bundle "));
  bundle = join(bundleRoot, "runtime.mjs");
  const entry = resolve("scripts/install/desktop-runtime.mjs");
  if (existsSync(entry))
    await build({
      entryPoints: [entry],
      outfile: bundle,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
    });
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    const logPath = join(root, "home/logs/desktop-launcher.log");
    if (existsSync(logPath)) chmodSync(logPath, 0o666);
    const state = readJson(join(root, "home/runtime/server.json"));
    const ownedPids = existsSync(join(root, "starts"))
      ? readFileSync(join(root, "starts"), "utf8")
          .trim()
          .split("\n")
          .map(Number)
      : [];
    for (const pid of new Set([state?.pid, ...ownedPids])) {
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // The fixture may have already exited after a successful stop.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});

afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }));

function readJson(path: string) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function fixture(options: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), "superpm desktop 中文 "));
  roots.push(root);
  const install = join(root, "install with spaces");
  const home = join(root, "home");
  const config = join(root, "config");
  mkdirSync(join(install, "app/apps/server/dist"), { recursive: true });
  mkdirSync(join(install, "app/desktop"), { recursive: true });
  mkdirSync(join(home, "runtime"), { recursive: true });
  mkdirSync(config);
  if (existsSync(bundle))
    copyFileSync(bundle, join(install, "app/desktop/runtime.mjs"));
  writeFileSync(
    join(install, "app/package.json"),
    JSON.stringify({ ...product, type: "module", version: "1.4.1" }),
  );
  writeFileSync(
    join(install, "install.json"),
    JSON.stringify({ ...product, version: "1.4.0" }),
  );
  writeFileSync(join(home, ".superpm-product.json"), JSON.stringify(product));
  writeFileSync(join(root, "options.json"), JSON.stringify(options));
  writeFileSync(
    join(install, "app/apps/server/dist/index.js"),
    String.raw`import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const options = JSON.parse(fs.readFileSync(${JSON.stringify(join(root, "options.json"))}, "utf8"));
const home = process.env.SUPERPM_HOME;
const state = path.join(home, "runtime/server.json");
const token = "secret-fixture-shutdown-token";
fs.appendFileSync(${JSON.stringify(join(root, "starts"))}, process.pid + "\n");
fs.writeFileSync(${JSON.stringify(join(root, "child-env.json"))}, JSON.stringify({ home, source: process.env.SUPERPM_HOME_SOURCE, installRoot: process.env.SUPERPM_INSTALL_ROOT, legacyRoot: process.env.SUPERPM_LEGACY_ROOT, custom: process.env.DESKTOP_FIXTURE_CUSTOM, mode: process.env.SUPERPM_MODE }));
console.log("fixture server launched");
if (options.readOnlyLog) fs.chmodSync(path.join(home, "logs/desktop-launcher.log"), 0o444);
if (options.crash) { console.error("fixture startup failed"); process.exit(2); }
const server = http.createServer((req, res) => {
  if (req.url === "/api/health") {
    res.setHeader("content-type", "application/json");
    if (options.neverReady) { res.writeHead(503); res.end("{}"); return; }
    if (options.healthStatus) res.writeHead(options.healthStatus);
    res.end(JSON.stringify({ status: "ok", database: "ok", pid: process.pid, edition: "lite", databaseEngine: "sqlite", version: "1.4.1", ...(options.health || {}) }));
  } else if (req.url === "/api/shutdown" && req.method === "POST") {
    if (req.headers["x-superpm-shutdown-token"] !== token) { res.writeHead(403); res.end("{}"); return; }
    fs.writeFileSync(${JSON.stringify(join(root, "shutdown-requested"))}, "yes");
    if (options.redirectShutdown) { res.writeHead(307, { location: "/redirected-shutdown" }); res.end(); return; }
    res.writeHead(options.shutdownStatus || 202); res.end("{}");
    if (!options.ignoreShutdown) setTimeout(() => { fs.rmSync(state, { force: true }); server.close(() => process.exit(0)); }, options.stopDelay || 0);
  } else if (req.url === "/redirected-shutdown") {
    fs.writeFileSync(${JSON.stringify(join(root, "redirected-shutdown"))}, String(req.headers["x-superpm-shutdown-token"]));
    res.writeHead(202); res.end("{}");
  } else { res.writeHead(404); res.end(); }
});
setTimeout(() => server.listen(0, options.host || "127.0.0.1", () => {
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.writeFileSync(state, JSON.stringify({ pid: process.pid, port: server.address().port, shutdownToken: token, version: "1.4.1", startedAt: new Date().toISOString(), schemaVersion: 1 }));
}), options.delay || 0);
`,
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SUPERPM_HOME: home,
    SUPERPM_CONFIG_DIR: config,
    SUPERPM_INSTALL_ROOT: install,
    SUPERPM_EDITION: "full",
    SUPERPM_MODE: "server",
    DESKTOP_FIXTURE_CUSTOM: "preserved",
  };
  delete env.SUPERPM_HOME_SOURCE;
  delete env.SUPERPM_LEGACY_ROOT;
  return { root, install, home, config, env };
}

function run(
  f: ReturnType<typeof fixture>,
  command: string,
  extra: string[] = [],
  env = f.env,
) {
  return new Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
    json: any;
  }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(f.install, "app/desktop/runtime.mjs"), command, ...extra],
      { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    child.on("error", reject);
    child.on("exit", (code) => {
      let json;
      try {
        json = JSON.parse(stdout);
      } catch {
        json = { invalidOutput: stdout };
      }
      resolve({ code, stdout, stderr, json });
    });
  });
}

async function startFixture(
  f: ReturnType<typeof fixture>,
): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [join(f.install, "app/apps/server/dist/index.js")],
    {
      env: f.env,
      windowsHide: true,
      stdio: "ignore",
    },
  );
  for (let i = 0; i < 100; i++) {
    if (readJson(join(f.home, "runtime/server.json"))) return child;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Fixture server did not become ready");
}

describe("Lite desktop lifecycle runtime", () => {
  it("reports installed identity and stopped status without creating logs or lifecycle files", async () => {
    const f = fixture();
    const env = { ...f.env };
    delete env.SUPERPM_INSTALL_ROOT;
    for (const command of ["info", "status"]) {
      const result = await run(f, command, [], env);
      expect(result.code, result.stderr).toBe(0);
      expect(result.json).toEqual({
        ok: true,
        running: false,
        home: f.home,
        configDir: f.config,
        url: null,
        pid: null,
        logPath: join(f.home, "logs/desktop-launcher.log"),
        version: "1.4.1",
        edition: "lite",
        displayName: "superPM-workbench-lite",
      });
    }
    expect(existsSync(join(f.home, "logs"))).toBe(false);
    expect(existsSync(join(f.home, "runtime/desktop-lifecycle.lock"))).toBe(
      false,
    );
  });

  it("waits for readiness, preserves launch environment, and reuses one detached server", async () => {
    const f = fixture({ delay: 250 });
    const result = await run(f, "start");
    expect(result.code, result.stderr).toBe(0);
    expect(result.json).toMatchObject({
      ok: true,
      running: true,
      edition: "lite",
    });
    expect(result.json.url).toMatch(
      new RegExp("^http://127[.]0[.]0[.]1:[0-9]+$"),
    );
    expect(result.stdout).not.toContain("secret-fixture");
    expect(readJson(join(f.root, "child-env.json"))).toEqual({
      home: f.home,
      source: "env",
      installRoot: f.install,
      legacyRoot: f.install,
      custom: "preserved",
      mode: "local",
    });
    expect(readFileSync(result.json.logPath, "utf8")).toContain(
      "fixture server launched",
    );
    const again = await run(f, "start");
    expect(again.json.pid).toBe(result.json.pid);
    expect(
      readFileSync(join(f.root, "starts"), "utf8").trim().split("\n"),
    ).toHaveLength(1);
    expect((await run(f, "status")).json.running).toBe(true);
  });

  it("serializes concurrent starts into one healthy child", async () => {
    const f = fixture({ delay: 350 });
    const results = await Promise.all([
      run(f, "start"),
      run(f, "start"),
      run(f, "start"),
    ]);
    expect(results.map((result) => result.code)).toEqual([0, 0, 0]);
    expect(new Set(results.map((result) => result.json.pid)).size).toBe(1);
    expect(
      readFileSync(join(f.root, "starts"), "utf8").trim().split("\n"),
    ).toHaveLength(1);
  });

  it("verifies IPv6 loopback before returning its URL or sending a shutdown token", async (test) => {
    const probe = createServer();
    const ipv6Available = await new Promise<boolean>((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen(0, "::1", () => probe.close(() => resolve(true)));
    });
    if (!ipv6Available) return test.skip();
    const f = fixture({ host: "::1" });
    const started = await run(f, "start", ["--timeout-ms", "700"]);
    expect(started.code, started.stdout).toBe(0);
    expect(started.json.url).toMatch(new RegExp("^http://\\[::1\\]:[0-9]+$"));
    const state = readJson(join(f.home, "runtime/server.json"));
    let wrongShutdowns = 0;
    const wrongEndpoint = createServer((request, response) => {
      if (request.url === "/api/shutdown") wrongShutdowns++;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          status: "ok",
          database: "ok",
          pid: process.pid,
          edition: "full",
          databaseEngine: "mysql",
        }),
      );
    });
    await new Promise<void>((resolve, reject) => {
      wrongEndpoint.once("error", reject);
      wrongEndpoint.listen(state.port, "127.0.0.1", resolve);
    });
    try {
      expect((await run(f, "start")).json.pid).toBe(state.pid);
      expect((await run(f, "status")).json.url).toBe(started.json.url);
      expect((await run(f, "stop")).code).toBe(0);
      expect(wrongShutdowns).toBe(0);
    } finally {
      await new Promise<void>((resolve) =>
        wrongEndpoint.close(() => resolve()),
      );
    }
  });

  it("stops by authenticated HTTP and waits for process exit", async () => {
    const f = fixture({ stopDelay: 250 });
    const child = await startFixture(f);
    const exited = once(child, "exit");
    const result = await run(f, "stop");
    expect(result.code, result.stderr).toBe(0);
    expect(result.json).toMatchObject({
      ok: true,
      running: false,
      pid: null,
      url: null,
    });
    await exited;
    expect(existsSync(join(f.root, "shutdown-requested"))).toBe(true);
    expect((await run(f, "stop")).code).toBe(0);
  });

  it("allows graceful stop of an identity-confirmed degraded service", async () => {
    const f = fixture({
      healthStatus: 503,
      health: { status: "degraded", database: "error" },
    });
    const child = await startFixture(f);
    const exited = once(child, "exit");
    expect((await run(f, "status")).code).toBe(1);
    expect((await run(f, "start")).code).toBe(1);
    const stopped = await run(f, "stop");
    expect(stopped.code, stopped.stdout).toBe(0);
    await exited;
    expect(existsSync(join(f.root, "shutdown-requested"))).toBe(true);
  });

  it.each([{ pid: 1 }, { edition: "full", databaseEngine: "mysql" }])(
    "refuses an active health identity mismatch %j",
    async (health) => {
      const f = fixture({ health });
      await startFixture(f);
      for (const command of ["status", "start", "stop"]) {
        const result = await run(f, command, ["--timeout-ms", "400"]);
        expect(result.code).toBe(1);
        expect(result.json).toMatchObject({
          ok: false,
          error: expect.stringMatching(/identity|身份|PID/i),
        });
        expect(result.stdout).not.toContain("secret-fixture");
      }
      expect(existsSync(join(f.root, "shutdown-requested"))).toBe(false);
      expect(
        readFileSync(join(f.root, "starts"), "utf8").trim().split("\n"),
      ).toHaveLength(1);
    },
  );

  it("refuses active but unresponsive PIDs and missing shutdown tokens without killing them", async () => {
    const f = fixture();
    const child = await startFixture(f);
    const statePath = join(f.home, "runtime/server.json");
    const state = readJson(statePath);
    writeFileSync(statePath, JSON.stringify({ ...state, shutdownToken: "" }));
    expect((await run(f, "stop")).json.ok).toBe(false);
    writeFileSync(statePath, JSON.stringify({ ...state, port: 1 }));
    expect((await run(f, "start", ["--timeout-ms", "300"])).json.ok).toBe(
      false,
    );
    expect(child.exitCode).toBeNull();
    expect(existsSync(join(f.root, "shutdown-requested"))).toBe(false);
  });

  it.each(["malformed", "unresponsive"])(
    "keeps diagnostic metadata available when service state is %s",
    async (kind) => {
      const f = fixture();
      const statePath = join(f.home, "runtime/server.json");
      if (kind === "unresponsive") {
        await startFixture(f);
        writeFileSync(
          statePath,
          JSON.stringify({ ...readJson(statePath), port: 1 }),
        );
      } else writeFileSync(statePath, "partially written");
      const info = await run(f, "info");
      expect(info.code).toBe(0);
      expect(info.json).toMatchObject({
        ok: true,
        running: false,
        home: f.home,
        configDir: f.config,
        edition: "lite",
        statusError: expect.any(String),
      });
      expect(info.stdout).not.toContain("secret-fixture");
      expect(existsSync(join(f.home, "logs"))).toBe(false);
      for (const command of ["status", "start", "stop"]) {
        const result = await run(f, command, ["--timeout-ms", "200"]);
        expect(result.code).toBe(1);
        expect(result.json.ok).toBe(false);
      }
    },
  );

  it.each(["update", "move"])(
    "observes status under %s lock but refuses lifecycle mutations",
    async (kind) => {
      const f = fixture();
      const path =
        kind === "update"
          ? join(f.home, "runtime/update.lock")
          : join(f.config, "operation.lock");
      const lock = {
        pid: process.pid,
        createdAt: new Date().toISOString(),
        schemaVersion: 1,
        jobId: "fixture-move",
        kind: "move",
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      };
      writeFileSync(path, JSON.stringify(lock));
      expect((await run(f, "status")).json).toMatchObject({
        ok: true,
        running: false,
      });
      for (const command of ["start", "stop"]) {
        const result = await run(f, command);
        expect(result.code).toBe(1);
        expect(result.json.ok).toBe(false);
      }
      expect(readJson(path)).toEqual(lock);
      expect(existsSync(join(f.root, "starts"))).toBe(false);
    },
  );

  it("recovers dead lifecycle/update locks and ignores stopped stale server state", async () => {
    const f = fixture();
    writeFileSync(
      join(f.home, "runtime/desktop-lifecycle.lock"),
      JSON.stringify({ pid: 2147483647 }),
    );
    writeFileSync(
      join(f.home, "runtime/update.lock"),
      JSON.stringify({ pid: 2147483647 }),
    );
    writeFileSync(
      join(f.home, "runtime/server.json"),
      JSON.stringify({ pid: 2147483647, port: 1, shutdownToken: "old" }),
    );
    expect((await run(f, "status")).json.running).toBe(false);
    expect((await run(f, "start")).code).toBe(0);
  });

  it.each(["update", "move", "lifecycle"])(
    "leaves a fresh malformed %s lock intact and fails closed",
    async (kind) => {
      const f = fixture();
      const lockPath =
        kind === "move"
          ? join(f.config, "operation.lock")
          : join(
              f.home,
              "runtime",
              kind === "update" ? "update.lock" : "desktop-lifecycle.lock",
            );
      writeFileSync(lockPath, "partially written");
      expect((await run(f, "status")).code).toBe(0);
      const result = await run(f, "start", ["--timeout-ms", "150"]);
      expect(result.code).toBe(1);
      expect(result.json.ok).toBe(false);
      expect(readFileSync(lockPath, "utf8")).toBe("partially written");
      expect(existsSync(join(f.root, "starts"))).toBe(false);
    },
  );

  it.each([{ crash: true }, { neverReady: true }])(
    "returns JSON failure and diagnostic log for startup failure %j",
    async (options) => {
      const f = fixture(options);
      const result = await run(f, "start", ["--timeout-ms", "450"]);
      expect(result.code).toBe(1);
      expect(result.json).toMatchObject({
        ok: false,
        error: expect.any(String),
        logPath: join(f.home, "logs/desktop-launcher.log"),
      });
      expect(readFileSync(result.json.logPath, "utf8")).toContain(
        "fixture server launched",
      );
      expect(result.stdout).not.toContain("secret-fixture");
      expect(existsSync(join(f.home, "runtime/desktop-lifecycle.lock"))).toBe(
        false,
      );
    },
  );

  it.runIf(process.platform === "win32")(
    "cleans up its unready child even when the diagnostic log becomes read-only",
    async () => {
      const f = fixture({ readOnlyLog: true, delay: 1500 });
      const result = await run(f, "start", ["--timeout-ms", "450"]);
      expect(result.code).toBe(1);
      expect(result.json).toMatchObject({
        ok: false,
        error: expect.stringMatching(/超时/),
      });
      const pid = Number(readFileSync(join(f.root, "starts"), "utf8").trim());
      expect(() => process.kill(pid, 0)).toThrow();
      expect(existsSync(join(f.home, "runtime/desktop-lifecycle.lock"))).toBe(
        false,
      );
    },
  );

  it.each([
    { delay: 1500 },
    { health: { edition: "full", databaseEngine: "mysql" } },
  ])(
    "cleans up only its owned child after failed readiness %j",
    async (options) => {
      const f = fixture(options);
      const result = await run(f, "start", ["--timeout-ms", "300"]);
      expect(result.code).toBe(1);
      expect(result.json.ok).toBe(false);
      const pid = Number(readFileSync(join(f.root, "starts"), "utf8").trim());
      expect(() => process.kill(pid, 0)).toThrow();
      expect(readFileSync(result.json.logPath, "utf8")).toContain(
        "fixture server launched",
      );
      expect(existsSync(join(f.home, "runtime/desktop-lifecycle.lock"))).toBe(
        false,
      );
    },
  );

  it.each([
    { shutdownStatus: 200, ignoreShutdown: true },
    { redirectShutdown: true },
  ])(
    "rejects an unexpected shutdown response without following redirects %j",
    async (options) => {
      const f = fixture(options);
      const child = await startFixture(f);
      const result = await run(f, "stop", ["--timeout-ms", "300"]);
      expect(result.code).toBe(1);
      expect(result.json.ok).toBe(false);
      if (options.shutdownStatus) expect(result.json.error).toMatch(/HTTP 200/);
      expect(child.exitCode).toBeNull();
      expect(existsSync(join(f.root, "redirected-shutdown"))).toBe(false);
    },
  );

  it("refuses stop timeout without forcibly terminating the child", async () => {
    const f = fixture({ ignoreShutdown: true });
    const child = await startFixture(f);
    const result = await run(f, "stop", ["--timeout-ms", "200"]);
    expect(result.code).toBe(1);
    expect(result.json.error).toMatch(/timeout|超时|退出/i);
    expect(child.exitCode).toBeNull();
  });

  it("rejects Full installations and unavailable configured data roots", async () => {
    const f = fixture();
    writeFileSync(
      join(f.install, "install.json"),
      JSON.stringify({
        name: "superpm-workbench",
        edition: "full",
        databaseEngine: "mysql",
      }),
    );
    expect((await run(f, "start")).json).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Lite|身份|产品/i),
    });
    writeFileSync(join(f.install, "install.json"), JSON.stringify(product));
    writeFileSync(
      join(f.config, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        home: join(f.root, "missing-home"),
        updatedAt: new Date().toISOString(),
      }),
    );
    const env = { ...f.env };
    delete env.SUPERPM_HOME;
    const result = await run(f, "info", [], env);
    expect(result.code).toBe(1);
    expect(result.json.ok).toBe(false);
    expect(existsSync(join(f.root, "missing-home"))).toBe(false);
  });

  it("re-resolves a changed config pointer on every invocation", async () => {
    const f = fixture();
    const next = join(f.root, "new home");
    mkdirSync(next);
    writeFileSync(join(next, ".superpm-product.json"), JSON.stringify(product));
    const env = { ...f.env };
    delete env.SUPERPM_HOME;
    for (const home of [f.home, next]) {
      writeFileSync(
        join(f.config, "config.json"),
        JSON.stringify({
          schemaVersion: 1,
          home,
          updatedAt: new Date().toISOString(),
        }),
      );
      expect((await run(f, "info", [], env)).json.home).toBe(home);
    }
  });
});
