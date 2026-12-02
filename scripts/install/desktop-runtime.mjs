#!/usr/bin/env node
// Bundled into app/desktop/runtime.mjs; stdout is a single machine-readable result.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activeOperationLock,
  assertDataRootAvailable,
  resolveDataRoot,
} from "@superpm/shared/data-root";
import { getProduct } from "../../packages/shared/src/product.ts";

const DEFAULT_TIMEOUT_MS = 30000;
const INVALID_LOCK_STALE_MS = 30 * 60 * 1000;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let context;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function resolveContext() {
  const installRoot = resolve(
    process.env.SUPERPM_INSTALL_ROOT ||
      join(dirname(fileURLToPath(import.meta.url)), "../.."),
  );
  const appRoot = join(installRoot, "app");
  const manifest = readJson(join(appRoot, "package.json"));
  const installed = readJson(join(installRoot, "install.json"));
  const product = getProduct({ SUPERPM_EDITION: "lite" });
  for (const candidate of [manifest, installed]) {
    if (
      !candidate ||
      candidate.name !== product.name ||
      candidate.edition !== product.edition ||
      candidate.databaseEngine !== product.databaseEngine
    )
      throw new Error(
        "桌面入口仅支持身份一致的 Lite / SQLite 安装，不能控制其他产品。",
      );
  }
  if (typeof manifest.version !== "string" || !manifest.version.trim())
    throw new Error("安装包缺少有效版本，请重新解压完整安装包。");
  const env = { ...process.env, SUPERPM_EDITION: "lite" };
  const resolution = resolveDataRoot({
    env,
    packaged: true,
    developmentRoot: installRoot,
  });
  assertDataRootAvailable(resolution, env);
  const { home, configDir } = resolution;
  return {
    installRoot,
    appRoot,
    home,
    configDir,
    product,
    version: manifest.version,
    logPath: join(home, "logs", "desktop-launcher.log"),
    statePath: join(home, "runtime", "server.json"),
    lockPath: join(home, "runtime", "desktop-lifecycle.lock"),
    env: {
      ...env,
      SUPERPM_MODE: "local",
      SUPERPM_HOME: home,
      SUPERPM_HOME_SOURCE: resolution.source,
      SUPERPM_INSTALL_ROOT: installRoot,
      SUPERPM_LEGACY_ROOT: env.SUPERPM_LEGACY_ROOT || installRoot,
    },
  };
}

function result(state = null) {
  return {
    ok: true,
    running: state !== null,
    home: context.home,
    configDir: context.configDir,
    url: state?.url ?? null,
    pid: state?.pid ?? null,
    logPath: context.logPath,
    version: context.version,
    edition: context.product.edition,
    displayName: context.product.displayName,
  };
}

function log(message) {
  try {
    mkdirSync(dirname(context.logPath), { recursive: true });
    appendFileSync(
      context.logPath,
      `[${new Date().toISOString()}] ${message}\n`,
      "utf8",
    );
  } catch {
    // Diagnostics must not interrupt lifecycle actions, especially owned-child
    // cleanup after readiness failure or a successful graceful shutdown.
  }
}

function stateRecord() {
  const state = readJson(context.statePath);
  if (!state) {
    if (existsSync(context.statePath))
      throw new Error("服务运行状态损坏，无法安全确认进程身份，请检查日志。");
    return null;
  }
  if (!Number.isInteger(state.pid) || state.pid <= 0)
    throw new Error("服务运行状态缺少有效 PID，无法安全确认进程身份。");
  if (!alive(state.pid)) return null;
  if (!Number.isInteger(state.port) || state.port < 1 || state.port > 65535)
    throw new Error("活动服务端口无效，无法安全确认进程身份。");
  return state;
}

async function health(state, timeoutMs = 1200) {
  const deadline = Date.now() + timeoutMs;
  let mismatched = false;
  for (const host of ["127.0.0.1", "[::1]"]) {
    const url = `http://${host}:${state.port}`;
    let response;
    let value;
    try {
      response = await fetch(`${url}/api/health`, {
        redirect: "error",
        signal: AbortSignal.timeout(
          Math.max(
            1,
            host === "127.0.0.1"
              ? Math.floor(timeoutMs / 2)
              : deadline - Date.now(),
          ),
        ),
      });
      value = await response.json();
    } catch {
      continue;
    }
    if (
      value?.pid === state.pid &&
      value?.edition === "lite" &&
      value?.databaseEngine === "sqlite"
    )
      return {
        url,
        ready:
          response.ok && value?.status === "ok" && value?.database === "ok",
      };
    if (response.ok || value?.pid !== undefined || value?.edition !== undefined)
      mismatched = true;
  }
  if (mismatched)
    throw new Error("健康检查 PID 或产品身份不匹配，已拒绝控制该进程。");
  return null;
}

