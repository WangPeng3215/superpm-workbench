import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { build } from "esbuild";

const root = mkdtempSync(join(tmpdir(), "superpm-autostart-test-"));
const launcher = join(root, "launcher.mjs");
const fixtures: string[] = [];

beforeAll(async () => {
  await build({
    entryPoints: [resolve("scripts/install/launcher.mjs")],
    outfile: launcher,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
  });
});

afterAll(async () => {
  if (
    dirname(root) !== resolve(tmpdir()) ||
    !basename(root).startsWith("superpm-autostart-test-")
  )
    throw new Error(`Refusing to remove unexpected test directory: ${root}`);
  for (const fixture of fixtures) {
    const state = join(fixture, "home", "runtime", "server.json");
    if (existsSync(state)) {
      const { pid } = JSON.parse(readFileSync(state, "utf8"));
      try {
        process.kill(pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") continue;
        throw error;
      }
      const deadline = Date.now() + 5000;
      for (;;) {
        try {
          process.kill(pid, 0);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") break;
          throw error;
        }
        if (Date.now() >= deadline)
          throw new Error(`Fixture process ${pid} did not exit before cleanup`);
        await sleep(50);
      }
    }
  }
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 100,
  });
}, 30000);

async function fixture(source?: string) {
  const install = mkdtempSync(join(root, "install with space - "));
  fixtures.push(install);
  const entry = join(install, "app", "apps", "server", "dist");
  mkdirSync(entry, { recursive: true });
  mkdirSync(join(install, "home", "runtime"), { recursive: true });
  writeFileSync(
    join(install, "app", "package.json"),
    JSON.stringify({
      name: "superpm-workbench",
      version: "1.3.1-autostart.1",
      type: "module",
    }),
  );
  writeFileSync(
    join(entry, "index.js"),
    source ??
      `
    import { createServer } from "node:http";
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    const port = Number(process.env.PORT);
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ status: "ok", pid: process.pid }));
    });
    server.listen(port, "127.0.0.1", () => {
      writeFileSync(join(process.env.SUPERPM_HOME, "runtime", "server.json"), JSON.stringify({ pid: process.pid, port }));
      console.log("fixture ready");
    });
  `,
  );
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((done) => server.close(() => done()));
  const env = {
    ...process.env,
    SUPERPM_INSTALL_ROOT: install,
    SUPERPM_HOME: join(install, "home"),
    SUPERPM_CONFIG_DIR: join(install, "config"),
    PORT: String(port),
  };
  return {
    install,
    env,
    port,
    state: join(install, "home", "runtime", "server.json"),
  };
}

async function run(env: NodeJS.ProcessEnv) {
  const child: ChildProcess = spawn(
    process.execPath,
    [launcher, "--background"],
    { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  const code = await new Promise<number | null>((done) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 4000);
    child.once("close", (code) => {
      clearTimeout(timer);
      done(timedOut ? null : code);
    });
  });
  return { code, output };
}

describe("packaged background launcher", () => {
  it("exits after readiness while the server remains healthy, and reuses that instance", async () => {
    const test = await fixture();
    const first = await run(test.env);
    expect(first.code, first.output).toBe(0);
    const state = JSON.parse(readFileSync(test.state, "utf8"));
    const health = await fetch(`http://127.0.0.1:${test.port}/api/health`).then(
      (r) => r.json(),
    );
    expect(health.pid).toBe(state.pid);
    expect((await run(test.env)).code).toBe(0);
    expect(JSON.parse(readFileSync(test.state, "utf8")).pid).toBe(state.pid);
    const log = join(
      test.install,
      "home",
      "logs",
      `startup-${new Date().toISOString().slice(0, 10)}.log`,
    );
    expect(readFileSync(log, "utf8")).toContain("fixture ready");
  });

  it("returns failure and preserves the server error in the startup log", async () => {
    const test = await fixture(
      `console.error("fixture startup failure"); process.exit(23);`,
    );
    expect((await run(test.env)).code).toBe(23);
    const log = join(
      test.install,
      "home",
      "logs",
      `startup-${new Date().toISOString().slice(0, 10)}.log`,
    );
    expect(readFileSync(log, "utf8")).toContain("fixture startup failure");
  });

  it("refuses to launch while the existing update lock is held", async () => {
    const test = await fixture();
    writeFileSync(
      join(test.install, "home", "runtime", "update.lock"),
      JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
    );
    expect((await run(test.env)).code).toBe(1);
    expect(existsSync(test.state)).toBe(false);
  });
});
