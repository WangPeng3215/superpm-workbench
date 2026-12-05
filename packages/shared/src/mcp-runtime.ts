// HTTP 服务和独立更新器共用 MCP 登记与进程身份规则，兼容旧版本登记文件。
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { readFileSync, readdirSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export interface McpProcessRecord {
  pid: number;
  startedAt: string;
  heartbeatAt: string;
  version: string;
  schemaVersion: number;
  writeEnabled: boolean;
}

export interface McpProcessInfo {
  record: McpProcessRecord;
  path: string;
  alive: boolean;
  stale: boolean;
}

export interface ProcessIdentity {
  startedAt: string;
  executable: string | null;
  commandLine: string | null;
}

export type ProcessIdentityProbe =
  | { status: "found"; identity: ProcessIdentity }
  | { status: "not-found" }
  | { status: "unknown" };

export const MCP_HEARTBEAT_MS = 5000;
export const MCP_STALE_MS = 30000;
export const MCP_ORPHAN_REGISTRATION_MS = 60 * 60 * 1000;

type ProcessAvailability =
  "alive" | "permission-denied" | "not-found" | "unknown";

function inspectProcessAvailability(pid: number): ProcessAvailability {
  if (!Number.isInteger(pid) || pid <= 0) return "not-found";
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return "not-found";
    if (code === "EPERM") return "permission-denied";
    return "unknown";
  }
}

export function isProcessAlive(pid: number): boolean {
  return inspectProcessAvailability(pid) !== "not-found";
}