async function running(timeoutMs = 1200, requireReady = true) {
  const state = stateRecord();
  if (!state) return null;
  const observed = await health(state, timeoutMs);
  if (!observed || (requireReady && !observed.ready))
    throw new Error(
      "活动 PID 未通过健康检查，无法确认服务身份；不会另启或结束进程。",
    );
  return { ...state, url: observed.url };
}

function freshInvalidLock(path) {
  try {
    return Date.now() - statSync(path).mtimeMs < INVALID_LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function assertMutationsAvailable() {
  const updatePath = join(context.home, "runtime", "update.lock");
  const update = readJson(updatePath);
  if (
    alive(update?.pid) ||
    ((!update || !Number.isInteger(update.pid) || update.pid <= 0) &&
      freshInvalidLock(updatePath))
  )
    throw new Error("正在更新，请等待更新完成后再操作桌面服务。");
  rmSync(updatePath, { force: true });
  const operationPath = join(context.configDir, "operation.lock");
  // Fail closed for fresh, partially written or unknown migration locks.
  if (existsSync(operationPath)) {
    const raw = readJson(operationPath);
    if ((!raw || !Number.isInteger(raw.pid)) && freshInvalidLock(operationPath))
      throw new Error("数据目录操作锁尚未就绪，请稍后再试。");
    if (activeOperationLock(context.configDir))
      throw new Error("正在迁移数据目录，请等待迁移完成后再操作桌面服务。");
    if (alive(raw?.pid) && freshInvalidLock(operationPath))
      throw new Error("数据目录操作锁尚未释放，请稍后再试。");
  }
}

async function lifecycleLock(deadline) {
  mkdirSync(dirname(context.lockPath), { recursive: true });
  const owner = {
    pid: process.pid,
    nonce: randomUUID(),
    createdAt: new Date().toISOString(),
  };
  for (;;) {
    assertMutationsAvailable();
    try {
      writeFileSync(context.lockPath, JSON.stringify(owner), {
        flag: "wx",
        mode: 0o600,
      });
      return () => {
        if (readJson(context.lockPath)?.nonce === owner.nonce)
          rmSync(context.lockPath, { force: true });
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const previous = readJson(context.lockPath);
      if (
        (Number.isInteger(previous?.pid) && !alive(previous.pid)) ||
        (!previous && !freshInvalidLock(context.lockPath))
      ) {
        rmSync(context.lockPath, { force: true });
        continue;
      }
      if (Date.now() >= deadline)
        throw new Error("等待桌面服务操作锁超时，请检查日志后重试。");
      await pause(Math.min(50, deadline - Date.now()));
    }
  }
}

async function start(deadline) {
  const existing = await running(
    Math.min(1200, Math.max(1, deadline - Date.now())),
  );
  if (existing) return result(existing);
  const entry = join(context.appRoot, "apps", "server", "dist", "index.js");
  if (!existsSync(entry))
    throw new Error("安装不完整：缺少服务入口，请重新解压完整安装包。");
  const bundledNode = join(
    context.installRoot,
    "runtime",
    process.platform === "win32" ? "node.exe" : "node",
  );
  log(`Starting Lite ${context.version}`);
  const fd = openSync(context.logPath, "a");
  let child;
  try {
    child = spawn(
      existsSync(bundledNode) ? bundledNode : process.execPath,
      [entry],
      {
        cwd: context.appRoot,
        env: context.env,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", fd, fd],
      },
    );
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
  } finally {
    closeSync(fd);
  }
  try {
    while (Date.now() < deadline) {
      if (!alive(child.pid))
        throw new Error("服务启动失败，进程已退出，请查看桌面启动日志。");
      const state = stateRecord();
      if (state) {
        if (state.pid !== child.pid)
          throw new Error("启动期间服务 PID 发生变化，无法安全确认进程身份。");
        const observed = await health(
          state,
          Math.min(500, Math.max(1, deadline - Date.now())),
        );
        if (observed?.ready) {
          log(`Ready PID ${state.pid}`);
          return result({ ...state, url: observed.url });
        }
      }
      await pause(Math.min(50, Math.max(1, deadline - Date.now())));
    }
    throw new Error("等待服务健康检查超时，请查看桌面启动日志。");
  } catch (error) {
    // The ChildProcess handle belongs to this invocation. Never signal a PID
    // discovered from server.json, including an unexpected replacement PID.
    if (child.exitCode === null && child.signalCode === null) {
      log(`Cleaning up unready owned child PID ${child.pid}`);
      child.kill("SIGTERM");
      let cleanupDeadline = Date.now() + 2000;
      while (
        child.exitCode === null &&
        child.signalCode === null &&
        Date.now() < cleanupDeadline
      )
        await pause(25);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        cleanupDeadline = Date.now() + 1000;
        while (
          child.exitCode === null &&
          child.signalCode === null &&
          Date.now() < cleanupDeadline
        )
          await pause(25);
      }
    }
    if (
      (child.exitCode !== null || child.signalCode !== null) &&
      readJson(context.statePath)?.pid === child.pid
    )
      rmSync(context.statePath, { force: true });
    throw error;
  }
}

async function stop(deadline) {
  const state = await running(
    Math.min(1200, Math.max(1, deadline - Date.now())),
    false,
  );
  if (!state) return result();
  if (typeof state.shutdownToken !== "string" || !state.shutdownToken.trim())
    throw new Error("服务状态缺少有效停止令牌，已拒绝结束进程。");
  assertMutationsAvailable();
  // Re-read the state immediately before sending its credential.
  const current = stateRecord();
  if (
    current?.pid !== state.pid ||
    current?.port !== state.port ||
    current?.shutdownToken !== state.shutdownToken
  )
    throw new Error("停止期间服务身份发生变化，请重新检查状态。");
  log(`Requesting graceful stop PID ${state.pid}`);
  let response;
  try {
    response = await fetch(`${state.url}/api/shutdown`, {
      method: "POST",
      redirect: "error",
      headers: { "x-superpm-shutdown-token": state.shutdownToken },
      signal: AbortSignal.timeout(
        Math.max(1, Math.min(5000, deadline - Date.now())),
      ),
    });
  } catch {
    throw new Error("正常停止请求失败；未强制结束进程，请检查日志。");
  }
  if (response.status !== 202)
    throw new Error(
      `正常停止请求被拒绝（HTTP ${response.status}），未强制结束进程。`,
    );
  while (Date.now() < deadline) {
    if (!alive(state.pid)) {
      log(`Stopped PID ${state.pid}`);
      return result();
    }
    await pause(Math.min(50, Math.max(1, deadline - Date.now())));
  }
  throw new Error("等待服务退出超时；未强制结束进程，请查看日志。");
}

try {
  const [command = "info", ...args] = process.argv.slice(2);
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (args.length) {
    if (
      args.length !== 2 ||
      args[0] !== "--timeout-ms" ||
      !/^[0-9]+$/.test(args[1])
    )
      throw new Error(
        "用法：runtime.mjs info|status|start|stop [--timeout-ms 毫秒]",
      );
    timeoutMs = Number(args[1]);
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000)
      throw new Error("--timeout-ms 必须为 1 到 600000 之间的整数。");
  }
  if (!["info", "status", "start", "stop"].includes(command))
    throw new Error("未知桌面服务命令，支持 info、status、start、stop。");
  context = resolveContext();
  let value;
  if (command === "info") {
    try {
      value = result(await running());
    } catch (error) {
      value = {
        ...result(),
        statusError: error instanceof Error ? error.message : String(error),
      };
    }
  } else if (command === "status") value = result(await running());
  else {
    const deadline = Date.now() + timeoutMs;
    const release = await lifecycleLock(deadline);
    try {
      assertMutationsAvailable();
      value = await (command === "start" ? start(deadline) : stop(deadline));
    } finally {
      release();
    }
  }
  process.stdout.write(`${JSON.stringify(value)}\n`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (context) {
    try {
      log(message);
    } catch {
      /* Preserve the original failure if logging is unavailable. */
    }
  }
  process.stdout.write(
    `${JSON.stringify({ ok: false, error: message, ...(context ? { logPath: context.logPath } : {}) })}\n`,
  );
  process.exitCode = 1;
}