/** null 表示无法确认。心跳超时本身不能证明进程已退出。 */
export function matchesMcpProcess(
  record: McpProcessRecord,
  identity: ProcessIdentity | null,
): boolean | null {
  if (!identity) return null;
  const started = Date.parse(identity.startedAt);
  const registered = Date.parse(record.startedAt);
  // 登记在 MCP 初始化后写入。比登记还晚创建的进程一定不是原进程。
  if (
    Number.isFinite(started) &&
    Number.isFinite(registered) &&
    started > registered
  )
    return false;
  if (
    identity.executable &&
    !/^node(?:\.exe)?$/i.test(basename(identity.executable.replace(/\\/g, "/")))
  )
    return false;
  if (
    identity.commandLine &&
    !/(?:^|["'\s\\/])(?:dist[\\/]mcp[\\/]stdio\.js|src[\\/]mcp[\\/]stdio\.ts)(?=["'\s]|$)/i.test(
      identity.commandLine,
    )
  )
    return false;
  if (
    !Number.isFinite(started) ||
    !Number.isFinite(registered) ||
    !identity.executable ||
    !identity.commandLine
  )
    return null;
  return true;
}

export function inspectProcessIdentity(pid: number): ProcessIdentityProbe {
  if (!Number.isInteger(pid) || pid <= 0) return { status: "not-found" };
  try {
    if (process.platform === "win32") {
      // 只查询指定 PID，不按进程名扫描或结束进程。不输出命令行（可能含客户端参数）。
      const output = execFileSync(
        join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        ),
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | ForEach-Object { @{ startedAt = $_.CreationDate.ToUniversalTime().ToString('o'); executable = $_.ExecutablePath; commandLine = $_.CommandLine } } | ConvertTo-Json -Compress`,
        ],
        {
          encoding: "utf8",
          windowsHide: true,
          // Windows 冷启动 CIM 查询在高负载设备上可能超过 3 秒。
          timeout: 10000,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      if (!output.trim()) return { status: "not-found" };
      const decoded = JSON.parse(output.replace(/^\uFEFF/, "")) as
        Record<string, unknown> | Record<string, unknown>[] | unknown;
      if (Array.isArray(decoded) && decoded.length === 0)
        return { status: "not-found" };
      const parsed = Array.isArray(decoded) ? decoded[0] : decoded;
      if (Array.isArray(decoded) && decoded.length !== 1)
        return { status: "unknown" };
      if (!parsed || typeof parsed !== "object") return { status: "unknown" };
      return {
        status: "found",
        identity: {
          startedAt:
            typeof parsed.startedAt === "string" ? parsed.startedAt : "",
          executable:
            typeof parsed.executable === "string" ? parsed.executable : null,
          commandLine:
            typeof parsed.commandLine === "string" ? parsed.commandLine : null,
        },
      };
    }
    const options = {
      encoding: "utf8" as const,
      timeout: 3000,
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
    };
    const startedAt = execFileSync(
      "ps",
      ["-p", String(pid), "-o", "lstart="],
      options,
    ).trim();
    const executable = execFileSync(
      "ps",
      ["-p", String(pid), "-o", "comm="],
      options,
    ).trim();
    const commandLine = execFileSync(
      "ps",
      ["-p", String(pid), "-o", "args="],
      options,
    ).trim();
    if (!startedAt) return { status: "not-found" };
    return {
      status: "found",
      identity: { startedAt, executable, commandLine },
    };
  } catch {
    // 权限不足、进程已退出或系统查询不可用：调用方必须保守阻断，不能盲目强杀。
    return { status: "unknown" };
  }
}

/** 兼容更新器对 superPM HTTP 服务的既有身份查询接口。 */
export function processIdentity(pid: number): ProcessIdentity | null {
  const result = inspectProcessIdentity(pid);
  return result.status === "found" ? result.identity : null;
}

function readMcpRegistration(
  path: string,
  expectedPid: number,
): McpProcessRecord {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!parsed || typeof parsed !== "object")
    throw new Error("登记内容不是对象");
  const record = parsed as Partial<McpProcessRecord>;
  if (
    record.pid !== expectedPid ||
    typeof record.startedAt !== "string" ||
    typeof record.heartbeatAt !== "string" ||
    typeof record.version !== "string" ||
    !Number.isInteger(record.schemaVersion) ||
    typeof record.writeEnabled !== "boolean"
  )
    throw new Error("登记字段无效或 PID 不匹配");
  return record as McpProcessRecord;
}

export function listMcpProcesses(
  home: string,
  options: { verifyAll?: boolean } = {},
): McpProcessInfo[] {
  const directory = join(home, "runtime", "mcp");
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  const result: McpProcessInfo[] = [];
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    const path = join(directory, name);
    let record: McpProcessRecord;
    try {
      record = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    if (
      !record ||
      !Number.isInteger(record.pid) ||
      record.pid <= 0 ||
      name !== `${record.pid}.json`
    )
      continue;
    const availability = inspectProcessAvailability(record.pid);
    let alive = availability !== "not-found";
    const heartbeat = Date.parse(record.heartbeatAt);
    const stale =
      !alive ||
      !Number.isFinite(heartbeat) ||
      Date.now() - heartbeat > MCP_STALE_MS;
    if (alive && (stale || options.verifyAll)) {
      const probe = inspectProcessIdentity(record.pid);
      if (probe.status === "found") {
        const match = matchesMcpProcess(record, probe.identity);
        if (match === false || !isProcessAlive(record.pid)) alive = false;
      } else if (probe.status === "not-found") {
        const heartbeatAge = Date.now() - heartbeat;
        const stillExists = inspectProcessAvailability(record.pid);
        if (
          stillExists === "not-found" ||
          ((availability === "permission-denied" ||
            availability === "unknown") &&
            Number.isFinite(heartbeatAge) &&
            heartbeatAge >= MCP_ORPHAN_REGISTRATION_MS)
        )
          alive = false;
      }
    }
    // 保留原登记供诊断；只排除已确认失效的身份，不删除可能仍在使用的文件。
    result.push({ record, path, alive, stale });
  }
  return result.sort((left, right) => left.record.pid - right.record.pid);
}

export async function stopMcpProcesses(context: {
  home: string;
  options: { timeoutMs: number; force: boolean };
  log: (message: string) => void;
}): Promise<void> {
  const registryDirectory = join(context.home, "runtime", "mcp");
  let names: string[] = [];
  try {
    names = readdirSync(registryDirectory);
  } catch {
    // Missing registry directory means there are no MCP processes to stop.
  }
  for (const name of names) {
    const staleSeparator = name.indexOf(".stale-");
    const registryName = name.slice(0, staleSeparator);
    if (
      staleSeparator < 0 ||
      !/^\d+\.json$/i.test(registryName) ||
      !/^\d+\.json\.stale-\d+-[0-9a-f-]+$/i.test(name)
    )
      continue;
    const pid = Number.parseInt(registryName, 10);
    const quarantinePath = join(registryDirectory, name);
    const registryPath = join(registryDirectory, registryName);
    try {
      if (fs.existsSync(registryPath)) {
        readMcpRegistration(registryPath, pid);
        // A valid canonical registration already exists; discard only the
        // interrupted cleanup's detached snapshot.
        unlinkSync(quarantinePath);
      } else {
        readMcpRegistration(quarantinePath, pid);
        try {
          fs.linkSync(quarantinePath, registryPath);
        } catch (error) {
          if (!fs.existsSync(registryPath)) throw error;
          readMcpRegistration(registryPath, pid);
        }
        unlinkSync(quarantinePath);
      }
      context.log(`已恢复未完成清理的 MCP 登记 ${pid}`);
    } catch (error) {
      throw new Error(
        `无法恢复未完成清理的 MCP 登记 ${name}，为避免漏停 MCP 已中止更新：${(error as Error).message}`,
      );
    }
  }
  const scan = (verifyAll = false) =>
    listMcpProcesses(context.home, { verifyAll });
  const cleanupDeadRegistrations = (items: McpProcessInfo[]) => {
    for (const item of items) {
      if (item.alive || !item.stale) continue;
      const heartbeat = Date.parse(item.record.heartbeatAt);
      if (
        !Number.isFinite(heartbeat) ||
        Date.now() - heartbeat < MCP_ORPHAN_REGISTRATION_MS
      )
        continue;
      const quarantinePath = `${item.path}.stale-${process.pid}-${randomUUID()}`;
      let quarantined = false;
      try {
        // MCP 心跳通过同目录原子 rename 更新。先把当前文件移到隔离名，再比较，
        // 避免比较后 unlink 把并发写入的新心跳删掉。
        fs.renameSync(item.path, quarantinePath);
        quarantined = true;
        const current = JSON.parse(
          readFileSync(quarantinePath, "utf8"),
        ) as McpProcessRecord | null;
        const currentHeartbeat = current
          ? Date.parse(current.heartbeatAt)
          : Number.NaN;
        if (
          current &&
          JSON.stringify(current) === JSON.stringify(item.record) &&
          Number.isFinite(currentHeartbeat) &&
          Date.now() - currentHeartbeat >= MCP_ORPHAN_REGISTRATION_MS
        ) {
          unlinkSync(quarantinePath);
          context.log(`已清理失效的 MCP 登记 ${item.record.pid}`);
          continue;
        }
      } catch (error) {
        context.log(
          `无法清理失效的 MCP 登记 ${item.record.pid}：${(error as Error).message}`,
        );
      }
      if (!quarantined) continue;
      try {
        // Hard-link restore is exclusive: a concurrent fresh registration at the
        // original path always wins and is never overwritten.
        fs.linkSync(quarantinePath, item.path);
        unlinkSync(quarantinePath);
      } catch (error) {
        context.log(
          `无法恢复并发更新的 MCP 登记 ${item.record.pid}：${(error as Error).message}`,
        );
        if (!fs.existsSync(item.path))
          throw new Error(
            `无法恢复 MCP 登记 ${item.record.pid}，为避免漏停 MCP 已中止更新`,
          );
        try {
          readMcpRegistration(item.path, item.record.pid);
        } catch {
          throw new Error(
            `并发 MCP 登记 ${item.record.pid} 无效，为避免漏停 MCP 已中止更新`,
          );
        }
      }
    }
  };
  const live = () => {
    let items = scan(true);
    cleanupDeadRegistrations(items);
    items = scan(true);
    return items.filter((item) => item.alive);
  };
  const deadline = Date.now() + context.options.timeoutMs;
  while (Date.now() < deadline) {
    let items = scan();
    cleanupDeadRegistrations(items);
    items = scan();
    if (items.every((item) => !item.alive)) return;
    await sleep(400);
  }
  let items = scan(true);
  cleanupDeadRegistrations(items);
  items = scan(true);
  const remaining = items.filter((item) => item.alive);
  if (!remaining.length) return;
  if (!context.options.force)
    throw new Error(
      `仍有 ${remaining.length} 个 MCP 进程运行（PID ${remaining.map((item) => item.record.pid).join(", ")}）。关闭客户端后重试，或使用 --force 强制结束`,
    );
  for (const { record } of remaining) {
    // 等待期间 PID 也可能退出、被复用；在发送结束命令前重新验证。
    if (!isProcessAlive(record.pid)) continue;
    const probe = inspectProcessIdentity(record.pid);
    const match =
      probe.status === "found"
        ? matchesMcpProcess(record, probe.identity)
        : probe.status === "unknown"
          ? null
          : false;
    if (match === false || !isProcessAlive(record.pid)) continue;
    if (match !== true || record.pid === process.pid)
      throw new Error(
        `无法核验 MCP 进程 ${record.pid} 的身份，未强制结束；请关闭对应 MCP 客户端后重试`,
      );
    context.log(
      `强制结束已核验的 MCP 进程 ${record.pid}（v${record.version}）`,
    );
    if (process.platform === "win32") {
      const result = spawnSync(
        join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "taskkill.exe",
        ),
        ["/PID", String(record.pid), "/T", "/F"],
        { windowsHide: true, encoding: "utf8", timeout: 5000 },
      );
      if ((result.error || result.status !== 0) && isProcessAlive(record.pid))
        throw new Error(
          `无法结束 MCP 进程 ${record.pid}：${result.error?.message || result.stderr?.trim() || result.stdout?.trim() || `taskkill 退出码 ${result.status}`}。请在对应 MCP 客户端中断开连接后重试`,
        );
    } else {
      try {
        process.kill(record.pid, "SIGKILL");
      } catch (error) {
        if (isProcessAlive(record.pid)) throw error;
      }
    }
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const running = live();
    if (!running.length) return;
    await sleep(150);
  }
  throw new Error(
    `强制结束后仍有 MCP 进程存活（PID ${live()
      .map((item) => item.record.pid)
      .join(", ")}）；客户端可能重新拉起了进程，请先断开 MCP 连接`,
  );
}
